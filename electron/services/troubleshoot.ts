// Help > Troubleshooting actions, About, Check for Updates.
import { app, BrowserWindow, clipboard, dialog, session, shell } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { randomUUID } from 'crypto'
import type { AppConfig } from '../../shared/types'
import { getConfigSync } from '../store'
import { focusedMain, resetWindowPosition } from './windows'
import { logFilePath, tailLog } from './log'
import { updateConfig } from './appConfig'
import { wipeAppData } from './files'
import { checkForUpdatesNow, downloadUpdate } from './updater'

function parent(): BrowserWindow | undefined {
  return focusedMain() || undefined
}

async function box(opts: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  const p = parent()
  return p ? dialog.showMessageBox(p, opts) : dialog.showMessageBox(opts)
}

export function showLogs(): void {
  const f = logFilePath()
  if (fs.existsSync(f)) shell.showItemInFolder(f)
  else void shell.openPath(path.dirname(f))
}

export function installationId(): string {
  const f = path.join(app.getPath('userData'), 'installation-id')
  try {
    const v = fs.readFileSync(f, 'utf8').trim()
    if (v) return v
  } catch { /* create below */ }
  const id = randomUUID()
  try { fs.writeFileSync(f, id) } catch { /* read-only? */ }
  return id
}

export async function copyInstallationId(): Promise<void> {
  const id = installationId()
  clipboard.writeText(id)
  await box({ type: 'info', message: 'Installation ID copied', detail: id, buttons: ['OK'] })
}

export function redactedConfig(cfg: AppConfig): unknown {
  const c = JSON.parse(JSON.stringify(cfg)) as AppConfig
  for (const p of Object.values(c.providers)) if (p.apiKey) p.apiKey = '[redacted]'
  for (const s of c.capabilities.mcpServers) for (const k of Object.keys(s.env || {})) s.env[k] = '[redacted]'
  c.profile.name = c.profile.name ? '[omitted]' : ''
  c.yourNimbus.instructions = c.yourNimbus.instructions ? '[omitted ' + c.yourNimbus.instructions.length + ' chars]' : ''
  c.yourNimbus.memory.items = c.yourNimbus.memory.items.map(() => ({ id: '', text: '[omitted]', createdAt: 0 }))
  return c
}

export async function generateDiagnosticReport(): Promise<string> {
  const lines: string[] = []
  lines.push('Nimbus diagnostic report', 'Generated: ' + new Date().toISOString(), '')
  lines.push('App version: ' + app.getVersion(), 'Packaged: ' + app.isPackaged, 'Installation ID: ' + installationId())
  lines.push('Electron: ' + process.versions.electron, 'Chromium: ' + process.versions.chrome, 'Node: ' + process.versions.node, 'V8: ' + process.versions.v8)
  lines.push('OS: ' + os.type() + ' ' + os.release() + ' ' + os.arch(), 'CPUs: ' + os.cpus().length + ' x ' + (os.cpus()[0] || { model: '?' }).model)
  lines.push('Memory: ' + Math.round(os.totalmem() / 1048576) + ' MB total, ' + Math.round(os.freemem() / 1048576) + ' MB free')
  lines.push('Locale: ' + app.getLocale(), 'userData: ' + app.getPath('userData'), 'Logs: ' + app.getPath('logs'), '')
  try { lines.push('GPU feature status: ' + JSON.stringify(app.getGPUFeatureStatus())) } catch { /* unavailable */ }
  lines.push('', 'Config (API keys, env values, name, instructions and memory omitted):', JSON.stringify(redactedConfig(getConfigSync()), null, 2), '', '--- last log lines ---', tailLog(200))
  const dir = app.getPath('logs')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'nimbus-diagnostics-' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt')
  fs.writeFileSync(file, lines.join('\n'))
  shell.showItemInFolder(file)
  return file
}

export function doResetWindowPosition(): void {
  resetWindowPosition(focusedMain())
}

export function toggleDeveloperMode(): void {
  const w = focusedMain()
  if (!w) return
  if (w.webContents.isDevToolsOpened()) w.webContents.closeDevTools()
  else w.webContents.openDevTools({ mode: 'detach' })
}

export async function toggleHardwareAcceleration(): Promise<void> {
  const next = !getConfigSync().desktop.hardwareAcceleration
  await updateConfig((c) => { c.desktop.hardwareAcceleration = next })
  const r = await box({
    type: 'question',
    message: (next ? 'Hardware acceleration enabled' : 'Hardware acceleration disabled'),
    detail: 'Restart Nimbus for this change to take effect.',
    buttons: ['Restart Now', 'Later'],
    defaultId: 0,
    cancelId: 1
  })
  if (r.response === 0) { app.relaunch(); app.exit(0) }
}

export async function clearCacheAndRestart(): Promise<void> {
  try {
    await session.defaultSession.clearCache()
    await session.defaultSession.clearCodeCaches({})
    await session.defaultSession.clearStorageData({ storages: ['cachestorage', 'serviceworkers', 'shadercache'] })
  } catch { /* best effort */ }
  app.relaunch()
  app.exit(0)
}

export async function confirmResetAppData(): Promise<void> {
  const r = await box({
    type: 'warning',
    message: 'Reset all Nimbus app data?',
    detail: 'This deletes your settings, conversations, projects and memory on this Mac, then restarts Nimbus. It cannot be undone.',
    buttons: ['Reset and Restart', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  })
  if (r.response !== 0) return
  wipeAppData()
  app.relaunch()
  app.exit(0)
}

export async function checkForUpdates(): Promise<void> {
  const status = await checkForUpdatesNow()
  if (status.state === 'available') {
    const r = await box({
      type: 'info',
      message: 'A new version of Nimbus is available',
      detail: status.version ? 'Version ' + status.version + ' is available. Download it now?' : 'Download it now?',
      buttons: ['Download', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    if (r.response === 0) {
      const dl = await downloadUpdate()
      if (dl.state === 'downloaded') {
        await box({ type: 'info', message: 'Update downloaded', detail: 'Version ' + (dl.version || '') + ' is ready to install. Restart Nimbus from Settings → Desktop to install it.', buttons: ['OK'] })
      } else if (dl.state === 'error') {
        await box({ type: 'error', message: dl.message || 'Could not download the update.', detail: 'Nimbus ' + app.getVersion(), buttons: ['OK'] })
      }
    }
    return
  }
  if (status.state === 'error') {
    await box({ type: 'error', message: status.message || 'Could not check for updates.', detail: 'Nimbus ' + app.getVersion(), buttons: ['OK'] })
    return
  }
  if (status.state === 'not-available') {
    await box({ type: 'info', message: 'You are running the latest version', detail: 'Nimbus ' + app.getVersion(), buttons: ['OK'] })
    return
  }
  // checking/downloading/downloaded raced the dialog: report honestly, never claim 'latest'.
  await box({ type: 'info', message: status.message || 'Update check in progress…', detail: 'Nimbus ' + app.getVersion(), buttons: ['OK'] })
}

export function showAbout(): void {
  app.setAboutPanelOptions({
    applicationName: 'Nimbus',
    applicationVersion: app.getVersion(),
    version: 'Electron ' + process.versions.electron + ' · Chromium ' + process.versions.chrome,
    copyright: 'Copyright © 2026 Nimbus',
    credits: 'Node ' + process.versions.node + ' · V8 ' + process.versions.v8
  })
  app.showAboutPanel()
}
