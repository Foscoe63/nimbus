// Floating Watch-record HUD: small frameless always-on-top pill shown while recording.
// Uses the main renderer (view=watch-hud) so the HUD shares Nimbus tokens and the preload bridge.
import { BrowserWindow, screen } from 'electron'
import { loadRenderer, markTrustedUi, preloadPath, sendToMain, showMainWindow } from './windows'
import { log } from './log'

export const WATCH_HUD_WIDTH = 340
export const WATCH_HUD_HEIGHT = 88
export type WatchHudPosition = 'top-right' | 'bottom-center'

interface Rect { x: number; y: number; width: number; height: number }

let win: BrowserWindow | null = null
let ready = false
let wantVisible = false
let position: WatchHudPosition = 'top-right'
let userMoved = false
let programmedBounds: Rect | null = null
let screenHooked = false

function defaultBounds(width: number, height: number): Rect {
  const area = screen.getPrimaryDisplay().workArea
  if (position === 'bottom-center') {
    return {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height - 14),
      width, height
    }
  }
  return {
    x: Math.round(area.x + area.width - width - 14),
    y: Math.round(area.y + 12),
    width, height
  }
}

function intersectsDisplay(b: Rect): boolean {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea
    const w = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x)
    const h = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y)
    return w > 40 && h > 24
  })
}

function clampToDisplay(b: Rect): Rect {
  const a = screen.getDisplayMatching(b).workArea
  const width = Math.min(b.width, a.width)
  const height = Math.min(b.height, a.height)
  return {
    x: Math.round(Math.min(Math.max(b.x, a.x), a.x + a.width - width)),
    y: Math.round(Math.min(Math.max(b.y, a.y), a.y + a.height - height)),
    width, height
  }
}

function applyBounds(b: Rect): void {
  if (!win || win.isDestroyed()) return
  programmedBounds = b
  try { win.setBounds(b) } catch { /* ignore */ }
}

function placeWindow(): void {
  if (!win || win.isDestroyed()) return
  const cur = win.getBounds()
  const width = WATCH_HUD_WIDTH
  const height = WATCH_HUD_HEIGHT
  if (userMoved) {
    if (intersectsDisplay(cur)) {
      const clamped = clampToDisplay({ x: cur.x, y: cur.y, width, height })
      if (clamped.x !== cur.x || clamped.y !== cur.y || clamped.width !== cur.width || clamped.height !== cur.height) applyBounds(clamped)
      return
    }
    userMoved = false
  }
  applyBounds(defaultBounds(width, height))
}

function onDisplayChange(): void {
  if (!win || win.isDestroyed()) return
  placeWindow()
}

function removeScreenHooks(): void {
  if (!screenHooked) return
  screenHooked = false
  try {
    screen.removeListener('display-metrics-changed', onDisplayChange)
    screen.removeListener('display-added', onDisplayChange)
    screen.removeListener('display-removed', onDisplayChange)
  } catch { /* ignore */ }
}

function reveal(): void {
  if (!win || win.isDestroyed()) return
  wantVisible = true
  placeWindow()
  try { win.setAlwaysOnTop(true, 'floating') } catch { /* ignore */ }
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }) } catch { /* ignore */ }
  // Non-activating: never take focus away from the app the user is recording.
  win.showInactive()
}

function ensure(): BrowserWindow {
  if (win && !win.isDestroyed()) return win
  ready = false
  wantVisible = false
  userMoved = false
  programmedBounds = null
  const w = new BrowserWindow({
    width: WATCH_HUD_WIDTH,
    height: WATCH_HUD_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    acceptFirstMouse: true,
    type: process.platform === 'darwin' ? 'panel' : undefined,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  win = w
  markTrustedUi(w)
  try { w.setAlwaysOnTop(true, 'floating') } catch { /* ignore */ }
  try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }) } catch { /* ignore */ }
  try { w.setFullScreenable(false) } catch { /* ignore */ }

  const markReady = (): void => {
    if (win !== w || w.isDestroyed()) return
    if (ready) return
    ready = true
    if (wantVisible) reveal()
  }
  w.once('ready-to-show', markReady)
  w.webContents.once('did-finish-load', markReady)

  w.on('moved', () => {
    if (win !== w || w.isDestroyed()) return
    const b = w.getBounds()
    const p = programmedBounds
    if (p && Math.abs(b.x - p.x) <= 1 && Math.abs(b.y - p.y) <= 1) return
    userMoved = true
  })
  w.on('closed', () => {
    if (win === w) {
      win = null
      ready = false
      wantVisible = false
      userMoved = false
      programmedBounds = null
    }
    removeScreenHooks()
  })
  if (!screenHooked) {
    screenHooked = true
    screen.on('display-metrics-changed', onDisplayChange)
    screen.on('display-added', onDisplayChange)
    screen.on('display-removed', onDisplayChange)
  }
  loadRenderer(w, { view: 'watch-hud' }).catch((e) => log.error('watch HUD load failed', e))
  return w
}

/** Show the HUD without activating Nimbus. Creates the window on first use. */
export function showWatchHud(opts?: { position?: WatchHudPosition }): void {
  if (opts?.position === 'top-right' || opts?.position === 'bottom-center') {
    if (position !== opts.position) { position = opts.position; userMoved = false }
  }
  const w = ensure()
  wantVisible = true
  placeWindow()
  if (ready) reveal()
  else if (!w.webContents.isLoading()) reveal()
}

export function hideWatchHud(): void {
  wantVisible = false
  if (win && !win.isDestroyed()) {
    try { win.hide() } catch { /* ignore */ }
  }
}

/** Reposition / show / hide from main-process callers. */
export function updateWatchHud(opts?: { position?: WatchHudPosition; visible?: boolean }): void {
  if (opts?.position === 'top-right' || opts?.position === 'bottom-center') {
    if (position !== opts.position) { position = opts.position; userMoved = false }
  }
  if (opts?.visible === true) { showWatchHud(); return }
  if (opts?.visible === false) { hideWatchHud(); return }
  if (win && !win.isDestroyed()) placeWindow()
}

export function watchHudState(): { visible: boolean; position: WatchHudPosition } {
  const visible = Boolean(win && !win.isDestroyed() && win.isVisible())
  return { visible, position }
}

/** Focus the main window and open Settings → Desktop (Teach a workflow) for review. */
export function reviewWatchHud(_id?: string): void {
  hideWatchHud()
  try {
    showMainWindow()
    sendToMain({ id: 'open-settings-page', payload: 'desktop' }, { focus: true })
  } catch (e) {
    log.warn('watch HUD review failed', e)
  }
}

export function disposeWatchHud(): void {
  removeScreenHooks()
  if (win && !win.isDestroyed()) {
    try { win.destroy() } catch { /* ignore */ }
  }
  win = null
  ready = false
  wantVisible = false
}
