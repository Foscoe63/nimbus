import { execFile } from 'child_process'
import { getConfigSync } from '../store'
import { updateConfig } from './appConfig'
export interface AllowedApp { bundleId: string; name: string }
export function listAllowedApps(): AllowedApp[] { return getConfigSync().capabilities.computerAllowedApps || [] }
export function frontmostApp(): Promise<AllowedApp> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-e', 'tell application "System Events" to get {name, bundle identifier} of first process whose frontmost is true'], { timeout: 5000 }, (err, stdout, stderr) => {
      if (err) { reject(new Error(String(stderr || err.message).trim())); return }
      const parts = String(stdout || '').trim().split(', ')
      resolve({ name: parts[0] || 'Unknown app', bundleId: parts[1] || parts[0] || 'unknown' })
    })
  })
}
export async function allowFrontApp(): Promise<AllowedApp[]> {
  const app = await frontmostApp()
  await updateConfig((c) => {
    const list = c.capabilities.computerAllowedApps || []
    if (!list.some((x) => x.bundleId === app.bundleId)) list.push(app)
    c.capabilities.computerAllowedApps = list.slice(-100)
  })
  return listAllowedApps()
}
export async function removeAllowedApp(bundleId: string): Promise<AllowedApp[]> {
  await updateConfig((c) => { c.capabilities.computerAllowedApps = (c.capabilities.computerAllowedApps || []).filter((x) => x.bundleId !== bundleId) })
  return listAllowedApps()
}
