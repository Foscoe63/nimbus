// App updates via electron-updater (generic feed). Manual download/install only:
// autoDownload and autoInstallOnAppQuit stay off so the user (or Settings) drives
// every step. Config is read fresh on each check/download so feed/auto-check
// changes in Settings take effect without a restart.
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { AppConfig } from '../../shared/types'
import { currentConfig } from './appConfig'
import { broadcast } from './windows'
import { log } from './log'

export const DEFAULT_UPDATE_FEED_URL = 'https://github.com/Foscoe63/nimbus/releases/latest/download'

export type UpdaterState = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error'

export interface UpdaterStatus {
  state: UpdaterState
  version?: string
  percent?: number
  message?: string
}

export interface UpdaterDeps {
  getConfig?: () => AppConfig
}

let getConfig: () => AppConfig = () => currentConfig()
let periodicTimer: NodeJS.Timeout | null = null
let status: UpdaterStatus = { state: 'idle' }
let wired = false
let initialized = false

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function setStatus(patch: UpdaterStatus): UpdaterStatus {
  status = { ...status, ...patch }
  // Strip undefined keys we explicitly cleared so stale version/percent don't linger.
  if (patch.version === undefined && 'version' in patch) delete status.version
  if (patch.percent === undefined && 'percent' in patch) delete status.percent
  if (patch.message === undefined && 'message' in patch) delete status.message
  try { broadcast('updater:status', { ...status }) } catch { /* no windows yet */ }
  return { ...status }
}

export function getUpdaterStatus(): UpdaterStatus {
  return { ...status }
}

/** Feed base URL: configured value (full latest-mac.yml path tolerated) or the GitHub default. */
export function resolveFeedUrl(raw?: string): string {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return DEFAULT_UPDATE_FEED_URL
  let url = trimmed
  if (/\/latest-mac\.yml$/i.test(url)) url = url.replace(/\/latest-mac\.yml$/i, '')
  else if (/\/latest\.yml$/i.test(url)) url = url.replace(/\/latest\.yml$/i, '')
  return url.replace(/\/+$/, '')
}

function desktopCfg(): AppConfig['desktop'] {
  try {
    return getConfig().desktop
  } catch {
    return { updateFeedUrl: '', autoCheckUpdates: false } as AppConfig['desktop']
  }
}

export function applyFeedConfig(): string {
  const url = resolveFeedUrl(desktopCfg().updateFeedUrl)
  try {
    autoUpdater.setFeedURL({ provider: 'generic', url })
  } catch (err) {
    log.warn('updater setFeedURL failed', err)
  }
  return url
}

function wire(): void {
  if (wired) return
  wired = true
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.logger = {
    info: (...a: unknown[]) => log.info('[updater]', ...a),
    warn: (...a: unknown[]) => log.warn('[updater]', ...a),
    error: (...a: unknown[]) => log.error('[updater]', ...a)
  }
  applyFeedConfig()
  autoUpdater.on('checking-for-update', () => {
    setStatus({ state: 'checking', version: undefined, percent: undefined, message: undefined })
  })
  autoUpdater.on('update-available', (info) => {
    setStatus({ state: 'available', version: info.version, percent: undefined, message: 'Version ' + info.version + ' is available.' })
    if (desktopCfg().autoDownloadUpdates) void downloadUpdate()
  })
  autoUpdater.on('update-not-available', (info) => {
    setStatus({ state: 'not-available', version: info.version || app.getVersion(), percent: undefined, message: 'You are running the latest version' })
  })
  autoUpdater.on('download-progress', (info) => {
    setStatus({ state: 'downloading', percent: Math.round(info.percent) })
  })
  autoUpdater.on('update-downloaded', (event) => {
    autoUpdater.autoInstallOnAppQuit = Boolean(desktopCfg().autoDownloadUpdates)
    setStatus({ state: 'downloaded', version: event.version, percent: 100, message: 'Version ' + event.version + ' has been downloaded and is ready to install.' })
  })
  autoUpdater.on('update-cancelled', () => {
    setStatus({ state: 'idle', percent: undefined, message: 'Update download cancelled.' })
  })
  autoUpdater.on('error', (err) => {
    log.error('[updater] error', err)
    setStatus({ state: 'error', message: 'Could not check for updates: ' + errText(err) })
  })
}

/**
 * One-time wiring. Called from registerIpc (main.ts is off-limits for this lane);
 * registerIpc runs inside app.whenReady, so the ~6s silent check is ~6s after ready.
 */
export function initUpdater(deps?: UpdaterDeps): UpdaterStatus {
  if (deps?.getConfig) getConfig = deps.getConfig
  wire()
  if (initialized) return getUpdaterStatus()
  initialized = true
  try {
    if (desktopCfg().autoCheckUpdates && app.isPackaged) {
      setTimeout(() => { void checkForUpdatesNow() }, 6000)
      if (periodicTimer) clearInterval(periodicTimer)
      periodicTimer = setInterval(() => { void checkForUpdatesNow() }, 6 * 60 * 60 * 1000)
      periodicTimer.unref?.()
    }
  } catch { /* config unreadable: no silent check */ }
  return getUpdaterStatus()
}

function ensureReady(): void {
  wire()
  initialized = true
}

export async function checkForUpdatesNow(): Promise<UpdaterStatus> {
  ensureReady()
  applyFeedConfig()
  if (!app.isPackaged) {
    return setStatus({ state: 'error', message: 'Updates are only available in the packaged app (this is a development build).' })
  }
  if (status.state === 'downloading') return getUpdaterStatus()
  setStatus({ state: 'checking', percent: undefined, message: undefined })
  try {
    const result = await autoUpdater.checkForUpdates()
    if (!result) {
      if (status.state === 'checking') {
        return setStatus({ state: 'error', message: 'Update check could not run. Check the update feed URL in Settings → Desktop.' })
      }
      return getUpdaterStatus()
    }
    // Event handlers normally set the status during the check; fill in if still 'checking'.
    if (status.state === 'checking') {
      if (result.isUpdateAvailable) {
        return setStatus({ state: 'available', version: result.updateInfo.version, message: 'Version ' + result.updateInfo.version + ' is available.' })
      }
      return setStatus({ state: 'not-available', version: result.updateInfo.version || app.getVersion(), message: 'You are running the latest version' })
    }
    return getUpdaterStatus()
  } catch (err) {
    log.error('[updater] check failed', err)
    return setStatus({ state: 'error', message: 'Could not check for updates: ' + errText(err) })
  }
}

export async function downloadUpdate(): Promise<UpdaterStatus> {
  ensureReady()
  applyFeedConfig()
  if (!app.isPackaged) {
    return setStatus({ state: 'error', message: 'Updates are only available in the packaged app (this is a development build).' })
  }
  if (getUpdaterStatus().state === 'downloaded') return getUpdaterStatus()
  if (getUpdaterStatus().state !== 'available') {
    return setStatus({ state: 'error', message: 'No update is available to download. Check for updates first.' })
  }
  setStatus({ state: 'downloading', percent: 0, message: undefined })
  try {
    await autoUpdater.downloadUpdate()
    if (getUpdaterStatus().state === 'downloading') {
      return setStatus({ state: 'error', message: 'The update download did not finish. Try again.' })
    }
    return getUpdaterStatus()
  } catch (err) {
    log.error('[updater] download failed', err)
    // Preserve a 'downloaded' state set by the event handler racing the rejection.
    if (getUpdaterStatus().state === 'downloaded') return getUpdaterStatus()
    return setStatus({ state: 'error', message: 'Could not download the update: ' + errText(err) })
  }
}

export function quitAndInstallUpdate(): UpdaterStatus {
  ensureReady()
  if (!app.isPackaged) {
    return setStatus({ state: 'error', message: 'Updates are only available in the packaged app (this is a development build).' })
  }
  if (getUpdaterStatus().state !== 'downloaded') {
    return setStatus({ state: 'error', message: 'No downloaded update is ready to install.' })
  }
  autoUpdater.quitAndInstall()
  return getUpdaterStatus()
}
