// Device control IPC (iOS Simulator depth + Android emulator depth). Registered from electron/main/ipc.ts.
import type { IpcMain } from 'electron'
import {
  simAppearanceGet, simAppearanceSet, simBuild, simBuildRun, simCreateDevice, simDeleteDevice, simGetAppContainer, simListApps,
  simListDeviceTypes, simListRuntimes, simPushNotification, simResetDevice, simStatusBar, simStatusBarList
} from '../agent/simulator'
import {
  simIdbStatus, simLongPress, simPinch, simPressKey, simScroll, simSwipe, simTap, simTypeText, simUiDescribe, simUiInfo, simWindows
} from '../services/simInteraction'
import {
  androidAppPackages, androidBuild, androidBuildRun, androidCreateAvd, androidCurrentFocus, androidDeleteAvd, androidInstall,
  androidInstalledImages, androidKeyEvent, androidLaunch, androidListAvds, androidOpenUrl, androidResetAvd, androidScreenshot,
  androidStartAvd, androidStop, androidSwipe, androidTap, androidText, androidUiHierarchy
} from '../services/android'
import { androidAvailableImages, androidSdkInstall, androidSdkStatus, type AndroidInstallProgress } from '../services/androidSetup'

export function registerDevicesIpc(ipcMain: IpcMain): void {
  const h = ipcMain.handle.bind(ipcMain)

  // ---- iOS Simulator extras (existing sim:* boot/install/etc live in ipc.ts) ----
  h('sim:idb-status', (_e, udid?: string) => simIdbStatus(udid ? String(udid) : undefined))
  h('sim:ui-describe', (_e, udid: string, opts?: { maxElements?: number }) => simUiDescribe(String(udid || ''), { maxElements: opts?.maxElements ? Number(opts.maxElements) : undefined }))
  h('sim:runtimes', () => simListRuntimes())
  h('sim:device-types', () => simListDeviceTypes())
  h('sim:create', (_e, opts: { name?: string; deviceType?: string; runtime?: string }) => simCreateDevice(String(opts?.name || ''), String(opts?.deviceType || ''), String(opts?.runtime || '')))
  h('sim:delete', (_e, udid: string) => simDeleteDevice(String(udid || '')))
  h('sim:reset', (_e, udid: string) => simResetDevice(String(udid || '')))
  h('sim:ui', (_e, udid: string, opts?: { includeImage?: boolean }) => simUiInfo(String(udid || ''), { includeImage: opts?.includeImage !== false }))
  h('sim:windows', (_e, udid?: string) => simWindows(udid ? String(udid) : undefined))
  h('sim:tap', (_e, udid: string, x: number, y: number, opts?: SimOpts) => simTap(String(udid || ''), Number(x), Number(y), normOpts(opts)))
  h('sim:long-press', (_e, udid: string, x: number, y: number, opts?: SimOpts) => simLongPress(String(udid || ''), Number(x), Number(y), normOpts(opts)))
  h('sim:swipe', (_e, udid: string, x1: number, y1: number, x2: number, y2: number, opts?: SimOpts) => simSwipe(String(udid || ''), Number(x1), Number(y1), Number(x2), Number(y2), normOpts(opts)))
  h('sim:scroll', (_e, udid: string, x: number, y: number, dy: number, opts?: SimOpts) => simScroll(String(udid || ''), Number(x), Number(y), Number(dy), normOpts(opts)))
  h('sim:pinch', (_e, udid: string, x: number, y: number, scale: number, opts?: SimOpts) => simPinch(String(udid || ''), Number(x), Number(y), Number(scale), normOpts(opts)))
  h('sim:type', (_e, udid: string, text: string, opts?: SimOpts) => simTypeText(String(udid || ''), String(text ?? ''), normOpts(opts)))
  h('sim:key', (_e, udid: string, key: string, opts?: SimOpts) => simPressKey(String(udid || ''), String(key || ''), normOpts(opts)))
  h('sim:apps', (_e, udid: string) => simListApps(String(udid || '')))
  h('sim:container', (_e, udid: string, bundleId: string, kind?: string) => simGetAppContainer(String(udid || ''), String(bundleId || ''), kind ? String(kind) : 'app'))
  h('sim:push', (_e, udid: string, bundleId: string, payload: unknown) => simPushNotification(String(udid || ''), String(bundleId || ''), (payload ?? {}) as string | Record<string, unknown>))
  h('sim:appearance', (_e, udid: string, mode?: string) => (mode ? simAppearanceSet(String(udid || ''), String(mode)) : simAppearanceGet(String(udid || ''))))
  h('sim:status-bar', (_e, udid: string, opts?: Record<string, unknown>) => (opts && typeof opts === 'object' ? simStatusBar(String(udid || ''), opts) : simStatusBarList(String(udid || ''))))
  h('sim:build', (_e, opts: Record<string, unknown>) => simBuild(normBuild(opts)))
  h('sim:build-run', (_e, udid: string, opts: Record<string, unknown>) => simBuildRun(String(udid || ''), normBuild(opts)))

  // ---- Android emulator / adb ----
  h('android:list', () => androidListAvds())
  h('android:start', (_e, avd: string) => androidStartAvd(String(avd || '')))
  h('android:stop', (_e, serial?: string) => androidStop(serial ? String(serial) : undefined))
  h('android:screenshot', async (_e, serial: string) => {
    const shot = await androidScreenshot(String(serial || ''))
    return { dataUrl: 'data:' + shot.mime + ';base64,' + shot.data }
  })
  h('android:install', (_e, serial: string, apkPath: string) => androidInstall(String(serial || ''), String(apkPath || '')))
  h('android:launch', (_e, serial: string, pkg: string, activity?: string) => androidLaunch(String(serial || ''), String(pkg || ''), activity ? String(activity) : undefined))
  h('android:open-url', (_e, serial: string, url: string) => androidOpenUrl(String(serial || ''), String(url || '')))
  h('android:tap', (_e, serial: string, x: number, y: number) => androidTap(String(serial || ''), Number(x), Number(y)))
  h('android:swipe', (_e, serial: string, x1: number, y1: number, x2: number, y2: number, durationMs?: number) => androidSwipe(String(serial || ''), Number(x1), Number(y1), Number(x2), Number(y2), durationMs ? Number(durationMs) : 300))
  h('android:text', (_e, serial: string, text: string) => androidText(String(serial || ''), String(text ?? '')))
  h('android:keyevent', (_e, serial: string, key: string) => androidKeyEvent(String(serial || ''), String(key || '')))
  h('android:ui', (_e, serial: string) => androidUiHierarchy(String(serial || '')))
  h('android:apps', (_e, serial: string) => androidAppPackages(String(serial || '')))
  h('android:focus', (_e, serial: string) => androidCurrentFocus(String(serial || '')))
  h('android:build', (_e, cwd: string, task?: string) => androidBuild({ cwd: String(cwd || ''), task: task ? String(task) : undefined }))
  h('android:build-run', (_e, serial: string, cwd: string, opts?: { task?: string; package?: string; activity?: string }) =>
    androidBuildRun(String(serial || ''), { cwd: String(cwd || ''), task: opts?.task ? String(opts.task) : undefined, package: opts?.package ? String(opts.package) : undefined, activity: opts?.activity ? String(opts.activity) : undefined }))
  h('android:avd-images', () => androidInstalledImages())
  h('android:avd-create', (_e, name: string, image: string, device?: string) => androidCreateAvd(String(name || ''), String(image || ''), device ? String(device) : 'pixel_6'))
  h('android:avd-delete', (_e, name: string) => androidDeleteAvd(String(name || '')))
  h('android:avd-reset', (_e, name: string) => androidResetAvd(String(name || '')))
  h('android:images', (_e, opts?: { includeRemote?: boolean }) => androidAvailableImages({ timeoutMs: opts?.includeRemote === false ? 4000 : 12000 }))
  h('android:sdk-status', (_e, opts?: { includeRemote?: boolean }) => {
    const st = androidSdkStatus()
    if (opts?.includeRemote === true) {
      return androidAvailableImages({ timeoutMs: 10000 }).then((r) => ({ ...st, remoteImages: r.remote, ...(r.manifestError ? { manifestError: r.manifestError } : {}) }))
    }
    return st
  })
  h('android:sdk-install', (e, opts: { licenseAccepted?: boolean; systemImage?: string; packages?: string[]; sdkRoot?: string; expectedAdbSha256?: string; repoUrl?: string }) => {
    const o = opts && typeof opts === 'object' ? opts : {}
    return androidSdkInstall({
      licenseAccepted: o.licenseAccepted === true,
      sdkRoot: o.sdkRoot ? String(o.sdkRoot) : undefined,
      systemImage: o.systemImage ? String(o.systemImage) : undefined,
      packages: Array.isArray(o.packages) ? o.packages.map((x) => String(x)) : undefined,
      expectedAdbSha256: o.expectedAdbSha256 ? String(o.expectedAdbSha256) : undefined,
      repoUrl: o.repoUrl ? String(o.repoUrl) : undefined
    }, (p: AndroidInstallProgress) => {
      try { if (!e.sender.isDestroyed()) e.sender.send('android:sdk-progress', p) } catch { /* window gone */ }
    })
  })
}

interface SimOpts { holdMs?: number; durationMs?: number; method?: 'paste' | 'keys'; window?: string; bounds?: { x: number; y: number; width: number; height: number } | string }
function normOpts(opts: SimOpts | undefined): { holdMs?: number; durationMs?: number; method?: 'paste' | 'keys'; window?: string; bounds?: { x: number; y: number; width: number; height: number } } {
  if (!opts || typeof opts !== 'object') return {}
  let bounds: { x: number; y: number; width: number; height: number } | undefined
  const b = (opts as SimOpts).bounds
  if (b && typeof b === 'object') {
    const r = { x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height) }
    if ([r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n)) && r.width > 0 && r.height > 0) bounds = r
  }
  return {
    holdMs: opts.holdMs !== undefined ? Number(opts.holdMs) : undefined,
    durationMs: opts.durationMs !== undefined ? Number(opts.durationMs) : undefined,
    method: opts.method === 'keys' ? 'keys' : opts.method === 'paste' ? 'paste' : undefined,
    window: opts.window ? String(opts.window) : undefined,
    bounds
  }
}

function normBuild(opts: Record<string, unknown>): import('../agent/simulator').SimBuildOptions {
  const o = opts && typeof opts === 'object' ? opts : {}
  return {
    cwd: String(o.cwd || ''),
    projectPath: o.projectPath ? String(o.projectPath) : o.project_path ? String(o.project_path) : undefined,
    workspacePath: o.workspacePath ? String(o.workspacePath) : o.workspace_path ? String(o.workspace_path) : undefined,
    scheme: String(o.scheme || ''),
    configuration: o.configuration ? String(o.configuration) : 'Debug',
    derivedDataPath: o.derivedDataPath ? String(o.derivedDataPath) : undefined,
    timeoutMs: o.timeoutMs ? Number(o.timeoutMs) : undefined,
    confine: true
  }
}
