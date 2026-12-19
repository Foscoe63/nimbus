// SQLite full-text index for chats and project files (node:sqlite when available, graceful fallback).
import { app } from 'electron'
import path from 'path'
import fs from 'fs'
import type { Conversation } from '../../shared/types'
import { WorkerPool } from './workerPool'

interface Db { exec(sql: string): void; prepare(sql: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown }; close(): void }
let db: Db | null = null
let fts = false
let initTried = false

function open(): Db | null {
  if (initTried) return db
  initTried = true
  try {
    const sqlite = (process as any).getBuiltinModule?.('node:sqlite')
    if (!sqlite?.DatabaseSync) return null
    const file = path.join(app.getPath('userData'), 'nimbus-search.sqlite')
    const d = new sqlite.DatabaseSync(file) as Db
    d.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    try {
      d.exec("CREATE VIRTUAL TABLE IF NOT EXISTS chats_fts USING fts5(id UNINDEXED, title, body, tokenize='unicode61')")
      fts = true
    } catch {
      d.exec('CREATE TABLE IF NOT EXISTS chats_fts (id TEXT PRIMARY KEY, title TEXT, body TEXT)')
      fts = false
    }
    db = d
    return db
  } catch { db = null; return null }
}

function bodyOf(c: Conversation): string {
  // Same content as map/filter/join('\n').slice(0, 60000), but stops accumulating once the cap is reached.
  const MAX = 60000
  let out = ''
  for (const m of c.messages || []) {
    if (m.role !== 'user' && m.role !== 'assistant') continue
    const content = m.content || ''
    if (!content) continue
    if (out.length >= MAX) break
    if (out.length) out += '\n'
    out += content.slice(0, Math.max(0, MAX - out.length))
  }
  return out.slice(0, MAX)
}

export function indexConversation(c: Conversation): void {
  if (c.ephemeral) return
  const d = open()
  if (!d) return
  try {
    d.prepare('DELETE FROM chats_fts WHERE id = ?').run(c.id)
    d.prepare('INSERT INTO chats_fts (id, title, body) VALUES (?, ?, ?)').run(c.id, c.title || '', bodyOf(c))
  } catch { /* index best effort */ }
}

export function removeConversationFromIndex(id: string): void {
  const d = open(); if (!d) return
  try { d.prepare('DELETE FROM chats_fts WHERE id = ?').run(id) } catch { /* ignore */ }
}

export function rebuildConversationIndex(list: Conversation[]): void {
  const d = open(); if (!d) return
  try {
    d.exec('BEGIN')
    d.prepare('DELETE FROM chats_fts').run()
    const stmt = d.prepare('INSERT INTO chats_fts (id, title, body) VALUES (?, ?, ?)')
    for (const c of list) if (!c.ephemeral) stmt.run(c.id, c.title || '', bodyOf(c))
    d.exec('COMMIT')
  } catch { try { (open() as Db | null)?.exec('ROLLBACK') } catch { /* ignore */ } }
}

export function searchConversationsFts(query: string, limit = 20): Array<{ id: string; title: string; snippet: string }> {
  const q = String(query || '').trim()
  if (!q) return []
  const d = open(); if (!d) return []
  try {
    if (fts) {
      const safe = q.replace(/["*^():]/g, ' ').trim().split(/\s+/).filter(Boolean).map((w) => '"' + w + '"').join(' AND ')
      if (!safe) return []
      const rows = d.prepare('SELECT id, title, snippet(chats_fts, 2, \'…\', \'…\', \'…\', 16) AS snip FROM chats_fts WHERE chats_fts MATCH ? ORDER BY rank LIMIT ?').all(safe, limit) as Array<{ id: string; title: string; snip: string }>
      return rows.map((r) => ({ id: String(r.id), title: String(r.title || ''), snippet: String(r.snip || '').replace(/\s+/g, ' ').trim() }))
    }
    const rows = d.prepare('SELECT id, title, body FROM chats_fts WHERE title LIKE ? OR body LIKE ? LIMIT ?').all('%' + q + '%', '%' + q + '%', limit) as Array<{ id: string; title: string; body: string }>
    return rows.map((r) => { const i = String(r.body || '').toLowerCase().indexOf(q.toLowerCase()); return { id: String(r.id), title: String(r.title || ''), snippet: i >= 0 ? String(r.body).slice(Math.max(0, i - 40), i + 100).replace(/\s+/g, ' ').trim() : '' } })
  } catch { return [] }
}

// ---------------------------------------------------------------- worker-backed async API (main-thread offload)
const searchPool = new WorkerPool('search.cjs', { size: 1, timeoutMs: 60000 })
let searchWorkerUnavailable = false

function searchDbPath(): string {
  return path.join(app.getPath('userData'), 'nimbus-search.sqlite')
}

async function viaSearchWorker<T>(type: string, payload: Record<string, unknown>, fallback: () => T): Promise<T> {
  if (searchWorkerUnavailable) return fallback()
  try {
    return await searchPool.request<T>(type, { ...payload, dbPath: searchDbPath() })
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'WORKER_NOT_FOUND') { searchWorkerUnavailable = true; return fallback() }
    if (code === 'WORKER_HANDLER_ERROR') throw e
    // crash/timeout: worker restarts on the next request; serve this call from the direct path
    return fallback()
  }
}

export async function indexConversationAsync(c: Conversation): Promise<void> {
  if (c.ephemeral) return
  await viaSearchWorker('indexConversation', { id: c.id, title: c.title || '', body: bodyOf(c), ephemeral: false }, () => { indexConversation(c) })
}

export async function removeConversationFromIndexAsync(id: string): Promise<void> {
  await viaSearchWorker('removeConversation', { id }, () => { removeConversationFromIndex(id) })
}

export async function rebuildConversationIndexAsync(list: Conversation[]): Promise<void> {
  const items = list.filter((c) => c && !c.ephemeral).map((c) => ({ id: c.id, title: c.title || '', body: bodyOf(c) }))
  await viaSearchWorker('rebuildIndex', { items }, () => { rebuildConversationIndex(list) })
}

export async function searchConversationsFtsAsync(query: string, limit = 20): Promise<Array<{ id: string; title: string; snippet: string }>> {
  return viaSearchWorker('searchConversationsFts', { query, limit }, () => searchConversationsFts(query, limit))
}

export async function searchFileContentsAsync(root: string, query: string, limit = 50): Promise<Array<{ path: string; line: number; text: string }>> {
  return viaSearchWorker('searchFileContents', { root, query, limit }, () => searchFileContents(root, query, limit))
}

// ---------------------------------------------------------------- direct/sync implementations (fallback + tests)

export function searchFileContents(root: string, query: string, limit = 50): Array<{ path: string; line: number; text: string }> {
  const q = String(query || '').trim().toLowerCase()
  if (!q || !root || !fs.existsSync(root)) return []
  const out: Array<{ path: string; line: number; text: string }> = []
  const skip = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next', 'target', '.venv', '__pycache__'])
  const walk = (dir: string, depth: number): void => {
    if (depth > 7 || out.length >= limit) return
    let es: fs.Dirent[] = []
    try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (out.length >= limit || skip.has(e.name)) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p, depth + 1); continue }
      let st: fs.Stats; try { st = fs.statSync(p) } catch { continue }
      if (st.size > 1024 * 1024) continue
      if (!/\.(ts|tsx|js|jsx|json|md|txt|css|html|py|go|rs|java|c|cpp|h|swift|yml|yaml|toml|sh)$/i.test(e.name)) continue
      let text = ''; try { text = fs.readFileSync(p, 'utf8') } catch { continue }
      if (text.includes('\u0000')) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) {
          out.push({ path: path.relative(root, p), line: i + 1, text: lines[i].trim().slice(0, 240) })
          if (out.length >= limit) return
        }
      }
    }
  }
  walk(root, 0)
  return out
}
