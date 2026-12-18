import { app, BrowserWindow, session } from 'electron'
import fs from 'fs'
import path from 'path'
import { readConfigSync, loadConfig, getConfigSync, wipeConversationsIfEphemeral, loadConversations } from '../store'
import { checkpointRoot, pruneOrphans } from '../agent/checkpoints'
import { loadShellPath } from '../agent/env'
import { initLogging, log } from '../services/log'
import { createMainWindow, mainWindows, sendToMain, showMainWindow } from '../services/windows'
import { applySideEffects } from '../services/appConfig'
import { initMenu } from '../menu'
import { registerIpc } from './ipc'
import { deepLinksReady, findDeepLink, handleDeepLink, registerProtocol } from '../services/deeplink'
import { enqueueOpenFile, flushOpenFiles, isImportableFile } from '../services/openImport'
import { initPower } from '../services/power'
import { disposeQuick } from '../services/quick'
import { disposeDictationHud } from '../services/dictationHud'
import { initChromeBridge } from '../services/chromeBridge'
import { closeAllTerminals } from '../services/terminal'
import { initAgentHost, shutdownAgents, startMcpFromConfig } from '../services/agentHost'
import { initMods, shutdownMods } from '../services/modsGlue'
import { initRoutines } from '../services/routines'
import { rebuildConversationIndex } from '../services/searchIndex'
import { APP_PROTOCOL } from '../constants'

// Settings > Desktop app > Hardware acceleration. Must be decided before the app is ready.
try {
  const early = readConfigSync()
  if (early && early.desktop && early.desktop.hardwareAcceleration === false) app.disableHardwareAcceleration()
} catch { /* keep defaults */ }

initLogging()

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
  process.exit(0)
}

// --- deep links: must be wired before 'ready' (macOS delivers open-url early)
app.on('open-url', (e, url) => {
  e.preventDefault()
  handleDeepLink(url)
})
app.on('second-instance', (_e, argv) => {
  showMainWindow()
  const link = findDeepLink(argv)
  if (link) handleDeepLink(link)
  for (const a of argv || []) if (isImportableFile(a)) enqueueOpenFile(a)
})
// --- extension bundles (.skill / .mcpb / .dxt / .nimbus) opened from Finder
const OPEN_DOC = /\.(pdf|docx|pptx|xlsx|epub)$/i
function openDocOrImport(filePath: string): void {
  if (isImportableFile(filePath)) { enqueueOpenFile(filePath); return }
  if (OPEN_DOC.test(filePath)) {
    const send = (): void => sendToMain({ id: 'open-file', payload: filePath }, { focus: true })
    if (mainWindows().length) send()
    else app.whenReady().then(() => setTimeout(send, 600))
  }
}
app.on('open-file', (e, filePath) => {
  e.preventDefault()
  openDocOrImport(filePath)
})
for (const a of process.argv.slice(1)) openDocOrImport(a)
{
  const first = process.argv.find((a) => a.startsWith(APP_PROTOCOL + '://'))
  if (first) handleDeepLink(first)
}

// --- downloads: "Ask where to save downloads"
app.on('session-created', (s) => {
  s.on('will-download', (_e, item) => {
    if (getConfigSync().desktop.askWhereToSave) return // default behaviour shows the save dialog
    const dir = app.getPath('downloads')
    const ext = path.extname(item.getFilename())
    const stem = path.basename(item.getFilename(), ext)
    let target = path.join(dir, item.getFilename())
    for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, stem + ' (' + i + ')' + ext)
    item.setSavePath(target)
  })
})

// --- webview (Browser pane) hardening
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e, webPreferences, params) => {
    delete (webPreferences as { preload?: string }).preload
    delete (webPreferences as { preloadURL?: string }).preloadURL
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    if (!/^(https?:|about:|file:)/i.test(params.src || 'about:blank')) e.preventDefault()
  })
  if (contents.getType() === 'webview') {
    // links that want a new window navigate the guest itself instead
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void contents.loadURL(url)
      return { action: 'deny' }
    })
  }
})

app.on('window-all-closed', () => {
  // macOS: stay alive in the Dock / menu bar
  if (process.platform !== 'darwin') app.quit()
})
app.on('activate', () => {
  if (mainWindows().length === 0) createMainWindow()
  else showMainWindow()
})
app.on('before-quit', () => {
  wipeConversationsIfEphemeral()
  closeAllTerminals()
  shutdownAgents()
  void shutdownMods()
  disposeQuick()
  disposeDictationHud()
})

registerProtocol()

app.whenReady().then(async () => {
  // Voice dictation: grant microphone access to our own windows only (audio, never video).
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (permission !== 'media') { callback(true); return }
    const types = (details as { mediaTypes?: string[] } | undefined)?.mediaTypes || []
    callback(types.length === 0 || (types.includes('audio') && !types.includes('video')))
  })
  registerIpc()
  const cfg = await loadConfig()
  // Rewind checkpoints of long-deleted sessions are not needed any more
  void loadConversations().then((cs) => { pruneOrphans(checkpointRoot(), cs.map((c) => c.id), 14 * 86400000); rebuildConversationIndex(cs) }).catch(() => undefined)
  // resolve the login-shell PATH in the background (needed by git/gh/rg/MCP when launched from Finder)
  void loadShellPath().then((p) => log.info('login shell PATH', p ? 'resolved' : 'unavailable'))
  initPower()
  initAgentHost()
  initMods()
  initRoutines()
  initMenu()
  createMainWindow()
  applySideEffects(cfg)
  startMcpFromConfig()
  flushOpenFiles()
  deepLinksReady()
  void initChromeBridge().catch((e) => log.warn('chrome bridge init failed', e))
  void BrowserWindow
  void session
})
