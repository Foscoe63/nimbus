// Cowork sandbox workspaces (pure logic): materialize an isolated copy/worktree of the project,
// run the agent there, then apply changes back. No electron imports.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { childEnv } from './env'
import { repoRoot } from '../services/git'

export interface CoworkWorkspace {
  sessionId: string
  origCwd: string
  work: string
  home: string
  root: string
  via: 'worktree' | 'rsync'
  branch?: string
}

function run(cmd: string, args: string[], cwd: string, timeout = 120000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, env: childEnv(), timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
      resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

export function coworkRoot(userDataDir: string, sessionId: string): string {
  return path.join(userDataDir, 'cowork', sessionId)
}

async function dirSizeMB(dir: string): Promise<number> {
  const r = await run('du', ['-sm', dir], dir, 60000)
  const n = parseInt(r.stdout.trim().split(/\s+/)[0], 10)
  return Number.isFinite(n) ? n : 0
}

const RSYNC_EXCLUDES = ['--exclude', 'node_modules', '--exclude', '.git', '--exclude', '__pycache__', '--exclude', '.nimbus-worktrees']

export async function rsyncCopy(src: string, dst: string, timeout = 300000): Promise<{ ok: boolean; error?: string }> {
  fs.mkdirSync(dst, { recursive: true })
  const r = await run('rsync', ['-a', ...RSYNC_EXCLUDES, src.replace(/\/?$/, '/'), dst.replace(/\/?$/, '/')], src, timeout)
  return r.code === 0 ? { ok: true } : { ok: false, error: (r.stderr || r.stdout || 'rsync failed').trim().slice(0, 400) }
}

export async function prepareCowork(opts: { cwd: string; sessionId: string; userDataDir: string }): Promise<{ workspace: CoworkWorkspace } | { error: string }> {
  const { cwd, sessionId, userDataDir } = opts
  const root = coworkRoot(userDataDir, sessionId)
  const work = path.join(root, 'work')
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.dirname(work), { recursive: true })
  const top = await repoRoot(cwd)
  if (top) {
    const branch = 'nimbus/cowork-' + sessionId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(-12)
    const r = await run('git', ['-C', top, 'worktree', 'add', '-b', branch, work, 'HEAD'], top)
    if (r.code === 0) return { workspace: { sessionId, origCwd: cwd, work, home, root, via: 'worktree', branch } }
    // fall through to rsync copy
  }
  const mb = await dirSizeMB(cwd)
  if (mb > 500) return { error: 'Project is ' + mb + ' MB, above the 500 MB Cowork copy limit. Use a git worktree (commit first) or exclude large folders.' }
  const copied = await rsyncCopy(cwd, work)
  if (!copied.ok) return { error: 'Cowork copy failed: ' + copied.error }
  // seed the isolated HOME with shell startup files if present (keeps the environment familiar)
  for (const f of ['.zshrc', '.zprofile', '.zshenv']) {
    try { fs.copyFileSync(path.join(os.homedir(), f), path.join(home, f)) } catch { /* absent */ }
  }
  return { workspace: { sessionId, origCwd: cwd, work, home, root, via: 'rsync' } }
}

export async function applyCowork(ws: { work: string; origCwd: string }): Promise<{ applied: string[]; skipped: string[]; error?: string }> {
  const skipped: string[] = []
  if (!fs.existsSync(ws.work)) return { applied: [], skipped, error: 'Cowork workspace no longer exists: ' + ws.work }
  // dry-run itemize to learn what would change
  const dry = await run('rsync', ['-azn', '--itemize-changes', ...RSYNC_EXCLUDES, ws.work.replace(/\/?$/, '/'), ws.origCwd.replace(/\/?$/, '/')], ws.work)
  const changed: string[] = []
  for (const line of dry.stdout.split('\n')) {
    const m = /^[<>fc][^\s]{8}\s+(.+)$/.exec(line.trim())
    if (m && m[1] !== './') changed.push(m[1])
  }
  const MAX_FILE = 50 * 1024 * 1024
  const safe: string[] = []
  for (const rel of changed) {
    const abs = path.join(ws.work, rel)
    try {
      const st = fs.statSync(abs)
      if (st.isFile() && st.size > MAX_FILE) { skipped.push(rel); continue }
      safe.push(rel)
    } catch { skipped.push(rel) }
  }
  if (!safe.length && !changed.length) return { applied: [], skipped }
  // copy only safe files (plus dirs), leaving oversized files untouched: per-file rsync
  const applied: string[] = []
  for (const rel of safe) {
    const src = path.join(ws.work, rel)
    const dst = path.join(ws.origCwd, rel)
    try {
      const st = fs.statSync(src)
      if (st.isDirectory()) { fs.mkdirSync(dst, { recursive: true }); continue }
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      const r = await run('rsync', ['-a', src, dst], ws.work)
      if (r.code === 0) applied.push(rel)
      else skipped.push(rel)
    } catch { skipped.push(rel) }
  }
  return { applied, skipped }
}
