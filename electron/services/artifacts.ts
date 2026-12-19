// Artifacts service: CRUD over <userData>/artifacts using the pure helpers in agent/artifacts.ts.
import { app, BrowserWindow, dialog } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { ArtifactInfo, ArtifactKind } from '../../shared/types'
import {
  ARTIFACT_CAPABILITY_LABELS, ARTIFACT_CAPABILITIES, ASSET_ID_RE, ASSET_MAX_COUNT, ASSET_MAX_TOTAL_BYTES, DB_BATCH_MAX, DB_MAX_COLLECTIONS,
  DB_MAX_RECORDS, applyPatch, applySet, assetIdFromRef, canonicalCapability, diffCollections, isArtifactCapability, normalizeQuerySpec,
  resolveStoredValue, runQuery, snapshotCollectionsAt, validateAsset, type CollectionsLike, type HistoryLikeEntry, type QuerySpec
} from '../../shared/artifactQuery'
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
interface DbHistoryEntry { id: string; collection: string; recordId: string; previous: unknown; hadPrevious: boolean; at: number; action: 'put' | 'set' | 'update' | 'delete' | 'restore' }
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
function newRecordId(): string {
  return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}
function recordCount(state: DbState): number {
  let n = 0
  for (const c of Object.values(state.collections)) n += Object.keys(c || {}).length
  return n
}
function dbPutIn(state: DbState, collection: string, recordId: string, value: unknown, action: DbHistoryEntry['action'] = 'put', quota?: { count: number }): DbRecord {
  const existingCol = state.collections[collection]
  if (!existingCol && Object.keys(state.collections).length >= DB_MAX_COLLECTIONS) throw new Error('Artifact database exceeds the ' + DB_MAX_COLLECTIONS + ' collection limit.')
  const col = existingCol || (state.collections[collection] = {})
  const prev = col[recordId]
  if (!prev) {
    const count = quota ? quota.count : recordCount(state)
    if (count >= DB_MAX_RECORDS) throw new Error('Artifact database exceeds the ' + DB_MAX_RECORDS.toLocaleString('en-US') + ' record limit.')
    if (quota) quota.count++
  }
  const clean = cloneJsonValue(resolveStoredValue(value))
  const rec: DbRecord = { value: clean, updatedAt: Date.now() }
  col[recordId] = rec
  pushHistory(state, collection, recordId, prev, action)
  return rec
}
function dbDeleteIn(state: DbState, collection: string, recordId: string, quota?: { count: number }): boolean {
  const ok = dbDeleteInRaw(state, collection, recordId)
  if (ok && quota && quota.count > 0) quota.count--
  return ok
}
function dbDeleteInRaw(state: DbState, collection: string, recordId: string): boolean {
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
  return artifactDbPut(id, c, newRecordId(), value)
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
export interface DbTxOp { op: string; collection: string; id?: string; value?: unknown; merge?: boolean; opts?: { merge?: boolean } }
export interface DbTxResult { ok: true; op: string; collection: string; id?: string; updatedAt?: number; deleted?: boolean; cleared?: number }

/** Atomic transaction/batch: up to 500 operations, applied in memory and saved once; returns per-op results. */
export function artifactDbTransaction(id: string, ops: DbTxOp[]): { applied: number; results: DbTxResult[] } {
  if (!Array.isArray(ops)) throw new Error('Transaction expects an array of operations.')
  if (ops.length > DB_BATCH_MAX) throw new Error('Batch supports at most ' + DB_BATCH_MAX + ' operations (got ' + ops.length + ').')
  const { file } = dbFile(id)
  const state = loadDb(file)
  const quota = { count: recordCount(state) }
  const results: DbTxResult[] = []
  for (const raw of ops) {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid batch operation.')
    const op = String(raw.op || '')
    const c = assertCollection(raw.collection)
    if (op === 'put') {
      const r = raw.id !== undefined && raw.id !== null && String(raw.id) !== '' ? assertRecordId(String(raw.id)) : newRecordId()
      const rec = dbPutIn(state, c, r, raw.value, 'put', quota)
      results.push({ ok: true, op, collection: c, id: r, updatedAt: rec.updatedAt })
    } else if (op === 'set') {
      const r = raw.id !== undefined && raw.id !== null && String(raw.id) !== '' ? assertRecordId(String(raw.id)) : newRecordId()
      const merge = Boolean(raw.merge || (raw.opts && raw.opts.merge))
      const existing = state.collections[c]?.[r]?.value
      const value = merge ? applySet(existing, raw.value, true) : raw.value
      const rec = dbPutIn(state, c, r, value, 'set', quota)
      results.push({ ok: true, op, collection: c, id: r, updatedAt: rec.updatedAt })
    } else if (op === 'update') {
      const r = assertRecordId(String(raw.id || ''))
      const cur = state.collections[c]?.[r]
      if (!cur) throw new Error('Document not found for update: ' + c + '/' + r)
      const value = applyPatch(cur.value, raw.value)
      const rec = dbPutIn(state, c, r, value, 'update', quota)
      results.push({ ok: true, op, collection: c, id: r, updatedAt: rec.updatedAt })
    } else if (op === 'add') {
      const r = newRecordId()
      const rec = dbPutIn(state, c, r, raw.value, 'put', quota)
      results.push({ ok: true, op, collection: c, id: r, updatedAt: rec.updatedAt })
    } else if (op === 'delete') {
      const r = assertRecordId(String(raw.id || ''))
      const deleted = dbDeleteIn(state, c, r, quota)
      results.push({ ok: true, op, collection: c, id: r, deleted })
    } else if (op === 'clear') {
      const col = state.collections[c] || {}
      const keys = Object.keys(col)
      for (const k of keys) dbDeleteIn(state, c, k, quota)
      results.push({ ok: true, op, collection: c, cleared: keys.length })
    } else throw new Error('Unknown batch op: ' + String(op))
  }
  if (ops.length) saveDb(file, state)
  return { applied: results.length, results }
}
export function artifactDbBatch(id: string, ops: DbTxOp[]): { applied: number; results: DbTxResult[] } {
  return artifactDbTransaction(id, ops)
}
export function artifactDbUpdate(id: string, collection: string, recordId: string, patch: unknown, opts?: { upsert?: boolean }): { id: string; value: unknown; updatedAt: number } {
  const c = assertCollection(collection); const r = assertRecordId(recordId)
  const { file } = dbFile(id)
  const state = loadDb(file)
  const cur = state.collections[c]?.[r]
  if (!cur && !opts?.upsert) throw new Error('Document not found: ' + c + '/' + r)
  const next = applyPatch(cur ? cur.value : {}, patch)
  const rec = dbPutIn(state, c, r, next, 'update')
  saveDb(file, state)
  return { id: r, value: rec.value, updatedAt: rec.updatedAt }
}
export function artifactDbSet(id: string, collection: string, recordId: string, value: unknown, opts?: { merge?: boolean }): { id: string; value?: unknown; updatedAt: number } {
  if (opts?.merge) return artifactDbUpdate(id, collection, recordId, value, { upsert: true })
  return artifactDbPut(id, collection, recordId, value)
}
export function artifactDbQuery(id: string, spec: QuerySpec): { collection: string; rows: Array<{ id: string; value: unknown; updatedAt: number }>; total: number; truncated: boolean } {
  const c = assertCollection(String(spec?.collection || ''))
  const normalized = normalizeQuerySpec(spec || {})
  const { file } = dbFile(id)
  const state = loadDb(file)
  const col = state.collections[c] || {}
  const records = Object.entries(col).map(([rid, rec]) => ({ id: rid, value: rec.value, updatedAt: rec.updatedAt }))
  const res = runQuery(records, normalized)
  const rows = res.rows.map((r) => ({ id: r.id, value: r.value, updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0 }))
  return { collection: c, rows, total: res.total, truncated: res.truncated }
}
export function artifactDbDiff(id: string, opts?: { from?: string; to?: string; collection?: string }): { from: string; to: string; changes: ReturnType<typeof diffCollections> } {
  const { file } = dbFile(id)
  const state = loadDb(file)
  const hist = state.history as HistoryLikeEntry[]
  const cols = state.collections as CollectionsLike
  const fromPoint = opts?.from !== undefined && opts.from !== '' ? opts.from : (hist.length ? hist[0].id : 'current')
  const toPoint = opts?.to !== undefined && opts.to !== '' ? opts.to : 'current'
  const before = snapshotCollectionsAt(cols, hist, fromPoint)
  const after = snapshotCollectionsAt(cols, hist, toPoint)
  const only = opts?.collection ? assertCollection(opts.collection) : undefined
  const changes = diffCollections(before, after, only)
  return { from: String(fromPoint), to: String(toPoint), changes }
}
export function artifactDbRestoreCheckpoint(id: string, opts: { historyId?: string; at?: number; collection?: string }): { restored: boolean; point: string | number; changed: number; changes: ReturnType<typeof diffCollections> } {
  if (!opts || (opts.historyId === undefined && opts.at === undefined)) throw new Error('restoreCheckpoint needs a historyId or timestamp (at).')
  const point = opts.historyId !== undefined && String(opts.historyId) !== '' ? String(opts.historyId) : Number(opts.at)
  const { file } = dbFile(id)
  const state = loadDb(file)
  const hist = state.history as HistoryLikeEntry[]
  const cols = state.collections as CollectionsLike
  const only = opts.collection ? assertCollection(opts.collection) : undefined
  const target = snapshotCollectionsAt(cols, hist, point)
  const before = only ? { [only]: state.collections[only] || {} } : state.collections
  const after = only ? { [only]: target[only] || {} } : target
  const changes = diffCollections(before as CollectionsLike, after as CollectionsLike, only)
  for (const ch of changes) {
    if (ch.change === 'removed') dbDeleteIn(state, ch.collection, ch.recordId)
    else dbPutIn(state, ch.collection, ch.recordId, ch.after, 'restore')
  }
  if (changes.length) saveDb(file, state)
  return { restored: true, point, changed: changes.length, changes }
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

// --- blob assets: <artifact>/assets/assets.json manifest + assets/<id> blobs ---
const ASSETS_DIR = 'assets'
interface ArtifactAssetMeta { id: string; name: string; type: string; size: number; createdAt: number }
interface AssetManifest { version: 1; assets: ArtifactAssetMeta[] }

function assetsPaths(id: string): { root: string; dir: string; info: ArtifactInfo; base: string; manifestFile: string } {
  const { root, dir, info } = artifactDirOrThrow(id)
  const base = path.resolve(dir, ASSETS_DIR)
  if (!isInsideDir(base, dir) || !isInsideDir(base, root)) throw new Error('Refusing to access asset storage outside the artifact folder')
  return { root, dir, info, base, manifestFile: path.join(base, 'assets.json') }
}
function loadAssetManifest(file: string): AssetManifest {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AssetManifest>
    if (j && j.version === 1 && Array.isArray(j.assets)) {
      const assets = j.assets.filter((a): a is ArtifactAssetMeta => Boolean(a) && typeof a.id === 'string' && ASSET_ID_RE.test(a.id) && typeof a.name === 'string' && typeof a.type === 'string' && typeof a.size === 'number')
      return { version: 1, assets }
    }
  } catch { /* missing manifest */ }
  return { version: 1, assets: [] }
}
function saveAssetManifest(file: string, manifest: AssetManifest): void {
  atomicWrite(file, JSON.stringify(manifest))
}
function decodeAssetBytes(input: { data?: unknown; base64?: unknown; type?: unknown }): { body: Buffer; mime: string } {
  const raw = input.data !== undefined ? input.data : input.base64
  if (typeof raw === 'string') {
    let s = raw
    let mime = ''
    const m = /^data:([^;,]*)?(;[^,]*)?,([\s\S]*)$/.exec(s)
    if (m) {
      mime = String(m[1] || '').trim()
      if (/;base64/i.test(m[2] || '')) s = m[3]
      else {
        let decoded = ''
        try { decoded = decodeURIComponent(m[3]) } catch { throw new Error('Invalid data URL payload.') }
        s = Buffer.from(decoded, 'utf8').toString('base64')
      }
    }
    s = s.replace(/\s+/g, '')
    if (!s || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error('Asset data must be valid base64.')
    return { body: Buffer.from(s, 'base64'), mime }
  }
  if (Buffer.isBuffer(raw)) return { body: raw, mime: '' }
  if (raw instanceof ArrayBuffer) return { body: Buffer.from(new Uint8Array(raw)), mime: '' }
  if (ArrayBuffer.isView(raw)) return { body: Buffer.from(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)), mime: '' }
  throw new Error('Asset data is required (base64 string, data URL or binary bytes).')
}
function writeBlobAtomic(file: string, body: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 6)
  fs.writeFileSync(tmp, body)
  fs.renameSync(tmp, file)
}

export function artifactAssetUpload(id: string, input: { name?: string; type?: string; data?: unknown; base64?: unknown }): ArtifactAssetMeta {
  const { base, manifestFile } = assetsPaths(id)
  const decoded = decodeAssetBytes(input || {})
  const requestedType = String(input?.type || '') || decoded.mime
  const checked = validateAsset(requestedType, input?.name || 'asset', decoded.body.length)
  const manifest = loadAssetManifest(manifestFile)
  if (manifest.assets.length >= ASSET_MAX_COUNT) throw new Error('Asset limit reached (' + ASSET_MAX_COUNT + ' per artifact). Delete unused assets first.')
  const total = manifest.assets.reduce((n, a) => n + a.size, 0)
  if (total + checked.size > ASSET_MAX_TOTAL_BYTES) throw new Error('Asset storage limit exceeded (128 MB total per artifact).')
  let assetId = ''
  do { assetId = 'a' + crypto.randomBytes(8).toString('hex') } while (manifest.assets.some((a) => a.id === assetId))
  const file = path.join(base, assetId)
  if (!isInsideDir(file, base)) throw new Error('Refusing to write an asset outside the asset folder')
  const meta: ArtifactAssetMeta = { id: assetId, name: checked.name, type: checked.type, size: checked.size, createdAt: Date.now() }
  writeBlobAtomic(file, decoded.body)
  manifest.assets.push(meta)
  try { saveAssetManifest(manifestFile, manifest) } catch (e) { try { fs.rmSync(file, { force: true }) } catch { /* ignore */ } throw e }
  return meta
}
export function artifactAssetList(id: string): ArtifactAssetMeta[] {
  const { manifestFile } = assetsPaths(id)
  return loadAssetManifest(manifestFile).assets.slice().sort((a, b) => b.createdAt - a.createdAt)
}
export function artifactAssetDelete(id: string, assetRef: string): boolean {
  const assetId = assetIdFromRef(assetRef)
  const { base, manifestFile } = assetsPaths(id)
  const manifest = loadAssetManifest(manifestFile)
  const idx = manifest.assets.findIndex((a) => a.id === assetId)
  if (idx < 0) return false
  const file = path.join(base, assetId)
  if (isInsideDir(file, base)) { try { fs.rmSync(file, { force: true }) } catch { /* ignore */ } }
  manifest.assets.splice(idx, 1)
  saveAssetManifest(manifestFile, manifest)
  return true
}
export function artifactAssetRead(id: string, assetId: string): { id: string; name: string; type: string; size: number; body: Buffer; contentType: string } | null {
  const clean = String(assetId || '').toLowerCase()
  if (!ASSET_ID_RE.test(clean)) return null
  const { base, manifestFile } = assetsPaths(id)
  const manifest = loadAssetManifest(manifestFile)
  const meta = manifest.assets.find((a) => a.id === clean)
  if (!meta) return null
  const file = path.join(base, meta.id)
  if (!isInsideDir(file, base)) return null
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return null
    const body = fs.readFileSync(file)
    return { id: meta.id, name: meta.name, type: meta.type, size: body.length, body, contentType: meta.type }
  } catch { return null }
}

// --- project/ folder: optional read-only source files shipped next to an artifact ---
function projectFilePath(id: string, rel: string): { file: string; rel: string } {
  const { root, dir } = artifactDirOrThrow(id)
  let clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!clean.startsWith('project/')) clean = 'project/' + clean
  if (clean.split('/').some((p) => p === '' || p === '..' || p.startsWith('.'))) throw new Error('Only read-only files under project/ are accessible (no hidden or parent paths).')
  const base = path.resolve(dir, 'project')
  const file = path.resolve(dir, clean)
  if (!isInsideDir(file, base) || !isInsideDir(file, dir) || !isInsideDir(file, root)) throw new Error('File path escapes the artifact project folder.')
  return { file, rel: clean }
}
export function artifactProjectFileList(id: string): string[] {
  const { dir } = artifactDirOrThrow(id)
  const base = path.join(dir, 'project')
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
export function artifactProjectFileRead(id: string, rel: string): string {
  const { file } = projectFilePath(id, rel)
  const st = fs.statSync(file)
  if (!st.isFile()) throw new Error('Not a file: ' + rel)
  if (st.size > FILE_TEXT_MAX) throw new Error('File exceeds the 2 MB text limit.')
  return fs.readFileSync(file, 'utf8')
}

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

// --- permission prompts for artifact capabilities (files, notifications, clipboard, device sensors; cached per artifact + capability for the session) ---
const artifactPermissionCache = new Map<string, boolean>()
const ARTIFACT_CAPS: Record<string, string> = ARTIFACT_CAPABILITY_LABELS
const ARTIFACT_PERMISSION_DETAIL: Record<string, string> = {
  camera: 'The page will be able to see you through the camera while it is open.',
  microphone: 'The page will be able to record audio while it is open.',
  geolocation: 'The page will be able to ask your system for your approximate location.',
  midi: 'The page will be able to talk to connected MIDI devices.',
  speech: 'The page will be able to use speech recognition.',
  screenshare: 'The page will be able to capture a screen or window you choose.',
  motion: 'The page will be able to read the device motion/orientation sensors.',
  notifications: 'The page will be able to show system notifications.',
  notify: 'The page will be able to show system notifications.'
}
function permissionKey(id: string, capability: string): { key: string; cap: string; label: string; info: ArtifactInfo } {
  const raw = String(capability || '').trim()
  if (!isArtifactCapability(raw)) throw new Error('Unknown artifact capability: ' + raw)
  const cap = canonicalCapability(raw)
  const label = ARTIFACT_CAPS[raw] || ARTIFACT_CAPS[cap]
  const { info } = artifactDirOrThrow(id)
  return { key: info.id + ':' + cap, cap, label, info }
}
export function artifactPermissionState(id: string, capability: string): 'granted' | 'denied' | 'prompt' {
  const { key } = permissionKey(id, capability)
  if (!artifactPermissionCache.has(key)) return 'prompt'
  return artifactPermissionCache.get(key) ? 'granted' : 'denied'
}
export function artifactPermissionList(id: string): Array<{ capability: string; state: 'granted' | 'denied' | 'prompt'; label: string }> {
  const { info } = artifactDirOrThrow(id)
  void info
  return ARTIFACT_CAPABILITIES.map((cap) => {
    const c = canonicalCapability(cap)
    const key = info.id + ':' + c
    const state: 'granted' | 'denied' | 'prompt' = !artifactPermissionCache.has(key) ? 'prompt' : artifactPermissionCache.get(key) ? 'granted' : 'denied'
    return { capability: cap, state, label: ARTIFACT_CAPS[cap] }
  })
}
/** True only when the user already granted this capability to the artifact in this session (no prompt). */
export function hasArtifactCapabilityGrant(id: string, capability: string): boolean {
  const raw = String(capability || '')
  if (!isArtifactCapability(raw)) return false
  const cap = canonicalCapability(raw)
  try {
    const { info } = artifactDirOrThrow(id)
    return artifactPermissionCache.get(info.id + ':' + cap) === true
  } catch { return false }
}
export function artifactPermissionReset(id?: string): void {
  if (!id) { artifactPermissionCache.clear(); return }
  const prefix = String(id) + ':'
  for (const key of Array.from(artifactPermissionCache.keys())) if (key.startsWith(prefix)) artifactPermissionCache.delete(key)
}
export async function artifactPermission(id: string, capability: string): Promise<boolean> {
  const { key, cap, label, info } = permissionKey(id, capability)
  if (artifactPermissionCache.has(key)) return artifactPermissionCache.get(key) as boolean
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['Allow', 'Deny'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Allow artifact access?',
    message: 'Allow “' + info.title + '” to ' + label + '?',
    detail: (ARTIFACT_PERMISSION_DETAIL[cap] ? ARTIFACT_PERMISSION_DETAIL[cap] + ' ' : '') + 'The artifact is a local page in Nimbus. You can deny and it will keep working without this capability.'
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
