// File checkpoints for rewind. Before the agent first modifies a file during a user turn, its previous
// contents (or "did not exist") are saved under <root>/<conversation>/<turnKey>/. Rewinding to a turn
// restores every file touched in that turn or any later one to its state before the earliest such edit.
// Only edits made through the file tools are covered (Bash side effects are not). Pure Node, unit-tested.
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

export function checkpointRoot(): string { return path.join(os.homedir(), '.nimbus', 'checkpoints') }

const MAX_FILE_BYTES = 10 * 1024 * 1024

interface Entry { path: string; existed: boolean; blob?: string; skipped?: string }
type Index = Record<string, Entry>

const safe = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || '_'
const turnDir = (root: string, conv: string, key: string): string => path.join(root, safe(conv), safe(key))
const hash = (s: string): string => crypto.createHash('sha1').update(s).digest('hex')

function readIndex(dir: string): Index {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) as Index } catch { return {} }
}

/** Save the pre-edit state of `file` once per turn. Never throws: a failed checkpoint must not block an edit. */
export function recordPreImage(root: string, conv: string, key: string, file: string): void {
  try {
    const dir = turnDir(root, conv, key)
    const idx = readIndex(dir)
    const id = hash(file)
    if (idx[id]) return
    fs.mkdirSync(dir, { recursive: true })
    let entry: Entry
    let st: fs.Stats | null = null
    try { st = fs.statSync(file) } catch { st = null }
    if (!st) entry = { path: file, existed: false }
    else if (!st.isFile()) return
    else if (st.size > MAX_FILE_BYTES) entry = { path: file, existed: true, skipped: 'too large (' + st.size + ' bytes)' }
    else { fs.copyFileSync(file, path.join(dir, id + '.blob')); entry = { path: file, existed: true, blob: id + '.blob' } }
    idx[id] = entry
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(idx))
  } catch { /* best effort */ }
}

/** Earliest saved pre-image per file across the given turns, which must be in chronological order. */
function plan(root: string, conv: string, keys: string[]): Array<Entry & { dir: string }> {
  const seen = new Map<string, Entry & { dir: string }>()
  for (const k of keys) {
    const dir = turnDir(root, conv, k)
    for (const e of Object.values(readIndex(dir))) if (!seen.has(e.path)) seen.set(e.path, { ...e, dir })
  }
  return Array.from(seen.values())
}

/** Files that rewinding to the first of `keys` would change (compares against current disk state). */
export function pendingRestores(root: string, conv: string, keys: string[]): string[] {
  return plan(root, conv, keys).filter((e) => {
    if (e.skipped) return false
    let cur: Buffer | null = null
    try { cur = fs.readFileSync(e.path) } catch { cur = null }
    if (!e.existed) return cur !== null
    if (cur === null) return true
    try { return !cur.equals(fs.readFileSync(path.join(e.dir, e.blob!))) } catch { return false }
  }).map((e) => e.path)
}

export interface RestoreResult { restored: string[]; deleted: string[]; skipped: string[]; failed: string[] }

/** Restore files to their state before the first of `keys`, then drop the saved turns. */
export function restoreFiles(root: string, conv: string, keys: string[]): RestoreResult {
  const out: RestoreResult = { restored: [], deleted: [], skipped: [], failed: [] }
  for (const e of plan(root, conv, keys)) {
    try {
      if (e.skipped) { out.skipped.push(e.path); continue }
      if (!e.existed) {
        if (fs.existsSync(e.path)) { fs.rmSync(e.path, { force: true }); out.deleted.push(e.path) }
      } else {
        fs.mkdirSync(path.dirname(e.path), { recursive: true })
        fs.copyFileSync(path.join(e.dir, e.blob!), e.path)
        out.restored.push(e.path)
      }
    } catch { out.failed.push(e.path) }
  }
  for (const k of keys) { try { fs.rmSync(turnDir(root, conv, k), { recursive: true, force: true }) } catch { /* ignore */ } }
  return out
}

/** Remove everything saved for a conversation (call when the session is deleted). */
export function dropConversation(root: string, conv: string): void {
  try { fs.rmSync(path.join(root, safe(conv)), { recursive: true, force: true }) } catch { /* ignore */ }
}

/**
 * Delete checkpoint folders whose conversation no longer exists and that have not been touched for `maxAgeMs`.
 * The age guard keeps checkpoints for a just-deleted session that the user may still undo. A conversation list
 * that came back empty is treated as a load failure and prunes nothing. Returns the folders removed.
 */
export function pruneOrphans(root: string, liveConversationIds: string[], maxAgeMs: number, now = Date.now()): string[] {
  if (!liveConversationIds.length) return []
  const live = new Set(liveConversationIds.map(safe))
  const removed: string[] = []
  let names: string[] = []
  try { names = fs.readdirSync(root) } catch { return [] }
  for (const n of names) {
    if (live.has(n)) continue
    const dir = path.join(root, n)
    try {
      if (now - fs.statSync(dir).mtimeMs < maxAgeMs) continue
      fs.rmSync(dir, { recursive: true, force: true })
      removed.push(n)
    } catch { /* ignore */ }
  }
  return removed
}
