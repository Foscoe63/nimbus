// Main-process window layout driver: keeps per-window layout snapshots, validates layout commands
// against real main windows and code sessions, and exchanges state/commands with the renderer with timeouts.
import type { BrowserWindow } from 'electron'
import type {
  LayoutCommand, LayoutPushResult, LayoutRequest, LayoutResponse, SplitDirection, WindowLayout
} from '../../shared/windowLayout'
import { isSplitDirection, normalizeLayout } from '../../shared/windowLayout'
import { focusedMain, isMainWebContents } from './windows'
import { getConversationsSync, loadConversations } from '../store'

export const LAYOUT_REQUEST_TIMEOUT_MS = 2500

const snapshots = new Map<number, WindowLayout>()

interface PendingRequest {
  wcId: number
  timer: ReturnType<typeof setTimeout>
  resolve: (res: LayoutResponse) => void
}

const pending = new Map<string, PendingRequest>()
let requestSeq = 0

export interface LayoutDriverResult {
  ok: boolean
  error?: string
  state?: WindowLayout
}

export interface WindowLayoutDriver {
  getLayout(): Promise<LayoutDriverResult>
  openSessionIn(input: { sessionId: string; direction: SplitDirection; paneId?: string }): Promise<LayoutDriverResult>
  closeSplit(input: { paneId?: string }): Promise<LayoutDriverResult>
  setSidebarCollapsed(collapsed: boolean): Promise<LayoutDriverResult>
  focusPane(input: { paneId?: string; direction?: SplitDirection }): Promise<LayoutDriverResult>
  movePane(input: { paneId?: string; targetPaneId?: string; direction: SplitDirection }): Promise<LayoutDriverResult>
  moveFocus(direction: SplitDirection): Promise<LayoutDriverResult>
  runCommand(command: LayoutCommand): Promise<LayoutDriverResult>
}

/** Renderer → main push of its current layout snapshot. Only main windows are eligible. */
export function pushLayoutSnapshot(webContentsId: number, raw: unknown): LayoutPushResult {
  if (!isMainWebContents(webContentsId)) return { ok: false, error: 'not_main_window' }
  const state = normalizeLayout(raw)
  if (!state) return { ok: false, error: 'invalid_layout' }
  snapshots.set(webContentsId, state)
  return { ok: true, state }
}

/** Renderer → main reply to a layout state/command request. Returns true when it matched a pending request. */
export function handleLayoutResponse(webContentsId: number, raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const msg = raw as { requestId?: unknown; ok?: unknown; state?: unknown; error?: unknown }
  if (typeof msg.requestId !== 'string') return false
  const p = pending.get(msg.requestId)
  if (!p) return false
  if (p.wcId !== webContentsId) return false // a different window must not answer somebody else's request
  pending.delete(msg.requestId)
  clearTimeout(p.timer)
  const state = normalizeLayout(msg.state)
  if (state) snapshots.set(webContentsId, state)
  p.resolve({
    ok: msg.ok === true,
    state: state || undefined,
    error: typeof msg.error === 'string' && msg.error ? msg.error : (msg.ok === true ? undefined : 'command_failed')
  })
  return true
}

export function cachedLayout(webContentsId: number): WindowLayout | null {
  return snapshots.get(webContentsId) || null
}

function targetWindow(): BrowserWindow | null {
  const win = focusedMain()
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return null
  if (!isMainWebContents(win.webContents.id)) return null
  return win
}

function requestFromWindow(
  win: BrowserWindow,
  payload: { kind: 'state' } | { kind: 'command'; command: LayoutCommand },
  timeoutMs = LAYOUT_REQUEST_TIMEOUT_MS
): Promise<LayoutResponse> {
  return new Promise((resolve) => {
    const wc = win.webContents
    if (win.isDestroyed() || wc.isDestroyed()) { resolve({ ok: false, error: 'window_closed' }); return }
    if (!isMainWebContents(wc.id)) { resolve({ ok: false, error: 'not_main_window' }); return }
    if (wc.isLoading() || !wc.getURL()) { resolve({ ok: false, error: 'window_not_ready' }); return }
    const requestId = 'layout-' + (++requestSeq).toString(36) + '-' + Date.now().toString(36)
    const timer = setTimeout(() => {
      if (pending.delete(requestId)) resolve({ ok: false, error: 'timeout', state: snapshots.get(wc.id) })
    }, timeoutMs)
    pending.set(requestId, {
      wcId: wc.id,
      timer,
      resolve: (res) => resolve(res)
    })
    const req: LayoutRequest = { requestId, ...payload }
    try {
      wc.send('layout:request', req)
    } catch {
      clearTimeout(timer)
      pending.delete(requestId)
      resolve({ ok: false, error: 'send_failed' })
    }
  })
}

async function validateSession(sessionId: unknown): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return { ok: false, error: 'invalid_session' }
  const id = sessionId.trim()
  let list = getConversationsSync()
  if (!list.length) {
    try { list = await loadConversations() } catch { list = [] }
  }
  const conv = list.find((c) => c.id === id)
  if (!conv) return { ok: false, error: 'unknown_session' }
  if (conv.mode !== 'code') return { ok: false, error: 'not_a_code_session' }
  if (conv.archived) return { ok: false, error: 'session_archived' }
  return { ok: true, id }
}

function requireDirection(value: unknown): { ok: true; direction: SplitDirection } | { ok: false; error: string } {
  if (!isSplitDirection(value)) return { ok: false, error: 'invalid_direction' }
  return { ok: true, direction: value }
}

async function runCommand(command: LayoutCommand): Promise<LayoutDriverResult> {
  const win = targetWindow()
  if (!win) return { ok: false, error: 'no_window' }
  const res = await requestFromWindow(win, { kind: 'command', command })
  if (res.state) snapshots.set(win.webContents.id, res.state)
  return { ok: res.ok, error: res.error, state: res.state }
}

async function getLayout(): Promise<LayoutDriverResult> {
  const win = targetWindow()
  if (!win) return { ok: false, error: 'no_window' }
  const res = await requestFromWindow(win, { kind: 'state' })
  if (!res.ok) {
    return { ok: false, error: res.error || 'layout_unavailable', state: res.state || snapshots.get(win.webContents.id) }
  }
  const state = res.state ? normalizeLayout(res.state) : snapshots.get(win.webContents.id) || null
  if (!state) return { ok: false, error: 'invalid_layout' }
  snapshots.set(win.webContents.id, state)
  return { ok: true, state }
}

async function openSessionIn(input: { sessionId: string; direction: SplitDirection; paneId?: string }): Promise<LayoutDriverResult> {
  const dir = requireDirection(input?.direction)
  if (!dir.ok) return { ok: false, error: dir.error }
  const sess = await validateSession(input?.sessionId)
  if (!sess.ok) return { ok: false, error: sess.error }
  const paneId = typeof input.paneId === 'string' && input.paneId.trim() ? input.paneId.trim() : undefined
  return runCommand({ type: 'split', direction: dir.direction, sessionId: sess.id, paneId })
}

async function closeSplit(input: { paneId?: string }): Promise<LayoutDriverResult> {
  const paneId = typeof input?.paneId === 'string' && input.paneId.trim() ? input.paneId.trim() : undefined
  return runCommand({ type: 'closePane', paneId })
}

async function setSidebarCollapsed(collapsed: boolean): Promise<LayoutDriverResult> {
  if (typeof collapsed !== 'boolean') return { ok: false, error: 'invalid_collapsed' }
  return runCommand({ type: 'setSidebarCollapsed', collapsed })
}

async function focusPane(input: { paneId?: string; direction?: SplitDirection }): Promise<LayoutDriverResult> {
  if (input?.paneId !== undefined && input.paneId !== '') {
    if (typeof input.paneId !== 'string' || !input.paneId.trim()) return { ok: false, error: 'invalid_pane' }
    return runCommand({ type: 'focusPane', paneId: input.paneId.trim() })
  }
  if (input?.direction !== undefined) {
    const dir = requireDirection(input.direction)
    if (!dir.ok) return { ok: false, error: dir.error }
    return runCommand({ type: 'moveFocus', direction: dir.direction })
  }
  return { ok: false, error: 'invalid_pane' }
}

async function movePane(input: { paneId?: string; targetPaneId?: string; direction: SplitDirection }): Promise<LayoutDriverResult> {
  const dir = requireDirection(input?.direction)
  if (!dir.ok) return { ok: false, error: dir.error }
  const paneId = typeof input.paneId === 'string' && input.paneId.trim() ? input.paneId.trim() : undefined
  const targetPaneId = typeof input.targetPaneId === 'string' && input.targetPaneId.trim() ? input.targetPaneId.trim() : undefined
  return runCommand({ type: 'movePane', paneId, targetPaneId, direction: dir.direction })
}

async function moveFocus(direction: SplitDirection): Promise<LayoutDriverResult> {
  const dir = requireDirection(direction)
  if (!dir.ok) return { ok: false, error: dir.error }
  return runCommand({ type: 'moveFocus', direction: dir.direction })
}

export const windowLayoutDriver: WindowLayoutDriver = {
  getLayout,
  openSessionIn,
  closeSplit,
  setSidebarCollapsed,
  focusPane,
  movePane,
  moveFocus,
  runCommand
}
