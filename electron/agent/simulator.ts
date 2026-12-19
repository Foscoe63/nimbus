// iOS Simulator control via xcrun simctl (execFile only, no shell strings). Electron-free.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import type { SimDevice } from '../../shared/types'
import type { SimAppInfo, DeviceBuildResult } from '../../shared/deviceUi'
import { tailText, validateBundleId, validateUdid, validateUrl } from '../../shared/deviceUi'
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

// ---------------------------------------------------------------- extended simctl helpers
function runRaw(bin: string, args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd: opts.cwd, env: childEnv(), timeout: opts.timeout ?? 60000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | null
      resolve({
        code: !e ? 0 : typeof e.code === 'number' ? e.code : 1,
        stdout: String(stdout || ''),
        stderr: String(stderr || '') + (!e ? '' : e.code === 'ENOENT' ? ' (command not found: ' + bin + ')' : e.killed ? ' (timed out)' : '')
      })
    })
  })
}

function errTail(r: { stdout?: string; stderr?: string; code?: number }, fallback: string): string {
  return tailText((r.stderr || '') + '\n' + (r.stdout || ''), 4, 500).trim() || fallback
}

export async function simListApps(udid: string): Promise<SimAppInfo[]> {
  const id = validateUdid(udid)
  const r = await simctl(['listapps', id], 60000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl listapps failed'))
  const tmp = path.join(os.tmpdir(), 'nimbus-sim-apps-' + id + '-' + Date.now() + '.plist')
  fs.writeFileSync(tmp, r.stdout, 'utf8')
  let json: any = null
  try {
    const p = await runRaw('plutil', ['-convert', 'json', '-o', '-', tmp], { timeout: 30000 })
    if (p.code === 0) { try { json = JSON.parse(p.stdout) } catch { json = null } }
  } finally {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
  }
  if (!json || typeof json !== 'object') throw new Error('Could not parse simctl listapps output')
  const out: SimAppInfo[] = []
  for (const [key, v] of Object.entries(json as Record<string, any>)) {
    const bundleId = String(v?.CFBundleIdentifier || key || '').trim()
    if (!bundleId) continue
    out.push({
      bundleId,
      name: String(v?.CFBundleDisplayName || v?.CFBundleName || bundleId),
      version: v?.CFBundleShortVersionString ? String(v.CFBundleShortVersionString) : v?.CFBundleVersion ? String(v.CFBundleVersion) : undefined,
      path: v?.Bundle ? String(v.Bundle) : undefined,
      dataContainer: v?.DataContainer ? String(v.DataContainer) : undefined
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

const CONTAINER_KINDS = new Set(['app', 'data', 'groups', 'app_data'])

export async function simGetAppContainer(udid: string, bundleId: string, kind = 'app'): Promise<string> {
  const id = validateUdid(udid)
  const b = validateBundleId(bundleId)
  const k = String(kind || 'app').trim()
  if (!CONTAINER_KINDS.has(k)) throw new Error('container must be one of: app, data, groups, app_data')
  const r = await simctl(['get_app_container', id, b, k], 30000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl get_app_container failed (is the app installed?)'))
  return r.stdout.trim()
}

export async function simPushNotification(udid: string, bundleId: string, payload: string | Record<string, unknown>): Promise<void> {
  const id = validateUdid(udid)
  const b = validateBundleId(bundleId)
  let obj: any
  if (typeof payload === 'string') {
    try { obj = JSON.parse(payload) } catch { throw new Error('Notification payload must be valid JSON') }
  } else {
    obj = payload
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Notification payload must be a JSON object')
  if (!obj.aps || typeof obj.aps !== 'object') {
    const body = typeof obj.body === 'string' ? obj.body : typeof obj.title === 'string' ? obj.title : 'Test notification'
    const aps: Record<string, unknown> = { alert: { title: typeof obj.title === 'string' ? obj.title : 'Nimbus', body } }
    if (obj.badge !== undefined) aps.badge = Number(obj.badge) || 1
    if (obj.sound !== undefined) aps.sound = typeof obj.sound === 'string' ? obj.sound : 'default'
    obj = { aps, ...(obj.custom && typeof obj.custom === 'object' ? obj.custom : {}) }
  }
  const tmp = path.join(os.tmpdir(), 'nimbus-sim-push-' + id + '-' + Date.now() + '.json')
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8')
  try {
    const r = await simctl(['push', id, b, tmp], 30000)
    if (r.code !== 0) throw new Error(errTail(r, 'simctl push failed'))
  } finally {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
  }
}

export async function simAppearanceGet(udid: string): Promise<string> {
  const r = await simctl(['ui', validateUdid(udid), 'appearance'], 15000)
  return r.code === 0 ? r.stdout.trim() : ''
}

export async function simAppearanceSet(udid: string, mode: string): Promise<string> {
  const m = String(mode || '').trim().toLowerCase()
  if (m !== 'light' && m !== 'dark') throw new Error('appearance must be "light" or "dark"')
  const r = await simctl(['ui', validateUdid(udid), 'appearance', m], 15000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl ui appearance failed'))
  return m
}

const STATUS_KEYS = new Set(['time', 'dataNetwork', 'wifiMode', 'wifiBars', 'cellularMode', 'cellularBars', 'batteryState', 'batteryLevel', 'operatorName'])
const STATUS_BATTERY_STATES = new Set(['charging', 'charged', 'discharging'])

export async function simStatusBar(udid: string, opts: Record<string, unknown>): Promise<string> {
  const id = validateUdid(udid)
  if (opts.clear === true || opts.action === 'clear') {
    const r = await simctl(['status_bar', id, 'clear'], 15000)
    if (r.code !== 0) throw new Error(errTail(r, 'simctl status_bar clear failed'))
    return 'Status bar overrides cleared'
  }
  const args = ['status_bar', id, 'override']
  const applied: string[] = []
  for (const [k, raw] of Object.entries(opts)) {
    if (k === 'clear' || k === 'action' || raw === undefined || raw === null || raw === '') continue
    if (!STATUS_KEYS.has(k)) throw new Error('Unsupported status bar field: ' + k + ' (allowed: ' + Array.from(STATUS_KEYS).join(', ') + ')')
    const v = String(raw).trim()
    if (!/^[A-Za-z0-9 _.:+-]{1,40}$/.test(v)) throw new Error('Invalid status bar value for ' + k)
    if (k === 'batteryState' && !STATUS_BATTERY_STATES.has(v)) throw new Error('batteryState must be charging, charged or discharging')
    args.push('--' + k, v)
    applied.push(k + '=' + v)
  }
  if (applied.length === 0) throw new Error('Provide at least one status bar field (time, batteryLevel, batteryState, wifiMode, wifiBars, cellularMode, cellularBars, dataNetwork) or clear: true')
  const r = await simctl(args, 15000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl status_bar failed'))
  return 'Status bar overridden: ' + applied.join(', ')
}

export async function simRunningApps(udid: string): Promise<string[]> {
  const id = validateUdid(udid)
  const r = await simctl(['spawn', id, 'launchctl', 'list'], 15000)
  if (r.code !== 0) return []
  const out = new Set<string>()
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+|-)\s+\S+\s+UIKitApplication:([^\s\[]+)/.exec(line)
    if (m && m[1] !== '-') out.add(m[2])
  }
  return Array.from(out).sort()
}

// ---------------------------------------------------------------- xcodebuild + install/launch
export interface SimBuildOptions {
  /** project working directory (the project/workspace must live inside it) */
  cwd: string
  projectPath?: string
  workspacePath?: string
  scheme: string
  configuration?: string
  derivedDataPath?: string
  udid?: string
  timeoutMs?: number
  /** restrict build paths to inside cwd (default true; UI-driven builds use the picked folder as cwd) */
  confine?: boolean
}

function resolveProjectFile(cwd: string, raw: string, confine: boolean): string {
  const p = path.resolve(cwd, raw)
  let exists = false
  try { exists = fs.statSync(p).isDirectory() || fs.statSync(p).isFile() } catch { exists = false }
  if (!exists) throw new Error('Path does not exist: ' + p)
  if (confine) {
    const rel = path.relative(path.resolve(cwd), p)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Path must be inside the project folder (' + cwd + '): ' + p)
  }
  return p
}

async function plistBundleId(appPath: string): Promise<string> {
  const plist = path.join(appPath, 'Info.plist')
  let exists = false
  try { exists = fs.statSync(plist).isFile() } catch { exists = false }
  if (!exists) throw new Error('Built .app has no Info.plist: ' + appPath)
  const pb = await runRaw('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist], { timeout: 15000 })
  if (pb.code === 0 && pb.stdout.trim()) return validateBundleId(pb.stdout.trim())
  const pl = await runRaw('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist], { timeout: 15000 })
  if (pl.code === 0 && pl.stdout.trim()) return validateBundleId(pl.stdout.trim())
  throw new Error('Could not read CFBundleIdentifier from ' + plist)
}

export async function simBuild(opts: SimBuildOptions): Promise<DeviceBuildResult & { appPath: string; bundleId: string }> {
  const started = Date.now()
  const cwd = path.resolve(String(opts.cwd || ''))
  try { if (!fs.statSync(cwd).isDirectory()) throw new Error('not a directory') } catch { throw new Error('Project folder does not exist: ' + cwd) }
  const confine = opts.confine !== false
  const scheme = String(opts.scheme || '').trim()
  if (!scheme || !/^[A-Za-z0-9 _.:+-]{1,120}$/.test(scheme)) throw new Error('A valid -scheme is required (letters, digits, spaces, . _ : + -)')
  const configuration = String(opts.configuration || 'Debug').trim()
  if (!/^[A-Za-z0-9 _-]{1,40}$/.test(configuration)) throw new Error('Invalid build configuration')
  if (!opts.projectPath && !opts.workspacePath) throw new Error('Provide project_path (.xcodeproj) or workspace_path (.xcworkspace)')
  if (opts.projectPath && opts.workspacePath) throw new Error('Provide either project_path or workspace_path, not both')
  const args: string[] = []
  if (opts.workspacePath) args.push('-workspace', resolveProjectFile(cwd, opts.workspacePath, confine))
  else args.push('-project', resolveProjectFile(cwd, String(opts.projectPath), confine))
  args.push('-scheme', scheme, '-configuration', configuration, '-sdk', 'iphonesimulator')
  if (opts.udid) args.push('-destination', 'id=' + validateUdid(opts.udid))
  else args.push('-destination', 'generic/platform=iOS Simulator')
  const dd = opts.derivedDataPath
    ? path.resolve(cwd, expandTilde(String(opts.derivedDataPath)))
    : path.join(os.tmpdir(), 'nimbus-sim-build', ('dd-' + scheme + '-' + configuration).replace(/[^A-Za-z0-9_.-]+/g, '_'))
  fs.mkdirSync(dd, { recursive: true })
  args.push('-derivedDataPath', dd)
  const timeout = Math.max(30000, Math.min(1800000, Number(opts.timeoutMs) || 600000))
  const r = await runRaw('xcrun', ['xcodebuild', ...args], { cwd, timeout })
  const output = tailText((r.stdout || '') + (r.stderr ? '\n' + r.stderr : ''), 60, 8000)
  if (r.code !== 0) {
    const buildFailed = /\*\* BUILD FAILED \*\*/.test(r.stdout || '') || /error:/.test(r.stdout || '')
    throw new Error('xcodebuild ' + (buildFailed ? 'failed' : 'exited ' + r.code) + ':\n' + output)
  }
  const products = path.join(dd, 'Build', 'Products', configuration + '-iphonesimulator')
  let apps: string[] = []
  try {
    apps = fs.readdirSync(products).filter((f) => f.endsWith('.app')).map((f) => path.join(products, f)).filter((p) => { try { return fs.statSync(p).isDirectory() } catch { return false } })
  } catch { apps = [] }
  if (!apps.length) throw new Error('Build succeeded but no .app was found in ' + products + '\n' + output)
  const pick = apps.find((p) => path.basename(p, '.app').toLowerCase() === scheme.toLowerCase()) || apps.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
  const bundleId = await plistBundleId(pick)
  return { ok: true, output, elapsedMs: Date.now() - started, appPath: pick, bundleId }
}

function expandTilde(p: string): string {
  return p.replace(/^~(?=\/|$)/, os.homedir())
}

export async function simBuildRun(udid: string, opts: SimBuildOptions): Promise<DeviceBuildResult> {
  const id = validateUdid(udid)
  const devs = await simList()
  const dev = devs.find((d) => d.udid === id)
  if (!dev) throw new Error('Unknown simulator udid: ' + id)
  if (dev.state !== 'Booted') throw new Error('Simulator ' + dev.name + ' (' + id + ') is not booted. Boot it first.')
  const built = await simBuild({ ...opts, udid: id })
  await simInstall(id, built.appPath)
  await simLaunch(id, built.bundleId)
  return { ok: true, output: built.output, elapsedMs: built.elapsedMs, appPath: built.appPath, bundleId: built.bundleId, installed: true, launched: true }
}

export async function simDeleteApp(udid: string, bundleId: string): Promise<void> {
  const id = validateUdid(udid)
  const b = validateBundleId(bundleId)
  const r = await simctl(['uninstall', id, b], 60000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl uninstall failed'))
}

export async function simOpenUrlChecked(udid: string, url: string): Promise<void> {
  return simOpenUrl(validateUdid(udid), validateUrl(url))
}


export async function simStatusBarList(udid: string): Promise<string> {
  const r = await simctl(['status_bar', validateUdid(udid), 'list'], 15000)
  return r.code === 0 ? r.stdout.trim() : ''
}

export async function simContentSizeGet(udid: string): Promise<string> {
  const r = await simctl(['ui', validateUdid(udid), 'content_size'], 15000)
  return r.code === 0 ? r.stdout.trim() : ''
}

export async function simContentSizeSet(udid: string, size: string): Promise<string> {
  const allowed = new Set(['extra-small', 'small', 'medium', 'large', 'extra-large', 'extra-extra-large', 'extra-extra-extra-large', 'accessibility-medium', 'accessibility-large', 'accessibility-extra-large', 'accessibility-extra-extra-large', 'accessibility-extra-extra-extra-large', 'increment', 'decrement'])
  const s = String(size || '').trim()
  if (!allowed.has(s)) throw new Error('Unsupported content size: ' + s)
  const r = await simctl(['ui', validateUdid(udid), 'content_size', s], 15000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl ui content_size failed'))
  const now = await simContentSizeGet(udid)
  return now || s
}



// ---------------------------------------------------------------- device lifecycle (simctl)
export interface SimRuntimeInfo {
  identifier: string
  name: string
  version: string
  build?: string
  platform?: string
  available: boolean
}

export interface SimDeviceTypeInfo {
  identifier: string
  name: string
  productFamily?: string
}

export interface SimCreatedDevice {
  udid: string
  name: string
  deviceType: string
  runtime: string
}

const DEVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,63}$/

export function validateSimDeviceName(raw: string): string {
  const name = String(raw || '').trim()
  if (!name) throw new Error('Simulator name is required')
  if (!DEVICE_NAME_RE.test(name)) throw new Error('Invalid simulator name: use 1-64 letters, digits, spaces or . _ ( ) + - and start with a letter or digit')
  return name
}

export async function simListRuntimes(): Promise<SimRuntimeInfo[]> {
  const r = await simctl(['list', 'runtimes', '-j'], 30000)
  if (r.code !== 0) throw new Error(errTail(r, NO_XCODE))
  let parsed: any
  try { parsed = JSON.parse(r.stdout) } catch { throw new Error('Could not parse simctl runtimes output') }
  const out: SimRuntimeInfo[] = []
  for (const rt of (parsed?.runtimes || []) as any[]) {
    if (!rt || !rt.identifier) continue
    out.push({
      identifier: String(rt.identifier),
      name: String(rt.name || rt.identifier),
      version: String(rt.version || ''),
      build: rt.buildversion ? String(rt.buildversion) : undefined,
      platform: rt.platform ? String(rt.platform) : undefined,
      available: rt.isAvailable !== false
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

export async function simListDeviceTypes(): Promise<SimDeviceTypeInfo[]> {
  const r = await simctl(['list', 'devicetypes', '-j'], 30000)
  if (r.code !== 0) throw new Error(errTail(r, NO_XCODE))
  let parsed: any
  try { parsed = JSON.parse(r.stdout) } catch { throw new Error('Could not parse simctl devicetypes output') }
  const out: SimDeviceTypeInfo[] = []
  for (const dt of (parsed?.devicetypes || []) as any[]) {
    if (!dt || !dt.identifier) continue
    out.push({ identifier: String(dt.identifier), name: String(dt.name || dt.identifier), productFamily: dt.productFamily ? String(dt.productFamily) : undefined })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

function resolveRuntime(list: SimRuntimeInfo[], raw: string): SimRuntimeInfo {
  const q = String(raw || '').trim()
  if (!q) throw new Error('runtime is required (runtime identifier, name or version from simListRuntimes)')
  const lower = q.toLowerCase()
  const hit = list.find((r) => r.identifier === q)
    || list.find((r) => r.name.toLowerCase() === lower)
    || list.find((r) => r.version && r.version === q)
    || list.find((r) => r.identifier.toLowerCase().endsWith('.' + lower) || r.identifier.toLowerCase().endsWith('-' + lower))
  if (!hit) {
    const avail = list.filter((r) => r.available)
    throw new Error('Unknown simulator runtime "' + q + '"' + (avail.length ? ' (available: ' + avail.map((r) => r.name).join(', ') + ')' : ' (no runtimes installed)'))
  }
  if (!hit.available) throw new Error('Simulator runtime "' + hit.name + '" is not available (download it in Xcode > Settings > Components)')
  return hit
}

function resolveDeviceType(list: SimDeviceTypeInfo[], raw: string): SimDeviceTypeInfo {
  const q = String(raw || '').trim()
  if (!q) throw new Error('deviceType is required (device type identifier or name from simListDeviceTypes)')
  const lower = q.toLowerCase()
  const hit = list.find((d) => d.identifier === q) || list.find((d) => d.name.toLowerCase() === lower)
  if (!hit) {
    const sample = list.slice(0, 6).map((d) => d.name).join(', ')
    throw new Error('Unknown simulator device type "' + q + '"' + (sample ? ' (examples: ' + sample + ')' : ''))
  }
  return hit
}

export async function simCreateDevice(name: string, deviceType: string, runtime: string): Promise<SimCreatedDevice> {
  const cleanName = validateSimDeviceName(name)
  const [runtimes, types] = await Promise.all([simListRuntimes(), simListDeviceTypes()])
  const rt = resolveRuntime(runtimes, runtime)
  const dt = resolveDeviceType(types, deviceType)
  let existing: SimDevice[] = []
  try { existing = await simList() } catch { existing = [] }
  if (existing.some((d) => d.name === cleanName)) throw new Error('A simulator named "' + cleanName + '" already exists. Choose another name or delete it first.')
  const r = await simctl(['create', cleanName, dt.identifier, rt.identifier], 60000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl create failed'))
  const udid = validateUdid(r.stdout.trim())
  return { udid, name: cleanName, deviceType: dt.identifier, runtime: rt.identifier }
}

export async function simDeleteDevice(udid: string): Promise<string> {
  const id = validateUdid(udid)
  const devs = await simList()
  const dev = devs.find((d) => d.udid === id)
  if (!dev) throw new Error('Unknown simulator udid: ' + id)
  if (dev.state === 'Booted') throw new Error('Simulator "' + dev.name + '" is booted. Shut it down before deleting.')
  if (dev.state === 'Booting' || dev.state === 'Shutting Down') throw new Error('Simulator "' + dev.name + '" is ' + dev.state + '. Wait until it is shut down before deleting.')
  const r = await simctl(['delete', id], 120000)
  if (r.code !== 0) throw new Error(errTail(r, 'simctl delete failed'))
  return 'Deleted simulator "' + dev.name + '" (' + id + ')'
}

export async function simResetDevice(udid: string): Promise<string> {
  const id = validateUdid(udid)
  const devs = await simList()
  const dev = devs.find((d) => d.udid === id)
  if (!dev) throw new Error('Unknown simulator udid: ' + id)
  if (dev.state === 'Booted' || dev.state === 'Booting') await simShutdown(id)
  await simErase(id)
  return 'Reset simulator "' + dev.name + '" (' + id + ')'
}

export async function simBootedName(udid: string): Promise<string> {
  const id = validateUdid(udid)
  const devs = await simList()
  const d = devs.find((x) => x.udid === id)
  if (!d) throw new Error('Unknown simulator udid: ' + id)
  if (d.state !== 'Booted') throw new Error('Simulator ' + d.name + ' (' + id + ') is not booted. Boot it first.')
  return d.name
}
