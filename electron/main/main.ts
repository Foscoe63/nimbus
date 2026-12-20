import { app, session } from 'electron'
import fs from 'fs'
import path from 'path'
import { readConfigSync, loadConfig, getConfigSync, wipeConversationsIfEphemeral, loadConversations } from '../store'
import { checkpointRoot, pruneOrphans } from '../agent/checkpoints'
import { loadShellPath } from '../agent/env'
import { initLogging, log } from '../services/log'
import { createMainWindow, isTrustedUiWebContents, mainWindows, sendToMain, showMainWindow } from '../services/windows'
import { applySideEffects } from '../services/appConfig'
import { initMenu } from '../menu'
import { registerIpc } from './ipc'
import { registerArtifactLibScheme, registerArtifactLibProtocol } from './ipcArtifactLibs'
import { artifactPreviewPermissionAllowedAny, isArtifactPreviewUrl } from './ipcArtifactRuntime'
import { registerRendererScheme, handleRendererProtocol } from './rendererProtocol'
import { deepLinksReady, findDeepLink, handleDeepLink, registerProtocol } from '../services/deeplink'
import { enqueueOpenFile, flushOpenFiles, isImportableFile } from '../services/openImport'
import { initPower } from '../services/power'
import { disposeQuick } from '../services/quick'
import { disposeDictationHud } from '../services/dictationHud'
import { initChromeBridge } from '../services/chromeBridge'
import { syncQuickActions } from '../services/quickAction'
import { closeAllTerminals } from '../services/terminal'
import { stopMlxServer } from '../services/mlx'
import { initAgentHost, shutdownAgents, startMcpFromConfig } from '../services/agentHost'
import { initMods, shutdownMods } from '../services/modsGlue'
import { initRoutines } from '../services/routines'
import { rebuildConversationIndexAsync } from '../services/searchIndex'
import { terminateWorkerPools } from '../services/workerPool'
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
    delete (webPreferences as { webpreferences?: string }).webpreferences
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    webPreferences.allowRunningInsecureContent = false
    webPreferences.webviewTag = false
    webPreferences.plugins = false
    if (!/^(https?:|about:|file:)/i.test(params.src || 'about:blank')) e.preventDefault()
  })
  if (contents.getType() === 'webview') {
    // links that want a new window navigate the guest itself instead
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void contents.loadURL(url)
      return { action: 'deny' }
    })
    contents.on('will-navigate', (e, url) => {
      if (!/^(https?:|about:|file:|data:|blob:)/i.test(url)) e.preventDefault()
    })
  }
})

// --- renderer permissions: first-party UI windows only, audio-only media, no device access by default.
// Artifact previews may use device capabilities only after the per-artifact grant was recorded.
type PermissionDetails = { mediaTypes?: string[]; mediaType?: string; requestingUrl?: string; securityOrigin?: string }
function allowRendererPermission(wc: Electron.WebContents | null, permission: string, details?: PermissionDetails, requestUrl?: string): boolean {
  const urls = [requestUrl, details?.requestingUrl, details?.securityOrigin, wc?.getURL()]
  if (urls.some((u) => isArtifactPreviewUrl(u))) {
    const mediaTypes = details?.mediaTypes || (details?.mediaType ? [details.mediaType] : undefined)
    return artifactPreviewPermissionAllowedAny(urls, permission, mediaTypes ? { mediaTypes } : undefined)
  }
  if (!wc || !isTrustedUiWebContents(wc.id)) return false
  if (permission === 'media') {
    const types = details?.mediaTypes || []
    return types.length === 0 || (types.includes('audio') && !types.includes('video'))
  }
  // Nimbus uses native menus/tray notifications; clipboard writes are allowed for first-party UI copy buttons.
  return permission === 'fullscreen' || permission === 'clipboard-sanitized-write'
}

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
  stopMlxServer()
  closeAllTerminals()
  shutdownAgents()
  void shutdownMods()
  disposeQuick()
  disposeDictationHud()
  void terminateWorkerPools()
})

registerProtocol()
registerArtifactLibScheme()
registerRendererScheme()

app.whenReady().then(async () => {
  // Voice dictation: grant microphone access to our own UI windows only (audio, never video); deny everything else.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(allowRendererPermission(wc, permission, details as PermissionDetails | undefined))
  })
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => {
    return allowRendererPermission(wc, permission, details as PermissionDetails | undefined, origin)
  })
  registerIpc()
  registerArtifactLibProtocol()
  handleRendererProtocol()
  const cfg = await loadConfig()
  // Rewind checkpoints of long-deleted sessions are not needed any more
  void loadConversations().then((cs) => { pruneOrphans(checkpointRoot(), cs.map((c) => c.id), 14 * 86400000); void rebuildConversationIndexAsync(cs) }).catch(() => undefined)
  // resolve the login-shell PATH in the background (needed by git/gh/rg/MCP when launched from Finder)
  void loadShellPath().then((p) => log.info('login shell PATH', p ? 'resolved' : 'unavailable'))
  initPower()
  initAgentHost()
  initMods()
  initRoutines()
  initMenu()
  createMainWindow()
  applySideEffects(cfg)
  try { syncQuickActions() } catch { /* services are best effort */ }
  startMcpFromConfig()
  flushOpenFiles()
  deepLinksReady()
  // Chrome bridge is opt-in: never touch Chrome's NativeMessagingHosts directory unless the user enabled it.
  if (cfg.capabilities?.chromeBridge) void initChromeBridge().catch((e) => log.warn('chrome bridge init failed', e))
})
