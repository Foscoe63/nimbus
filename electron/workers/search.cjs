'use strict'
// Search / FTS worker: file content search + chat full-text index (node:sqlite, graceful fallback).
// Self-contained CJS so worker_threads can run it directly from electron/workers or resources/workers.
const { parentPort } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')

function loadSqlite() {
  try {
    if (typeof process.getBuiltinModule === 'function') {
      const m = process.getBuiltinModule('node:sqlite')
      if (m && m.DatabaseSync) return m
    }
  } catch { /* ignore */ }
  try {
    const m = require('node:sqlite')
    if (m && m.DatabaseSync) return m
  } catch { /* ignore */ }
  return null
}

const dbCache = new Map() // dbPath -> { db, fts } | null

function open(dbPath) {
  if (!dbPath) return null
  if (dbCache.has(dbPath)) return dbCache.get(dbPath)
  let entry = null
  try {
    const sqlite = loadSqlite()
    if (!sqlite) { dbCache.set(dbPath, null); return null }
    const d = new sqlite.DatabaseSync(dbPath)
    d.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    let fts = false
    try {
      d.exec("CREATE VIRTUAL TABLE IF NOT EXISTS chats_fts USING fts5(id UNINDEXED, title, body, tokenize='unicode61')")
      fts = true
    } catch {
      d.exec('CREATE TABLE IF NOT EXISTS chats_fts (id TEXT PRIMARY KEY, title TEXT, body TEXT)')
      fts = false
    }
    entry = { db: d, fts }
  } catch { entry = null }
  dbCache.set(dbPath, entry)
  return entry
}

function indexConversation(p) {
  if (!p || p.ephemeral) return
  const entry = open(p.dbPath)
  if (!entry) return
  try {
    const d = entry.db
    d.prepare('DELETE FROM chats_fts WHERE id = ?').run(p.id)
    d.prepare('INSERT INTO chats_fts (id, title, body) VALUES (?, ?, ?)').run(p.id, p.title || '', p.body || '')
  } catch { /* index best effort */ }
}

function removeConversation(p) {
  const entry = open(p.dbPath)
  if (!entry) return
  try { entry.db.prepare('DELETE FROM chats_fts WHERE id = ?').run(p.id) } catch { /* ignore */ }
}

function rebuildIndex(p) {
  const entry = open(p.dbPath)
  if (!entry) return
  const items = Array.isArray(p.items) ? p.items : []
  try {
    const d = entry.db
    d.exec('BEGIN')
    d.prepare('DELETE FROM chats_fts').run()
    const stmt = d.prepare('INSERT INTO chats_fts (id, title, body) VALUES (?, ?, ?)')
    for (const c of items) if (c && !c.ephemeral) stmt.run(c.id, c.title || '', c.body || '')
    d.exec('COMMIT')
  } catch {
    try { open(p.dbPath)?.db.exec('ROLLBACK') } catch { /* ignore */ }
  }
}

function searchConversationsFts(p) {
  const q = String((p && p.query) || '').trim()
  if (!q) return []
  const limit = Number(p.limit) || 20
  const entry = open(p.dbPath)
  if (!entry) return []
  try {
    const d = entry.db
    if (entry.fts) {
      const safe = q.replace(/["*^():]/g, ' ').trim().split(/\s+/).filter(Boolean).map((w) => '"' + w + '"').join(' AND ')
      if (!safe) return []
      const rows = d.prepare("SELECT id, title, snippet(chats_fts, 2, '…', '…', '…', 16) AS snip FROM chats_fts WHERE chats_fts MATCH ? ORDER BY rank LIMIT ?").all(safe, limit)
      return rows.map((r) => ({ id: String(r.id), title: String(r.title || ''), snippet: String(r.snip || '').replace(/\s+/g, ' ').trim() }))
    }
    const rows = d.prepare('SELECT id, title, body FROM chats_fts WHERE title LIKE ? OR body LIKE ? LIMIT ?').all('%' + q + '%', '%' + q + '%', limit)
    return rows.map((r) => {
      const i = String(r.body || '').toLowerCase().indexOf(q.toLowerCase())
      return { id: String(r.id), title: String(r.title || ''), snippet: i >= 0 ? String(r.body).slice(Math.max(0, i - 40), i + 100).replace(/\s+/g, ' ').trim() : '' }
    })
  } catch { return [] }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next', 'target', '.venv', '__pycache__'])
const TEXT_EXT = /\.(ts|tsx|js|jsx|json|md|txt|css|html|py|go|rs|java|c|cpp|h|swift|yml|yaml|toml|sh)$/i

function searchFileContents(p) {
  const root = String((p && p.root) || '')
  const q = String((p && p.query) || '').trim().toLowerCase()
  const limit = Number(p && p.limit) || 50
  if (!q || !root || !fs.existsSync(root)) return []
  const out = []
  const walk = (dir, depth) => {
    if (depth > 7 || out.length >= limit) return
    let es = []
    try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (out.length >= limit || SKIP_DIRS.has(e.name)) continue
      const fp = path.join(dir, e.name)
      if (e.isDirectory()) { walk(fp, depth + 1); continue }
      let st
      try { st = fs.statSync(fp) } catch { continue }
      if (st.size > 1024 * 1024) continue
      if (!TEXT_EXT.test(e.name)) continue
      let text = ''
      try { text = fs.readFileSync(fp, 'utf8') } catch { continue }
      if (text.includes('\u0000')) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) {
          out.push({ path: path.relative(root, fp), line: i + 1, text: lines[i].trim().slice(0, 240) })
          if (out.length >= limit) return
        }
      }
    }
  }
  walk(root, 0)
  return out
}

const handlers = {
  searchFileContents,
  indexConversation,
  removeConversation,
  rebuildIndex,
  searchConversationsFts
}

parentPort.on('message', async (msg) => {
  const { id, type, payload } = msg || {}
  const fn = handlers[type]
  if (!fn) {
    parentPort.postMessage({ id, ok: false, error: { message: 'Unknown search worker task: ' + String(type), handlerError: true } })
    return
  }
  try {
    const result = await fn(payload || {})
    parentPort.postMessage({ id, ok: true, result })
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: { message: e && e.message ? String(e.message) : String(e), stack: e && e.stack ? String(e.stack) : undefined, handlerError: true } })
  }
})
