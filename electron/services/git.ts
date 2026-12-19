// Git / GitHub CLI helpers. Pure Node (no electron imports) so the agent core can use them too.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import type { GitFileChange, GitStatus } from '../../shared/types'
import { childEnv } from '../agent/env'
import { WorkerPool } from './workerPool'

const MAX_OUT = 4 * 1024 * 1024

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  missing?: boolean
}

export function exec(cmd: string, args: string[], cwd: string, opts?: { timeout?: number; signal?: AbortSignal; input?: string }): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd, env: childEnv({ GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }), maxBuffer: MAX_OUT, timeout: opts?.timeout ?? 30000, signal: opts?.signal },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: unknown }) | null
        resolve({
          code: !e ? 0 : typeof e.code === 'number' ? e.code : null,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          missing: Boolean(e && e.code === 'ENOENT')
        })
      }
    )
    if (opts?.input != null && child.stdin) { child.stdin.end(opts.input) }
  })
}

const git = (cwd: string, args: string[], opts?: { timeout?: number }): Promise<ExecResult> => exec('git', ['-c', 'core.quotepath=off', ...args], cwd, opts)

export async function repoRoot(cwd: string): Promise<string | null> {
  const r = await git(cwd, ['rev-parse', '--show-toplevel'])
  return r.code === 0 ? r.stdout.trim() : null
}

function parseBranchLine(line: string): { branch?: string; ahead?: number; behind?: number } {
  // "## main...origin/main [ahead 1, behind 2]" | "## HEAD (no branch)" | "## No commits yet on main"
  const body = line.replace(/^##\s*/, '')
  let m = /^No commits yet on (.+)$/.exec(body)
  if (m) return { branch: m[1] }
  m = /^HEAD \(no branch\)/.exec(body)
  if (m) return { branch: 'HEAD (detached)' }
  const bm = /^(.*?)(?:\.\.\.(\S+))?(?:\s+\[(.*)\])?$/.exec(body)
  if (!bm) return { branch: body.split(/\s/)[0] }
  const out: { branch?: string; ahead?: number; behind?: number } = { branch: bm[1] }
  if (bm[3]) {
    const a = /ahead (\d+)/.exec(bm[3])
    const b = /behind (\d+)/.exec(bm[3])
    if (a) out.ahead = Number(a[1])
    if (b) out.behind = Number(b[1])
  }
  return out
}

function countLines(file: string): number {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size > 1_000_000) return 0
    const buf = fs.readFileSync(file)
    if (buf.includes(0)) return 0
    let n = 0
    for (const b of buf) if (b === 10) n++
    if (buf.length && buf[buf.length - 1] !== 10) n++
    return n
  } catch { return 0 }
}

async function numstat(cwd: string, staged: boolean): Promise<Map<string, { a: number; d: number }>> {
  const r = await git(cwd, ['diff', ...(staged ? ['--cached'] : []), '--numstat', '--no-renames', '-z'])
  const map = new Map<string, { a: number; d: number }>()
  if (r.code !== 0) return map
  for (const rec of r.stdout.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(rec)
    if (m) map.set(m[3], { a: m[1] === '-' ? 0 : Number(m[1]), d: m[2] === '-' ? 0 : Number(m[2]) })
  }
  return map
}

// Heavy status/diff orchestration + parsing runs in electron/workers/git.cjs; the local implementations are the fallback.
const gitPool = new WorkerPool('git.cjs', { size: 1, timeoutMs: 120000 })
let gitWorkerUnavailable = false

function gitWorkerEnv(): Record<string, string> {
  const env = childEnv({ GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') out[k] = v
  return out
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
  if (!gitWorkerUnavailable) {
    try {
      return await gitPool.request<GitStatus>('gitStatus', { cwd, env: gitWorkerEnv() })
    } catch (e) {
      if ((e as { code?: string }).code === 'WORKER_NOT_FOUND') gitWorkerUnavailable = true
    }
  }
  return gitStatusLocal(cwd)
}

async function gitStatusLocal(cwd: string): Promise<GitStatus> {
  if (!cwd || !fs.existsSync(cwd)) return { isRepo: false, files: [] }
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return { isRepo: false, files: [] }
  const st = await git(cwd, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all'])
  const files: GitFileChange[] = []
  let branch: string | undefined
  let ahead: number | undefined
  let behind: number | undefined
  const top = (await repoRoot(cwd)) || cwd
  const [unstagedStat, stagedStat] = await Promise.all([numstat(cwd, false), numstat(cwd, true)])
  const recs = st.stdout.split('\0')
  let untrackedCount = 0
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i]
    if (!rec) continue
    if (rec.startsWith('## ')) {
      const b = parseBranchLine(rec)
      branch = b.branch
      ahead = b.ahead
      behind = b.behind
      continue
    }
    const x = rec[0]
    const y = rec[1]
    const file = rec.slice(3)
    if (x === 'R' || x === 'C') i++ // skip original path entry
    if (x === '?' && y === '?') {
      const lines = untrackedCount++ < 200 ? countLines(path.join(top, file)) : 0
      files.push({ path: file, status: '?', staged: false, additions: lines, deletions: 0 })
      continue
    }
    if (x !== ' ' && x !== '?') {
      const s = stagedStat.get(file)
      files.push({ path: file, status: x, staged: true, additions: s ? s.a : 0, deletions: s ? s.d : 0 })
    }
    if (y !== ' ' && y !== '?') {
      const s = unstagedStat.get(file)
      files.push({ path: file, status: y, staged: false, additions: s ? s.a : 0, deletions: s ? s.d : 0 })
    }
  }
  return { isRepo: true, branch, ahead, behind, files }
}

async function isTracked(cwd: string, file: string): Promise<boolean> {
  const r = await git(cwd, ['ls-files', '--error-unmatch', '--', file])
  return r.code === 0
}

async function syntheticAddedDiff(cwd: string, file: string): Promise<string> {
  const abs = path.isAbsolute(file) ? file : path.join(cwd, file)
  const r = await exec('git', ['-c', 'core.quotepath=off', 'diff', '--no-index', '--no-color', '--', '/dev/null', abs], cwd)
  // exit code 1 simply means "differences found"
  let out = r.stdout
  if (!out) return ''
  const rel = path.relative(cwd, abs).split(path.sep).join('/')
  out = out.split(abs).join(rel)
  return out
}

export async function gitDiff(cwd: string, file?: string, staged?: boolean): Promise<string> {
  if (!gitWorkerUnavailable) {
    try {
      return await gitPool.request<string>('gitDiff', { cwd, file, staged: Boolean(staged), env: gitWorkerEnv() })
    } catch (e) {
      if ((e as { code?: string }).code === 'WORKER_NOT_FOUND') gitWorkerUnavailable = true
    }
  }
  return gitDiffLocal(cwd, file, staged)
}

async function gitDiffLocal(cwd: string, file?: string, staged?: boolean): Promise<string> {
  const args = ['diff', '--no-color', ...(staged ? ['--cached'] : []), ...(file ? ['--', file] : [])]
  const r = await git(cwd, args)
  let out = r.code === 0 ? r.stdout : ''
  if (!staged) {
    if (file) {
      if (!out && !(await isTracked(cwd, file))) out = await syntheticAddedDiff(cwd, file)
    } else {
      const u = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
      const names = u.stdout.split('\0').filter(Boolean).slice(0, 100)
      for (const n of names) {
        const top = (await repoRoot(cwd)) || cwd
        const d = await syntheticAddedDiff(top, n)
        if (d) out += (out && !out.endsWith('\n') ? '\n' : '') + d
      }
    }
  }
  return out.length > 2_000_000 ? out.slice(0, 2_000_000) + '\n… (diff truncated)' : out
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'worktree'
}

async function addExclude(top: string, pattern: string): Promise<void> {
  const r = await git(top, ['rev-parse', '--git-path', 'info/exclude'])
  if (r.code !== 0) return
  const p = path.resolve(top, r.stdout.trim())
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const cur = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
    if (!cur.split('\n').includes(pattern)) fs.appendFileSync(p, (cur && !cur.endsWith('\n') ? '\n' : '') + pattern + '\n')
  } catch { /* best effort */ }
}

export async function gitCreateWorktree(cwd: string, branch: string, location: 'inside' | 'home'): Promise<{ path: string; branch: string } | { error: string }> {
  const top = await repoRoot(cwd)
  if (!top) return { error: 'Not a git repository: ' + cwd }
  branch = branch.trim()
  const ck = await git(top, ['check-ref-format', '--branch', branch])
  if (!branch || ck.code !== 0) return { error: 'Invalid branch name: ' + branch }
  const head = await git(top, ['rev-parse', '--verify', 'HEAD'])
  if (head.code !== 0) return { error: 'This repository has no commits yet; make an initial commit before using worktrees.' }
  const s = slug(branch)
  const parent = location === 'home' ? path.join(os.homedir(), '.nimbus', 'worktrees', slug(path.basename(top))) : path.join(top, '.nimbus-worktrees')
  fs.mkdirSync(parent, { recursive: true })
  let target = path.join(parent, s)
  for (let i = 2; fs.existsSync(target); i++) target = path.join(parent, s + '-' + i)
  if (location === 'inside') await addExclude(top, '.nimbus-worktrees/')
  const exists = (await git(top, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch])).code === 0
  const r = exists ? await git(top, ['worktree', 'add', target, branch]) : await git(top, ['worktree', 'add', '-b', branch, target])
  if (r.code !== 0) return { error: (r.stderr || r.stdout || 'git worktree add failed').trim().slice(0, 500) }
  return { path: target, branch }
}

export async function gitRemoveWorktree(worktreePath: string, branch?: string, force = false): Promise<{ ok: boolean; error?: string }> {
  const top = await commonRoot(worktreePath)
  const r = await git(top || worktreePath, ['worktree', 'remove', ...(force ? ['--force'] : []), worktreePath])
  if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout).trim().slice(0, 400) }
  if (top && branch) await git(top, ['branch', force ? '-D' : '-d', branch])
  return { ok: true }
}

/** The main working tree for a path that may be inside a linked worktree. */
export async function commonRoot(cwd: string): Promise<string | null> {
  const r = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (r.code !== 0) return repoRoot(cwd)
  const dir = r.stdout.trim()
  return path.basename(dir) === '.git' ? path.dirname(dir) : dir
}

export async function listWorktrees(cwd: string): Promise<Array<{ path: string; branch?: string }>> {
  const r = await git(cwd, ['worktree', 'list', '--porcelain'])
  if (r.code !== 0) return []
  const out: Array<{ path: string; branch?: string }> = []
  let cur: { path: string; branch?: string } | null = null
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9) }; out.push(cur) }
    else if (line.startsWith('branch ') && cur) cur.branch = line.slice(7).replace('refs/heads/', '')
  }
  return out
}

export async function dirtyFiles(cwd: string): Promise<string[]> {
  const r = await git(cwd, ['status', '--porcelain'])
  return r.stdout.split('\n').filter(Boolean)
}

export async function currentBranch(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return r.code === 0 ? r.stdout.trim() : undefined
}

export async function headSha(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', 'HEAD'])
  return r.code === 0 ? r.stdout.trim() : undefined
}

export async function createPullRequest(cwd: string, title: string, body: string, draft: boolean): Promise<{ url?: string; error?: string }> {
  const ver = await exec('gh', ['--version'], cwd, { timeout: 10000 })
  if (ver.missing) return { error: 'The GitHub CLI (gh) is not installed. Install it from https://cli.github.com and run "gh auth login", then try again.' }
  const auth = await exec('gh', ['auth', 'status'], cwd, { timeout: 15000 })
  if (auth.code !== 0) return { error: 'The GitHub CLI is not signed in. Run "gh auth login" in a terminal, then try again.' }
  const upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  if (upstream.code !== 0) {
    const push = await git(cwd, ['push', '-u', 'origin', 'HEAD'], { timeout: 120000 })
    if (push.code !== 0) return { error: 'Could not push the branch: ' + (push.stderr || push.stdout).trim().slice(0, 400) }
  }
  const args = ['pr', 'create', '--title', title || 'Update', '--body', body || '']
  if (draft) args.push('--draft')
  const r = await exec('gh', args, cwd, { timeout: 120000 })
  if (r.code !== 0) return { error: (r.stderr || r.stdout || 'gh pr create failed').trim().slice(0, 600) }
  const url = r.stdout.split('\n').map((l) => l.trim()).filter((l) => /^https?:\/\//.test(l)).pop()
  return url ? { url } : { error: 'gh did not return a pull request URL: ' + r.stdout.trim().slice(0, 300) }
}
