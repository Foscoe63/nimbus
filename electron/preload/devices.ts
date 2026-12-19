// Device control preload methods (iOS Simulator extras + Android). Spread into the Nimbus api object in preload.ts.
import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  AndroidAvdList, AndroidFocusInfo, AndroidImageInfo, AndroidPackageInfo, AndroidUiResult, DeviceBuildResult, DeviceRect,
  SimAppInfo, SimUiResult, SimWindowInfo
} from '../../shared/deviceUi'
import type { SimDeviceTypeInfo, SimRuntimeInfo } from '../agent/simulator'
import type { SimIdbStatus, SimUiDescribeResult } from '../services/simInteraction'
import type { AndroidImageListing, AndroidInstallProgress, AndroidSdkInstallResult, AndroidSdkStatus } from '../services/androidSetup'

const invoke = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

interface SimOpts { holdMs?: number; durationMs?: number; method?: 'paste' | 'keys'; window?: string; bounds?: DeviceRect }
interface SimBuildReq { cwd: string; projectPath?: string; workspacePath?: string; scheme: string; configuration?: string; derivedDataPath?: string; timeoutMs?: number }

export const devicesApi = {
  // ---- iOS Simulator bridge + lifecycle ----
  simIdbStatus: (udid?: string): Promise<SimIdbStatus> => invoke('sim:idb-status', udid),
  simUiDescribe: (udid: string, opts?: { maxElements?: number }): Promise<SimUiDescribeResult> => invoke('sim:ui-describe', udid, opts),
  simRuntimes: (): Promise<SimRuntimeInfo[]> => invoke('sim:runtimes'),
  simDeviceTypes: (): Promise<SimDeviceTypeInfo[]> => invoke('sim:device-types'),
  simCreate: (opts: { name: string; deviceType: string; runtime: string }): Promise<{ udid: string; name: string; deviceType: string; runtime: string }> => invoke('sim:create', opts),
  simDelete: (udid: string): Promise<string> => invoke('sim:delete', udid),
  simReset: (udid: string): Promise<string> => invoke('sim:reset', udid),

  // ---- iOS Simulator extras ----
  simUi: (udid: string, opts?: { includeImage?: boolean }): Promise<SimUiResult> => invoke('sim:ui', udid, opts),
  simWindows: (udid?: string): Promise<{ accessibility: boolean; simulatorRunning: boolean; windows: SimWindowInfo[] }> => invoke('sim:windows', udid),
  simTap: (udid: string, x: number, y: number, opts?: SimOpts): Promise<string> => invoke('sim:tap', udid, x, y, opts),
  simLongPress: (udid: string, x: number, y: number, opts?: SimOpts): Promise<string> => invoke('sim:long-press', udid, x, y, opts),
  simSwipe: (udid: string, x1: number, y1: number, x2: number, y2: number, opts?: SimOpts): Promise<string> => invoke('sim:swipe', udid, x1, y1, x2, y2, opts),
  simScroll: (udid: string, x: number, y: number, dy: number, opts?: SimOpts): Promise<string> => invoke('sim:scroll', udid, x, y, dy, opts),
  simPinch: (udid: string, x: number, y: number, scale: number, opts?: SimOpts): Promise<string> => invoke('sim:pinch', udid, x, y, scale, opts),
  simType: (udid: string, text: string, opts?: { method?: 'paste' | 'keys'; window?: string }): Promise<string> => invoke('sim:type', udid, text, opts),
  simKey: (udid: string, key: string, opts?: { window?: string }): Promise<string> => invoke('sim:key', udid, key, opts),
  simApps: (udid: string): Promise<SimAppInfo[]> => invoke('sim:apps', udid),
  simContainer: (udid: string, bundleId: string, kind?: 'app' | 'data' | 'groups' | 'app_data'): Promise<string> => invoke('sim:container', udid, bundleId, kind),
  simPush: (udid: string, bundleId: string, payload: string | Record<string, unknown>): Promise<void> => invoke('sim:push', udid, bundleId, payload),
  simAppearance: (udid: string, mode?: 'light' | 'dark'): Promise<string> => invoke('sim:appearance', udid, mode),
  simStatusBar: (udid: string, opts?: Record<string, unknown>): Promise<string> => invoke('sim:status-bar', udid, opts),
  simBuild: (opts: SimBuildReq): Promise<DeviceBuildResult & { appPath: string; bundleId: string }> => invoke('sim:build', opts),
  simBuildRun: (udid: string, opts: SimBuildReq): Promise<DeviceBuildResult> => invoke('sim:build-run', udid, opts),

  // ---- Android ----
  androidList: (): Promise<AndroidAvdList> => invoke('android:list'),
  androidStart: (avd: string): Promise<string> => invoke('android:start', avd),
  androidStop: (serial?: string): Promise<string> => invoke('android:stop', serial),
  androidScreenshot: (serial: string): Promise<{ dataUrl: string }> => invoke('android:screenshot', serial),
  androidInstall: (serial: string, apkPath: string): Promise<string> => invoke('android:install', serial, apkPath),
  androidLaunch: (serial: string, pkg: string, activity?: string): Promise<string> => invoke('android:launch', serial, pkg, activity),
  androidOpenUrl: (serial: string, url: string): Promise<string> => invoke('android:open-url', serial, url),
  androidTap: (serial: string, x: number, y: number): Promise<string> => invoke('android:tap', serial, x, y),
  androidSwipe: (serial: string, x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<string> => invoke('android:swipe', serial, x1, y1, x2, y2, durationMs),
  androidText: (serial: string, text: string): Promise<string> => invoke('android:text', serial, text),
  androidKeyevent: (serial: string, key: string): Promise<string> => invoke('android:keyevent', serial, key),
  androidUi: (serial: string): Promise<AndroidUiResult> => invoke('android:ui', serial),
  androidApps: (serial: string): Promise<AndroidPackageInfo[]> => invoke('android:apps', serial),
  androidFocus: (serial: string): Promise<AndroidFocusInfo> => invoke('android:focus', serial),
  androidBuild: (cwd: string, task?: string): Promise<DeviceBuildResult & { apkPath: string }> => invoke('android:build', cwd, task),
  androidBuildRun: (serial: string, cwd: string, opts?: { task?: string; package?: string; activity?: string }): Promise<DeviceBuildResult> => invoke('android:build-run', serial, cwd, opts),
  androidAvdImages: (): Promise<AndroidImageInfo[]> => invoke('android:avd-images'),
  androidAvdCreate: (name: string, image: string, device?: string): Promise<string> => invoke('android:avd-create', name, image, device),
  androidAvdDelete: (name: string): Promise<string> => invoke('android:avd-delete', name),
  androidAvdReset: (name: string): Promise<string> => invoke('android:avd-reset', name),

  // ---- Android SDK setup / bootstrap ----
  androidImages: (opts?: { includeRemote?: boolean }): Promise<AndroidImageListing> => invoke('android:images', opts),
  androidSdkStatus: (opts?: { includeRemote?: boolean }): Promise<AndroidSdkStatus> => invoke('android:sdk-status', opts),
  androidSdkInstall: (opts: { licenseAccepted: boolean; systemImage?: string; packages?: string[]; sdkRoot?: string; expectedAdbSha256?: string; repoUrl?: string }): Promise<AndroidSdkInstallResult> => invoke('android:sdk-install', opts),
  onAndroidSdkProgress: (cb: (p: AndroidInstallProgress) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, p: AndroidInstallProgress): void => { cb(p) }
    ipcRenderer.on('android:sdk-progress', handler)
    return () => { ipcRenderer.removeListener('android:sdk-progress', handler) }
  }
}
