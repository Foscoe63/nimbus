// Pure watch-record timeline model: events, frames, trimming, typing coalescing, skill markdown.
// No Electron / Node imports so it runs in the main process, preload, renderer and unit tests.

export type WatchEventType =
  | 'click' | 'drag' | 'move' | 'key' | 'typing' | 'app' | 'window' | 'voice' | 'secure' | 'note' | 'error'

export interface WatchEvent {
  id: string
  /** Milliseconds since session start. */
  t: number
  type: WatchEventType
  // pointer
  x?: number
  y?: number
  button?: string
  toX?: number
  toY?: number
  durationMs?: number
  // keyboard
  keyCode?: number
  key?: string
  modifiers?: string[]
  characters?: string
  secure?: boolean
  // coalesced typing burst
  text?: string
  keyCount?: number
  startMs?: number
  endMs?: number
  keyIds?: string[]
  // app / window context
  app?: string
  bundleId?: string
  window?: string
  // frame / ocr
  frame?: string
  ocr?: string[]
  // voice / secure marker
  active?: boolean
  source?: string
  code?: string
}

export interface WatchFrame {
  /** File name inside the recording's frames/ folder. */
  file: string
  /** Milliseconds since session start when the frame was captured. */
  t: number
  ocr?: string[]
}

export interface WatchTrim {
  startMs: number
  endMs: number
}

export interface WatchSession {
  id: string
  title: string
  description: string
  startedAt: number
  endedAt: number | null
  durationMs: number
  trim: WatchTrim
  hiddenEventIds: string[]
  skillName?: string
  skillFile?: string
  frames: WatchFrame[]
  events: WatchEvent[]
  frameIntervalMs?: number
  narration?: boolean
  captureInput?: boolean
  captureKeys?: boolean
  ocrStatus?: 'pending' | 'done' | 'error' | 'none'
  ocrError?: string
  helperStatus?: { state: 'idle' | 'running' | 'unavailable' | 'error' | 'stopped'; error?: string; code?: string }
  narrationStatus?: { state: 'idle' | 'listening' | 'unavailable' | 'error' | 'stopped'; error?: string }
  errors?: string[]
  createdAt?: number
}

export interface WatchRecordingSummary {
  id: string
  title: string
  description: string
  startedAt: number
  endedAt: number | null
  durationMs: number
  frames: number
  events: number
  trim: WatchTrim
  skillName?: string
  hasSkill: boolean
}

export interface WatchUpdateEventPatch {
  id: string
  text?: string
  hidden?: boolean
}

export interface WatchPatch {
  title?: string
  description?: string
  trim?: { startMs?: number; endMs?: number }
  hiddenEventIds?: string[]
  skillName?: string
  addEvents?: unknown[]
  updateEvents?: WatchUpdateEventPatch[]
  removeEventIds?: string[]
}

export interface ValidatedWatchPatch {
  title?: string
  description?: string
  trim?: WatchTrim
  hiddenEventIds?: string[]
  skillName?: string
  addEvents?: WatchEvent[]
  updateEvents?: WatchUpdateEventPatch[]
  removeEventIds?: string[]
}

export interface ValidatePatchOpts {
  durationMs: number
  events?: WatchEvent[]
}

export interface ValidatePatchResult {
  ok: boolean
  errors: string[]
  patch: ValidatedWatchPatch
}

export const WATCH_EVENT_TYPES: WatchEventType[] = ['click', 'drag', 'move', 'key', 'typing', 'app', 'window', 'voice', 'secure', 'note', 'error']

const MAX_TEXT = 4000
const MAX_TITLE = 200
const MAX_DESC = 5000
const MAX_CHARS = 64
const MAX_OCR_LINES = 60

/** Stable-ish id for new events added from the UI/main process. */
export function newWatchEventId(prefix = 'ev'): string {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value))
}

/** Normalize a trim range into [0, durationMs] with start <= end. */
export function clampTrim(trim: Partial<WatchTrim> | null | undefined, durationMs: number): WatchTrim {
  const dur = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 0
  let start = trim && Number.isFinite(trim.startMs) ? Number(trim.startMs) : 0
  let end = trim && Number.isFinite(trim.endMs) ? Number(trim.endMs) : dur
  start = clamp(Math.round(start), 0, dur)
  end = clamp(Math.round(end), 0, dur)
  if (start > end) { const tmp = start; start = end; end = tmp }
  return { startMs: start, endMs: end }
}

export function isEventInTrim(event: WatchEvent, trim: WatchTrim): boolean {
  return event.t >= trim.startMs && event.t <= trim.endMs
}

export function isFrameInTrim(frame: WatchFrame, trim: WatchTrim): boolean {
  return frame.t >= trim.startMs && frame.t <= trim.endMs
}

export function filterEventsByTrim(events: WatchEvent[], trim: WatchTrim): WatchEvent[] {
  return events.filter((e) => isEventInTrim(e, trim))
}

export function filterFramesByTrim(frames: WatchFrame[], trim: WatchTrim): WatchFrame[] {
  return frames.filter((f) => isFrameInTrim(f, trim))
}

export function dropHiddenEvents(events: WatchEvent[], hiddenEventIds: string[] | undefined): WatchEvent[] {
  if (!hiddenEventIds || !hiddenEventIds.length) return events.slice()
  const hidden = new Set(hiddenEventIds)
  return events.filter((e) => !hidden.has(e.id))
}

/** Keep events and frames inside the trimmed time range, dropping hidden events, sorted by time. */
export function trimTimeline(
  session: Pick<WatchSession, 'events' | 'frames' | 'trim' | 'hiddenEventIds' | 'durationMs'>
): { events: WatchEvent[]; frames: WatchFrame[]; trim: WatchTrim } {
  const trim = clampTrim(session.trim, session.durationMs)
  const events = dropHiddenEvents(filterEventsByTrim(session.events || [], trim), session.hiddenEventIds)
    .slice().sort((a, b) => a.t - b.t)
  const frames = filterFramesByTrim(session.frames || [], trim).slice().sort((a, b) => a.t - b.t)
  return { events, frames, trim }
}

const TEXT_MODIFIERS = new Set(['cmd', 'command', 'meta', 'ctrl', 'control', 'alt', 'option'])

export function hasShortcutModifier(modifiers: string[] | undefined): boolean {
  if (!modifiers || !modifiers.length) return false
  return modifiers.some((m) => TEXT_MODIFIERS.has(String(m).toLowerCase()))
}

function asTypingCharacters(event: WatchEvent): string | null {
  if (event.type !== 'key') return null
  if (event.secure) return null
  if (hasShortcutModifier(event.modifiers)) return null
  const chars = event.characters
  if (typeof chars !== 'string' || !chars.length) return null
  // ignore non-printable control characters (except nothing: we only accumulate plain text)
  for (const ch of chars) {
    const code = ch.codePointAt(0) || 0
    if (code < 32 || code === 127) return null
  }
  return chars
}

export interface CoalesceOpts {
  /** Max gap between printable key events merged into one typing burst. Default 1200ms. */
  maxGapMs?: number
}

/**
 * Merge consecutive printable key events into typing bursts carrying accumulated text.
 * Shortcut keys (cmd/ctrl/alt/fn), non-printable keys and secure-input keys stay separate.
 */
export function coalesceTypingBursts(events: WatchEvent[], opts: CoalesceOpts = {}): WatchEvent[] {
  const maxGap = opts.maxGapMs ?? 1200
  const sorted = events.slice().sort((a, b) => a.t - b.t)
  const out: WatchEvent[] = []
  let burst: { first: WatchEvent; last: WatchEvent; text: string; keyCount: number; keyIds: string[] } | null = null

  const flush = (): void => {
    if (!burst) return
    const b = burst
    burst = null
    out.push({
      id: 'typing-' + b.first.id,
      t: b.first.t,
      type: 'typing',
      text: b.text,
      keyCount: b.keyCount,
      startMs: b.first.t,
      endMs: b.last.t,
      keyIds: b.keyIds.slice(),
      app: b.first.app,
      source: 'keys'
    })
  }

  for (const ev of sorted) {
    const chars = asTypingCharacters(ev)
    if (chars == null) {
      flush()
      out.push(ev)
      continue
    }
    const gapOk = burst && ev.t - burst.last.t <= maxGap
    const sameApp = !burst || !burst.first.app || !ev.app || burst.first.app === ev.app
    if (!burst || !gapOk || !sameApp) {
      flush()
      burst = { first: ev, last: ev, text: chars, keyCount: 1, keyIds: [ev.id] }
    } else {
      burst.text += chars
      burst.last = ev
      burst.keyCount++
      burst.keyIds.push(ev.id)
      if (burst.text.length > MAX_TEXT) burst.text = burst.text.slice(0, MAX_TEXT)
    }
  }
  flush()
  return out
}

/** Events to show in the review timeline: inside trim, hidden removed, typing coalesced. */
export function visibleEvents(session: Pick<WatchSession, 'events' | 'frames' | 'trim' | 'hiddenEventIds' | 'durationMs'>): WatchEvent[] {
  const { events } = trimTimeline(session)
  return coalesceTypingBursts(events)
}

/** Pick the frame shown at time t: nearest frame at or before t (or first frame). */
export function frameAtTime(frames: WatchFrame[], t: number): WatchFrame | null {
  if (!frames.length) return null
  let best: WatchFrame | null = null
  for (const f of frames) { if (f.t <= t) best = f; else break }
  return best || frames[0]
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return m + ':' + String(s).padStart(2, '0')
}

function cleanString(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.replace(/\u0000/g, '').trim()
  return s.length > max ? s.slice(0, max) : s
}

function cleanNum(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  return clamp(Math.round(v), min, max)
}

function cleanStringArray(v: unknown, maxItem: number, maxItems: number): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') continue
    const s = item.replace(/\u0000/g, '').slice(0, maxItem)
    if (s) out.push(s)
    if (out.length >= maxItems) break
  }
  return out
}

/**
 * Validate and normalize any incoming watch event (helper output, IPC patch, voice note).
 * Never keeps characters on secure/redacted events. Returns null when the shape is unusable.
 */
export function normalizeWatchEvent(raw: unknown, idOverride?: string): WatchEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const type = typeof r.type === 'string' && (WATCH_EVENT_TYPES as string[]).includes(r.type) ? (r.type as WatchEventType) : null
  if (!type) return null
  const id = cleanString(idOverride ?? r.id, 120) || newWatchEventId()
  const t = cleanNum(r.t, 0, 7 * 24 * 3600 * 1000) ?? 0
  const ev: WatchEvent = { id, t, type }

  const x = cleanNum(r.x, -100000, 100000)
  const y = cleanNum(r.y, -100000, 100000)
  if (x !== undefined) ev.x = x
  if (y !== undefined) ev.y = y
  const button = cleanString(r.button, 16)
  if (button) ev.button = button
  const toX = cleanNum(r.toX, -100000, 100000)
  const toY = cleanNum(r.toY, -100000, 100000)
  if (toX !== undefined) ev.toX = toX
  if (toY !== undefined) ev.toY = toY
  const durationMs = cleanNum(r.durationMs, 0, 86400000)
  if (durationMs !== undefined) ev.durationMs = durationMs

  const keyCode = cleanNum(r.keyCode, 0, 1000)
  if (keyCode !== undefined) ev.keyCode = keyCode
  const key = cleanString(r.key, 32)
  if (key) ev.key = key
  const mods = cleanStringArray(r.modifiers, 16, 8)
  if (mods) ev.modifiers = mods.map((m) => m.toLowerCase())
  const secureFlag = r.secure === true || type === 'secure' || (r.secure === false && false)
  if (type === 'key' && !secureFlag) {
    const chars = typeof r.characters === 'string' ? r.characters.slice(0, MAX_CHARS) : undefined
    if (chars !== undefined) ev.characters = chars
  }
  if (r.secure === true || type === 'secure') ev.secure = true

  const text = cleanString(r.text, MAX_TEXT)
  if (text !== undefined && (type === 'typing' || type === 'voice' || type === 'note' || type === 'error')) ev.text = text
  const keyCount = cleanNum(r.keyCount, 0, 100000)
  if (keyCount !== undefined) ev.keyCount = keyCount
  const startMs = cleanNum(r.startMs, 0, 7 * 24 * 3600 * 1000)
  if (startMs !== undefined) ev.startMs = startMs
  const endMs = cleanNum(r.endMs, 0, 7 * 24 * 3600 * 1000)
  if (endMs !== undefined) ev.endMs = endMs
  const keyIds = cleanStringArray(r.keyIds, 120, 5000)
  if (keyIds) ev.keyIds = keyIds

  const app = cleanString(r.app, 200)
  if (app) ev.app = app
  const bundleId = cleanString(r.bundleId, 200)
  if (bundleId) ev.bundleId = bundleId
  const win = cleanString(r.window, 500)
  if (win) ev.window = win
  const frame = cleanString(r.frame, 200)
  if (frame) ev.frame = frame
  const ocr = cleanStringArray(r.ocr, 500, MAX_OCR_LINES)
  if (ocr) ev.ocr = ocr
  const active = typeof r.active === 'boolean' ? r.active : undefined
  if (active !== undefined) ev.active = active
  const source = cleanString(r.source, 40)
  if (source) ev.source = source
  const code = cleanString(r.code, 60)
  if (code) ev.code = code
  return ev
}

/**
 * Convert one newline-delimited JSON event from the native nimbus-watch helper into a WatchEvent.
 * Helper timestamps are epoch milliseconds; subtract startedAt to get session-relative ms.
 */
export function normalizeHelperEvent(raw: unknown, startedAt: number, id: string): WatchEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const rawType = typeof r.type === 'string' ? r.type : ''
  let mapped: Record<string, unknown>
  const rawT = typeof r.t === 'number' && Number.isFinite(r.t) ? r.t : Date.now()
  const relT = rawT > 1e11 ? Math.max(0, Math.round(rawT - startedAt)) : Math.max(0, Math.round(rawT))
  switch (rawType) {
    case 'click':
      mapped = { type: 'click', t: relT, x: r.x, y: r.y, button: r.button || 'left' }
      break
    case 'drag':
      mapped = { type: 'drag', t: relT, x: r.x, y: r.y, toX: r.toX, toY: r.toY, button: r.button || 'left', durationMs: r.durationMs }
      break
    case 'move':
      mapped = { type: 'move', t: relT, x: r.x, y: r.y }
      break
    case 'key':
    case 'keyDown':
      mapped = {
        type: 'key', t: relT, keyCode: r.keyCode, key: r.key, modifiers: r.modifiers, characters: r.characters,
        secure: r.secure === true
      }
      break
    case 'app':
      mapped = { type: 'app', t: relT, app: r.app, bundleId: r.bundleId }
      break
    case 'window':
      mapped = { type: 'window', t: relT, app: r.app, window: r.window }
      break
    case 'secure':
      mapped = { type: 'secure', t: relT, active: r.active === true, secure: true }
      break
    case 'error':
      mapped = { type: 'error', t: relT, code: r.code, text: r.message || r.text }
      break
    case 'voice':
      mapped = { type: 'voice', t: relT, text: r.text, source: r.source || 'speech' }
      break
    case 'note':
      mapped = { type: 'note', t: relT, text: r.text, source: r.source || 'manual' }
      break
    default:
      return null
  }
  return normalizeWatchEvent(mapped, id)
}

export function validateWatchPatch(input: unknown, opts: ValidatePatchOpts): ValidatePatchResult {
  const errors: string[] = []
  const patch: ValidatedWatchPatch = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['Patch must be an object.'], patch }
  }
  const p = input as Record<string, unknown>
  const dur = Number.isFinite(opts.durationMs) && opts.durationMs > 0 ? Math.round(opts.durationMs) : 0

  if ('title' in p && p.title !== undefined) {
    if (typeof p.title !== 'string') errors.push('title must be a string.')
    else {
      const title = p.title.trim().slice(0, MAX_TITLE)
      if (!title) errors.push('title cannot be empty.')
      else patch.title = title
    }
  }
  if ('description' in p && p.description !== undefined) {
    if (typeof p.description !== 'string') errors.push('description must be a string.')
    else patch.description = p.description.slice(0, MAX_DESC)
  }
  if ('skillName' in p && p.skillName !== undefined) {
    if (typeof p.skillName !== 'string') errors.push('skillName must be a string.')
    else {
      const name = p.skillName.trim().slice(0, MAX_TITLE)
      if (name) patch.skillName = name
    }
  }
  if ('trim' in p && p.trim !== undefined) {
    const rawTrim = p.trim as Record<string, unknown> | null
    if (!rawTrim || typeof rawTrim !== 'object') errors.push('trim must be an object with startMs/endMs.')
    else {
      const startRaw = rawTrim.startMs
      const endRaw = rawTrim.endMs
      let trimErrors = 0
      if (startRaw !== undefined && (typeof startRaw !== 'number' || !Number.isFinite(startRaw))) { errors.push('trim.startMs must be a finite number.'); trimErrors++ }
      if (endRaw !== undefined && (typeof endRaw !== 'number' || !Number.isFinite(endRaw))) { errors.push('trim.endMs must be a finite number.'); trimErrors++ }
      if (!trimErrors) {
        const start = typeof startRaw === 'number' && Number.isFinite(startRaw) ? startRaw : 0
        const end = typeof endRaw === 'number' && Number.isFinite(endRaw) ? endRaw : dur
        if (start > end) errors.push('trim.startMs must be less than or equal to trim.endMs.')
        else if (start < 0 || end > dur) errors.push('trim must stay within the recording duration.')
        else patch.trim = clampTrim({ startMs: start, endMs: end }, dur)
      }
    }
  }
  if ('hiddenEventIds' in p && p.hiddenEventIds !== undefined) {
    if (!Array.isArray(p.hiddenEventIds)) errors.push('hiddenEventIds must be an array of ids.')
    else {
      const ids = Array.from(new Set(p.hiddenEventIds.filter((x): x is string => typeof x === 'string' && !!x)))
      const known = opts.events ? new Set(opts.events.map((e) => e.id)) : null
      const filtered = known ? ids.filter((id) => known.has(id)) : ids
      patch.hiddenEventIds = filtered
    }
  }
  if ('removeEventIds' in p && p.removeEventIds !== undefined) {
    if (!Array.isArray(p.removeEventIds)) errors.push('removeEventIds must be an array of ids.')
    else patch.removeEventIds = Array.from(new Set(p.removeEventIds.filter((x): x is string => typeof x === 'string' && !!x)))
  }
  if ('updateEvents' in p && p.updateEvents !== undefined) {
    if (!Array.isArray(p.updateEvents)) errors.push('updateEvents must be an array.')
    else {
      const updates: WatchUpdateEventPatch[] = []
      const known = opts.events ? new Map(opts.events.map((e) => [e.id, e])) : null
      for (const raw of p.updateEvents) {
        if (!raw || typeof raw !== 'object') { errors.push('Each updateEvents entry must be an object.'); continue }
        const u = raw as Record<string, unknown>
        const id = typeof u.id === 'string' ? u.id : ''
        if (!id) { errors.push('updateEvents entries need an id.'); continue }
        if (known && !known.has(id)) { errors.push('Unknown event id in updateEvents: ' + id); continue }
        const ue: WatchUpdateEventPatch = { id }
        if (u.text !== undefined) {
          if (typeof u.text !== 'string') errors.push('updateEvents text must be a string.')
          else ue.text = u.text.slice(0, MAX_TEXT)
        }
        if (typeof u.hidden === 'boolean') ue.hidden = u.hidden
        updates.push(ue)
      }
      patch.updateEvents = updates
    }
  }
  if ('addEvents' in p && p.addEvents !== undefined) {
    if (!Array.isArray(p.addEvents)) errors.push('addEvents must be an array.')
    else {
      const add: WatchEvent[] = []
      const seen = new Set(opts.events ? opts.events.map((e) => e.id) : [])
      for (const raw of p.addEvents) {
        const ev = normalizeWatchEvent(raw)
        if (!ev) { errors.push('Invalid event in addEvents.'); continue }
        if (ev.t > dur + 1000 && dur > 0) { errors.push('Event time is outside the recording duration.'); continue }
        if (ev.t > dur) ev.t = dur
        let id = ev.id
        while (seen.has(id)) id = newWatchEventId()
        ev.id = id
        seen.add(id)
        add.push(ev)
      }
      patch.addEvents = add
    }
  }
  return { ok: errors.length === 0, errors, patch }
}

/** Apply a validated patch to a session (pure; returns a new session object). */
export function applyWatchPatch(session: WatchSession, patch: ValidatedWatchPatch): WatchSession {
  const next: WatchSession = { ...session, frames: session.frames.slice(), events: session.events.slice(), hiddenEventIds: session.hiddenEventIds.slice() }
  if (patch.title !== undefined) next.title = patch.title
  if (patch.description !== undefined) next.description = patch.description
  if (patch.skillName !== undefined) next.skillName = patch.skillName
  if (patch.trim) next.trim = clampTrim(patch.trim, next.durationMs)

  if (patch.removeEventIds && patch.removeEventIds.length) {
    const rm = new Set(patch.removeEventIds)
    next.events = next.events.filter((e) => !rm.has(e.id))
    next.hiddenEventIds = next.hiddenEventIds.filter((id) => !rm.has(id))
  }
  if (patch.updateEvents && patch.updateEvents.length) {
    const byId = new Map(next.events.map((e) => [e.id, e]))
    for (const u of patch.updateEvents) {
      const ev = byId.get(u.id)
      if (!ev) continue
      if (u.text !== undefined && (ev.type === 'voice' || ev.type === 'note' || ev.type === 'typing')) {
        const cloned: WatchEvent = { ...ev, text: u.text }
        byId.set(u.id, cloned)
        next.events = next.events.map((e) => (e.id === u.id ? cloned : e))
      }
      if (u.hidden !== undefined) {
        if (u.hidden) { if (!next.hiddenEventIds.includes(u.id)) next.hiddenEventIds.push(u.id) }
        else next.hiddenEventIds = next.hiddenEventIds.filter((id) => id !== u.id)
      }
    }
  }
  if (patch.hiddenEventIds !== undefined) {
    // Explicit list replaces the current hidden set (used by UI toggles).
    const known = new Set(next.events.map((e) => e.id))
    next.hiddenEventIds = Array.from(new Set(patch.hiddenEventIds.filter((id) => known.has(id))))
  }
  if (patch.addEvents && patch.addEvents.length) {
    const existing = new Set(next.events.map((e) => e.id))
    for (const ev of patch.addEvents) {
      if (existing.has(ev.id)) continue
      next.events.push(ev)
      existing.add(ev.id)
    }
    next.events.sort((a, b) => a.t - b.t)
  }
  next.trim = clampTrim(next.trim, next.durationMs)
  return next
}

export function defaultSkillName(session: Pick<WatchSession, 'title' | 'startedAt'>): string {
  const t = (session.title || '').trim()
  if (t) return t
  const stamp = new Date(session.startedAt || Date.now()).toISOString().slice(0, 16).replace('T', ' ')
  return 'Recorded workflow ' + stamp
}

export function defaultSkillDescription(session: Pick<WatchSession, 'startedAt'> & Partial<Pick<WatchSession, 'frames' | 'events'>>, frameCount: number, eventCount: number): string {
  const stamp = new Date(session.startedAt || Date.now()).toISOString().slice(0, 16).replace('T', ' ')
  return 'Recorded workflow from ' + stamp + ' (' + frameCount + ' frames, ' + eventCount + ' timeline events, OCR + clicks + narration).'
}

function escapeQuote(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/"/g, '\\"').trim()
}

function modifierLabel(mods: string[] | undefined): string {
  if (!mods || !mods.length) return ''
  const map: Record<string, string> = { cmd: '⌘', command: '⌘', meta: '⌘', shift: '⇧', alt: '⌥', option: '⌥', ctrl: '⌃', control: '⌃', fn: 'fn' }
  return mods.map((m) => map[m.toLowerCase()] || m).join('')
}

function ocrSignature(lines: string[] | undefined): string {
  if (!lines || !lines.length) return ''
  return lines.slice(0, 12).map((l) => l.trim()).filter(Boolean).join(' | ').toLowerCase()
}

function keyLabel(ev: WatchEvent): string {
  const mods = modifierLabel(ev.modifiers)
  const key = ev.key || (ev.keyCode !== undefined ? 'key ' + ev.keyCode : 'key')
  return (mods ? mods + ' ' : '') + key + (ev.modifiers && mods ? '' : '')
}

/** Build the timeline-aware SKILL.md body: OCR steps + clicks + app context + typing + narration. */
export function buildSkillMarkdown(session: WatchSession): string {
  const { events, frames, trim } = trimTimeline(session)
  const visible = coalesceTypingBursts(events)
  const title = (session.title || '').trim() || defaultSkillName(session)
  const lines: string[] = []
  lines.push('# ' + title)
  lines.push('')
  if (session.description && session.description.trim()) {
    lines.push(session.description.trim())
    lines.push('')
  }
  const date = new Date(session.startedAt || Date.now()).toISOString().replace('T', ' ').slice(0, 16)
  lines.push('Recorded on this Mac (' + date + ' UTC). ' + frames.length + ' screen observation' + (frames.length === 1 ? '' : 's') + ', ' +
    visible.length + ' timeline event' + (visible.length === 1 ? '' : 's') + ', active range ' + formatClock(trim.startMs) + '–' + formatClock(trim.endMs) + '.')
  lines.push('Screen text was extracted with macOS Vision; treat it as a guide and confirm exact labels before acting.')
  lines.push('')

  if (!frames.length && !visible.length) {
    lines.push('No readable text or input events were detected in the captured frames.')
    return lines.join('\n')
  }

  interface Step { t: number; app?: string; window?: string; ocr: string[]; actions: string[]; ocrSig: string }
  const steps: Step[] = []
  let cur: Step | null = null
  let ctxApp: string | undefined
  let ctxWindow: string | undefined
  let latestOcr: string[] = []
  let lastFrameT = -1e9
  const frameQueue = frames.slice()

  const makeStep = (t: number, ocr: string[]): Step => {
    const s: Step = { t, app: ctxApp, window: ctxWindow, ocr: ocr.slice(), actions: [], ocrSig: ocrSignature(ocr) }
    steps.push(s)
    return s
  }

  type Merged = { t: number; order: number; frame?: WatchFrame; event?: WatchEvent }
  const merged: Merged[] = []
  for (const f of frameQueue) merged.push({ t: f.t, order: 0, frame: f })
  for (const e of visible) merged.push({ t: e.t, order: 1, event: e })
  merged.sort((a, b) => a.t - b.t || a.order - b.order || (a.event?.t || 0) - (b.event?.t || 0))

  for (const item of merged) {
    if (item.frame) {
      const fr = item.frame
      const linesOcr = (fr.ocr || []).map((l) => l.trim()).filter(Boolean).slice(0, 30)
      const sig = ocrSignature(linesOcr)
      if (linesOcr.length) latestOcr = linesOcr
      const curStep: Step | null = cur
      const changed = !!sig && sig !== (curStep ? curStep.ocrSig : '')
      const appChanged = !!curStep && (curStep.app !== ctxApp || curStep.window !== ctxWindow)
      if (!curStep || changed || appChanged || fr.t - lastFrameT > 20000) {
        cur = makeStep(fr.t, linesOcr.length ? linesOcr : latestOcr)
        lastFrameT = fr.t
      } else if (!curStep.ocr.length && linesOcr.length) {
        curStep.ocr = linesOcr
        curStep.ocrSig = sig
      }
      continue
    }
    const ev = item.event as WatchEvent
    if (ev.type === 'move') continue
    if (ev.type === 'app') {
      const app = ev.app || ''
      if (app && app !== ctxApp) {
        ctxApp = app
        ctxWindow = undefined
        if (cur) cur = makeStep(ev.t, latestOcr)
      }
      continue
    }
    if (ev.type === 'window') {
      ctxWindow = ev.window || undefined
      if (cur) cur.window = ctxWindow
      continue
    }
    if (!cur) cur = makeStep(ev.t, latestOcr)
    const step: Step = cur
    if (ev.app && !step.app) step.app = ev.app
    switch (ev.type) {
      case 'click': {
        const btn = ev.button && ev.button !== 'left' ? ' · ' + ev.button : ''
        step.actions.push('Click at (' + (ev.x ?? 0) + ', ' + (ev.y ?? 0) + ')' + btn)
        break
      }
      case 'drag': {
        const btn = ev.button && ev.button !== 'left' ? ' · ' + ev.button : ''
        step.actions.push('Drag from (' + (ev.x ?? 0) + ', ' + (ev.y ?? 0) + ') to (' + (ev.toX ?? 0) + ', ' + (ev.toY ?? 0) + ')' + btn)
        break
      }
      case 'typing':
        if (ev.text) step.actions.push('Type: "' + escapeQuote(ev.text) + '"')
        break
      case 'key':
        step.actions.push('Press ' + keyLabel(ev))
        break
      case 'voice':
        if (ev.text && ev.text.trim()) step.actions.push('Narration: "' + escapeQuote(ev.text) + '"')
        break
      case 'note':
        if (ev.text && ev.text.trim()) step.actions.push('Note: "' + escapeQuote(ev.text) + '"')
        break
      case 'secure':
        step.actions.push(ev.active === false ? '[secure input ended]' : '[secure input active — keystrokes were not recorded]')
        break
      case 'error':
        step.actions.push('[capture error' + (ev.code ? ' · ' + ev.code : '') + '] ' + (ev.text || ''))
        break
      default:
        break
    }
  }

  if (!steps.length) {
    lines.push('No readable text or input events were detected in the captured frames.')
    return lines.join('\n')
  }

  const maxSteps = 80
  const shown = steps.slice(0, maxSteps)
  shown.forEach((step, i) => {
    const context = [step.app, step.window ? '"' + step.window + '"' : ''].filter(Boolean).join(' — ')
    lines.push('## Step ' + (i + 1) + ' · ' + formatClock(step.t) + (context ? ' · ' + context : ''))
    if (step.ocr.length) {
      lines.push('Screen text:')
      for (const l of step.ocr.slice(0, 20)) lines.push('- ' + l.replace(/^[-*]\s*/, ''))
    } else {
      lines.push('Screen text: (none detected)')
    }
    if (step.actions.length) {
      lines.push('Actions:')
      for (const a of step.actions.slice(0, 40)) lines.push('- ' + a)
    }
    lines.push('')
  })
  if (steps.length > maxSteps) {
    lines.push('_(' + (steps.length - maxSteps) + ' later steps omitted.)_')
    lines.push('')
  }
  if (session.hiddenEventIds && session.hiddenEventIds.length) {
    lines.push('_Hidden events were excluded when this skill was generated._')
  }
  return lines.join('\n').trim() + '\n'
}

/** Build the minimal summary stored in the recordings list. */
export function summarizeSession(session: WatchSession): WatchRecordingSummary {
  const frameCount = session.frames ? session.frames.length : 0
  const eventCount = session.events ? session.events.length : 0
  return {
    id: session.id,
    title: session.title,
    description: session.description,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    durationMs: session.durationMs,
    frames: frameCount,
    events: eventCount,
    trim: clampTrim(session.trim, session.durationMs),
    skillName: session.skillName,
    hasSkill: !!session.skillName
  }
}
