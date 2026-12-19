// Typed renderer wrapper for the device-control preload bridge (kept out of src/lib/api.ts).
import type {
  AndroidAvdList, AndroidFocusInfo, AndroidImageInfo, AndroidPackageInfo, AndroidUiResult, DeviceBuildResult, DeviceRect,
  SimAppInfo, SimUiResult, SimWindowInfo
} from '../../shared/deviceUi'
import type { SimDeviceTypeInfo, SimRuntimeInfo } from '../../electron/agent/simulator'
import type { SimIdbStatus, SimUiDescribeResult } from '../../electron/services/simInteraction'
import type { AndroidImageListing, AndroidInstallProgress, AndroidSdkInstallResult, AndroidSdkStatus } from '../../electron/services/androidSetup'

export type { SimDeviceTypeInfo, SimIdbStatus, SimRuntimeInfo, SimUiDescribeResult, AndroidImageListing, AndroidInstallProgress, AndroidSdkInstallResult, AndroidSdkStatus }
export type SimUiInfo = SimUiResult & { bridge?: 'idb' | 'helper' }

function call<T>(name: string, ...args: unknown[]): Promise<T> {
  const bridge = (window as any).nimbus
  const fn = bridge?.[name]
  if (typeof fn !== 'function') return Promise.reject(new Error('Device bridge unavailable: ' + name + ' (preload not wired)'))
  return Promise.resolve(fn.apply(bridge, args)) as Promise<T>
}

export interface SimGestureOpts { holdMs?: number; durationMs?: number; method?: 'paste' | 'keys'; window?: string; bounds?: DeviceRect }
export interface DeviceBuildReq { cwd: string; projectPath?: string; workspacePath?: string; scheme: string; configuration?: string; derivedDataPath?: string; timeoutMs?: number }

export const deviceApi = {
  // ---- iOS Simulator bridge + lifecycle ----
  simIdbStatus: (udid?: string): Promise<SimIdbStatus> => call('simIdbStatus', udid),
  simUiDescribe: (udid: string, opts?: { maxElements?: number }): Promise<SimUiDescribeResult> => call('simUiDescribe', udid, opts),
  simRuntimes: (): Promise<SimRuntimeInfo[]> => call('simRuntimes'),
  simDeviceTypes: (): Promise<SimDeviceTypeInfo[]> => call('simDeviceTypes'),
  simCreate: (opts: { name: string; deviceType: string; runtime: string }): Promise<{ udid: string; name: string; deviceType: string; runtime: string }> => call('simCreate', opts),
  simDelete: (udid: string): Promise<string> => call('simDelete', udid),
  simReset: (udid: string): Promise<string> => call('simReset', udid),

  // ---- iOS Simulator extras ----
  simUi: (udid: string, opts?: { includeImage?: boolean }): Promise<SimUiInfo> => call('simUi', udid, opts),
  simWindows: (udid?: string): Promise<{ accessibility: boolean; simulatorRunning: boolean; windows: SimWindowInfo[] }> => call('simWindows', udid),
  simTap: (udid: string, x: number, y: number, opts?: SimGestureOpts): Promise<string> => call('simTap', udid, x, y, opts),
  simLongPress: (udid: string, x: number, y: number, opts?: SimGestureOpts): Promise<string> => call('simLongPress', udid, x, y, opts),
  simSwipe: (udid: string, x1: number, y1: number, x2: number, y2: number, opts?: SimGestureOpts): Promise<string> => call('simSwipe', udid, x1, y1, x2, y2, opts),
  simScroll: (udid: string, x: number, y: number, dy: number, opts?: SimGestureOpts): Promise<string> => call('simScroll', udid, x, y, dy, opts),
  simPinch: (udid: string, x: number, y: number, scale: number, opts?: SimGestureOpts): Promise<string> => call('simPinch', udid, x, y, scale, opts),
  simType: (udid: string, text: string, opts?: { method?: 'paste' | 'keys'; window?: string }): Promise<string> => call('simType', udid, text, opts),
  simKey: (udid: string, key: string, opts?: { window?: string }): Promise<string> => call('simKey', udid, key, opts),
  simApps: (udid: string): Promise<SimAppInfo[]> => call('simApps', udid),
  simContainer: (udid: string, bundleId: string, kind?: 'app' | 'data' | 'groups' | 'app_data'): Promise<string> => call('simContainer', udid, bundleId, kind),
  simPush: (udid: string, bundleId: string, payload: string | Record<string, unknown>): Promise<void> => call('simPush', udid, bundleId, payload),
  simAppearance: (udid: string, mode?: 'light' | 'dark'): Promise<string> => call('simAppearance', udid, mode),
  simStatusBar: (udid: string, opts?: Record<string, unknown>): Promise<string> => call('simStatusBar', udid, opts),
  simBuild: (opts: DeviceBuildReq): Promise<DeviceBuildResult & { appPath: string; bundleId: string }> => call('simBuild', opts),
  simBuildRun: (udid: string, opts: DeviceBuildReq): Promise<DeviceBuildResult> => call('simBuildRun', udid, opts),

  // ---- Android ----
  androidList: (): Promise<AndroidAvdList> => call('androidList'),
  androidStart: (avd: string): Promise<string> => call('androidStart', avd),
  androidStop: (serial?: string): Promise<string> => call('androidStop', serial),
  androidScreenshot: (serial: string): Promise<{ dataUrl: string }> => call('androidScreenshot', serial),
  androidInstall: (serial: string, apkPath: string): Promise<string> => call('androidInstall', serial, apkPath),
  androidLaunch: (serial: string, pkg: string, activity?: string): Promise<string> => call('androidLaunch', serial, pkg, activity),
  androidOpenUrl: (serial: string, url: string): Promise<string> => call('androidOpenUrl', serial, url),
  androidTap: (serial: string, x: number, y: number): Promise<string> => call('androidTap', serial, x, y),
  androidSwipe: (serial: string, x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<string> => call('androidSwipe', serial, x1, y1, x2, y2, durationMs),
  androidText: (serial: string, text: string): Promise<string> => call('androidText', serial, text),
  androidKeyevent: (serial: string, key: string): Promise<string> => call('androidKeyevent', serial, key),
  androidUi: (serial: string): Promise<AndroidUiResult> => call('androidUi', serial),
  androidApps: (serial: string): Promise<AndroidPackageInfo[]> => call('androidApps', serial),
  androidFocus: (serial: string): Promise<AndroidFocusInfo> => call('androidFocus', serial),
  androidBuild: (cwd: string, task?: string): Promise<DeviceBuildResult & { apkPath: string }> => call('androidBuild', cwd, task),
  androidBuildRun: (serial: string, cwd: string, opts?: { task?: string; package?: string; activity?: string }): Promise<DeviceBuildResult> => call('androidBuildRun', serial, cwd, opts),
  androidAvdImages: (): Promise<AndroidImageInfo[]> => call('androidAvdImages'),
  androidAvdCreate: (name: string, image: string, device?: string): Promise<string> => call('androidAvdCreate', name, image, device),
  androidAvdDelete: (name: string): Promise<string> => call('androidAvdDelete', name),
  androidAvdReset: (name: string): Promise<string> => call('androidAvdReset', name),

  // ---- Android SDK setup / bootstrap ----
  androidImages: (opts?: { includeRemote?: boolean }): Promise<AndroidImageListing> => call('androidImages', opts),
  androidSdkStatus: (opts?: { includeRemote?: boolean }): Promise<AndroidSdkStatus> => call('androidSdkStatus', opts),
  androidSdkInstall: (opts: { licenseAccepted: boolean; systemImage?: string; packages?: string[]; sdkRoot?: string; expectedAdbSha256?: string; repoUrl?: string }): Promise<AndroidSdkInstallResult> => call('androidSdkInstall', opts),
  onAndroidSdkProgress: (cb: (p: AndroidInstallProgress) => void): (() => void) => {
    const bridge = (window as any).nimbus
    const fn = bridge?.onAndroidSdkProgress
    if (typeof fn !== 'function') return () => { /* bridge unavailable */ }
    const off = fn.call(bridge, cb)
    return typeof off === 'function' ? off : () => { /* noop */ }
  }
}
