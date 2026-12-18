// Native application menu. UI-affecting items are forwarded to the renderer as MenuAction over 'menu:action'.
import { app, BrowserWindow, dialog, Menu, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { accelFor } from '../shared/shortcuts'
import { getConfigSync } from './store'
import { createMainWindow, focusedMain, mainWindows, onWindowStateChange, sendToMain, showMainWindow, uiStateFor } from './services/windows'
import { updateConfig } from './services/appConfig'
import { URLS } from './constants'
import * as ts from './services/troubleshoot'
import { makeMenuT, resolveMenuLocale } from './services/i18n'

const accelCache = new Map<string, string>()
function safeAccel(a: string): string | undefined {
  if (!a) return undefined
  const hit = accelCache.get(a)
  if (hit !== undefined) return hit || undefined
  let ok = a
  try { Menu.buildFromTemplate([{ label: 'x', accelerator: a }]) } catch { ok = '' }
  accelCache.set(a, ok)
  return ok || undefined
}

function zoomBy(delta: number | 'reset'): void {
  void updateConfig((c) => {
    const cur = Number(c.appearance.zoom) || 100
    c.appearance.zoom = delta === 'reset' ? 100 : Math.min(150, Math.max(75, Math.round((cur + delta) / 10) * 10))
  })
}

async function openFileDialog(kind: 'file' | 'folder'): Promise<void> {
  const win = focusedMain()
  const opts: Electron.OpenDialogOptions = { properties: kind === 'file' ? ['openFile'] : ['openDirectory', 'createDirectory'] }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (r.canceled || !r.filePaths[0]) return
  sendToMain({ id: kind === 'file' ? 'open-file' : 'open-folder', payload: { path: r.filePaths[0] } })
}

export function buildMenu(): Menu {
  const cfg = getConfigSync()
  const t = makeMenuT(resolveMenuLocale(cfg.desktop.locale ?? '', app.getLocale()))
  const sc = cfg.desktop.shortcuts
  const win = focusedMain()
  const ui = uiStateFor(win)
  const acc = (id: string): string | undefined => safeAccel(accelFor(id, sc))
  const act = (id: string, label: string, extra?: Partial<MenuItemConstructorOptions>): MenuItemConstructorOptions => ({
    label,
    accelerator: acc(id),
    click: () => sendToMain({ id }),
    ...extra
  })
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  const devOpen = Boolean(win && !win.isDestroyed() && win.webContents.isDevToolsOpened())
  const hw = cfg.desktop.hardwareAcceleration

  const zoomInDefault = accelFor('zoom-in', sc) === 'CommandOrControl+Plus'
  const template: MenuItemConstructorOptions[] = [
    {
      label: t('menu.app', 'Nimbus'),
      submenu: [
        { label: t('menu.about', 'About Nimbus'), click: () => ts.showAbout() },
        sep,
        act('settings', t('menu.settings', 'Settings\u2026')),
        { label: t('menu.checkForUpdates', 'Check for Updates\u2026'), click: () => void ts.checkForUpdates() },
        sep,
        { role: 'services' },
        sep,
        { role: 'hide', label: t('menu.hideNimbus', 'Hide Nimbus') },
        { role: 'hideOthers' },
        { role: 'unhide' },
        sep,
        { role: 'quit', label: t('menu.quitNimbus', 'Quit Nimbus') }
      ]
    },
    {
      label: t('menu.file', 'File'),
      submenu: [
        act('new-chat', ui.mode === 'code' ? t('menu.newSession', 'New Session') : t('menu.newChat', 'New Chat')),
        { label: t('menu.newWindow', 'New Window'), accelerator: acc('new-window'), click: () => { createMainWindow() } },
        act('new-side-chat', t('menu.newSideChat', 'New Side Chat')),
        sep,
        { label: 'New Project\u2026', click: () => sendToMain({ id: 'new-project' }) },
        sep,
        { label: t('menu.openFile', 'Open File\u2026'), accelerator: acc('open-file'), click: () => void openFileDialog('file') },
        { label: t('menu.openFolder', 'Open Folder\u2026'), accelerator: acc('open-folder'), click: () => void openFileDialog('folder') },
        act('reopen-closed-session', 'Reopen Closed Session'),
        sep,
        { role: 'close', label: t('menu.closeWindow', 'Close Window') },
        { label: 'Close All', accelerator: 'Alt+CommandOrControl+W', click: () => { for (const w of BrowserWindow.getAllWindows()) w.close() } }
      ]
    },
    {
      label: t('menu.edit', 'Edit'),
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        sep,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
        sep,
        {
          label: 'Find',
          submenu: [
            act('find', t('menu.findItem', 'Find\u2026')),
            act('find-next', t('menu.findNext', 'Find Next')),
            act('find-prev', t('menu.findPrevious', 'Find Previous')),
            sep,
            act('find-in-files', 'Find in Files\u2026')
          ]
        }
        // macOS appends "Start Dictation…" and "Emoji & Symbols" to a menu titled "Edit" automatically.
      ]
    },
    {
      label: t('menu.view', 'View'),
      submenu: [
        act('palette', t('menu.commandPalette', 'Command Palette\u2026')),
        act('toggle-sidebar', ui.sidebarOpen ? t('menu.hideSidebar', 'Hide Sidebar') : t('menu.showSidebar', 'Show Sidebar')),
        act('toggle-side-panel', ui.sidePanelOpen ? t('menu.hideSidePanel', 'Hide Side Panel') : t('menu.showSidePanel', 'Show Side Panel')),
        sep,
        act('show-changes', 'Show Changes'),
        act('show-browser', 'Show Browser'),
        act('show-files', 'Show Files'),
        act('show-terminal', 'Show Terminal'),
        act('show-side-chat', 'Show Side Chat'),
        act('close-pane', 'Close Pane'),
        sep,
        { label: t('menu.actualSize', 'Actual Size'), accelerator: acc('zoom-reset'), click: () => zoomBy('reset') },
        { label: t('menu.zoomIn', 'Zoom In'), accelerator: acc('zoom-in'), click: () => zoomBy(10) },
        // "⌘+" needs Shift on most layouts; also bind the plain "=" key.
        ...(zoomInDefault ? [{ label: t('menu.zoomIn', 'Zoom In'), accelerator: 'CommandOrControl+=', visible: false, click: () => zoomBy(10) } as MenuItemConstructorOptions] : []),
        { label: t('menu.zoomOut', 'Zoom Out'), accelerator: acc('zoom-out'), click: () => zoomBy(-10) },
        sep,
        { label: t('menu.reload', 'Reload'), accelerator: 'CommandOrControl+R', click: () => { const w = focusedMain(); if (w) w.webContents.reload() } },
        sep,
        { role: 'togglefullscreen', label: 'Enter Full Screen' }
      ]
    },
    {
      label: t('menu.go', 'Go'),
      submenu: [
        act('go-back', t('menu.back', 'Back')),
        act('go-forward', t('menu.forward', 'Forward')),
        sep,
        act('go-chat', 'Chat', { type: 'checkbox', checked: ui.mode === 'chat' }),
        act('go-code', 'Code', { type: 'checkbox', checked: ui.mode === 'code' }),
        sep,
        act('prev-session', 'Previous Session'),
        act('next-session', 'Next Session'),
        act('next-waiting-session', 'Next Waiting Session'),
        sep,
        act('search', t('menu.search', 'Search\u2026'))
      ]
    },
    {
      label: t('menu.window', 'Window'),
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        sep,
        { label: t('menu.showMainWindow', 'Show Main Window'), click: () => { showMainWindow() } },
        sep,
        { role: 'front', label: t('menu.bringAllToFront', 'Bring All to Front') }
      ]
    },
    {
      label: t('menu.help', 'Help'),
      role: 'help',
      submenu: [
        { label: t('menu.nimbusHelp', 'Nimbus Help'), click: () => void shell.openExternal(URLS.help) },
        act('keyboard-shortcuts', t('menu.keyboardShortcuts', 'Keyboard Shortcuts')),
        { label: t('menu.viewChangelog', 'View Changelog'), click: () => void shell.openExternal(URLS.changelog) },
        sep,
        {
          label: 'Troubleshooting',
          submenu: [
            { label: 'Show Logs in Finder', click: () => ts.showLogs() },
            { label: 'Copy Installation ID', click: () => void ts.copyInstallationId() },
            { label: 'Generate Diagnostic Report', click: () => void ts.generateDiagnosticReport() },
            sep,
            { label: 'Reset Window Position', click: () => ts.doResetWindowPosition() },
            { label: devOpen ? 'Disable Developer Mode' : 'Enable Developer Mode\u2026', click: () => ts.toggleDeveloperMode() },
            { label: hw ? 'Disable Hardware Acceleration' : 'Enable Hardware Acceleration', click: () => void ts.toggleHardwareAcceleration() },
            sep,
            { label: 'Clear Cache and Restart', click: () => void ts.clearCacheAndRestart() },
            { label: 'Reset App Data\u2026', click: () => void ts.confirmResetAppData() }
          ]
        },
        sep,
        { label: t('menu.getSupport', 'Get Support'), click: () => void shell.openExternal(URLS.support) },
        { label: t('menu.sendFeedback', 'Send Feedback\u2026'), click: () => void shell.openExternal(URLS.feedback) },
        sep,
        { label: 'Usage Policy', click: () => void shell.openExternal(URLS.usagePolicy) },
        { label: 'Privacy Policy', click: () => void shell.openExternal(URLS.privacy) },
        { label: 'Terms of Service', click: () => void shell.openExternal(URLS.terms) }
      ]
    }
  ]
  return Menu.buildFromTemplate(template)
}

let rebuildTimer: NodeJS.Timeout | null = null
/** Debounced: focus/UI-state/config changes can arrive in bursts. */
export function rebuildMenu(): void {
  if (rebuildTimer) return
  rebuildTimer = setTimeout(() => {
    rebuildTimer = null
    try { Menu.setApplicationMenu(buildMenu()) } catch (e) { console.error('menu build failed', e) }
  }, 30)
}

export function initMenu(): void {
  onWindowStateChange(rebuildMenu)
  Menu.setApplicationMenu(buildMenu())
  void app
  void mainWindows
}
