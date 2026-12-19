// Pure helpers for the artifact runtime (Phase 2): querying/filtering/sorting,
// doc patches/increments, history snapshots/diffs, sample() validation, blob asset
// allowlists and device capability mappings. No Electron/Node imports so main,
// renderer and tests can share it.

export const DB_MAX_RECORDS = 50_000
export const DB_MAX_COLLECTIONS = 200
export const DB_MAX_DOC_BYTES = 512 * 1024
export const DB_BATCH_MAX = 500
export const DB_SUBSCRIPTION_MAX = 32
export const DB_QUERY_MAX_LIMIT = 10_000
export const DB_FILTER_MAX = 20
export const DB_ORDER_MAX = 5
export const DB_SEARCH_MAX = 500
export const DB_FIELD_MAX = 100

export type QueryOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'not-in' | 'array-contains' | 'array-contains-any'
export const QUERY_OPS: QueryOp[] = ['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains', 'array-contains-any']
export type OrderDir = 'asc' | 'desc'

export interface QueryFilter { field: string; op: QueryOp; value: unknown }
export interface QueryOrder { field: string; dir: OrderDir }
export interface QuerySpec {
  collection?: string
  where?: unknown
  orderBy?: unknown
  limit?: unknown
  limitToLast?: unknown
  offset?: unknown
  search?: unknown
}
export interface NormalizedQuery {
  where: QueryFilter[]
  orderBy: QueryOrder[]
  limit?: number
  limitToLast?: number
  offset: number
  search: string
}
export interface QueryRecord { id: string; value: unknown; updatedAt?: number }
export interface QueryResult { rows: QueryRecord[]; total: number; truncated: boolean }

const FORBIDDEN_FIELDS = new Set(['__proto__', 'constructor', 'prototype'])

function assertFieldName(field: unknown): string {
  const f = String(field ?? '').trim()
  if (!f || f.length > DB_FIELD_MAX) throw new Error('Invalid field name (1-' + DB_FIELD_MAX + ' characters).')
  for (const seg of f.split('.')) {
    if (!seg || FORBIDDEN_FIELDS.has(seg)) throw new Error('Invalid field name: ' + f)
  }
  return f
}

function asInt(value: unknown, name: string, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || Math.floor(n) !== n || n < min || n > max) {
    throw new Error(name + ' must be an integer between ' + min + ' and ' + max + '.')
  }
  return n
}

export function normalizeQuerySpec(raw: QuerySpec | null | undefined): NormalizedQuery {
  const spec = raw && typeof raw === 'object' ? raw : {}
  const where: QueryFilter[] = []
  const rawWhere = spec.where
  if (rawWhere !== undefined && rawWhere !== null) {
    if (!Array.isArray(rawWhere)) throw new Error('where must be an array of filters.')
    if (rawWhere.length > DB_FILTER_MAX) throw new Error('Query supports at most ' + DB_FILTER_MAX + ' filters.')
    for (const w of rawWhere) {
      let field: unknown; let op: unknown; let value: unknown
      if (Array.isArray(w)) { field = w[0]; op = w[1]; value = w[2] }
      else if (w && typeof w === 'object') { const o = w as Record<string, unknown>; field = o.field; op = o.op; value = o.value }
      else throw new Error('Invalid where filter.')
      const f = assertFieldName(field)
      const operation = String(op || '') as QueryOp
      if (!QUERY_OPS.includes(operation)) throw new Error('Unsupported where operator: ' + String(op))
      if ((operation === 'in' || operation === 'not-in' || operation === 'array-contains-any') && !Array.isArray(value)) {
        throw new Error('Operator ' + operation + ' requires an array value.')
      }
      if ((operation === 'in' || operation === 'not-in' || operation === 'array-contains-any') && (value as unknown[]).length > 100) {
        throw new Error('Operator ' + operation + ' accepts at most 100 values.')
      }
      where.push({ field: f, op: operation, value })
    }
  }
  const orderBy: QueryOrder[] = []
  const rawOrder = spec.orderBy
  if (rawOrder !== undefined && rawOrder !== null) {
    const list = Array.isArray(rawOrder) ? rawOrder : [rawOrder]
    if (list.length > DB_ORDER_MAX) throw new Error('Query supports at most ' + DB_ORDER_MAX + ' orderBy clauses.')
    for (const item of list) {
      if (typeof item === 'string') {
        orderBy.push({ field: assertFieldName(item), dir: 'asc' })
      } else if (Array.isArray(item)) {
        orderBy.push({ field: assertFieldName(item[0]), dir: item[1] === 'desc' ? 'desc' : 'asc' })
      } else if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>
        const dir = String(o.dir ?? o.direction ?? 'asc').toLowerCase()
        if (dir !== 'asc' && dir !== 'desc') throw new Error('orderBy direction must be asc or desc.')
        orderBy.push({ field: assertFieldName(o.field), dir })
      } else throw new Error('Invalid orderBy clause.')
    }
  }
  let limit: number | undefined
  let limitToLast: number | undefined
  if (spec.limit !== undefined && spec.limit !== null && spec.limit !== '') limit = asInt(spec.limit, 'limit', 0, DB_QUERY_MAX_LIMIT)
  if (spec.limitToLast !== undefined && spec.limitToLast !== null && spec.limitToLast !== '') limitToLast = asInt(spec.limitToLast, 'limitToLast', 0, DB_QUERY_MAX_LIMIT)
  if (limit !== undefined && limitToLast !== undefined) throw new Error('Use either limit or limitToLast, not both.')
  let offset = 0
  if (spec.offset !== undefined && spec.offset !== null && spec.offset !== '') offset = asInt(spec.offset, 'offset', 0, 1_000_000)
  let search = ''
  if (spec.search !== undefined && spec.search !== null) {
    if (typeof spec.search !== 'string') throw new Error('search must be a string.')
    search = spec.search.trim()
    if (search.length > DB_SEARCH_MAX) throw new Error('search text exceeds ' + DB_SEARCH_MAX + ' characters.')
  }
  return { where, orderBy, limit, limitToLast, offset, search }
}

export function getFieldPath(value: unknown, path: string): unknown {
  if (value === null || value === undefined || typeof value !== 'object') return undefined
  const obj = value as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(obj, path)) return obj[path]
  let cur: unknown = value
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    if (!Object.prototype.hasOwnProperty.call(cur as object, seg)) return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  const ka = Object.keys(a as Record<string, unknown>)
  const kb = Object.keys(b as Record<string, unknown>)
  if (ka.length !== kb.length) return false
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false
    if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false
  }
  return true
}

function typeRank(v: unknown): number {
  if (v === null || v === undefined) return 0
  if (typeof v === 'boolean') return 1
  if (typeof v === 'number') return 2
  if (typeof v === 'string') return 3
  if (Array.isArray(v)) return 4
  return 5
}

export function compareQueryValues(a: unknown, b: unknown): number {
  if (a === b) return 0
  const an = a === null || a === undefined
  const bn = b === null || b === undefined
  if (an || bn) return an && bn ? 0 : an ? -1 : 1
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
  if (typeof a === 'boolean' && typeof b === 'boolean') return a ? 1 : b ? -1 : 0
  const ra = typeRank(a); const rb = typeRank(b)
  if (ra !== rb) return ra - rb
  let sa = ''; let sb = ''
  try { sa = JSON.stringify(a) ?? ''; sb = JSON.stringify(b) ?? '' } catch { return 0 }
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

function isRangeComparable(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return true
  if (typeof a === 'string' && typeof b === 'string') return true
  if (typeof a === 'boolean' && typeof b === 'boolean') return true
  return false
}

export function matchesFilter(recordValue: unknown, filter: QueryFilter): boolean {
  const v = getFieldPath(recordValue, filter.field)
  const target = filter.value
  switch (filter.op) {
    case '==': return deepEqual(v, target)
    case '!=': return !deepEqual(v, target)
    case '<': return isRangeComparable(v, target) && compareQueryValues(v, target) < 0
    case '<=': return isRangeComparable(v, target) && compareQueryValues(v, target) <= 0
    case '>': return isRangeComparable(v, target) && compareQueryValues(v, target) > 0
    case '>=': return isRangeComparable(v, target) && compareQueryValues(v, target) >= 0
    case 'in': return Array.isArray(target) && target.some((x) => deepEqual(v, x))
    case 'not-in': return Array.isArray(target) && !target.some((x) => deepEqual(v, x))
    case 'array-contains': return Array.isArray(v) && v.some((x) => deepEqual(x, target))
    case 'array-contains-any': return Array.isArray(v) && Array.isArray(target) && v.some((x) => target.some((y) => deepEqual(x, y)))
    default: return false
  }
}

function collectSearchStrings(value: unknown, out: string[], budget: { left: number }): void {
  if (budget.left <= 0 || value === null || value === undefined) return
  if (typeof value === 'string') { out.push(value); budget.left--; return }
  if (typeof value === 'number' || typeof value === 'boolean') { out.push(String(value)); budget.left--; return }
  if (Array.isArray(value)) { for (const v of value) collectSearchStrings(v, out, budget); return }
  if (typeof value === 'object') {
    for (const k of Object.keys(value as object)) collectSearchStrings((value as Record<string, unknown>)[k], out, budget)
  }
}

export function recordSearchText(record: QueryRecord): string {
  const parts: string[] = [String(record.id || '')]
  const budget = { left: 500 }
  collectSearchStrings(record.value, parts, budget)
  return parts.join(' ').toLowerCase()
}

/** Run a query (already-normalized or raw spec) over records, returning rows + match count. Pure. */
export function runQuery(records: QueryRecord[], rawSpec: QuerySpec | NormalizedQuery): QueryResult {
  const spec = 'where' in rawSpec && Array.isArray(rawSpec.where) && rawSpec.where.every((w) => w && typeof w === 'object' && !Array.isArray(w) && 'field' in w && 'op' in w && 'value' in w) && Array.isArray(rawSpec.orderBy) && typeof rawSpec.offset === 'number' && typeof rawSpec.search === 'string'
    ? rawSpec as NormalizedQuery
    : normalizeQuerySpec(rawSpec as QuerySpec)
  const needle = spec.search.toLowerCase()
  let matched: Array<{ rec: QueryRecord; index: number }> = []
  let i = 0
  for (const rec of records) {
    i++
    let ok = true
    for (const f of spec.where) {
      if (!matchesFilter(rec.value, f)) { ok = false; break }
    }
    if (ok && needle && !recordSearchText(rec).includes(needle)) ok = false
    if (ok) matched.push({ rec, index: i })
  }
  const total = matched.length
  if (spec.orderBy.length) {
    matched = matched.slice().sort((a, b) => {
      for (const ord of spec.orderBy) {
        const va = getFieldPath(a.rec.value, ord.field)
        const vb = getFieldPath(b.rec.value, ord.field)
        const c = compareQueryValues(va, vb)
        if (c !== 0) return ord.dir === 'desc' ? -c : c
      }
      return a.index - b.index
    })
  }
  let rows = matched.map((m) => m.rec)
  if (spec.offset > 0) rows = rows.slice(spec.offset)
  if (spec.limit !== undefined) rows = rows.slice(0, spec.limit)
  else if (spec.limitToLast !== undefined) rows = spec.limitToLast === 0 ? [] : rows.slice(-spec.limitToLast)
  const truncated = rows.length < total
  return { rows, total, truncated }
}

// ---------- doc patches / increments / delete sentinels ----------
export const INCREMENT_MARK = '__nimbusIncrement'
export const DELETE_FIELD_MARK = '__nimbusDelete'

export interface IncrementSentinel { [INCREMENT_MARK]: number }
export interface DeleteFieldSentinel { [DELETE_FIELD_MARK]: true }

export function increment(delta: number): IncrementSentinel {
  const d = Number(delta)
  if (!Number.isFinite(d)) throw new Error('increment(delta) requires a finite number.')
  return { [INCREMENT_MARK]: d }
}
export function deleteField(): DeleteFieldSentinel { return { [DELETE_FIELD_MARK]: true } }

export function isIncrementSentinel(v: unknown): v is IncrementSentinel {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  const keys = Object.keys(o)
  return keys.length === 1 && keys[0] === INCREMENT_MARK && typeof o[INCREMENT_MARK] === 'number'
}
export function isDeleteSentinel(v: unknown): v is DeleteFieldSentinel {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  const keys = Object.keys(o)
  return keys.length === 1 && keys[0] === DELETE_FIELD_MARK && o[DELETE_FIELD_MARK] === true
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function cloneValue(v: unknown): unknown {
  if (v === undefined) return null
  try { return JSON.parse(JSON.stringify(v)) } catch { throw new Error('Value is not JSON-serializable.') }
}

function setPath(target: Record<string, unknown>, path: string, value: unknown, remove: boolean): void {
  const segs = path.split('.')
  for (const s of segs) if (!s || FORBIDDEN_FIELDS.has(s)) throw new Error('Invalid field path: ' + path)
  let cur: Record<string, unknown> = target
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i]
    if (!isPlainObject(cur[seg])) cur[seg] = {}
    cur = cur[seg] as Record<string, unknown>
  }
  const leaf = segs[segs.length - 1]
  if (remove) delete cur[leaf]
  else cur[leaf] = value
}

function resolvePatchValue(existing: unknown, next: unknown): unknown {
  if (isIncrementSentinel(next)) {
    const base = typeof existing === 'number' && Number.isFinite(existing) ? existing : 0
    return base + next[INCREMENT_MARK]
  }
  if (isDeleteSentinel(next)) return undefined
  if (isPlainObject(next)) {
    const out: Record<string, unknown> = {}
    const base = isPlainObject(existing) ? existing : {}
    for (const k of Object.keys(base)) out[k] = cloneValue(base[k])
    for (const k of Object.keys(next)) {
      if (FORBIDDEN_FIELDS.has(k)) continue
      const rec = resolveFieldPatch(base[k], next[k])
      if (rec.remove) delete out[k]
      else out[k] = rec.value
    }
    return out
  }
  return cloneValue(next)
}

function resolveFieldPatch(existing: unknown, next: unknown): { remove: boolean; value?: unknown } {
  if (isDeleteSentinel(next)) return { remove: true }
  if (isIncrementSentinel(next)) {
    const base = typeof existing === 'number' && Number.isFinite(existing) ? existing : 0
    return { remove: false, value: base + next[INCREMENT_MARK] }
  }
  if (isPlainObject(next)) {
    return { remove: false, value: resolvePatchValue(existing, next) }
  }
  if (next === undefined) return { remove: true }
  return { remove: false, value: cloneValue(next) }
}

/** Apply an update() patch to an existing doc value (supports nested merge, dot paths, increment() and deleteField()). */
export function applyPatch(existing: unknown, patch: unknown): Record<string, unknown> {
  if (!isPlainObject(patch)) throw new Error('update(patch) requires a plain object.')
  const base: Record<string, unknown> = {}
  if (isPlainObject(existing)) {
    for (const k of Object.keys(existing)) base[k] = cloneValue(existing[k])
  }
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(base)) out[k] = base[k]
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_FIELDS.has(key)) throw new Error('Invalid field name: ' + key)
    const val = patch[key]
    if (key.includes('.')) {
      const segs = key.split('.')
      let cur: unknown = out
      for (let i = 0; i < segs.length - 1; i++) {
        const seg = segs[i]
        if (!isPlainObject(cur)) break
        if (!isPlainObject(cur[seg])) cur[seg] = {}
        cur = cur[seg]
      }
      if (isPlainObject(cur)) {
        const leaf = segs[segs.length - 1]
        const before = cur[leaf]
        const rec = resolveFieldPatch(before, val)
        if (rec.remove) delete cur[leaf]
        else cur[leaf] = rec.value
      } else {
        const holder: Record<string, unknown> = {}
        const rec = resolveFieldPatch(undefined, val)
        if (!rec.remove) setPath(holder, key, rec.value, false)
      }
      continue
    }
    const rec = resolveFieldPatch(out[key], val)
    if (rec.remove) delete out[key]
    else out[key] = rec.value
  }
  return out
}

/** set(value, { merge }) — replace or merge into existing. Resolves increment sentinels from 0 / existing. */
export function applySet(existing: unknown, value: unknown, merge: boolean): Record<string, unknown> {
  if (!isPlainObject(value)) throw new Error('set(value) requires a plain object.')
  if (merge) return applyPatch(existing, value)
  return resolvePatchValue({}, value) as Record<string, unknown>
}

/** Resolve a value that may contain top-level increment/delete sentinels (used by put). */
export function resolveStoredValue(value: unknown): unknown {
  if (isIncrementSentinel(value)) return value[INCREMENT_MARK]
  if (isDeleteSentinel(value)) return null
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_FIELDS.has(k)) continue
      const v = value[k]
      if (isIncrementSentinel(v)) out[k] = v[INCREMENT_MARK]
      else if (isDeleteSentinel(v)) continue
      else if (isPlainObject(v)) out[k] = resolveStoredValue(v)
      else out[k] = v
    }
    return out
  }
  return value
}

// ---------- history snapshots + diff (pure) ----------
export interface HistoryLikeEntry {
  id: string
  collection: string
  recordId: string
  previous: unknown
  hadPrevious: boolean
  at: number
  action?: string
}
export interface CollectionsLike {
  [collection: string]: { [recordId: string]: { value: unknown; updatedAt: number } }
}
export type HistoryPoint = string | number | null | undefined

function cloneCollections(cols: CollectionsLike): CollectionsLike {
  try { return JSON.parse(JSON.stringify(cols || {})) as CollectionsLike } catch { return {} }
}

/**
 * Reconstruct the database state "before" a history point: for a history entry id,
 * undo that entry and every later one; for a timestamp, undo entries with at > timestamp.
 * An empty / 'current' point returns the current state.
 */
export function snapshotCollectionsAt(current: CollectionsLike, history: HistoryLikeEntry[], point: HistoryPoint): CollectionsLike {
  const state = cloneCollections(current)
  const hist = Array.isArray(history) ? history : []
  let startIndex = hist.length
  if (point === null || point === undefined || point === '' || point === 'current') return state
  if (typeof point === 'number') {
    let idx = hist.length - 1
    while (idx >= 0 && hist[idx].at > point) idx--
    startIndex = idx + 1
  } else {
    const id = String(point)
    const idx = hist.findIndex((h) => h.id === id)
    if (idx < 0) throw new Error('History point not found: ' + id)
    startIndex = idx
  }
  for (let i = hist.length - 1; i >= startIndex; i--) {
    const h = hist[i]
    if (!h || !h.collection || !h.recordId) continue
    const col = state[h.collection] || (state[h.collection] = {})
    if (h.hadPrevious) col[h.recordId] = { value: h.previous, updatedAt: h.at }
    else delete col[h.recordId]
    if (!Object.keys(col).length) delete state[h.collection]
  }
  return state
}

export interface CollectionChange {
  collection: string
  recordId: string
  change: 'added' | 'removed' | 'changed'
  before: unknown
  after: unknown
}

export function diffCollections(before: CollectionsLike, after: CollectionsLike, onlyCollection?: string): CollectionChange[] {
  const names: Set<string> = onlyCollection
    ? new Set([onlyCollection])
    : new Set<string>([...Object.keys(before || {}), ...Object.keys(after || {})])
  const out: CollectionChange[] = []
  for (const collection of Array.from(names).sort()) {
    const b = (before && before[collection]) || {}
    const a = (after && after[collection]) || {}
    const ids = new Set<string>([...Object.keys(b), ...Object.keys(a)])
    for (const recordId of Array.from(ids).sort()) {
      const hasB = Object.prototype.hasOwnProperty.call(b, recordId)
      const hasA = Object.prototype.hasOwnProperty.call(a, recordId)
      if (hasB && !hasA) out.push({ collection, recordId, change: 'removed', before: b[recordId].value, after: null })
      else if (!hasB && hasA) out.push({ collection, recordId, change: 'added', before: null, after: a[recordId].value })
      else if (!deepEqual(b[recordId]?.value, a[recordId]?.value)) out.push({ collection, recordId, change: 'changed', before: b[recordId]?.value, after: a[recordId]?.value })
    }
  }
  return out
}

// ---------- sample() validation + cache key ----------
export const SAMPLE_PROMPT_MAX_BYTES = 256 * 1024
export const SAMPLE_MAX_TURNS = 64
export const SAMPLE_MAX_IMAGES = 8
export const SAMPLE_IMAGE_MAX_URL = 8 * 1024 * 1024
export const SAMPLE_TOOLS_MAX_BYTES = 32 * 1024
export const SAMPLE_TIERS = ['default', 'complex', 'quick', 'inherit', 'low', 'medium', 'high'] as const
export type SampleTier = (typeof SAMPLE_TIERS)[number]
export type SampleRole = 'user' | 'assistant' | 'system'

export interface SampleTurn { role: SampleRole; content: string }
export interface NormalizedSampleRequest {
  turns: SampleTurn[]
  images: string[]
  modelTier: SampleTier
  model?: string
  effort?: 'low' | 'medium' | 'high'
  fast: boolean
  cache: boolean
  tools?: unknown[]
}

export function utf8ByteLength(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++ }
    else n += 3
  }
  return n
}

const IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i

export function normalizeSampleInput(raw: unknown): NormalizedSampleRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('sample() expects a prompt string or { role, content } turns plus options.')
  const input = raw as Record<string, unknown>
  const source = input.turns !== undefined ? input.turns : input.prompt
  let turns: SampleTurn[]
  if (typeof source === 'string') {
    turns = [{ role: 'user', content: source }]
  } else if (Array.isArray(source)) {
    if (!source.length) throw new Error('sample() needs at least one turn.')
    if (source.length > SAMPLE_MAX_TURNS) throw new Error('sample() accepts at most ' + SAMPLE_MAX_TURNS + ' turns.')
    turns = source.map((t, i) => {
      if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('Invalid turn at index ' + i + ' (expected { role, content }).')
      const o = t as Record<string, unknown>
      const role = String(o.role || '')
      if (role !== 'user' && role !== 'assistant' && role !== 'system') throw new Error('Invalid turn role at index ' + i + ': ' + role + ' (use user, assistant or system).')
      if (typeof o.content !== 'string') throw new Error('Turn content must be a string (index ' + i + ').')
      return { role: role as SampleRole, content: o.content }
    })
  } else {
    throw new Error('sample(promptOrTurns) expects a prompt string or an array of { role, content } turns.')
  }
  const totalBytes = turns.reduce((n, t) => n + utf8ByteLength(t.content), 0)
  if (totalBytes > SAMPLE_PROMPT_MAX_BYTES) throw new Error('sample() prompt exceeds the 256 KiB limit.')
  let images: string[] = []
  if (input.images !== undefined && input.images !== null) {
    if (!Array.isArray(input.images)) throw new Error('sample() images must be an array of data URLs or Blobs.')
    if (input.images.length > SAMPLE_MAX_IMAGES) throw new Error('sample() accepts at most ' + SAMPLE_MAX_IMAGES + ' images.')
    images = input.images.map((img, i) => {
      if (typeof img !== 'string') throw new Error('Image ' + i + ' must be a data URL (convert Blobs before sending).')
      if (img.length > SAMPLE_IMAGE_MAX_URL) throw new Error('Image ' + i + ' exceeds the 8 MB limit.')
      if (!IMAGE_DATA_URL_RE.test(img)) throw new Error('Image ' + i + ' must be a base64 data URL of type png, jpeg, webp or gif.')
      return img
    })
    if (images.length && !turns.some((t) => t.role === 'user')) throw new Error('sample() images require at least one user turn.')
  }
  let modelTier: SampleTier = 'default'
  if (input.modelTier !== undefined && input.modelTier !== null && input.modelTier !== '') {
    const tier = String(input.modelTier).toLowerCase()
    if (!(SAMPLE_TIERS as readonly string[]).includes(tier)) throw new Error('Invalid modelTier: ' + String(input.modelTier) + ' (use ' + SAMPLE_TIERS.join(', ') + ').')
    modelTier = tier as SampleTier
  }
  let model: string | undefined
  if (input.model !== undefined && input.model !== null && input.model !== '') {
    if (typeof input.model !== 'string') throw new Error('sample() model must be a string.')
    const m = input.model.trim()
    if (!m || m.length > 200 || /[\x00-\x1f\x7f]/.test(m)) throw new Error('Invalid sample() model name.')
    model = m
  }
  let effort: 'low' | 'medium' | 'high' | undefined
  if (input.effort !== undefined && input.effort !== null && input.effort !== '') {
    const e = String(input.effort).toLowerCase()
    if (e !== 'low' && e !== 'medium' && e !== 'high') throw new Error('Invalid effort: ' + String(input.effort) + ' (use low, medium or high).')
    effort = e
  }
  let tools: unknown[] | undefined
  if (input.tools !== undefined && input.tools !== null) {
    if (!Array.isArray(input.tools)) throw new Error('sample() tools must be an array of tool definitions.')
    if (input.tools.length) {
      let json = ''
      try { json = JSON.stringify(input.tools) } catch { throw new Error('sample() tools are not JSON-serializable.') }
      if (utf8ByteLength(json) > SAMPLE_TOOLS_MAX_BYTES) throw new Error('sample() tools exceed the 32 KiB limit.')
      throw new Error('NimbusArtifacts.sample() does not support tool definitions yet. Call sample() without tools.')
    }
    tools = []
  }
  return {
    turns,
    images,
    modelTier,
    model,
    effort,
    fast: Boolean(input.fast),
    cache: input.cache !== false,
    tools
  }
}

/** Deterministic 64-bit-ish FNV hash (two 32-bit lanes) for cache keys. */
export function stableHash(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + i) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

export function sampleCacheKey(artifactId: string, req: NormalizedSampleRequest, model: string, effort: string): string {
  return stableHash(JSON.stringify({
    artifactId,
    model,
    effort,
    turns: req.turns,
    images: req.images,
    tier: req.modelTier
  }))
}

// ---------- blob assets ----------
export const ASSET_MAX_BYTES = 32 * 1024 * 1024
export const ASSET_SVG_MAX_BYTES = 2 * 1024 * 1024
export const ASSET_MAX_COUNT = 100
export const ASSET_MAX_TOTAL_BYTES = 128 * 1024 * 1024
export const ASSET_ID_RE = /^[a-z0-9]{6,40}$/

export const ASSET_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'application/zip': 'zip',
  'application/pdf': 'pdf',
  'font/woff': 'woff',
  'font/woff2': 'woff2',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
  'text/csv': 'csv',
  'text/markdown': 'md',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/css': 'css',
  'text/javascript': 'js'
}

const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'audio/mp3': 'audio/mpeg',
  'application/x-zip-compressed': 'application/zip',
  'application/x-zip': 'application/zip',
  'text/x-markdown': 'text/markdown',
  'application/javascript': 'text/javascript',
  'text/ecmascript': 'text/javascript',
  'application/ecmascript': 'text/javascript',
  'application/font-woff': 'font/woff',
  'font/sfnt': 'font/ttf',
  'application/x-font-ttf': 'font/ttf',
  'application/x-font-opentype': 'font/otf'
}

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  zip: 'application/zip', pdf: 'application/pdf',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  csv: 'text/csv', md: 'text/markdown', markdown: 'text/markdown', json: 'application/json',
  txt: 'text/plain', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript'
}

export function sanitizeAssetName(name: unknown, mime?: string): string {
  let base = String(name ?? '').replace(/\\/g, '/').split('/').pop() || ''
  base = base.replace(/[\x00-\x1f\x7f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[.-]+/, '')
  if (base.length > 80) {
    const dot = base.lastIndexOf('.')
    const ext = dot > 0 && base.length - dot <= 12 ? base.slice(dot) : ''
    base = base.slice(0, 80 - ext.length).replace(/[.-]+$/, '') + ext
  }
  if (!base) {
    const ext = mime && ASSET_TYPES[mime] ? '.' + ASSET_TYPES[mime] : ''
    base = 'asset' + ext
  }
  return base
}

/** Normalize + validate an asset MIME type (infer from filename when type is empty/octet-stream). */
export function normalizeAssetType(type: unknown, name?: string): string {
  const raw = String(type ?? '').split(';')[0].trim().toLowerCase()
  let mime = raw ? (MIME_ALIASES[raw] || raw) : ''
  if (!mime || mime === 'application/octet-stream') {
    const base = String(name ?? '').replace(/\\/g, '/').split('/').pop() || ''
    const dot = base.lastIndexOf('.')
    const ext = dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
    mime = EXT_TO_MIME[ext] || mime
  }
  if (!ASSET_TYPES[mime]) throw new Error('Unsupported asset type: ' + (raw || mime || '(none)') + '. Allowed: images (png/jpeg/gif/webp/svg), video (mp4/webm), audio (mpeg/ogg), zip, pdf, fonts (woff/woff2/ttf/otf), csv/markdown/json/txt/css/js.')
  return mime
}

export function isSvgAssetType(type: string): boolean {
  return MIME_ALIASES[type] === 'image/svg+xml' || type === 'image/svg+xml'
}

export function validateAsset(type: unknown, name: unknown, size: number): { type: string; name: string; size: number } {
  const mime = normalizeAssetType(type, typeof name === 'string' ? name : '')
  const cleanName = sanitizeAssetName(name, mime)
  const n = Math.floor(Number(size))
  if (!Number.isFinite(n) || n < 0) throw new Error('Invalid asset size.')
  if (isSvgAssetType(mime)) {
    if (n > ASSET_SVG_MAX_BYTES) throw new Error('SVG assets are limited to 2 MB.')
  } else if (n > ASSET_MAX_BYTES) {
    throw new Error('Asset exceeds the 32 MB per-file limit.')
  }
  return { type: mime, name: cleanName, size: n }
}

export function assetIdFromRef(ref: unknown): string {
  const s = String(ref ?? '').trim()
  if (!s) throw new Error('Asset id is required.')
  let id = s
  const m = /\/assets\/([a-z0-9]+)(?:\/|$)/i.exec(s)
  if (m) id = m[1]
  id = id.toLowerCase()
  if (!ASSET_ID_RE.test(id)) throw new Error('Invalid asset id.')
  return id
}

export function buildAssetUrl(previewOrigin: string, id: string, name: string): string {
  const base = String(previewOrigin || '').replace(/\/+$/, '')
  return base + '/assets/' + encodeURIComponent(id) + '/' + encodeURIComponent(name || 'asset')
}

// ---------- artifact capabilities ----------
export type ArtifactCapability =
  | 'files.read' | 'files.write' | 'notify' | 'notifications' | 'clipboard'
  | 'camera' | 'microphone' | 'geolocation' | 'midi' | 'speech' | 'screenshare' | 'motion'

export const ARTIFACT_CAPABILITY_LABELS: Record<string, string> = {
  'files.read': 'read files in its data/ folder',
  'files.write': 'create or change files in its data/ folder',
  notify: 'send you notifications',
  notifications: 'send you notifications',
  clipboard: 'write to your clipboard',
  camera: 'use your camera',
  microphone: 'use your microphone',
  geolocation: 'access your location',
  midi: 'connect to MIDI devices',
  speech: 'use speech recognition',
  screenshare: 'capture your screen',
  motion: 'use motion sensors (accelerometer and gyroscope)'
}

export const ARTIFACT_CAPABILITIES = Object.keys(ARTIFACT_CAPABILITY_LABELS) as ArtifactCapability[]

export function canonicalCapability(cap: string): string {
  const c = String(cap || '').trim()
  if (c === 'notifications') return 'notify'
  if (c === 'camera' || c === 'microphone' || c === 'geolocation' || c === 'midi' || c === 'speech' || c === 'screenshare' || c === 'motion' || c === 'clipboard' || c === 'files.read' || c === 'files.write' || c === 'notify') return c
  return c
}

export function isArtifactCapability(cap: string): boolean {
  return Object.prototype.hasOwnProperty.call(ARTIFACT_CAPABILITY_LABELS, String(cap || ''))
}

/** Map an Electron permission (and details) to the artifact capabilities that must be granted. */
export function capabilitiesForDevicePermission(permission: string, details?: { mediaTypes?: string[] } | null): string[] | null {
  const p = String(permission || '')
  switch (p) {
    case 'media': {
      const types = (details && Array.isArray(details.mediaTypes) ? details.mediaTypes : []).map((t) => String(t).toLowerCase())
      const caps: string[] = []
      if (!types.length || types.includes('audio')) caps.push('microphone')
      if (!types.length || types.includes('video')) caps.push('camera')
      return caps
    }
    case 'geolocation': return ['geolocation']
    case 'midi':
    case 'midiSysex': return ['midi']
    case 'display-capture': return ['screenshare']
    case 'notifications': return ['notify']
    case 'speechRecognition':
    case 'speech': return ['speech']
    case 'sensors':
    case 'accelerometer':
    case 'gyroscope': return ['motion']
    case 'clipboard-read':
    case 'clipboard-sanitized-write': return ['clipboard']
    default: return null
  }
}
