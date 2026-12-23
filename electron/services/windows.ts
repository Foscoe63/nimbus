// Main windows: creation, bounds persistence, zoom, per-window UI state, message delivery to the renderer.
import { app, BrowserWindow, nativeTheme, screen, shell } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AppConfig } from '../../shared/types'
import type { MenuAction } from '../../shared/shortcuts'
import { getConfigSync } from '../store'
import { log } from './log'
import { RENDERER_HOST, RENDERER_SCHEME, rendererUrl } from '../main/rendererProtocol'

export interface UiState {
  sidebarOpen: boolean
  sidePanelOpen: boolean
  mode: 'chat' | 'code'
}

const isDev = Boolean(process.env.ELECTRON_RENDERER_URL)
const mainWins = new Set<BrowserWindow>()
const trustedUiWins = new Set<BrowserWindow>()
const uiStates = new Map<number, UiState>()
let lastFocused: BrowserWindow | null = null
let onChange: (() => void) | null = null

/** menu.ts registers here so it can rebuild when focus/UI state changes */
export function onWindowStateChange(cb: () => void): void {
  onChange = cb
}

export function preloadPath(): string {
  return path.join(__dirname, '../preload/index.js')
}

export function rendererTarget(query?: Record<string, string>): { url?: string; file?: string; query?: Record<string, string> } {
  if (isDev) {
    const u = new URL(process.env.ELECTRON_RENDERER_URL as string)
    for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, v)
    return { url: u.toString() }
  }
  // Packaged renderer is served over the privileged nimbus-ui:// scheme (no file:// privileges needed).
  return { url: rendererUrl(query) }
}

export function loadRenderer(win: BrowserWindow, query?: Record<string, string>): Promise<void> {
  const t = rendererTarget(query)
  return t.url ? win.loadURL(t.url) : win.loadFile(t.file as string, { query: t.query })
}

export function backgroundFor(cfg: AppConfig): string {
  const dark = cfg.theme === 'dark' || (cfg.theme === 'system' && nativeTheme.shouldUseDarkColors)
  if (cfg.appearance?.colorTheme === 'gold-noir') return dark ? '#0D0B09' : '#FCF8EE'
  return dark ? '#202020' : '#F7F5F2'
}

// ---------------------------------------------------------------- bounds persistence
interface SavedState {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}
function statePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json')
}
function loadState(): SavedState {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(), 'utf8')) as SavedState
    if (s && s.width >= 400 && s.height >= 300) {
      if (typeof s.x === 'number' && typeof s.y === 'number') {
        const visible = screen.getAllDisplays().some((d) => {
          const a = d.workArea
          return s.x! < a.x + a.width - 60 && s.x! + s.width > a.x + 60 && s.y! >= a.y - 10 && s.y! < a.y + a.height - 60
        })
        if (!visible) return { width: s.width, height: s.height }
      }
      return s
    }
  } catch { /* first launch */ }
  return { width: 1180, height: 820 }
}
let saveTimer: NodeJS.Timeout | null = null
function saveState(win: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    if (win.isDestroyed() || win.isFullScreen()) return
    const b = win.getNormalBounds()
    try { fs.writeFileSync(statePath(), JSON.stringify({ ...b, maximized: win.isMaximized() })) } catch { /* ignore */ }
  }, 400)
}
export function forgetWindowState(): void {
  try { fs.unlinkSync(statePath()) } catch { /* none */ }
}

export function resetWindowPosition(win: BrowserWindow | null): void {
  forgetWindowState()
  if (!win) return
  if (win.isFullScreen()) win.setFullScreen(false)
  if (win.isMaximized()) win.unmaximize()
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const width = Math.min(1180, area.width)
  const height = Math.min(820, area.height)
  win.setBounds({ x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height })
}

// ---------------------------------------------------------------- navigation guard
/** Only the bundled renderer (or the dev server in development) may navigate a Nimbus window. */
export function isAllowedAppNavigation(win: BrowserWindow, rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)
    const cur = new URL(win.webContents.getURL())
    if (isDev && process.env.ELECTRON_RENDERER_URL) {
      const dev = new URL(process.env.ELECTRON_RENDERER_URL)
      if (u.origin === dev.origin) return true
    }
    if (u.protocol === RENDERER_SCHEME + ':') {
      if (u.hostname !== RENDERER_HOST) return false
      // Same bundled renderer document on the custom scheme (query/hash changes are fine).
      return cur.protocol === RENDERER_SCHEME + ':' && u.origin === cur.origin && u.pathname === cur.pathname
    }
    if (u.protocol !== 'file:') return false
    // Same local renderer document (query/hash changes are fine); a guest webview is handled separately.
    return u.origin === cur.origin && u.pathname === cur.pathname
  } catch { return false }
}

// ---------------------------------------------------------------- creation
export function createMainWindow(): BrowserWindow {
  const cfg = getConfigSync()
  const st = loadState()
  const ref = focusedMain()
  let x = st.x
  let y = st.y
  if (ref && !ref.isDestroyed()) {
    // cascade from the current window
    const b = ref.getBounds()
    x = b.x + 26
    y = b.y + 26
    const a = screen.getDisplayMatching(b).workArea
    if (x + st.width > a.x + a.width || y + st.height > a.y + a.height) { x = a.x + 40; y = a.y + 40 }
  }
  const win = new BrowserWindow({
    width: st.width,
    height: st.height,
    x,
    y,
    minWidth: 720,
    minHeight: 520,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 18, y: 20 },
    backgroundColor: backgroundFor(cfg),
    show: false,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  })
  if (st.maximized && !ref) win.maximize()
  mainWins.add(win)
  markTrustedUi(win)
  const wcId = win.webContents.id
  uiStates.set(win.webContents.id, { sidebarOpen: cfg.ui.sidebarOpen, sidePanelOpen: cfg.ui.sidePanelOpen, mode: cfg.ui.mode })
  win.once('ready-to-show', () => win.show())
  win.on('focus', () => { lastFocused = win; onChange?.() })
  win.on('resize', () => saveState(win))
  win.on('move', () => saveState(win))
  win.on('enter-full-screen', () => onChange?.())
  win.on('leave-full-screen', () => onChange?.())
  win.webContents.on('devtools-opened', () => onChange?.())
  win.webContents.on('devtools-closed', () => onChange?.())
  win.webContents.on('did-finish-load', () => applyZoom(win, getConfigSync()))
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (isAllowedAppNavigation(win, url)) return
    e.preventDefault()
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
  })
  win.on('closed', () => {
    mainWins.delete(win)
    uiStates.delete(wcId)
    if (lastFocused === win) lastFocused = null
    onChange?.()
  })
  loadRenderer(win).catch((e) => log.error('loadRenderer failed', e))
  onChange?.()
  return win
}

export function createSessionWindow(sessionId: string): BrowserWindow {
  const cfg = getConfigSync()
  const win = new BrowserWindow({
    width: 980, height: 760, minWidth: 680, minHeight: 480, titleBarStyle: 'hidden',
    trafficLightPosition: { x: 18, y: 20 }, backgroundColor: backgroundFor(cfg), show: false,
    webPreferences: { preload: preloadPath(), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true, webSecurity: true, allowRunningInsecureContent: false }
  })
  mainWins.add(win)
  markTrustedUi(win)
  const wcId = win.webContents.id
  uiStates.set(wcId, { sidebarOpen: false, sidePanelOpen: cfg.ui.sidePanelOpen, mode: 'code' })
  win.once('ready-to-show', () => win.show())
  win.on('focus', () => { lastFocused = win; onChange?.() })
  win.on('closed', () => { mainWins.delete(win); uiStates.delete(wcId); if (lastFocused === win) lastFocused = null; onChange?.() })
  win.webContents.on('did-finish-load', () => applyZoom(win, getConfigSync()))
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => {
    if (isAllowedAppNavigation(win, url)) return
    e.preventDefault()
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
  })
  loadRenderer(win, { popout: sessionId }).catch((e) => log.error('session window load failed', e))
  return win
}

/** Mark a window as trusted first-party UI for permission decisions (main/quick/HUD windows). */
export function markTrustedUi(win: BrowserWindow): void { trustedUiWins.add(win); win.once('closed', () => trustedUiWins.delete(win)) }
export function isTrustedUiWebContents(id: number): boolean {
  for (const w of trustedUiWins) if (!w.isDestroyed() && w.webContents.id === id) return true
  return false
}

export function mainWindows(): BrowserWindow[] {
  return Array.from(mainWins).filter((w) => !w.isDestroyed())
}

export function focusedMain(): BrowserWindow | null {
  const f = BrowserWindow.getFocusedWindow()
  if (f && mainWins.has(f)) return f
  if (lastFocused && !lastFocused.isDestroyed() && mainWins.has(lastFocused)) return lastFocused
  return mainWindows()[0] || null
}

export function isMainWebContents(id: number): boolean {
  return mainWindows().some((w) => w.webContents.id === id)
}

export function showMainWindow(): BrowserWindow {
  let win = focusedMain()
  if (!win) win = createMainWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  app.focus({ steal: true })
  return win
}

// ---------------------------------------------------------------- ui state (menu labels)
export function setUiState(webContentsId: number, s: UiState): void {
  uiStates.set(webContentsId, s)
  onChange?.()
}
export function uiStateFor(win: BrowserWindow | null): UiState {
  const cfg = getConfigSync()
  const dflt: UiState = { sidebarOpen: cfg.ui.sidebarOpen, sidePanelOpen: cfg.ui.sidePanelOpen, mode: cfg.ui.mode }
  return (win && uiStates.get(win.webContents.id)) || dflt
}

// ---------------------------------------------------------------- delivery
/** Send a MenuAction to a main window (focused one by default); creates a window if needed and waits for load. */
export function sendToMain(action: MenuAction, opts?: { focus?: boolean; target?: BrowserWindow | null }): void {
  let win = opts?.target && !opts.target.isDestroyed() ? opts.target : focusedMain()
  if (!win) win = createMainWindow()
  const deliver = (): void => {
    if (!win || win.isDestroyed()) return
    win.webContents.send('menu:action', action)
  }
  if (win.webContents.isLoading() || !win.webContents.getURL()) win.webContents.once('did-finish-load', deliver)
  else deliver()
  if (opts?.focus) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    app.focus({ steal: true })
  }
}

export function mainWindowCount(): number { return mainWins.size }

export function broadcast(channel: string, payload?: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload)
  }
}

// ---------------------------------------------------------------- zoom
export function applyZoom(win: BrowserWindow, cfg: AppConfig): void {
  if (win.isDestroyed()) return
  const z = Math.min(150, Math.max(75, Number(cfg.appearance.zoom) || 100)) / 100
  win.webContents.setZoomFactor(z)
}
export function applyZoomAll(cfg: AppConfig): void {
  for (const w of mainWindows()) applyZoom(w, cfg)
}
