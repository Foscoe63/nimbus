import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import type { AgentHandle, AgentInstance, ToolResult } from './instance'
import { childEnv } from './env'
import { DOC_EXT } from './docExtract'
import { shQuote } from './ssh'
import { fileVersion, fileVersions, rememberVersion, remotePathOf, sshOf } from './tools/fs'
import { errText, IMAGE_EXT, resolvePath } from './tools/util'

// Process-wide, not run-scoped: two conversations may share a checkout.
const writing = new Set<string>()
let merging = false
const conflict = (p: string, why = 'changed since your last Read'): ToolResult =>
  ({ isError: true, output: `File conflict: ${p} ${why}. Read it again and reconcile the changes before retrying.` })

function writeKeys(p: string): string[] {
  let dir = path.dirname(p)
  while (!fs.existsSync(dir)) {
    const parent = path.dirname(dir)
    if (parent === dir || fs.lstatSync(dir, { throwIfNoEntry: false })) throw new Error('Unresolved path: ' + dir)
    dir = parent
  }
  const keys = [path.join(fs.realpathSync(dir), path.relative(dir, p)).normalize().toLowerCase()]
  const st = fs.statSync(p, { bigint: true, throwIfNoEntry: false })
  if (st) keys.push(`inode:${st.dev}:${st.ino}`)
  else if (fs.lstatSync(p, { throwIfNoEntry: false })) throw new Error('Dangling link: ' + p)
  return keys
}

// Bound work on the main thread. Any uncertain snapshot disables sharing.
// Don't reread payloads to serve a hit. Require high-resolution change
// times, then verify the digest of the original Read bytes before writing.
function stamp(st: fs.BigIntStats): string {
  if (!st.ino || !st.dev || !st.ctimeNs || !st.mtimeNs || st.ctimeNs % 1_000_000n === 0n) throw new Error('Uncertain revision')
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':')
}
function snapshot(root: string, name: string): string | undefined {
  try {
    if (name === 'Read') {
      const st = fs.statSync(root, { bigint: true })
      return st.isFile() ? stamp(st) : undefined
    }
    const hash = createHash('sha256')
    let count = 0
    function visit(p: string): void {
      if (++count > 512) throw new Error('large tree')
      const st = fs.lstatSync(p, { bigint: true })
      hash.update(JSON.stringify([p, stamp(st)]))
      if (st.isDirectory()) {
        for (const entry of fs.readdirSync(p)) visit(path.join(p, entry))
      } else if (!st.isFile()) throw new Error('not regular')
    }
    visit(root)
    if (name === 'Grep') {
      if (process.env.RIPGREP_CONFIG_PATH) return
      // rg can consult ignore rules outside the search subtree.
      const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
      for (const f of [path.join(configHome, 'git', 'ignore'), path.join(configHome, 'git', 'config'), path.join(os.homedir(), '.gitconfig')]) {
        if (fs.existsSync(f)) visit(f)
      }
      for (let d = path.dirname(root); ; d = path.dirname(d)) {
        const gitDir = fs.lstatSync(path.join(d, '.git'), { throwIfNoEntry: false })
        if (gitDir && !gitDir.isDirectory()) return // external worktree metadata
        for (const f of ['.ignore', '.rgignore', '.gitignore', '.git/info/exclude', '.git/config']) {
          const candidate = path.join(d, f)
          if (fs.existsSync(candidate)) visit(candidate)
        }
        if (path.dirname(d) === d) break
      }
    }
    return hash.digest('hex')
  } catch { return }
}

type Shared = {
  revision: string
  result: Promise<string | undefined>
  version?: string
  delivered: WeakMap<AgentInstance, number>
}
const reads = new WeakMap<AgentInstance['ctx'], Map<string, Shared>>()

async function read(inst: AgentInstance, name: string, input: Record<string, unknown>, run: () => Promise<ToolResult>): Promise<ToolResult> {
  const p = resolvePath(inst, name === 'Read' ? input.file_path : input.path)
  if (name === 'Glob' && path.isAbsolute(String(input.pattern))) return run()
  const ext = path.extname(p).toLowerCase()
  if (name === 'Read' && (IMAGE_EXT.has(ext) || DOC_EXT.has(ext))) return run()
  const revision = snapshot(p, name)
  if (!revision || inst.signal?.aborted) {
    const result = await run()
    if (name === 'Read' && result.isError && result.output === 'File not found: ' + p) {
      // A deliberate re-read can acknowledge a deletion before recreating it.
      if (!fs.lstatSync(p, { throwIfNoEntry: false })) {
        fileVersions.get(inst)?.delete(p)
        inst.readSet.delete(p)
      }
    }
    return result
  }
  const key = JSON.stringify([inst.cwd, name, p, Object.entries(input).sort(([a], [b]) => a.localeCompare(b))])
  let cache = reads.get(inst.ctx)
  if (!cache) reads.set(inst.ctx, cache = new Map())
  const hit = cache.get(key)
  if (hit?.revision === revision) {
    const output = await hit.result
    if (output !== undefined && !inst.signal?.aborted && revision === snapshot(p, name)) {
      if (hit.version) {
        inst.readSet.set(p, fs.statSync(p).mtimeMs)
        rememberVersion(inst, p, hit.version)
      }
      // Never point at an unflushed sibling call, a different agent's result,
      // or an output that has since been compacted, truncated or spilled.
      const start = hit.delivered.get(inst)
      if (output.length > 1000 && start !== undefined && inst.messages) {
        const prior = inst.messages.slice(start).find(m => m.role === 'tool' && m.toolCallId && !m.isError && m.content === output)
        if (prior) return { output: 'Unchanged since tool call ' + prior.toolCallId + '. Refer to that result above.' }
      }
      if (start === undefined) hit.delivered.set(inst, inst.messages?.length ?? 0)
      return { output }
    }
    return read(inst, name, input, run)
  }
  const execution = run()
  const entry: Shared = { revision, delivered: new WeakMap(), result: execution.then(result => {
    if (result.isError || result.image || revision !== snapshot(p, name)) return
    if (name === 'Read') {
      entry.version = fileVersions.get(inst)?.get(p)
      if (!entry.version?.startsWith(revision + ':')) return
    }
    entry.delivered.set(inst, inst.messages?.length ?? 0)
    if (result.output.length <= 256_000) return result.output
  }).catch(() => undefined) }
  if (cache.size >= 32) cache.delete(cache.keys().next().value!)
  cache.set(key, entry)
  void entry.result.then(output => {
    if (output === undefined && cache.get(key) === entry) cache.delete(key)
  })
  await entry.result
  return execution
}

// SSH transports may alias one host under several names. Serialize remote
// mutations conservatively and never share remote results. Refuse truncated edits.
async function remoteVersion(inst: AgentInstance, p: string): Promise<string> {
  const script = `import os,sys,hashlib,stat
p=sys.argv[1]
try: s=os.stat(p)
except FileNotFoundError:
 if os.path.lexists(p): raise
 print("missing")
else:
 if not stat.S_ISREG(s.st_mode) or s.st_size > 2097152: raise ValueError()
 print(s.st_dev,s.st_ino,s.st_ctime_ns,hashlib.sha256(open(p,"rb").read()).hexdigest())`
  const r = await sshOf(inst)!.exec('', 'python3 -c ' + shQuote(script) + ' ' + shQuote(p))
  if (r.code !== 0 || !r.stdout.trim()) throw new Error('Cannot verify remote revision (requires Python 3 and a regular file ≤2 MB)')
  return r.stdout.trim()
}

/** Invoke only after this worker's permission check, with the approved final input. */
export async function guardedTool(inst: AgentInstance, name: string, input: Record<string, unknown>, run: () => Promise<ToolResult>): Promise<ToolResult> {
  const remote = sshOf(inst)
  if (name === 'Grep' || name === 'Glob' || (name === 'Read' && !remote)) {
    return remote ? run() : read(inst, name, input, run)
  }
  if (!['Write', 'Edit', 'NotebookEdit', 'Read'].includes(name)) return run()
  const target = name === 'NotebookEdit' ? input.notebook_path : input.file_path
  const p = remote ? remotePathOf(inst, target) : resolvePath(inst, target)
  if (name === 'Read') {
    const before = await remoteVersion(inst, p).catch(() => undefined)
    const result = await run()
    if (!result.isError && before && before === await remoteVersion(inst, p).catch(() => undefined)) rememberVersion(inst, p, before)
    return result
  }
  let keys: string[]
  try { keys = remote ? ['ssh'] : writeKeys(p) }
  catch (e) { return conflict(p, errText(e)) }
  if (merging || keys.some(k => writing.has(k))) return conflict(p, 'is being modified by another worker')
  keys.forEach(k => writing.add(k))
  try {
    const expected = fileVersions.get(inst)?.get(p)
    let actual: string | undefined
    try {
      if (remote) {
        const revision = await remoteVersion(inst, p)
        if (revision !== 'missing') actual = revision
      } else if (keys.length > 1) actual = fileVersion(p)
    } catch (e) { return conflict(p, errText(e)) }
    if (expected !== actual || (!actual && inst.readSet.has(p))) return conflict(p, expected ? undefined : 'requires a fresh Read')
    const pending = run()
    // Local tools mutate synchronously before awaiting FileChanged hooks.
    // A new file gains an inode lock as soon as it exists.
    if (!remote && keys.length === 1) {
      const st = fs.statSync(p, { bigint: true, throwIfNoEntry: false })
      if (st) {
        const inode = `inode:${st.dev}:${st.ino}`
        if (!writing.has(inode)) { writing.add(inode); keys.push(inode) }
      }
    }
    const result = await pending
    if (remote && !result.isError) {
      const revision = await remoteVersion(inst, p).catch(() => undefined)
      if (revision) rememberVersion(inst, p, revision)
      inst.readSet.set(p, Date.now())
    }
    return result
  } finally { keys.forEach(k => writing.delete(k)) }
}

// Use plumbing and a disposable index. No checkout, commit, ref update, reset,
// stash, merge driver or hooks. git apply against a temporary index leaves reviewable
// unstaged changes, and refuses a conflicting patch as a unit.
function git(cwd: string, args: string[], index?: string): Promise<Buffer> {
  const env = childEnv()
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k]
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' })
  if (index) env.GIT_INDEX_FILE = index
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
      '-c', 'core.splitIndex=false', '-c', 'submodule.recurse=false', ...args],
    { cwd, env, encoding: 'buffer', timeout: 30_000, maxBuffer: 32 * 1024 * 1024 },
    (err, stdout, stderr) => err ? reject(new Error(stderr.toString().trim().slice(0, 500) || err.message)) : resolve(stdout))
  })
}

function safeTarget(root: string, rel: string): string {
  let p = root
  for (const part of rel.split('/')) {
    if (!part || /[\\:\x00-\x1f\ufffd]|[. ]$/.test(part) || /^(?:\.git|git~\d+|\.nimbus-worktrees|\.gitmodules)$/i.test(part)) {
      throw new Error('Unsafe merge path: ' + rel)
    }
    p = path.join(p, part)
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    if (st && (st.isSymbolicLink() || (!st.isDirectory() && (!st.isFile() || st.nlink !== 1)))) {
      throw new Error('Unsafe merge target: ' + rel)
    }
  }
  return p
}

export async function mergeWorktree(h: AgentHandle): Promise<string> {
  const wt = h.worktree
  if (!wt) throw new Error('Missing worktree; inspect the worker output before merging manually.')
  const recovery = `Worktree retained at ${wt.path} (branch ${wt.branch}, base ${wt.base}). Review git status in both checkouts and reconcile manually.`
  if (merging || writing.size) throw new Error('Workspace busy. ' + recovery)
  merging = true
  let tmp: string | undefined
  try {
    const cwd = wt.parentCwd || h.inst.parent?.cwd
    if (!cwd || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(wt.base)) throw new Error('Unknown parent or base')
    const rev = async (dir: string, flag: string) => (await git(dir, ['rev-parse', '--path-format=absolute', flag])).toString().trimEnd()
    const parent = fs.realpathSync(await rev(cwd, '--show-toplevel'))
    const child = fs.realpathSync(wt.path)
    if (child === parent || child !== fs.realpathSync(await rev(child, '--show-toplevel')) ||
        fs.realpathSync(await rev(child, '--git-common-dir')) !== fs.realpathSync(await rev(parent, '--git-common-dir')) ||
        (await git(child, ['symbolic-ref', 'HEAD'])).toString().trim() !== 'refs/heads/' + wt.branch) {
      throw new Error('Worktree identity changed')
    }
    for (const dir of [parent, child]) {
      await git(dir, ['merge-base', '--is-ancestor', wt.base, 'HEAD'])
      if ((await git(dir, ['ls-files', '-u'])).length) throw new Error('Unresolved index conflicts')
      const gitDir = await rev(dir, '--absolute-git-dir')
      for (const state of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'index.lock']) {
        if (fs.existsSync(path.join(gitDir, state))) throw new Error('Git operation in progress: ' + state)
      }
    }
    const head = await rev(parent, 'HEAD')
    const checkClean = async () => {
      if (head !== await rev(parent, 'HEAD') ||
          (await git(parent, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'])).length) {
        throw new Error('Parent is dirty or HEAD changed')
      }
    }
    await checkClean()
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-merge-'))
    const index = path.join(tmp, 'index')
    await git(child, ['read-tree', 'HEAD'], index)
    await git(child, ['add', '-A', '--', '.'], index)
    const diff = ['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none']
    const raw = (await git(child, [...diff, '--raw', '--no-abbrev', '-z', wt.base, '--'], index)).toString()
    if (!raw) return '[No worktree changes to apply. Worktree retained at ' + wt.path + '.]'
    const records = raw.split('\0')
    const seen = new Set<string>()
    const targets = new Map<string, string>()
    for (let i = 0; i < records.length - 1; i += 2) {
      const m = /^:(000000|100644|100755) (000000|100644|100755) ([0-9a-f]+) [0-9a-f]+ [AMD]$/.exec(records[i])
      const rel = records[i + 1]
      const normalized = rel.normalize().toLowerCase()
      if (!m || seen.has(normalized)) throw new Error('Unsafe or ambiguous worktree change: ' + rel)
      seen.add(normalized)
      safeTarget(child, rel)
      targets.set(safeTarget(parent, rel), m[3])
    }
    const patch = path.join(tmp, 'changes.patch')
    fs.writeFileSync(patch, await git(child, [...diff, '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', wt.base, '--'], index))
    // --index checks the target against HEAD again inside git apply; point
    // it at a *second* disposable index, never at the user's staging area.
    const baseline = path.join(tmp, 'baseline')
    await git(parent, ['read-tree', head], baseline)
    await git(parent, ['update-index', '--refresh'], baseline)
    const apply = ['apply', '--index', '--whitespace=nowarn', '-p1']
    await git(parent, [...apply, '--check', patch], baseline)
    await checkClean()
    // Reject even context-compatible edits to the same file, ignored file
    // collisions, and hidden changes (assume-unchanged / skip-worktree).
    for (const [p, base] of targets) {
      safeTarget(parent, path.relative(parent, p).split(path.sep).join('/'))
      const st = fs.lstatSync(p, { throwIfNoEntry: false })
      if (/^0+$/.test(base)) {
        if (st) throw new Error('New file conflicts with ' + p)
      } else {
        if (!st?.isFile()) throw new Error('Missing original file: ' + p)
        const hash = createHash(base.length === 40 ? 'sha1' : 'sha256').update(`blob ${st.size}\0`).update(fs.readFileSync(p)).digest('hex')
        if (hash !== base) throw new Error('Parent changed since isolation: ' + p)
      }
    }
    if (h.inst.signal?.aborted || h.inst.parent?.signal?.aborted) throw new Error('Worker cancelled')
    if (h.inst.ctx.root?.planMode || h.inst.parent?.planMode || h.inst.parent?.def?.readOnly) throw new Error('Parent permissions changed')
    await git(parent, [...apply, patch], baseline)
    for (const p of targets.keys()) h.inst.ctx.changedFiles.add(p)
    return `[Applied ${targets.size} worktree change(s) to ${parent} (unstaged). Worktree retained at ${wt.path} on ${wt.branch}.]`
  } catch (e) {
    throw new Error('Worktree merge conflict: ' + errText(e) + '. ' + recovery)
  } finally {
    merging = false
    if (tmp) {
      try { fs.rmSync(tmp, { recursive: true, force: true }) }
      catch { /* Never turn a successful apply into a retryable failure. */ }
    }
  }
}