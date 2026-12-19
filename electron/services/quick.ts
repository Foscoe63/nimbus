// Quick Entry: small frameless always-on-top prompt window + its global shortcut.
import { app, BrowserWindow, globalShortcut, screen } from 'electron'
import fs from 'fs'
import type { AppConfig } from '../../shared/types'
import { loadRenderer, preloadPath, backgroundFor, sendToMain, markTrustedUi } from './windows'
import { getConfigSync } from '../store'
import { log } from './log'
import { startOptionDoubleTap, stopOptionDoubleTap } from './globalInput'
import { captureFrontFile } from './frontFile'
import { capturePrimaryScreen } from './browserDriver'
export async function captureQuickScreenshot(): Promise<string | null> { const s = await capturePrimaryScreen(); return s ? 'data:' + s.mime + ';base64,' + s.data : null }

let win: BrowserWindow | null = null
let registered = ''
let frontFile: { path: string; at: number } | null = null

/** File open in the app that was frontmost when Quick Entry was invoked (valid for 20 s). */
export function getFrontFile(): string | null {
  if (!frontFile) return null
  if (Date.now() - frontFile.at > 20000) return null
  try { return fs.existsSync(frontFile.path) ? frontFile.path : null } catch { return null }
}

function captureFront(): Promise<void> {
  return captureFrontFile().then((p) => { if (p) frontFile = { path: p, at: Date.now() } }).catch(() => undefined)
}

function ensure(): BrowserWindow {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    width: 640,
    height: 84,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    hasShadow: true,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { preload: preloadPath(), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  })
  markTrustedUi(win)
  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.on('blur', () => { if (win && !win.isDestroyed() && win.isVisible()) win.hide() })
  win.on('closed', () => { win = null })
  loadRenderer(win, { view: 'quick' }).catch((e) => log.error('quick window load failed', e))
  void backgroundFor
  return win
}

function place(w: BrowserWindow): void {
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { x, y, width, height } = d.workArea
  const [ww, wh] = w.getSize()
  w.setPosition(Math.round(x + (width - ww) / 2), Math.round(y + height * 0.28 - wh / 2))
}

export function toggleQuick(forceShow = false): void {
  const w = ensure()
  if (w.isVisible() && !forceShow) { w.hide(); return }
  const show = (): void => { place(w); w.show(); w.focus(); w.webContents.focus() }
  if (forceShow) { show(); return }
  // Grab the frontmost app's open file BEFORE our window steals focus; never wait more than 180 ms.
  const cap = captureFront()
  const timeout = new Promise<void>((r) => setTimeout(r, 180))
  void Promise.race([cap, timeout]).finally(show)
}

export function hideQuick(): void {
  if (win && !win.isDestroyed()) win.hide()
}

export function quickWebContentsId(): number | null {
  return win && !win.isDestroyed() ? win.webContents.id : null
}

export function submitQuick(prompt: string, file?: string, image?: string): void {
  hideQuick()
  const text = (prompt || '').trim()
  const attach = file && fs.existsSync(file) ? file : ''
  if (!text && !attach && !image) return
  sendToMain({ id: 'quick-submit', payload: { prompt: text, file: attach, image: image || '' } }, { focus: true })
}

/**
 * Global shortcut. Electron cannot observe a double-tap of a modifier key (no key-up/down events for bare modifiers
 * outside our own windows), so the reference app's "tap Option twice" is approximated by registering Alt+Space.
 */
export function acceleratorFor(choice: AppConfig['desktop']['quickShortcut']): string {
  switch (choice) {
    case 'cmd-shift-space': return 'CommandOrControl+Shift+Space'
    case 'ctrl-space': return 'Control+Space'
    case 'option-twice': return 'Alt+Space'
    default: return ''
  }
}

function registerFallback(acc: string): void {
  if (registered) { try { globalShortcut.unregister(registered) } catch { /* ignore */ } registered = '' }
  if (!acc) return
  try {
    if (globalShortcut.register(acc, () => toggleQuick())) registered = acc
    else log.warn('Could not register quick entry shortcut', acc)
  } catch (e) {
    log.warn('Quick entry shortcut error', e)
  }
}

export function syncQuickShortcut(cfg: AppConfig): void {
  const choice = cfg.desktop.quickShortcut
  const acc = acceleratorFor(choice)
  if (choice === 'option-twice' && process.platform === 'darwin') {
    // Prefer the real Option double-tap via a native event tap. If Accessibility is not granted,
    // fall back to Alt+Space so Quick Entry still works.
    stopOptionDoubleTap()
    void startOptionDoubleTap(() => toggleQuick()).then((ok) => {
      if (ok) {
        if (registered) { try { globalShortcut.unregister(registered) } catch { /* ignore */ } registered = '' }
      } else {
        registerFallback('Alt+Space')
      }
    })
    return
  }
  stopOptionDoubleTap()
  if (acc === registered) return
  registerFallback(acc)
}

export function disposeQuick(): void {
  stopOptionDoubleTap()
  try { globalShortcut.unregisterAll() } catch { /* ignore */ }
  registered = ''
}
void app
void getConfigSync
