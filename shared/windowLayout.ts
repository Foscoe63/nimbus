// Pure multipane window layout model (no Electron/React imports).
// Shared by the renderer workspace, the main-process layout driver and the agent tools.
// Every operation returns { ok, state, error? } so callers (especially agent tools) can report refusals.

export type SplitDirection = 'top' | 'right' | 'bottom' | 'left'

export interface PaneNode {
  type: 'pane'
  id: string
  sessionId: string | null
}

export interface SplitNode {
  type: 'split'
  id: string
  orientation: 'row' | 'col'
  ratio: number
  first: LayoutNode
  second: LayoutNode
}

export type LayoutNode = PaneNode | SplitNode

export interface WindowLayout {
  version: 1
  root: LayoutNode
  focusedPaneId: string
  sidebarCollapsed: boolean
}

export interface LayoutResult {
  ok: boolean
  state: WindowLayout
  error?: string
}

export interface LayoutConstraints {
  /** Returns true when a session id exists and may be shown in a pane. */
  isValidSession?: (sessionId: string) => boolean
}

export interface PaneRect {
  x: number
  y: number
  w: number
  h: number
}

export const LAYOUT_VERSION = 1 as const
export const MAX_PANES = 8
export const MIN_RATIO = 0.12
export const MAX_RATIO = 0.88
const MAX_DEPTH = 16

// ---------------------------------------------------------------- protocol types (main <-> preload <-> renderer)

export type LayoutCommand =
  | { type: 'split'; paneId?: string; direction: SplitDirection; sessionId?: string | null }
  | { type: 'closePane'; paneId?: string }
  | { type: 'focusPane'; paneId: string }
  | { type: 'moveFocus'; direction: SplitDirection }
  | { type: 'movePane'; paneId?: string; targetPaneId?: string; direction: SplitDirection }
  | { type: 'setPaneSession'; paneId?: string; sessionId: string | null }
  | { type: 'resizeSplit'; splitId: string; ratio: number }
  | { type: 'setSidebarCollapsed'; collapsed: boolean }

export interface LayoutRequest {
  requestId: string
  kind: 'state' | 'command'
  command?: LayoutCommand
}

export interface LayoutResponse {
  ok: boolean
  state?: WindowLayout
  error?: string
}

export interface LayoutPushResult {
  ok: boolean
  state?: WindowLayout
  error?: string
}

// ---------------------------------------------------------------- small helpers

export function isSplitDirection(v: unknown): v is SplitDirection {
  return v === 'top' || v === 'right' || v === 'bottom' || v === 'left'
}

function orientationFor(direction: SplitDirection): 'row' | 'col' {
  return direction === 'left' || direction === 'right' ? 'row' : 'col'
}

function insertBefore(direction: SplitDirection): boolean {
  return direction === 'left' || direction === 'top'
}

const fail = (state: WindowLayout, error: string): LayoutResult => ({ ok: false, state, error })
const succeed = (state: WindowLayout): LayoutResult => ({ ok: true, state })

export function panes(state: WindowLayout): PaneNode[] {
  return walkPanes(state.root)
}

function walkPanes(node: LayoutNode, out: PaneNode[] = []): PaneNode[] {
  if (node.type === 'pane') out.push(node)
  else {
    walkPanes(node.first, out)
    walkPanes(node.second, out)
  }
  return out
}

export function findPane(state: WindowLayout, paneId: string): PaneNode | null {
  if (typeof paneId !== 'string' || !paneId) return null
  return walkPanes(state.root).find((p) => p.id === paneId) || null
}

export function findPaneBySession(state: WindowLayout, sessionId: string): PaneNode | null {
  if (typeof sessionId !== 'string' || !sessionId) return null
  return walkPanes(state.root).find((p) => p.sessionId === sessionId) || null
}

export function findSplit(state: WindowLayout, splitId: string): SplitNode | null {
  const visit = (node: LayoutNode): SplitNode | null => {
    if (node.type !== 'split') return null
    if (node.id === splitId) return node
    return visit(node.first) || visit(node.second)
  }
  return visit(state.root)
}

function mapNode(node: LayoutNode, fn: (n: LayoutNode) => LayoutNode): LayoutNode {
  const mapped = fn(node)
  if (mapped !== node) return mapped
  if (node.type === 'split') {
    const first = mapNode(node.first, fn)
    const second = mapNode(node.second, fn)
    if (first !== node.first || second !== node.second) return { ...node, first, second }
  }
  return node
}

function removePaneFromNode(node: LayoutNode, paneId: string): LayoutNode | null {
  if (node.type === 'pane') return node.id === paneId ? null : node
  const first = removePaneFromNode(node.first, paneId)
  const second = removePaneFromNode(node.second, paneId)
  if (first === node.first && second === node.second) return node
  if (!first) return second
  if (!second) return first
  return { ...node, first, second }
}

function collectIds(node: LayoutNode, out: Set<string>): void {
  out.add(node.id)
  if (node.type === 'split') {
    collectIds(node.first, out)
    collectIds(node.second, out)
  }
}

function nextIdFromSet(used: Set<string>, prefix: string): string {
  let n = 1
  while (used.has(prefix + '-' + n)) n++
  return prefix + '-' + n
}

function depthOf(node: LayoutNode): number {
  if (node.type === 'pane') return 0
  return 1 + Math.max(depthOf(node.first), depthOf(node.second))
}

function checkSessionId(sessionId: unknown, opts?: LayoutConstraints): { ok: true; value: string | null } | { ok: false; error: string } {
  if (sessionId === null || sessionId === undefined) return { ok: true, value: null }
  if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, error: 'invalid_session' }
  const id = sessionId.trim()
  if (opts?.isValidSession && !opts.isValidSession(id)) return { ok: false, error: 'invalid_session' }
  return { ok: true, value: id }
}

// ---------------------------------------------------------------- creation

export function createLayout(opts: { sessionId?: string | null; paneId?: string; sidebarCollapsed?: boolean } = {}): WindowLayout {
  const raw = typeof opts.paneId === 'string' ? opts.paneId.trim() : ''
  const id = raw || 'pane-1'
  const sessionId = typeof opts.sessionId === 'string' && opts.sessionId.trim() ? opts.sessionId.trim() : null
  return {
    version: LAYOUT_VERSION,
    root: { type: 'pane', id, sessionId },
    focusedPaneId: id,
    sidebarCollapsed: opts.sidebarCollapsed === true
  }
}

// ---------------------------------------------------------------- operations

export interface SplitPaneOptions extends LayoutConstraints {
  paneId?: string
  direction: SplitDirection
  sessionId?: string | null
  newPaneId?: string
}

export function splitPane(state: WindowLayout, opts: SplitPaneOptions): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  const paneId = opts.paneId ?? state.focusedPaneId
  const target = findPane(state, paneId)
  if (!target) return fail(state, 'unknown_pane')
  if (!isSplitDirection(opts.direction)) return fail(state, 'invalid_direction')
  if (panes(state).length >= MAX_PANES) return fail(state, 'max_panes')
  if (depthOf(state.root) >= MAX_DEPTH) return fail(state, 'max_depth')
  const sess = checkSessionId(opts.sessionId, opts)
  if (!sess.ok) return fail(state, sess.error)
  if (sess.value && findPaneBySession(state, sess.value)) return fail(state, 'session_already_open')

  const used = new Set<string>()
  collectIds(state.root, used)
  let newId: string
  if (opts.newPaneId !== undefined) {
    if (typeof opts.newPaneId !== 'string' || !opts.newPaneId.trim()) return fail(state, 'invalid_pane_id')
    newId = opts.newPaneId.trim()
    if (used.has(newId)) return fail(state, 'duplicate_pane_id')
  } else {
    newId = nextIdFromSet(used, 'pane')
  }
  const newPane: PaneNode = { type: 'pane', id: newId, sessionId: sess.value }
  const node: SplitNode = {
    type: 'split',
    id: nextIdFromSet(used, 'split'),
    orientation: orientationFor(opts.direction),
    ratio: 0.5,
    first: insertBefore(opts.direction) ? newPane : target,
    second: insertBefore(opts.direction) ? target : newPane
  }
  const root = mapNode(state.root, (n) => (n.id === paneId && n.type === 'pane' ? node : n))
  return succeed({ ...state, root, focusedPaneId: newId })
}

export function closePane(state: WindowLayout, paneId?: string): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  const id = paneId ?? state.focusedPaneId
  const list = panes(state)
  const target = list.find((p) => p.id === id)
  if (!target) return fail(state, 'unknown_pane')
  if (list.length <= 1) return fail(state, 'cannot_close_last_pane')
  const root = removePaneFromNode(state.root, id)
  if (!root) return fail(state, 'cannot_close_last_pane')

  let focused = state.focusedPaneId
  const remaining = walkPanes(root)
  if (focused === id || !remaining.some((p) => p.id === focused)) {
    const ids = list.map((p) => p.id)
    const idx = ids.indexOf(id)
    const candidate = ids[idx - 1] ?? ids[idx + 1]
    const pick = candidate ? remaining.find((p) => p.id === candidate) : null
    focused = (pick || remaining[0]).id
  }
  return succeed({ ...state, root, focusedPaneId: focused })
}

export function focusPane(state: WindowLayout, paneId: string): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  if (!findPane(state, paneId)) return fail(state, 'unknown_pane')
  if (state.focusedPaneId === paneId) return fail(state, 'pane_already_focused')
  return succeed({ ...state, focusedPaneId: paneId })
}

export function setPaneSession(state: WindowLayout, paneId: string | undefined, sessionId: string | null, opts?: LayoutConstraints): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  const id = paneId ?? state.focusedPaneId
  const pane = findPane(state, id)
  if (!pane) return fail(state, 'unknown_pane')
  const sess = checkSessionId(sessionId, opts)
  if (!sess.ok) return fail(state, sess.error)
  if (sess.value) {
    const open = findPaneBySession(state, sess.value)
    if (open && open.id !== id) return fail(state, 'session_already_open')
  }
  if (pane.sessionId === sess.value) return succeed(state)
  const root = mapNode(state.root, (n) => (n.type === 'pane' && n.id === id ? { ...n, sessionId: sess.value } : n))
  return succeed({ ...state, root })
}

export function paneRects(state: WindowLayout): Record<string, PaneRect> {
  const out: Record<string, PaneRect> = {}
  const visit = (node: LayoutNode, r: PaneRect): void => {
    if (node.type === 'pane') { out[node.id] = r; return }
    if (node.orientation === 'row') {
      const w1 = r.w * node.ratio
      visit(node.first, { x: r.x, y: r.y, w: w1, h: r.h })
      visit(node.second, { x: r.x + w1, y: r.y, w: r.w - w1, h: r.h })
    } else {
      const h1 = r.h * node.ratio
      visit(node.first, { x: r.x, y: r.y, w: r.w, h: h1 })
      visit(node.second, { x: r.x, y: r.y + h1, w: r.w, h: r.h - h1 })
    }
  }
  visit(state.root, { x: 0, y: 0, w: 1, h: 1 })
  return out
}

export function moveFocus(state: WindowLayout, direction: SplitDirection): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  if (!isSplitDirection(direction)) return fail(state, 'invalid_direction')
  const rects = paneRects(state)
  const cur = rects[state.focusedPaneId]
  if (!cur) return fail(state, 'invalid_focus')
  const cc = { x: cur.x + cur.w / 2, y: cur.y + cur.h / 2 }
  let best: { id: string; score: number } | null = null
  for (const p of panes(state)) {
    if (p.id === state.focusedPaneId) continue
    const r = rects[p.id]
    if (!r) continue
    const c = { x: r.x + r.w / 2, y: r.y + r.h / 2 }
    const dx = c.x - cc.x
    const dy = c.y - cc.y
    let primary = 0
    let perp = 0
    if (direction === 'right') { primary = dx; perp = Math.abs(dy) }
    else if (direction === 'left') { primary = -dx; perp = Math.abs(dy) }
    else if (direction === 'bottom') { primary = dy; perp = Math.abs(dx) }
    else { primary = -dy; perp = Math.abs(dx) }
    if (primary <= 1e-6) continue
    let overlap = 0
    if (direction === 'left' || direction === 'right') {
      overlap = Math.max(0, Math.min(cur.y + cur.h, r.y + r.h) - Math.max(cur.y, r.y))
    } else {
      overlap = Math.max(0, Math.min(cur.x + cur.w, r.x + r.w) - Math.max(cur.x, r.x))
    }
    const score = primary + perp * (overlap > 1e-6 ? 0.25 : 2)
    if (!best || score < best.score) best = { id: p.id, score }
  }
  if (!best) return fail(state, 'no_pane_in_direction')
  return succeed({ ...state, focusedPaneId: best.id })
}

export function movePane(state: WindowLayout, opts: { paneId?: string; targetPaneId?: string; direction: SplitDirection }): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  if (!isSplitDirection(opts.direction)) return fail(state, 'invalid_direction')
  const paneId = opts.paneId ?? state.focusedPaneId
  const pane = findPane(state, paneId)
  if (!pane) return fail(state, 'unknown_pane')
  const targetId = opts.targetPaneId ?? (state.focusedPaneId !== paneId ? state.focusedPaneId : undefined)
  if (!targetId) return fail(state, 'target_required')
  if (targetId === paneId) return fail(state, 'same_pane')
  const targetPane = findPane(state, targetId)
  if (!targetPane) return fail(state, 'unknown_target_pane')
  if (panes(state).length <= 1) return fail(state, 'cannot_move_last_pane')
  if (depthOf(state.root) >= MAX_DEPTH) return fail(state, 'max_depth')

  const without = removePaneFromNode(state.root, paneId)
  if (!without) return fail(state, 'cannot_move_last_pane')
  const used = new Set<string>()
  collectIds(without, used)
  const node: SplitNode = {
    type: 'split',
    id: nextIdFromSet(used, 'split'),
    orientation: orientationFor(opts.direction),
    ratio: 0.5,
    first: insertBefore(opts.direction) ? pane : targetPane,
    second: insertBefore(opts.direction) ? targetPane : pane
  }
  const root = mapNode(without, (n) => (n.id === targetId && n.type === 'pane' ? node : n))
  return succeed({ ...state, root, focusedPaneId: paneId })
}

export function resizeSplit(state: WindowLayout, splitId: string, ratio: number): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  if (!findSplit(state, splitId)) return fail(state, 'unknown_split')
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return fail(state, 'invalid_ratio')
  const clamped = Math.max(MIN_RATIO, Math.min(MAX_RATIO, ratio))
  const root = mapNode(state.root, (n) => (n.type === 'split' && n.id === splitId ? { ...n, ratio: clamped } : n))
  if (root === state.root) return succeed(state)
  return succeed({ ...state, root })
}

export function setSidebarCollapsed(state: WindowLayout, collapsed: boolean): LayoutResult {
  if (!state || !state.root) return fail(state, 'invalid_layout')
  const next = collapsed === true
  if (state.sidebarCollapsed === next) return succeed(state)
  return succeed({ ...state, sidebarCollapsed: next })
}

// ---------------------------------------------------------------- apply a protocol command

export function applyLayoutCommand(state: WindowLayout, command: LayoutCommand, opts?: LayoutConstraints): LayoutResult {
  if (!command || typeof command !== 'object') return fail(state, 'invalid_command')
  switch (command.type) {
    case 'split':
      return splitPane(state, {
        paneId: command.paneId ?? state.focusedPaneId,
        direction: command.direction,
        sessionId: command.sessionId ?? null,
        isValidSession: opts?.isValidSession
      })
    case 'closePane':
      return closePane(state, command.paneId ?? state.focusedPaneId)
    case 'focusPane':
      return focusPane(state, command.paneId)
    case 'moveFocus':
      return moveFocus(state, command.direction)
    case 'movePane':
      return movePane(state, { paneId: command.paneId, targetPaneId: command.targetPaneId, direction: command.direction })
    case 'setPaneSession':
      return setPaneSession(state, command.paneId, command.sessionId, opts)
    case 'resizeSplit':
      return resizeSplit(state, command.splitId, command.ratio)
    case 'setSidebarCollapsed':
      return setSidebarCollapsed(state, command.collapsed)
    default:
      return fail(state, 'unknown_command')
  }
}

// ---------------------------------------------------------------- serialize / parse / normalize

export function serializeLayout(state: WindowLayout): string {
  return JSON.stringify(state)
}

export function parseLayout(raw: unknown): WindowLayout | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return normalizeLayout(JSON.parse(raw))
  } catch {
    return null
  }
}

export function normalizeLayout(input: unknown): WindowLayout | null {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null
    const raw = input as Record<string, unknown>
    const usedPanes = new Set<string>()
    const usedSplits = new Set<string>()
    let paneCount = 0
    const genId = (prefix: string, used: Set<string>): string => {
      let n = 1
      while (used.has(prefix + '-' + n)) n++
      const id = prefix + '-' + n
      used.add(id)
      return id
    }
    const norm = (node: unknown, depth: number): LayoutNode | null => {
      if (depth > MAX_DEPTH || !node || typeof node !== 'object') return null
      const n = node as Record<string, unknown>
      if (n.type === 'pane') {
        paneCount++
        if (paneCount > MAX_PANES) return null
        let id = typeof n.id === 'string' ? n.id.trim() : ''
        if (!id || usedPanes.has(id)) id = genId('pane', usedPanes)
        else usedPanes.add(id)
        const sessionId = typeof n.sessionId === 'string' && n.sessionId.trim() ? n.sessionId.trim() : null
        return { type: 'pane', id, sessionId }
      }
      if (n.type === 'split') {
        const orientation: 'row' | 'col' | null = n.orientation === 'row' || n.orientation === 'col' ? n.orientation : null
        if (!orientation) return null
        const ratioRaw = typeof n.ratio === 'number' && Number.isFinite(n.ratio) ? n.ratio : 0.5
        const ratio = ratioRaw > 0 ? Math.max(MIN_RATIO, Math.min(MAX_RATIO, ratioRaw)) : 0.5
        const first = norm(n.first, depth + 1)
        const second = norm(n.second, depth + 1)
        if (!first || !second) return null
        let id = typeof n.id === 'string' ? n.id.trim() : ''
        if (!id || usedSplits.has(id)) id = genId('split', usedSplits)
        else usedSplits.add(id)
        return { type: 'split', id, orientation, ratio, first, second }
      }
      return null
    }
    const root = norm(raw.root, 0)
    if (!root) return null
    const paneIds = walkPanes(root).map((p) => p.id)
    if (!paneIds.length) return null
    let focused = typeof raw.focusedPaneId === 'string' ? raw.focusedPaneId.trim() : ''
    if (!focused || !paneIds.includes(focused)) focused = paneIds[0]
    return {
      version: LAYOUT_VERSION,
      root,
      focusedPaneId: focused,
      sidebarCollapsed: raw.sidebarCollapsed === true
    }
  } catch {
    return null
  }
}

/** Clear session ids that no longer exist (or repeat another pane). Focused pane wins duplicates. */
export function pruneSessions(state: WindowLayout, isValid: (sessionId: string) => boolean): WindowLayout {
  const seen = new Set<string>()
  const ordered = [state.focusedPaneId, ...walkPanes(state.root).map((p) => p.id).filter((id) => id !== state.focusedPaneId)]
  const keep = new Map<string, string | null>()
  for (const id of ordered) {
    const p = findPane(state, id)
    if (!p) continue
    let s = p.sessionId
    if (s && (!isValid(s) || seen.has(s))) s = null
    if (s) seen.add(s)
    keep.set(id, s)
  }
  let changed = false
  const root = mapNode(state.root, (n) => {
    if (n.type !== 'pane') return n
    const next = keep.has(n.id) ? (keep.get(n.id) as string | null) : n.sessionId
    if (next === n.sessionId) return n
    changed = true
    return { ...n, sessionId: next }
  })
  return changed ? { ...state, root } : state
}
