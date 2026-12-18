// Android emulator/adb driver (uses Android SDK tools already installed on the Mac).
import { execFile, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

function sdkRoots(): string[] {
  const out: string[] = []
  if (process.env.ANDROID_HOME) out.push(process.env.ANDROID_HOME)
  if (process.env.ANDROID_SDK_ROOT) out.push(process.env.ANDROID_SDK_ROOT)
  out.push(path.join(os.homedir(), 'Library', 'Android', 'sdk'))
  return out.filter(Boolean)
}
function findTool(name: string): string | null {
  const candidates: string[] = []
  for (const root of sdkRoots()) {
    candidates.push(path.join(root, 'platform-tools', name), path.join(root, 'emulator', name), path.join(root, 'cmdline-tools', 'latest', 'bin', name))
  }
  for (const d of (process.env.PATH || '').split(':').concat(['/opt/homebrew/bin', '/usr/local/bin'])) if (d) candidates.push(path.join(d, name))
  for (const p of candidates) { try { if (fs.existsSync(p)) return p } catch { /* skip */ } }
  return null
}
function run(cmd: string, args: string[], timeout = 30000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || err?.message || ''), code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0 })
    })
  })
}
export interface AndroidDevice { serial: string; state: string; model?: string }
export async function androidListAvds(): Promise<{ avds: string[]; devices: AndroidDevice[]; tools: boolean }> {
  const emu = findTool('emulator'); const adb = findTool('adb')
  if (!emu || !adb) return { avds: [], devices: [], tools: false }
  const a = await run(emu, ['-list-avds'], 10000)
  const avds = a.stdout.split('\n').map((x) => x.trim()).filter(Boolean)
  const d = await run(adb, ['devices'], 10000)
  const devices = d.stdout.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 2).map((p) => ({ serial: p[0], state: p[1] }))
  return { avds, devices, tools: true }
}
export async function androidStartAvd(name: string): Promise<string> {
  const emu = findTool('emulator'); if (!emu) throw new Error('Android emulator not found. Install Android Studio or Android SDK.')
  const clean = String(name || '').trim(); if (!/^[A-Za-z0-9._ -]+$/.test(clean)) throw new Error('Invalid AVD name')
  const child = spawn(emu, ['-avd', clean, '-no-snapshot-save'], { detached: true, stdio: 'ignore' })
  child.unref()
  return 'Started emulator ' + clean + ' (pid ' + child.pid + '). Wait for it to boot, then use android_list to find its serial.'
}
export async function androidStop(serial?: string): Promise<string> {
  const adb = findTool('adb'); if (!adb) throw new Error('adb not found.')
  if (serial) { const r = await run(adb, ['-s', String(serial), 'emu', 'kill'], 10000); if (r.code !== 0) throw new Error(r.stderr || 'adb emu kill failed'); return 'Stopped ' + serial }
  const list = await androidListAvds(); const sers = list.devices.filter((d) => d.serial.startsWith('emulator-')).map((d) => d.serial)
  for (const s of sers) await run(adb, ['-s', s, 'emu', 'kill'], 10000)
  return sers.length ? 'Stopped ' + sers.join(', ') : 'No running emulators'
}
export async function androidInstall(serial: string, apkPath: string): Promise<string> {
  const adb = findTool('adb'); if (!adb) throw new Error('adb not found.')
  if (!fs.existsSync(apkPath)) throw new Error('APK not found: ' + apkPath)
  const r = await run(adb, ['-s', String(serial), 'install', '-r', apkPath], 120000)
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || 'adb install failed').trim().slice(-400))
  return (r.stdout || 'Installed').trim()
}
export async function androidLaunch(serial: string, pkg: string, activity?: string): Promise<string> {
  const adb = findTool('adb'); if (!adb) throw new Error('adb not found.')
  const args = activity ? ['-s', String(serial), 'shell', 'am', 'start', '-n', pkg + '/' + activity] : ['-s', String(serial), 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']
  const r = await run(adb, args, 20000)
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || 'launch failed').trim().slice(-400))
  return 'Launched ' + pkg + ' on ' + serial
}
export async function androidOpenUrl(serial: string, url: string): Promise<string> {
  const adb = findTool('adb'); if (!adb) throw new Error('adb not found.')
  const r = await run(adb, ['-s', String(serial), 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', String(url)], 20000)
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || 'open url failed').trim().slice(-400))
  return 'Opened ' + url + ' on ' + serial
}
export async function androidScreenshot(serial: string): Promise<{ mime: string; data: string }> {
  const adb = findTool('adb'); if (!adb) throw new Error('adb not found.')
  return new Promise((resolve, reject) => {
    execFile(adb, ['-s', String(serial), 'exec-out', 'screencap', '-p'], { timeout: 20000, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(new Error(err.message))
      else resolve({ mime: 'image/png', data: Buffer.from(stdout).toString('base64') })
    })
  })
}
