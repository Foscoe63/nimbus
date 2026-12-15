// iOS Simulator control via xcrun simctl (execFile only, no shell strings). Electron-free.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import type { SimDevice } from '../../shared/types'
import { childEnv } from './env'

const NO_XCODE = 'Xcode command line tools not found \u2014 install with: xcode-select --install'

function run(args: string[], timeout = 60000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('xcrun', args, { env: childEnv(), timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: unknown }) | null
      resolve({
        code: !e ? 0 : typeof e.code === 'number' ? e.code : 1,
        stdout: String(stdout || ''),
        stderr: String(stderr || '') + (!e ? '' : e && e.code === 'ENOENT' ? NO_XCODE : ''),
        ...(e && e.code === 'ENOENT' ? { missing: true } : {})
      } as any)
    })
  })
}

function simctl(args: string[], timeout = 60000): Promise<{ code: number; stdout: string; stderr: string }> {
  return run(['simctl', ...args], timeout)
}

export async function xcodeAvailable(): Promise<boolean> {
  const r = await run(['--find', 'simctl'], 15000)
  return r.code === 0
}

export async function simList(): Promise<SimDevice[]> {
  const r = await run(['simctl', 'list', 'devices', 'available', '-j'], 60000)
  if (r.code !== 0) throw new Error(r.stderr.trim() ? r.stderr.trim().split('\n').slice(-2).join(' ') : NO_XCODE)
  let parsed: any
  try { parsed = JSON.parse(r.stdout) } catch { throw new Error('Could not parse simctl output') }
  const out: SimDevice[] = []
  for (const [runtime, devices] of Object.entries(parsed.devices || {})) {
    for (const d of devices as any[]) {
      if (d.isAvailable === false) continue
      out.push({ udid: d.udid, name: d.name, state: d.state || 'Shutdown', runtime: String(runtime).replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, ''), deviceType: d.deviceTypeIdentifier })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export async function simBoot(udid: string): Promise<void> {
  const r = await simctl(['boot', udid], 60000)
  const already = /already|Booted/i.test(r.stderr) && r.code !== 0
  if (r.code !== 0 && !already) throw new Error((r.stderr || 'simctl boot failed').trim().split('\n').slice(-2).join(' '))
  const wait = await simctl(['bootstatus', udid, '-b'], 125000)
  if (wait.code !== 0) throw new Error('Simulator did not finish booting: ' + (wait.stderr || '').trim().split('\n').slice(-2).join(' '))
}

export async function simShutdown(udid: string): Promise<void> {
  const r = await simctl(['shutdown', udid], 60000)
  if (r.code !== 0 && !/not.*boot|Shutdown/i.test(r.stderr)) throw new Error((r.stderr || 'simctl shutdown failed').trim().split('\n').slice(-2).join(' '))
}

export async function simErase(udid: string): Promise<void> {
  const r = await simctl(['erase', udid], 120000)
  if (r.code !== 0) throw new Error((r.stderr || 'simctl erase failed').trim().split('\n').slice(-2).join(' '))
}

export async function simScreenshotPng(udid: string): Promise<Buffer> {
  const file = path.join(os.tmpdir(), 'nimbus-sim-' + udid.replace(/[^A-Za-z0-9-]/g, '') + '-' + Date.now() + '.png')
  const r = await simctl(['io', udid, 'screenshot', file], 60000)
  if (r.code !== 0) throw new Error((r.stderr || 'simctl screenshot failed (is the device booted?)').trim().split('\n').slice(-2).join(' '))
  const buf = fs.readFileSync(file)
  try { fs.unlinkSync(file) } catch { /* ignore */ }
  return buf
}

export async function simInstall(udid: string, appPath: string): Promise<void> {
  let ok = false
  try { ok = fs.statSync(appPath).isDirectory() } catch { ok = false }
  if (!ok) throw new Error('App path does not exist or is not a directory: ' + appPath)
  const r = await simctl(['install', udid, appPath], 300000)
  if (r.code !== 0) throw new Error((r.stderr || 'simctl install failed').trim().split('\n').slice(-2).join(' '))
}

export async function simLaunch(udid: string, bundleId: string): Promise<void> {
  const r = await simctl(['launch', '--terminate-running-process', udid, bundleId], 60000)
  if (r.code !== 0) throw new Error((r.stderr || 'simctl launch failed').trim().split('\n').slice(-2).join(' '))
}

export async function simOpenUrl(udid: string, url: string): Promise<void> {
  const r = await simctl(['openurl', udid, url], 60000)
  if (r.code !== 0) throw new Error((r.stderr || 'simctl openurl failed').trim().split('\n').slice(-2).join(' '))
}
