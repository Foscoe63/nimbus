// iOS Simulator service: simctl-backed driver for IPC + agent tools.
import type { SimDevice } from '../../shared/types'
import type { SimulatorDriver } from '../agent/types'
import { simBoot, simErase, simInstall, simLaunch, simList, simOpenUrl, simScreenshotPng, simShutdown } from '../agent/simulator'

export const simulatorDriver: SimulatorDriver = {
  list: (): Promise<SimDevice[]> => simList(),
  boot: (udid) => simBoot(udid),
  shutdown: (udid) => simShutdown(udid),
  erase: (udid) => simErase(udid),
  screenshot: async (udid) => ({ mime: 'image/png', data: (await simScreenshotPng(udid)).toString('base64') }),
  install: (udid, appPath) => simInstall(udid, appPath),
  launch: (udid, bundleId) => simLaunch(udid, bundleId),
  openUrl: (udid, url) => simOpenUrl(udid, url)
}

export async function simScreenshotDataUrl(udid: string): Promise<{ dataUrl: string }> {
  const buf = await simScreenshotPng(udid)
  return { dataUrl: 'data:image/png;base64,' + buf.toString('base64') }
}
