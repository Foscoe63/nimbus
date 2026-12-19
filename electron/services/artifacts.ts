// Artifacts service: CRUD over <userData>/artifacts using the pure helpers in agent/artifacts.ts.
import { app, BrowserWindow, dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import type { ArtifactInfo, ArtifactKind } from '../../shared/types'
import { createArtifact, deleteArtifact, isInsideDir, kvDelete, kvGet, kvKeys, kvSet, listArtifacts, listTemplates, readArtifact, readTemplateHtml, templateCreateFromArtifact as createTemplateFromArtifact, templateDelete as deleteTemplate, updateArtifactMeta, writeMeta } from '../agent/artifacts'
import { getConfigSync } from '../store'
import { standaloneArtifactHtml } from './artifactLibs'

export function artifactsDir(): string {
  const folder = getConfigSync().artifacts?.folder
  return folder ? path.resolve(folder) : app.getPath('userData') + '/artifacts'
}

function copyMerge(src: string, dest: string): number {
  let copied = 0
  if (!fs.existsSync(src)) return 0
  const walk = (rel: string): void => {
    const from = path.join(src, rel)
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const r = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) walk(r)
      else if (e.isFile() && !fs.existsSync(path.join(dest, r))) {
        fs.mkdirSync(path.dirname(path.join(dest, r)), { recursive: true })
        fs.copyFileSync(path.join(src, r), path.join(dest, r))
        copied++
      }
    }
  }
  fs.mkdirSync(dest, { recursive: true })
  walk('')
  return copied
}

/** Move the artifacts root ('' = default). Existing artifacts are copied over (merge, never overwrite), then config is saved. */
export async function setArtifactsFolder(folder: string): Promise<ArtifactInfo[]> {
  const { setConfig } = await import('./appConfig')
  const oldRoot = artifactsDir()
  const target = folder?.trim() ? path.resolve(folder) : app.getPath('userData') + '/artifacts'
  let copied = 0
  if (path.resolve(oldRoot) !== path.resolve(target)) copied = copyMerge(oldRoot, target)
  const cfg = getConfigSync()
  await setConfig({ ...cfg, artifacts: { folder: folder?.trim() ? target : '' } })
  void copied
  return artifactsList()
}

function isDark(): boolean {
  const theme = getConfigSync().theme
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return true // system: seed dark to match the sampled reference look; templates are theme-aware by design tokens
}

export function artifactsList(): ArtifactInfo[] {
  return listArtifacts(artifactsDir())
}

export function artifactCreate(kind: ArtifactKind, title?: string, templateId?: string): ArtifactInfo {
  const templateHtml = templateId ? (readTemplateHtml(app.getPath('userData'), templateId) || undefined) : undefined
  return createArtifact(artifactsDir(), kind, { title, dark: isDark(), templateHtml })
}

export function artifactKvGet(id: string, key: string): unknown { return kvGet(artifactsDir(), String(id), String(key)) }
export function artifactKvSet(id: string, key: string, value: unknown): boolean { kvSet(artifactsDir(), String(id), String(key), value); return true }
export function artifactKvDelete(id: string, key: string): boolean { return kvDelete(artifactsDir(), String(id), String(key)) }
export function artifactKvKeys(id: string): string[] { return kvKeys(artifactsDir(), String(id)) }

export function templatesList() {
  return listTemplates(app.getPath('userData'))
}

export function templateCreateFromArtifact(artifactId: string, name: string) {
  return createTemplateFromArtifact(app.getPath('userData'), artifactId, name)
}

export function templateDelete(id: string) {
  return deleteTemplate(app.getPath('userData'), id)
}

export function artifactRename(id: string, title: string): ArtifactInfo[] {
  if (!String(title || '').trim()) throw new Error('A title is required')
  return updateArtifactMeta(artifactsDir(), id, { title: String(title).trim() })
}

export function artifactDelete(id: string): ArtifactInfo[] {
  return deleteArtifact(artifactsDir(), id)
}

export function artifactSetPinned(id: string, pinned: boolean): ArtifactInfo[] {
  return updateArtifactMeta(artifactsDir(), id, { pinned: Boolean(pinned) })
}

// --- chat artifacts (model <antArtifact> blocks) ---
// Persisted as a real folder like every other artifact: artifact.json meta, the
// raw source file, and an index.html preview shim (the Design page previews entry).

export interface ChatArtifactSave { identifier: string; title: string; type: string; language?: string; content: string }

function chatKind(type: string): ArtifactKind {
  switch (type) {
    case 'text/html': return 'website'
    case 'text/markdown':
    case 'application/vnd.ant.recipe':
    case 'text/plain': return 'doc'
    case 'image/svg+xml': return 'design'
    case 'application/vnd.ant.mermaid': return 'data'
    case 'application/vnd.ant.react':
    case 'application/vnd.ant.code': return 'tool'
    default: return 'doc'
  }
}

const CHAT_EXT: Record<string, string> = { typescript: 'ts', tsx: 'tsx', javascript: 'js', jsx: 'jsx', python: 'py', json: 'json', css: 'css', xml: 'xml', bash: 'sh', shell: 'sh', rust: 'rs', go: 'go', sql: 'sql', yaml: 'yml', swift: 'swift' }

function chatExt(type: string, language?: string): string {
  switch (type) {
    case 'text/html': return 'html'
    case 'text/markdown':
    case 'application/vnd.ant.recipe': return 'md'
    case 'image/svg+xml': return 'svg'
    case 'application/vnd.ant.mermaid': return 'mmd'
    case 'application/vnd.ant.react': return 'tsx'
    default: return CHAT_EXT[(language || '').toLowerCase()] || 'txt'
  }
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function previewShim(type: string, content: string): string {
  if (type === 'text/html') return content
  if (type === 'image/svg+xml') {
    return '<!doctype html><meta charset="utf-8"><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fff">' + content + '</body>'
  }
  const dark = isDark()
  const bg = dark ? '#1a1714' : '#f7f5f0'
  const fg = dark ? '#ece7dd' : '#201a15'
  return '<!doctype html><meta charset="utf-8"><title>Artifact</title><body style="margin:0;padding:24px;background:' + bg + ';color:' + fg + ';font-family:-apple-system,BlinkMacSystemFont,sans-serif"><pre style="white-space:pre-wrap;margin:0">' + escHtml(content) + '</pre></body>'
}

export function saveChatArtifact(input: ChatArtifactSave): ArtifactInfo {
  const content = String(input?.content ?? '')
  if (!content.trim()) throw new Error('Artifact content is empty')
  const type = String(input.type || 'text/plain')
  const title = String(input.title || '').trim() || 'Untitled artifact'
  const slug = String(input.identifier || '').replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact'
  const id = 'chat-' + slug
  const root = artifactsDir()
  const dir = path.join(root, id)
  fs.mkdirSync(dir, { recursive: true })
  const ext = chatExt(type, input.language)
  const fileSlug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || slug
  fs.writeFileSync(path.join(dir, fileSlug + '.' + ext), content, 'utf8')
  fs.writeFileSync(path.join(dir, 'index.html'), previewShim(type, content), 'utf8')
  const existing = readArtifact(root, id)
  const now = Date.now()
  return writeMeta(root, {
    id,
    kind: existing?.kind || chatKind(type),
    title,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    owner: existing?.owner || 'you',
    pinned: existing?.pinned || false
  })
}

// --- Artifact Studio sidecars + comments ---
const EXTRA_FILES = ['slides.json', 'design.json', 'comments.json', 'index.html']

export function artifactGet(id: string): ArtifactInfo | null {
  return readArtifact(artifactsDir(), String(id))
}

function extraPath(id: string, name: string): { root: string; info: ArtifactInfo; file: string } {
  if (!EXTRA_FILES.includes(name)) throw new Error('Unsupported artifact file: ' + name)
  const root = artifactsDir()
  const info = readArtifact(root, String(id))
  if (!info) throw new Error('Artifact not found: ' + id)
  const file = path.join(info.dir, name)
  if (!isInsideDir(file, root) || !isInsideDir(file, info.dir)) throw new Error('Refusing to access a file outside the artifact folder')
  return { root, info, file }
}

export function artifactReadExtra(id: string, name: string): string | null {
  try {
    const { file } = extraPath(id, name)
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  } catch { return null }
}

export function artifactWriteExtra(id: string, name: string, content: string): ArtifactInfo {
  const { root, info, file } = extraPath(id, name)
  fs.writeFileSync(file, String(content ?? ''), 'utf8')
  return writeMeta(root, {
    id: info.id,
    kind: info.kind,
    title: info.title,
    createdAt: info.createdAt,
    updatedAt: Date.now(),
    owner: info.owner,
    pinned: info.pinned,
    schemaVersion: 1
  })
}


// --- Artifact runtime: scoped persistent DB with history, data-folder files, messages, permission prompts ---
const DB_FILE = '.artifact-db.json'
const DB_HISTORY_MAX = 100
const DB_MAX_BYTES = 20 * 1024 * 1024
const MESSAGES_FILE = '.artifact-messages.json'
const FILE_TEXT_MAX = 2 * 1024 * 1024
const FILE_LIST_MAX = 500

interface DbRecord { value: unknown; updatedAt: number }
interface DbHistoryEntry { id: string; collection: string; recordId: string; previous: unknown; hadPrevious: boolean; at: number; action: 'put' | 'delete' | 'restore' }
interface DbState { version: 1; collections: Record<string, Record<string, DbRecord>>; history: DbHistoryEntry[] }
interface ArtifactMessage { id: string; text: string; anchor?: string; createdAt: number; read: boolean; author?: string }

function artifactDirOrThrow(id: string): { root: string; dir: string; info: ArtifactInfo } {
  const root = artifactsDir()
  const info = readArtifact(root, String(id))
  if (!info) throw new Error('Artifact not found: ' + id)
  const dir = path.resolve(info.dir)
  if (!isInsideDir(dir, root)) throw new Error('Refusing to access an artifact outside the artifacts root')
  return { root, dir, info }
}

function assertCollection(collection: string): string {
  const c = String(collection || '')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(c)) throw new Error('Invalid collection name (use 1-64 letters, digits, _ or -).')
  return c
}
function assertRecordId(recordId: string): string {
  const r = String(recordId ?? '')
  if (!r || r.length > 200) throw new Error('Record id must be 1-200 characters.')
  return r
}
function cloneJsonValue(value: unknown): unknown {
  if (value === undefined) return null
  let text: string
  try { text = JSON.stringify(value) } catch { throw new Error('Value is not JSON-serializable.') }
  if (text === undefined) throw new Error('Value is not JSON-serializable.')
  if (text.length > 512 * 1024) throw new Error('Value exceeds the 512 KB per-record limit.')
  return JSON.parse(text)
}
function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}
function dbFile(id: string): { dir: string; file: string; info: ArtifactInfo } {
  const { dir, info } = artifactDirOrThrow(id)
  return { dir, file: path.join(dir, DB_FILE), info }
}
function emptyDb(): DbState { return { version: 1, collections: {}, history: [] } }
function loadDb(file: string): DbState {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DbState>
    if (!raw || raw.version !== 1 || typeof raw.collections !== 'object' || !raw.collections) return emptyDb()
    return {
      version: 1,
      collections: raw.collections as Record<string, Record<string, DbRecord>>,
      history: Array.isArray(raw.history) ? raw.history.slice(-DB_HISTORY_MAX) : []
    }
  } catch { return emptyDb() }
}
function saveDb(file: string, state: DbState): void {
  state.history = state.history.slice(-DB_HISTORY_MAX)
  const text = JSON.stringify(state)
  if (Buffer.byteLength(text) > DB_MAX_BYTES) throw new Error('Artifact database exceeds the 20 MB limit. Delete old records or history first.')
  atomicWrite(file, text)
}
function pushHistory(state: DbState, collection: string, recordId: string, prev: DbRecord | undefined, action: DbHistoryEntry['action']): void {
  state.history.push({
    id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    collection, recordId,
    previous: prev ? prev.value : null,
    hadPrevious: Boolean(prev),
    at: Date.now(),
    action
  })
  if (state.history.length > DB_HISTORY_MAX) state.history.splice(0, state.history.length - DB_HISTORY_MAX)
}
function dbPutIn(state: DbState, collection: string, recordId: string, value: unknown, action: DbHistoryEntry['action'] = 'put'): DbRecord {
  const col = state.collections[collection] || (state.collections[collection] = {})
  const prev = col[recordId]
  const rec: DbRecord = { value: cloneJsonValue(value), updatedAt: Date.now() }
  col[recordId] = rec
  pushHistory(state, collection, recordId, prev, action)
  return rec
}
function dbDeleteIn(state: DbState, collection: string, recordId: string): boolean {
  const col = state.collections[collection]
  if (!col || !(recordId in col)) return false
  const prev = col[recordId]
  delete col[recordId]
  pushHistory(state, collection, recordId, prev, 'delete')
  if (!Object.keys(col).length) delete state.collections[collection]
  return true
}

export function artifactDbList(id: string, collection: string): Array<{ id: string; value: unknown; updatedAt: number }> {
  const c = assertCollection(collection)
  const { file } = dbFile(id)
  const state = loadDb(file)
  const col = state.collections[c] || {}
  return Object.entries(col).map(([rid, rec]) => ({ id: rid, value: rec.value, updatedAt: rec.updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt)
}
export function artifactDbGet(id: string, collection: string, recordId: string): unknown {
  const c = assertCollection(collection); const r = assertRecordId(recordId)
  const state = loadDb(dbFile(id).file)
  const rec = state.collections[c]?.[r]
  return rec ? rec.value : null
}
export function artifactDbPut(id: string, collection: string, recordId: string, value: unknown): { id: string; updatedAt: number } {
  const c = assertCollection(collection); const r = assertRecordId(recordId)
  const { file } = dbFile(id)
  const state = loadDb(file)
  const rec = dbPutIn(state, c, r, value)
  saveDb(file, state)
  return { id: r, updatedAt: rec.updatedAt }
}
export function artifactDbAdd(id: string, collection: string, value: unknown): { id: string; updatedAt: number } {
  const c = assertCollection(collection)
  const recordId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  return artifactDbPut(id, c, recordId, value)
}
export function artifactDbDelete(id: string, collection: string, recordId: string): boolean {
  const c = assertCollection(collection); const r = assertRecordId(recordId)
  const { file } = dbFile(id)
  const state = loadDb(file)
  const ok = dbDeleteIn(state, c, r)
  if (ok) saveDb(file, state)
  return ok
}
export function artifactDbClear(id: string, collection: string): number {
  const c = assertCollection(collection)
  const { file } = dbFile(id)
  const state = loadDb(file)
  const col = state.collections[c] || {}
  const keys = Object.keys(col)
  for (const k of keys) dbDeleteIn(state, c, k)
  if (keys.length) saveDb(file, state)
  return keys.length
}
export function artifactDbBatch(id: string, ops: Array<{ op: string; collection: string; id?: string; value?: unknown }>): { applied: number } {
  if (!Array.isArray(ops) || ops.length > 100) throw new Error('Batch supports 1-100 operations.')
  const { file } = dbFile(id)
  const state = loadDb(file)
  let applied = 0
  for (const op of ops) {
    if (!op || typeof op !== 'object') throw new Error('Invalid batch operation.')
    const c = assertCollection(op.collection)
    if (op.op === 'put') {
      const r = assertRecordId(String(op.id || '') || ('r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)))
      dbPutIn(state, c, r, op.value)
    } else if (op.op === 'delete') {
      dbDeleteIn(state, c, assertRecordId(String(op.id || '')))
    } else if (op.op === 'clear') {
      const col = state.collections[c] || {}
      for (const k of Object.keys(col)) dbDeleteIn(state, c, k)
    } else throw new Error('Unknown batch op: ' + String(op.op))
    applied++
  }
  saveDb(file, state)
  return { applied }
}
export function artifactDbHistory(id: string, collection?: string, recordId?: string): DbHistoryEntry[] {
  const { file } = dbFile(id)
  const state = loadDb(file)
  return state.history
    .filter((h) => (!collection || h.collection === collection) && (!recordId || h.recordId === recordId))
    .slice(-50).reverse()
}
export function artifactDbRestore(id: string, historyId: string): { restored: boolean; collection: string; recordId: string } {
  const { file } = dbFile(id)
  const state = loadDb(file)
  const h = state.history.find((x) => x.id === String(historyId || ''))
  if (!h) throw new Error('History entry not found.')
  if (h.hadPrevious) dbPutIn(state, h.collection, h.recordId, h.previous, 'restore')
  else dbDeleteIn(state, h.collection, h.recordId)
  saveDb(file, state)
  return { restored: true, collection: h.collection, recordId: h.recordId }
}

// --- data/ folder files (only under <artifact>/data; never overwrites index.html or metadata) ---
function dataFilePaths(id: string, rel: string): { dir: string; file: string; rel: string; info: ArtifactInfo; root: string } {
  const { root, dir, info } = artifactDirOrThrow(id)
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!clean.startsWith('data/') || clean.split('/').some((p) => p === '..' || p === '' || p.startsWith('.'))) throw new Error('Only files under data/ are accessible (no hidden or parent paths).')
  const file = path.resolve(dir, clean)
  if (!isInsideDir(file, dir) || !isInsideDir(file, root)) throw new Error('File path escapes the artifact folder.')
  return { dir, file, rel: clean, info, root }
}
export function artifactFileList(id: string): string[] {
  const { dir } = artifactDirOrThrow(id)
  const base = path.join(dir, 'data')
  const out: string[] = []
  const walk = (d: string, depth: number): void => {
    if (depth > 8 || out.length >= FILE_LIST_MAX) return
    let es: fs.Dirent[] = []
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue
      const abs = path.join(d, e.name)
      const rel = path.relative(dir, abs).split(path.sep).join('/')
      if (e.isDirectory()) walk(abs, depth + 1)
      else if (e.isFile()) out.push(rel)
    }
  }
  walk(base, 0)
  return out.sort()
}
export function artifactFileRead(id: string, rel: string): string {
  const { file } = dataFilePaths(id, rel)
  const st = fs.statSync(file)
  if (!st.isFile()) throw new Error('Not a file: ' + rel)
  if (st.size > FILE_TEXT_MAX) throw new Error('File exceeds the 2 MB text limit.')
  return fs.readFileSync(file, 'utf8')
}
export function artifactFileWrite(id: string, rel: string, content: string): { path: string; bytes: number } {
  const { file, rel: clean, info, root } = dataFilePaths(id, rel)
  const text = String(content ?? '')
  if (Buffer.byteLength(text, 'utf8') > FILE_TEXT_MAX) throw new Error('File exceeds the 2 MB text limit.')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  writeMeta(root, { id: info.id, kind: info.kind, title: info.title, createdAt: info.createdAt, updatedAt: Date.now(), owner: info.owner, pinned: info.pinned, schemaVersion: 1 })
  return { path: clean, bytes: Buffer.byteLength(text, 'utf8') }
}
export function artifactFileDelete(id: string, rel: string): boolean {
  const { file } = dataFilePaths(id, rel)
  if (!fs.existsSync(file)) return false
  fs.rmSync(file, { force: true })
  return true
}
export function artifactFileDir(id: string): string { return path.join(artifactDirOrThrow(id).dir, 'data') }

// --- artifact -> Claude message channel ---
function messagesFile(id: string): string { return path.join(artifactDirOrThrow(id).dir, MESSAGES_FILE) }
function loadMessages(file: string): ArtifactMessage[] {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(j) ? j as ArtifactMessage[] : [] } catch { return [] }
}
export function artifactMessageAdd(id: string, text: string, anchor?: string): ArtifactMessage {
  const clean = String(text || '').trim()
  if (!clean) throw new Error('Message text is required.')
  if (clean.length > 4000) throw new Error('Message exceeds 4000 characters.')
  const file = messagesFile(id)
  const list = loadMessages(file)
  const msg: ArtifactMessage = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), text: clean, anchor: anchor ? String(anchor).slice(0, 400) : undefined, createdAt: Date.now(), read: false, author: 'artifact' }
  list.push(msg)
  atomicWrite(file, JSON.stringify(list.slice(-200), null, 1))
  return msg
}
export function artifactMessagesList(id: string, unreadOnly = false): ArtifactMessage[] {
  const list = loadMessages(messagesFile(id))
  return unreadOnly ? list.filter((m) => !m.read) : list
}
export function artifactMessagesMarkRead(id: string, ids?: string[]): number {
  const file = messagesFile(id)
  const list = loadMessages(file)
  const set = ids && ids.length ? new Set(ids.map(String)) : null
  let n = 0
  for (const m of list) if (!m.read && (!set || set.has(m.id))) { m.read = true; n++ }
  if (n) atomicWrite(file, JSON.stringify(list, null, 1))
  return n
}

// --- permission prompts for artifact file/notification capabilities (cached per artifact + capability for the session) ---
const artifactPermissionCache = new Map<string, boolean>()
const ARTIFACT_CAPS: Record<string, string> = {
  'files.read': 'read files in its data/ folder',
  'files.write': 'create or change files in its data/ folder',
  'notify': 'send you notifications',
  'clipboard': 'write to your clipboard'
}
export async function artifactPermission(id: string, capability: string): Promise<boolean> {
  const cap = String(capability || '')
  if (!(cap in ARTIFACT_CAPS)) throw new Error('Unknown artifact capability: ' + cap)
  const { info } = artifactDirOrThrow(id)
  const key = info.id + ':' + cap
  if (artifactPermissionCache.has(key)) return artifactPermissionCache.get(key) as boolean
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['Allow', 'Deny'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Allow artifact access?',
    message: 'Allow “' + info.title + '” to ' + ARTIFACT_CAPS[cap] + '?',
    detail: 'The artifact is a local page in Nimbus. You can deny and it will keep working without this capability.'
  }
  const win = BrowserWindow.getFocusedWindow()
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  const allow = r.response === 0
  artifactPermissionCache.set(key, allow)
  return allow
}

// --- standalone export: self-contained HTML with used libraries/fonts inlined ---
export function artifactExportStandalone(id: string): { id: string; title: string; html: string } {
  const info = artifactGet(id)
  if (!info) throw new Error('Artifact not found: ' + id)
  const raw = fs.readFileSync(info.entry, 'utf8')
  return { id: info.id, title: info.title, html: standaloneArtifactHtml(raw) }
}
