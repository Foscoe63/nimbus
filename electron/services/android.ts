// Android emulator/adb driver (uses Android SDK tools already installed on the Mac). execFile/spawn only, no shells.
import { execFile, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type {
  AndroidAvdList, AndroidDeviceInfo, AndroidFocusInfo, AndroidImageInfo, AndroidPackageInfo, AndroidUiResult, DeviceBuildResult, UiNode
} from '../../shared/deviceUi'
import {
  escapeAdbInputText, formatUiTree, mapNormalizedToDevice, parseAdbDevices, parseAdbPackages, parseApkPackage, parseCurrentFocus,
  parseInstalledImages, parseResolvedActivity, parseUiXml, parseWmSize, tailText, validateAndroidActivity, validateAndroidPackage,
  validateAvdName, validateSerial, validateUrl
} from '../../shared/deviceUi'
import { androidEnv, findAndroidTool, sdkRootCandidates } from './androidSetup'

export type AndroidDevice = AndroidDeviceInfo

const sdkRoots = sdkRootCandidates
const findTool = findAndroidTool

/** Only Android emulators (adb serials like emulator-5554) are supported; physical devices are rejected. */
export function isEmulatorSerial(serial: string): boolean {
  return /^emulator-\d+$/.test(String(serial || '').trim())
}

function rejectPhysical(serial: string): string {
  if (!isEmulatorSerial(serial)) {
    throw new Error('Physical Android devices are not supported \u2014 only emulator-* serials are allowed (got "' + serial + '"). Create/start an Android emulator AVD instead.')
  }
  return serial
}

interface RunResult { stdout: string; stderr: string; code: number; timedOut?: boolean }

function run(cmd: string, args: string[], timeout = 30000, cwd?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer', cwd, env: androidEnv() }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null
      const extra = e && e.killed ? ' (timed out after ' + Math.round(timeout / 1000) + 's)' : ''
      resolve({
        stdout: String(stdout || ''),
        stderr: String(stderr || (e ? e.message : '')) + extra,
        code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0,
        timedOut: !!(e && e.killed)
      })
    })
  })
}

function runWithInput(cmd: string, args: string[], input: string, timeout = 120000, cwd?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: androidEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (code: number, timedOut = false): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      resolve({ stdout, stderr: stderr + (timedOut ? ' (timed out after ' + Math.round(timeout / 1000) + 's)' : ''), code, timedOut })
    }
    timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } finish(1, true) }, timeout)
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
    child.on('error', (e) => { stderr += e.message; finish(1) })
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1))
    try { child.stdin.write(input); child.stdin.end() } catch { /* stdin closed */ }
  })
}

function toolOrThrow(name: string): string {
  const p = findTool(name)
  if (!p) throw new Error(name + ' not found. Install Android Studio or the Android SDK command-line tools (and set ANDROID_HOME).')
  return p
}

function errOf(r: RunResult, fallback: string): string {
  return tailText((r.stderr || '') + '\n' + (r.stdout || ''), 4, 500).trim() || fallback
}

// ---------------------------------------------------------------- devices / AVDs
export async function androidListAvds(): Promise<AndroidAvdList & { devices: AndroidDevice[]; rejectedDevices?: number }> {
  const emu = findTool('emulator'); const adb = findTool('adb')
  if (!emu || !adb) return { avds: [], devices: [], tools: false }
  const a = await run(emu, ['-list-avds'], 10000)
  const avds = a.stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const d = await run(adb, ['devices'], 10000)
  const parsed = parseAdbDevices(d.stdout)
  const devices = parsed.filter((x) => isEmulatorSerial(x.serial))
  const rejected = parsed.length - devices.length
  return { avds, devices, tools: true, ...(rejected > 0 ? { rejectedDevices: rejected } : {}) }
}

async function adbDevicesChecked(): Promise<AndroidDeviceInfo[]> {
  const adb = toolOrThrow('adb')
  const r = await run(adb, ['devices'], 10000)
  if (r.code !== 0) throw new Error(errOf(r, 'adb devices failed'))
  return parseAdbDevices(r.stdout).filter((x) => isEmulatorSerial(x.serial))
}

/** Validate a serial against the live adb devices list; rejects physical devices, options/unknown devices. */
async function assertSerial(raw: string, opts: { allowNonDevice?: boolean } = {}): Promise<string> {
  const serial = rejectPhysical(validateSerial(raw))
  const devices = await adbDevicesChecked()
  const dev = devices.find((d) => d.serial === serial)
  if (!dev) throw new Error('Android device "' + serial + '" is not connected. Connected: ' + (devices.map((d) => d.serial + ' (' + d.state + ')').join(', ') || '(none)'))
  if (!opts.allowNonDevice && dev.state !== 'device') throw new Error('Android device "' + serial + '" is ' + dev.state + ' (not ready). Approve USB debugging / wait for boot.')
  return serial
}

async function adb(serial: string, args: string[], timeout = 30000): Promise<RunResult> {
  const adbPath = toolOrThrow('adb')
  return run(adbPath, ['-s', serial, ...args], timeout)
}

export async function androidInstalledImages(): Promise<AndroidImageInfo[]> {
  const sdk = findTool('sdkmanager')
  if (sdk) {
    const r = await run(sdk, ['--list_installed'], 60000)
    if (r.code === 0) {
      const parsed = parseInstalledImages(r.stdout)
      if (parsed.length) return parsed
    }
  }
  const out = new Map<string, AndroidImageInfo>()
  for (const root of sdkRoots()) {
    const base = path.join(root, 'system-images')
    try {
      for (const api of fs.readdirSync(base)) {
        const apiDir = path.join(base, api)
        try {
          for (const tag of fs.readdirSync(apiDir)) {
            const tagDir = path.join(apiDir, tag)
            try {
              for (const abi of fs.readdirSync(tagDir)) {
                try {
                  if (!fs.statSync(path.join(tagDir, abi)).isDirectory()) continue
                  const id = ['system-images', api, tag, abi].join(';')
                  if (!out.has(id)) out.set(id, { id, api, tag, abi })
                } catch { /* skip */ }
              }
            } catch { /* skip */ }
          }
        } catch { /* skip */ }
      }
    } catch { /* no system-images dir */ }
  }
  return Array.from(out.values()).sort((a, b) => a.id.localeCompare(b.id))
}

export async function androidCreateAvd(name: string, imageId: string, device = 'pixel_6'): Promise<string> {
  const clean = validateAvdName(name)
  const image = String(imageId || '').trim()
  if (!/^system-images;[A-Za-z0-9._-]+;[A-Za-z0-9._-]+;[A-Za-z0-9._-]+$/.test(image)) throw new Error('Invalid system image id: ' + image)
  const dev = String(device || 'pixel_6').trim()
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(dev)) throw new Error('Invalid device profile: ' + dev)
  const list = await androidListAvds()
  if (!list.tools) throw new Error('Android SDK tools not found. Install Android Studio or Android SDK command-line tools.')
  if (list.avds.includes(clean)) throw new Error('An AVD named "' + clean + '" already exists.')
  try {
    if (fs.existsSync(path.join(os.homedir(), '.android', 'avd', clean + '.ini')) || fs.existsSync(path.join(os.homedir(), '.android', 'avd', clean + '.avd'))) {
      throw new Error('An AVD named "' + clean + '" already exists in ~/.android/avd.')
    }
  } catch (e) {
    if (e instanceof Error && /already exists/.test(e.message)) throw e
  }
  const images = await androidInstalledImages()
  if (!images.some((i) => i.id === image)) {
    throw new Error('System image is not installed: ' + image + (images.length ? ' (installed: ' + images.map((i) => i.id).join(', ') + ')' : ' (no system images installed)'))
  }
  const avdmanager = toolOrThrow('avdmanager')
  const r = await runWithInput(avdmanager, ['create', 'avd', '-n', clean, '-k', image, '-d', dev], 'no\n', 120000)
  if (r.code !== 0) throw new Error('avdmanager create failed: ' + errOf(r, 'unknown error'))
  return 'Created AVD "' + clean + '" with image ' + image + (r.stdout.trim() ? '\n' + tailText(r.stdout, 6, 600) : '')
}

export async function androidDeleteAvd(name: string): Promise<string> {
  const clean = validateAvdName(name)
  const list = await androidListAvds()
  if (!list.tools) throw new Error('Android SDK tools not found. Install Android Studio or Android SDK command-line tools.')
  if (!list.avds.includes(clean)) throw new Error('No AVD named "' + clean + '" (known AVDs: ' + (list.avds.join(', ') || 'none') + ')')
  const avdmanager = toolOrThrow('avdmanager')
  const r = await runWithInput(avdmanager, ['delete', 'avd', '-n', clean], 'yes\n', 60000)
  if (r.code !== 0) throw new Error('avdmanager delete failed: ' + errOf(r, 'unknown error'))
  return 'Deleted AVD "' + clean + '"'
}

export async function androidResetAvd(name: string): Promise<string> {
  const clean = validateAvdName(name)
  const list = await androidListAvds()
  if (!list.tools) throw new Error('Android SDK tools not found. Install Android Studio or the Android SDK command-line tools.')
  if (!list.avds.includes(clean)) throw new Error('No AVD named "' + clean + '" (known AVDs: ' + (list.avds.join(', ') || 'none') + ')')
  const emu = toolOrThrow('emulator')
  const adbPath = findTool('adb')
  if (adbPath) {
    const d = await run(adbPath, ['devices'], 10000)
    for (const dev of parseAdbDevices(d.stdout).filter((x) => isEmulatorSerial(x.serial))) {
      const n = await run(adbPath, ['-s', dev.serial, 'emu', 'avd', 'name'], 8000)
      const running = n.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || ''
      if (running === clean) await run(adbPath, ['-s', dev.serial, 'emu', 'kill'], 10000)
    }
  }
  const child = spawn(emu, ['-avd', clean, '-wipe-data', '-no-snapshot-load'], { detached: true, stdio: 'ignore', env: androidEnv() })
  child.unref()
  return 'Resetting AVD "' + clean + '" with -wipe-data (emulator pid ' + child.pid + '). Wait for it to boot, then use android_list.'
}

export async function androidStartAvd(name: string): Promise<string> {
  const emu = toolOrThrow('emulator')
  const clean = validateAvdName(name)
  const list = await androidListAvds()
  if (list.avds.length && !list.avds.includes(clean)) throw new Error('No AVD named "' + clean + '" (known AVDs: ' + list.avds.join(', ') + ')')
  const child = spawn(emu, ['-avd', clean, '-no-snapshot-save'], { detached: true, stdio: 'ignore', env: androidEnv() })
  child.unref()
  return 'Started emulator ' + clean + ' (pid ' + child.pid + '). Wait for it to boot, then use android_list to find its serial.'
}

export async function androidStop(serial?: string): Promise<string> {
  const adb = toolOrThrow('adb')
  const devices = await adbDevicesChecked()
  if (serial) {
    const s = rejectPhysical(validateSerial(serial))
    if (!devices.some((d) => d.serial === s)) throw new Error('Android device "' + s + '" is not connected.')
    const r = await run(adb, ['-s', s, 'emu', 'kill'], 10000)
    if (r.code !== 0) throw new Error(errOf(r, 'adb emu kill failed'))
    return 'Stopped ' + s
  }
  const sers = devices.filter((d) => d.serial.startsWith('emulator-')).map((d) => d.serial)
  for (const s of sers) await run(adb, ['-s', s, 'emu', 'kill'], 10000)
  return sers.length ? 'Stopped ' + sers.join(', ') : 'No running emulators'
}

// ---------------------------------------------------------------- app / input
export async function androidInstall(serial: string, apkPath: string): Promise<string> {
  const s = await assertSerial(serial)
  const apk = path.resolve(String(apkPath || ''))
  try { if (!fs.statSync(apk).isFile()) throw new Error('not a file') } catch { throw new Error('APK not found: ' + apk) }
  if (!apk.toLowerCase().endsWith('.apk')) throw new Error('Not an .apk file: ' + apk)
  const r = await adb(s, ['install', '-r', apk], 180000)
  if (r.code !== 0 || /Failure \[/.test(r.stdout + r.stderr)) throw new Error(errOf(r, 'adb install failed').slice(-400))
  return (r.stdout || 'Installed').trim()
}

function launchError(r: RunResult, fallback: string): void {
  const text = (r.stdout || '') + '\n' + (r.stderr || '')
  if (r.code !== 0 || /^Error|Exception|does not exist|unable to resolve Intent/i.test(text)) {
    throw new Error(tailText(text, 4, 500).trim() || fallback)
  }
}

export async function androidLaunch(serial: string, pkg: string, activity?: string): Promise<string> {
  const s = await assertSerial(serial)
  const p = validateAndroidPackage(pkg)
  if (activity) {
    let act = validateAndroidActivity(activity)
    if (act.startsWith('.')) act = p + act
    const r = await adb(s, ['shell', 'am', 'start', '-n', p + '/' + act], 20000)
    launchError(r, 'launch failed')
    return 'Launched ' + p + '/' + act + ' on ' + s
  }
  const resolved = await adb(s, ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', p], 15000)
  const component = resolved.code === 0 ? parseResolvedActivity(resolved.stdout) : undefined
  if (component) {
    const r = await adb(s, ['shell', 'am', 'start', '-n', component], 20000)
    launchError(r, 'launch failed')
    return 'Launched ' + component + ' on ' + s
  }
  const r = await adb(s, ['shell', 'monkey', '-p', p, '-c', 'android.intent.category.LAUNCHER', '1'], 20000)
  launchError(r, 'launch failed')
  return 'Launched ' + p + ' on ' + s
}

export async function androidOpenUrl(serial: string, url: string): Promise<string> {
  const s = await assertSerial(serial)
  const u = validateUrl(url)
  // Single-quote for the remote shell so URL query characters (&, ?, ;) are not interpreted by sh.
  const quoted = "'" + u + "'"
  const r = await adb(s, ['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', quoted], 20000)
  launchError(r, 'open url failed')
  return 'Opened ' + u + ' on ' + s
}

async function adbScreenshotBuffer(serial: string): Promise<Buffer> {
  const adbPath = toolOrThrow('adb')
  return new Promise((resolve, reject) => {
    execFile(adbPath, ['-s', serial, 'exec-out', 'screencap', '-p'], { timeout: 25000, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, env: androidEnv() }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().slice(-300)))
      else {
        const buf = Buffer.from(stdout)
        if (buf.length < 100) reject(new Error('adb screencap returned no image'))
        else resolve(buf)
      }
    })
  })
}

export async function androidScreenshot(serial: string): Promise<{ mime: string; data: string }> {
  const s = await assertSerial(serial)
  const buf = await adbScreenshotBuffer(s)
  return { mime: 'image/png', data: buf.toString('base64') }
}

const screenCache = new Map<string, { width: number; height: number; at: number }>()

async function androidScreenSize(serial: string): Promise<{ width: number; height: number }> {
  const hit = screenCache.get(serial)
  if (hit && Date.now() - hit.at < 60000) return hit
  const r = await adb(serial, ['shell', 'wm', 'size'], 10000)
  let size = r.code === 0 ? parseWmSize(r.stdout) : null
  if (!size) {
    try {
      const buf = await adbScreenshotBuffer(serial)
      if (buf.length >= 24) {
        const w = buf.readUInt32BE(16)
        const h = buf.readUInt32BE(20)
        if (w > 0 && h > 0 && w < 20000 && h < 20000) size = { width: w, height: h }
      }
    } catch { /* ignore */ }
  }
  if (!size) throw new Error('Could not determine Android screen size (wm size failed)')
  screenCache.set(serial, { ...size, at: Date.now() })
  return size
}

function normCoord(v: unknown, name: string): number {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(name + ' must be a number (normalized 0..1)')
  if (n < -0.02 || n > 1.02) throw new Error(name + ' must be normalized 0..1 (got ' + n + ')')
  return Math.min(1, Math.max(0, n))
}

export async function androidTap(serial: string, x: number, y: number): Promise<string> {
  const s = await assertSerial(serial)
  const nx = normCoord(x, 'x'); const ny = normCoord(y, 'y')
  const size = await androidScreenSize(s)
  const pt = mapNormalizedToDevice(size.width, size.height, nx, ny)
  const r = await adb(s, ['shell', 'input', 'tap', String(pt.x), String(pt.y)], 15000)
  if (r.code !== 0) throw new Error(errOf(r, 'input tap failed'))
  return 'Tapped ' + pt.x + ',' + pt.y + ' on ' + s + ' (normalized ' + nx.toFixed(3) + ',' + ny.toFixed(3) + ')'
}

export async function androidSwipe(serial: string, x1: number, y1: number, x2: number, y2: number, durationMs = 300): Promise<string> {
  const s = await assertSerial(serial)
  const ax = normCoord(x1, 'x1'); const ay = normCoord(y1, 'y1'); const bx = normCoord(x2, 'x2'); const by = normCoord(y2, 'y2')
  const size = await androidScreenSize(s)
  const a = mapNormalizedToDevice(size.width, size.height, ax, ay)
  const b = mapNormalizedToDevice(size.width, size.height, bx, by)
  const dur = Math.round(Math.max(40, Math.min(Number(durationMs) || 300, 8000)))
  const r = await adb(s, ['shell', 'input', 'swipe', String(a.x), String(a.y), String(b.x), String(b.y), String(dur)], 20000)
  if (r.code !== 0) throw new Error(errOf(r, 'input swipe failed'))
  return 'Swiped ' + a.x + ',' + a.y + ' -> ' + b.x + ',' + b.y + ' over ' + dur + 'ms'
}

export async function androidText(serial: string, text: string): Promise<string> {
  const s = await assertSerial(serial)
  const raw = String(text ?? '')
  if (!raw) throw new Error('text is required')
  if (raw.length > 2000) throw new Error('text is too long (max 2000 chars)')
  const escaped = escapeAdbInputText(raw)
  if (!escaped) throw new Error('text is empty after escaping')
  const r = await adb(s, ['shell', 'input', 'text', escaped], 20000)
  if (r.code !== 0) throw new Error(errOf(r, 'input text failed'))
  return 'Typed ' + raw.length + ' chars on ' + s
}

const KEY_MAP: Record<string, string> = {
  home: 'KEYCODE_HOME', back: 'KEYCODE_BACK', enter: 'KEYCODE_ENTER', power: 'KEYCODE_POWER', lock: 'KEYCODE_POWER',
  volume_up: 'KEYCODE_VOLUME_UP', volume_down: 'KEYCODE_VOLUME_DOWN', volume_mute: 'KEYCODE_VOLUME_MUTE',
  app_switch: 'KEYCODE_APP_SWITCH', recents: 'KEYCODE_APP_SWITCH', delete: 'KEYCODE_DEL', backspace: 'KEYCODE_DEL',
  tab: 'KEYCODE_TAB', escape: 'KEYCODE_ESCAPE', esc: 'KEYCODE_ESCAPE', menu: 'KEYCODE_MENU', search: 'KEYCODE_SEARCH',
  camera: 'KEYCODE_CAMERA', media_play_pause: 'KEYCODE_MEDIA_PLAY_PAUSE', up: 'KEYCODE_DPAD_UP', down: 'KEYCODE_DPAD_DOWN',
  left: 'KEYCODE_DPAD_LEFT', right: 'KEYCODE_DPAD_RIGHT', center: 'KEYCODE_DPAD_CENTER', sleep: 'KEYCODE_SLEEP',
  wakeup: 'KEYCODE_WAKEUP', notification: 'KEYCODE_NOTIFICATION', settings: 'KEYCODE_SETTINGS', mute: 'KEYCODE_MUTE',
  page_up: 'KEYCODE_PAGE_UP', page_down: 'KEYCODE_PAGE_DOWN', move_home: 'KEYCODE_MOVE_HOME', move_end: 'KEYCODE_MOVE_END'
}

export function resolveKeyEvent(raw: string): string {
  const k = String(raw || '').trim()
  if (!k) throw new Error('key is required (e.g. home, back, enter, volume_up, or KEYCODE_HOME)')
  if (/^\d{1,3}$/.test(k)) return k
  if (/^KEYCODE_[A-Z0-9_]+$/.test(k)) return k
  const norm = k.toLowerCase().replace(/[\s-]+/g, '_')
  if (/^keycode_/.test(norm)) {
    const up = norm.toUpperCase()
    if (/^KEYCODE_[A-Z0-9_]+$/.test(up)) return up
  }
  const mapped = KEY_MAP[norm]
  if (mapped) return mapped
  throw new Error('Unknown key "' + raw + '". Try: ' + Array.from(new Set(Object.keys(KEY_MAP))).slice(0, 20).join(', ') + ', or KEYCODE_*')
}

export async function androidKeyEvent(serial: string, key: string): Promise<string> {
  const s = await assertSerial(serial)
  const code = resolveKeyEvent(key)
  const r = await adb(s, ['shell', 'input', 'keyevent', code], 15000)
  if (r.code !== 0) throw new Error(errOf(r, 'input keyevent failed'))
  return 'Sent keyevent ' + code + ' to ' + s
}

export async function androidCurrentFocus(serial: string): Promise<AndroidFocusInfo> {
  const s = await assertSerial(serial)
  const w = await adb(s, ['shell', 'dumpsys', 'window'], 15000)
  let hit = parseCurrentFocus(w.stdout)
  if (!hit) {
    const a = await adb(s, ['shell', 'dumpsys', 'activity', 'activities'], 15000)
    hit = parseCurrentFocus(a.stdout)
  }
  if (hit) return hit
  return { package: '', activity: '', raw: tailText(w.stdout || '', 4, 400) }
}

export async function androidAppPackages(serial: string): Promise<AndroidPackageInfo[]> {
  const s = await assertSerial(serial)
  const r = await adb(s, ['shell', 'pm', 'list', 'packages', '-3'], 20000)
  if (r.code !== 0) throw new Error(errOf(r, 'pm list packages failed'))
  const pkgs = parseAdbPackages(r.stdout)
  const out: AndroidPackageInfo[] = []
  for (const pkg of pkgs.slice(0, 80)) {
    let activity: string | undefined
    const res = await adb(s, ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', pkg], 8000)
    if (res.code === 0) {
      const comp = parseResolvedActivity(res.stdout)
      if (comp) activity = comp.startsWith(pkg + '/') ? comp.slice(pkg.length + 1) : comp
    }
    out.push({ package: pkg, activity })
  }
  return out
}

export async function androidUiHierarchy(serial: string): Promise<AndroidUiResult> {
  const s = await assertSerial(serial)
  const remote = '/sdcard/nimbus_window_dump.xml'
  const dump = await adb(s, ['shell', 'uiautomator', 'dump', remote], 30000)
  if (dump.code !== 0) throw new Error(errOf(dump, 'uiautomator dump failed'))
  const cat = await adb(s, ['exec-out', 'cat', remote], 20000)
  // clean up the dump file (best effort)
  void adb(s, ['shell', 'rm', '-f', remote], 8000).catch(() => undefined)
  let xml = cat.code === 0 ? cat.stdout : ''
  if (!xml || !/<hierarchy/i.test(xml)) {
    const alt = await adb(s, ['exec-out', 'uiautomator', 'dump', '/dev/tty'], 30000)
    if (alt.code === 0 && /<hierarchy/i.test(alt.stdout)) xml = alt.stdout
  }
  if (!xml || !/<hierarchy/i.test(xml)) throw new Error('uiautomator produced no XML' + (dump.stderr ? ': ' + tailText(dump.stderr, 2, 300) : ''))
  const root = parseUiXml(xml)
  const nodes = root ? countNodes(root) : 0
  const size = await androidScreenSize(s).catch(() => undefined)
  const focus = await androidCurrentFocus(s).catch(() => undefined)
  return {
    tree: formatUiTree(root, { maxLines: 500 }),
    xml: xml.length > 400000 ? xml.slice(0, 400000) : xml,
    nodes,
    width: size?.width,
    height: size?.height,
    focus: focus && focus.package ? focus.package + '/' + focus.activity : undefined
  }
}

function countNodes(root: UiNode): number {
  let n = 1
  for (const c of root.children) n += countNodes(c)
  return n
}

// ---------------------------------------------------------------- gradle build
export interface AndroidBuildOptions {
  cwd: string
  task?: string
  timeoutMs?: number
}

function findGradleProject(cwd: string): { dir: string; gradlew: string } {
  const abs = path.resolve(String(cwd || ''))
  try { if (!fs.statSync(abs).isDirectory()) throw new Error('not a directory') } catch { throw new Error('Project folder does not exist: ' + abs) }
  for (const dir of [abs, path.join(abs, 'android')]) {
    const gw = path.join(dir, 'gradlew')
    try { if (fs.statSync(gw).isFile()) return { dir, gradlew: gw } } catch { /* next */ }
  }
  throw new Error('No Gradle wrapper (gradlew) found in ' + abs + ' or ' + path.join(abs, 'android') + '. Open the project folder that contains gradlew (or its android/ subfolder).')
}

function collectApks(dir: string, depth: number, out: Array<{ file: string; mtime: number }>): void {
  if (depth < 0) return
  let entries: fs.Dirent[] = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === '.gradle' || ent.name === 'intermediates') continue
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) collectApks(p, depth - 1, out)
    else if (ent.isFile() && ent.name.endsWith('.apk')) {
      try { out.push({ file: p, mtime: fs.statSync(p).mtimeMs }) } catch { /* skip */ }
    }
  }
}

export async function androidBuild(opts: AndroidBuildOptions): Promise<DeviceBuildResult & { apkPath: string }> {
  const started = Date.now()
  const { dir, gradlew } = findGradleProject(opts.cwd)
  const task = String(opts.task || 'assembleDebug').trim() || 'assembleDebug'
  if (!/^[A-Za-z0-9:_-]{1,120}$/.test(task) || task.startsWith('-') || !/assemble/i.test(task)) {
    throw new Error('Invalid Gradle task "' + task + '" (expected e.g. assembleDebug, :app:assembleDebug, assembleRelease)')
  }
  const timeout = Math.max(30000, Math.min(1800000, Number(opts.timeoutMs) || 600000))
  const r = await run(gradlew, [task, '--console=plain'], timeout, dir)
  const combined = (r.stdout || '') + (r.stderr ? '\n' + r.stderr : '')
  if (r.code !== 0) throw new Error('Gradle ' + task + ' failed (' + (r.timedOut ? 'timed out' : 'exit ' + r.code) + '):\n' + tailText(combined, 60, 8000))
  const found: Array<{ file: string; mtime: number }> = []
  collectApks(path.join(dir, 'build', 'outputs'), 4, found)
  for (const sub of safeDirs(dir)) collectApks(path.join(dir, sub, 'build', 'outputs'), 4, found)
  if (!found.length) throw new Error('Gradle ' + task + ' succeeded but no APK was found under build/outputs')
  found.sort((a, b) => {
    const ad = /debug/i.test(a.file) ? 1 : 0
    const bd = /debug/i.test(b.file) ? 1 : 0
    return bd - ad || b.mtime - a.mtime
  })
  const apkPath = found[0].file
  return { ok: true, output: tailText(combined, 60, 8000), elapsedMs: Date.now() - started, apkPath }
}

function safeDirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'build' && e.name !== 'node_modules' && e.name !== 'gradle').slice(0, 40).map((e) => e.name)
  } catch { return [] }
}

function findAapt(): string | null {
  for (const root of sdkRoots()) {
    const bt = path.join(root, 'build-tools')
    let versions: string[] = []
    try { versions = fs.readdirSync(bt).sort().reverse() } catch { continue }
    for (const v of versions) {
      for (const name of ['aapt', 'aapt2']) {
        const p = path.join(bt, v, name)
        try { if (fs.statSync(p).isFile()) return p } catch { /* next */ }
      }
    }
  }
  return findTool('aapt') || findTool('aapt2')
}

export async function androidApkPackage(apkPath: string): Promise<string> {
  const aapt = findAapt()
  if (!aapt) throw new Error('aapt/aapt2 not found in Android SDK build-tools; pass package explicitly.')
  const r = await run(aapt, ['dump', 'badging', apkPath], 20000)
  const pkg = r.code === 0 ? parseApkPackage(r.stdout) : undefined
  if (!pkg) throw new Error('Could not read package name from APK (aapt failed)' + (r.stderr ? ': ' + tailText(r.stderr, 2, 200) : ''))
  return validateAndroidPackage(pkg)
}

export async function androidBuildRun(serial: string, opts: AndroidBuildOptions & { package?: string; activity?: string; apkPath?: string }): Promise<DeviceBuildResult> {
  const s = await assertSerial(serial)
  const built = await androidBuild(opts)
  const pkg = opts.package ? validateAndroidPackage(opts.package) : await androidApkPackage(built.apkPath)
  const installOut = await androidInstall(s, built.apkPath)
  const launchOut = await androidLaunch(s, pkg, opts.activity)
  return {
    ok: true,
    output: tailText(built.output + '\n' + installOut + '\n' + launchOut, 80, 10000),
    elapsedMs: built.elapsedMs,
    apkPath: built.apkPath,
    package: pkg,
    installed: true,
    launched: true
  }
}

export async function androidReady(serial: string): Promise<boolean> {
  try {
    await assertSerial(serial)
    return true
  } catch { return false }
}
