// Per-window layout persistence (localStorage) and safe restore.
import type { WindowLayout } from '../../../shared/windowLayout'
import { createLayout, parseLayout, pruneSessions, serializeLayout } from '../../../shared/windowLayout'

const STORAGE_PREFIX = 'nimbus.windowLayout.v1:'
const WINDOW_KEY_STORAGE = 'nimbus.windowLayout.windowKey'

function randomKey(): string {
  try {
    const a = new Uint8Array(6)
    crypto.getRandomValues(a)
    return Array.from(a).map((n) => n.toString(36)).join('')
  } catch {
    return Math.random().toString(36).slice(2, 10)
  }
}

/**
 * Key identifying this window's stored layout. Popout windows are keyed by their session id
 * (stable across restarts); other windows use a per-window sessionStorage id so several main
 * windows do not overwrite each other's layout.
 */
export function windowLayoutKey(): string {
  try {
    const popout = new URLSearchParams(window.location.search).get('popout')
    if (popout) return 'popout:' + popout
  } catch { /* ignore */ }
  try {
    const existing = sessionStorage.getItem(WINDOW_KEY_STORAGE)
    if (existing) return existing
    const key = 'main:' + randomKey()
    sessionStorage.setItem(WINDOW_KEY_STORAGE, key)
    return key
  } catch {
    return 'main:default'
  }
}

export function storageKeyFor(windowKey: string): string {
  return STORAGE_PREFIX + windowKey
}

export function loadStoredLayout(windowKey: string, opts: { isValidSession?: (id: string) => boolean } = {}): WindowLayout | null {
  let raw: string | null = null
  try { raw = localStorage.getItem(storageKeyFor(windowKey)) } catch { return null }
  const parsed = parseLayout(raw)
  if (!parsed) return null
  return opts.isValidSession ? pruneSessions(parsed, opts.isValidSession) : parsed
}

export function saveStoredLayout(windowKey: string, state: WindowLayout): void {
  try { localStorage.setItem(storageKeyFor(windowKey), serializeLayout(state)) } catch { /* storage unavailable */ }
}

export function initialLayoutFor(
  windowKey: string,
  opts: { sessionId?: string | null; sidebarCollapsed?: boolean; isValidSession?: (id: string) => boolean } = {}
): WindowLayout {
  const stored = loadStoredLayout(windowKey, { isValidSession: opts.isValidSession })
  if (stored) return stored
  return createLayout({ sessionId: opts.sessionId ?? null, sidebarCollapsed: opts.sidebarCollapsed })
}
