// Simulator interaction service: CGEvent helper (nimbus-sim) + Vision OCR UI inspection.
// Electron-free: resolves bundled helpers, or compiles electron/helpers/nimbus-sim.swift on demand.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { childEnv } from '../agent/env'
import { simAppearanceGet, simBootedName, simContentSizeGet, simList, simScreenshotPng, simStatusBarList, simRunningApps } from '../agent/simulator'
import type { DeviceRect, OcrLine, SimUiResult, SimWindowInfo } from '../../shared/deviceUi'
import { clamp01, pngSize, validateUdid } from '../../shared/deviceUi'

interface HelperRun { code: number; stdout: string; stderr: string }

function runBin(bin: string, args: string[], timeout = 60000): Promise<HelperRun> {
  return new Promise((resolve) => {
    execFile(bin, args, { env: childEnv(), timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null
      resolve({
        code: !e ? 0 : typeof e.code === 'number' ? e.code : 1,
        stdout: String(stdout || ''),
        stderr: String(stderr || '') + (!e ? '' : e.killed ? ' (timed out)' : '')
      })
    })
  })
}

function helperCandidates(name: string): string[] {
  const out: string[] = []
  const res = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (res) out.push(path.join(res, 'helpers', name))
  out.push(path.join(__dirname, '../../build/helpers', name))
  out.push(path.join(process.cwd(), 'build/helpers', name))
  return out
}

function findBundledHelper(name: string): string | null {
  for (const p of helperCandidates(name)) {
    try { fs.accessSync(p, fs.constants.X_OK); return p } catch { /* next */ }
  }
  return null
}

function sourceCandidates(file: string): string[] {
  return [
    path.join(__dirname, '../../electron/helpers', file),
    path.join(process.cwd(), 'electron/helpers', file),
    path.join(__dirname, '../../../electron/helpers', file)
  ].filter((p, i, a) => a.indexOf(p) === i)
}

let helperBin: string | null = null
let helperPending: Promise<string> | null = null

async function resolveSimHelper(): Promise<string> {
  if (helperBin && fs.existsSync(helperBin)) return helperBin
  const bundled = findBundledHelper('nimbus-sim')
  if (bundled) { helperBin = bundled; return bundled }
  const helpersDir = path.join(os.tmpdir(), 'nimbus-helpers')
  fs.mkdirSync(helpersDir, { recursive: true })
  const bin = path.join(helpersDir, 'nimbus-sim')
  let srcPath = ''
  for (const cand of sourceCandidates('nimbus-sim.swift')) {
    try { if (fs.statSync(cand).isFile()) { srcPath = cand; break } } catch { /* next */ }
  }
  if (!srcPath) throw new Error('nimbus-sim helper is not bundled and its source (electron/helpers/nimbus-sim.swift) was not found.')
  const src = fs.readFileSync(srcPath, 'utf8')
  const hash = createHash('sha256').update(src).digest('hex').slice(0, 16)
  const hashFile = bin + '.hash'
  let cached = ''
  try { cached = fs.readFileSync(hashFile, 'utf8').trim() } catch { /* none */ }
  if (cached !== hash || !fs.existsSync(bin)) {
    const tmpSrc = path.join(helpersDir, 'nimbus-sim.swift')
    fs.writeFileSync(tmpSrc, src, 'utf8')
    const r = await runBin('swiftc', ['-O', '-o', bin, tmpSrc], 300000)
    if (r.code !== 0) throw new Error('Could not compile the nimbus-sim helper with swiftc: ' + (r.stderr || r.stdout).trim().slice(-500) + '\nInstall Xcode Command Line Tools (xcode-select --install) and try again.')
    try { fs.chmodSync(bin, 0o755) } catch { /* ignore */ }
    try { fs.writeFileSync(hashFile, hash) } catch { /* ignore */ }
  }
  helperBin = bin
  return bin
}

async function ensureSimHelper(): Promise<string> {
  if (helperBin && fs.existsSync(helperBin)) return helperBin
  if (!helperPending) helperPending = resolveSimHelper().finally(() => { helperPending = null })
  return helperPending
}

export async function runSimHelper(args: string[], timeout = 60000): Promise<HelperRun> {
  const bin = await ensureSimHelper()
  return runBin(bin, args, timeout)
}

async function runSimHelperOrThrow(args: string[], timeout = 60000): Promise<HelperRun> {
  const r = await runSimHelper(args, timeout)
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout || '').trim() || 'nimbus-sim exited ' + r.code
    throw new Error(msg)
  }
  return r
}

function parseJsonOut<T>(r: HelperRun, what: string): T {
  try { return JSON.parse(r.stdout) as T } catch { throw new Error('Could not parse ' + what + ' output from nimbus-sim') }
}

export interface SimGestureOptions {
  /** Simulator window title substring */
  window?: string
  /** explicit device-screen rect in global display coordinates */
  bounds?: DeviceRect
  /** screenshot aspect W:H override */
  aspect?: string
}

const aspectCache = new Map<string, { aspect: string; at: number }>()

async function deviceAspect(udid: string): Promise<string | undefined> {
  const hit = aspectCache.get(udid)
  if (hit && Date.now() - hit.at < 15000) return hit.aspect
  try {
    const png = await simScreenshotPng(udid)
    const sz = pngSize(png)
    if (sz) {
      const aspect = sz.width + ':' + sz.height
      aspectCache.set(udid, { aspect, at: Date.now() })
      return aspect
    }
  } catch { /* ignore */ }
  return undefined
}

async function commonArgs(udid: string, opts: SimGestureOptions = {}): Promise<string[]> {
  const args: string[] = []
  if (opts.bounds) args.push('--bounds', [opts.bounds.x, opts.bounds.y, opts.bounds.width, opts.bounds.height].map((n) => Number(n)).join(','))
  if (opts.window) args.push('--window', String(opts.window))
  if (opts.aspect) args.push('--aspect', String(opts.aspect))
  else if (!opts.bounds) {
    const a = await deviceAspect(udid)
    if (a) args.push('--aspect', a)
  }
  return args
}

function coord(v: unknown, name: string): number {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(name + ' must be a number (normalized 0..1)')
  if (n < -0.02 || n > 1.02) throw new Error(name + ' must be normalized 0..1 (got ' + n + ')')
  return Math.round(clamp01(n) * 10000) / 10000
}

export async function simWindows(udid?: string): Promise<{ accessibility: boolean; simulatorRunning: boolean; windows: SimWindowInfo[] }> {
  const args = ['windows']
  if (udid) {
    try {
      const id = validateUdid(udid)
      await simBootedName(id)
      const a = await deviceAspect(id)
      if (a) args.push('--aspect', a)
    } catch { /* still list windows without aspect */ }
  }
  const r = await runSimHelperOrThrow(args, 20000)
  return parseJsonOut(r, 'windows')
}

export async function simHelperInfo(): Promise<{ accessibility: boolean; screenLocked: boolean; secureInput: boolean; simulatorRunning: boolean; windows: Array<{ id: number; pid: number; owner: string; title: string; bounds: DeviceRect }> }> {
  const r = await runSimHelperOrThrow(['info'], 15000)
  return parseJsonOut(r, 'info')
}

export async function simTap(udid: string, x: number, y: number, opts: SimGestureOptions & { holdMs?: number } = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const nx = coord(x, 'x')
  const ny = coord(y, 'y')
  const args = ['tap', String(nx), String(ny), ...(opts.holdMs && opts.holdMs > 0 ? ['--hold', String(Math.max(0, Math.min(opts.holdMs, 10000)))] : []), ...(await commonArgs(id, opts))]
  const r = await runSimHelperOrThrow(args, 30000)
  return r.stdout.trim() || 'Tapped ' + nx + ',' + ny
}

export async function simLongPress(udid: string, x: number, y: number, opts: SimGestureOptions & { holdMs?: number } = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const nx = coord(x, 'x')
  const ny = coord(y, 'y')
  const hold = Math.max(100, Math.min(opts.holdMs || 800, 6000))
  const r = await runSimHelperOrThrow(['longpress', String(nx), String(ny), String(hold), ...(await commonArgs(id, opts))], 30000)
  return r.stdout.trim() || 'Long-pressed ' + nx + ',' + ny
}

export async function simSwipe(udid: string, x1: number, y1: number, x2: number, y2: number, opts: SimGestureOptions & { durationMs?: number } = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const ax = coord(x1, 'x1')
  const ay = coord(y1, 'y1')
  const bx = coord(x2, 'x2')
  const by = coord(y2, 'y2')
  const dur = Math.max(60, Math.min(opts.durationMs || 300, 8000))
  const r = await runSimHelperOrThrow(['swipe', String(ax), String(ay), String(bx), String(by), String(dur), ...(await commonArgs(id, opts))], 30000)
  return r.stdout.trim() || 'Swiped'
}

export async function simScroll(udid: string, x: number, y: number, dy: number, opts: SimGestureOptions = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const nx = coord(x, 'x')
  const ny = coord(y, 'y')
  const d = Number(dy)
  if (!Number.isFinite(d)) throw new Error('dy must be a number (pixels; positive scrolls down)')
  const r = await runSimHelperOrThrow(['scroll', String(nx), String(ny), String(Math.max(-5000, Math.min(5000, d))), ...(await commonArgs(id, opts))], 30000)
  return r.stdout.trim() || 'Scrolled'
}

export async function simPinch(udid: string, x: number, y: number, scale: number, opts: SimGestureOptions = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const nx = coord(x, 'x')
  const ny = coord(y, 'y')
  const s = Number(scale)
  if (!Number.isFinite(s) || s <= 0.05 || s > 20) throw new Error('scale must be between 0.05 and 20')
  const r = await runSimHelperOrThrow(['pinch', String(nx), String(ny), String(s), ...(await commonArgs(id, opts))], 30000)
  return r.stdout.trim() || 'Pinched'
}

export async function simTypeText(udid: string, text: string, opts: SimGestureOptions & { method?: 'paste' | 'keys' } = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const t = String(text ?? '')
  if (!t) throw new Error('text is required')
  if (t.length > 4000) throw new Error('text is too long (max 4000 chars)')
  const method = opts.method === 'keys' ? 'keys' : 'paste'
  const r = await runSimHelperOrThrow(['type', '--text', t, '--method', method, ...(await commonArgs(id, opts))], 45000)
  return r.stdout.trim() || 'Typed ' + t.length + ' chars'
}

export async function simPressKey(udid: string, key: string, opts: SimGestureOptions = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const k = String(key || '').trim().toLowerCase()
  if (!k || !/^[a-z0-9-]{1,40}$/.test(k)) throw new Error('key must be a key name like home, lock, volume-up, volume-down, rotate-left, return, escape')
  const r = await runSimHelperOrThrow(['key', k, ...(await commonArgs(id, opts))], 30000)
  return r.stdout.trim() || 'Pressed ' + k
}

/** OCR an image file with nimbus-sim (Vision, JSON boxes), falling back to the bundled nimbus-ocr text helper. */
export async function ocrImageFile(file: string): Promise<{ lines: OcrLine[]; engine: 'nimbus-sim' | 'nimbus-ocr' | 'none' }> {
  try {
    const r = await runSimHelper(['ocr', file], 60000)
    if (r.code === 0) {
      const parsed = JSON.parse(r.stdout) as { lines?: Array<Partial<OcrLine>> }
      const lines: OcrLine[] = (parsed.lines || []).filter((l) => typeof l.text === 'string' && l.text.trim()).map((l) => ({
        text: String(l.text || '').trim(),
        confidence: Number(l.confidence) || 0,
        x: clamp01(Number(l.x) || 0),
        y: clamp01(Number(l.y) || 0),
        w: Math.max(0, Math.min(1, Number(l.w) || 0)),
        h: Math.max(0, Math.min(1, Number(l.h) || 0))
      }))
      return { lines, engine: 'nimbus-sim' }
    }
  } catch { /* fall through to nimbus-ocr */ }
  const ocrBin = findBundledHelper('nimbus-ocr')
  if (ocrBin) {
    const r = await runBin(ocrBin, [file], 30000)
    if (r.code === 0) {
      const lines: OcrLine[] = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((text) => ({ text, confidence: 0, x: 0, y: 0, w: 0, h: 0 }))
      return { lines, engine: 'nimbus-ocr' }
    }
  }
  return { lines: [], engine: 'none' }
}

async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try { return await p } catch { return fallback }
}

export async function simUiInfo(udid: string, opts: { includeImage?: boolean } = {}): Promise<SimUiResult> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const png = await simScreenshotPng(id)
  const size = pngSize(png) || { width: 0, height: 0 }
  const tmp = path.join(os.tmpdir(), 'nimbus-sim-ui-' + id + '-' + Date.now() + '.png')
  fs.writeFileSync(tmp, png)
  let ocr: { lines: OcrLine[]; engine: 'nimbus-sim' | 'nimbus-ocr' | 'none' }
  try { ocr = await ocrImageFile(tmp) } finally { try { fs.unlinkSync(tmp) } catch { /* ignore */ } }
  const [runningApps, appearance, contentSize, statusBar] = await Promise.all([
    safe(simRunningApps(id), []),
    safe(simAppearanceGet(id), ''),
    safe(simContentSizeGet(id), ''),
    safe(simStatusBarList(id), '')
  ])
  const currentApp = runningApps.find((a) => a !== 'com.apple.SpringBoard') || runningApps[0]
  const res: SimUiResult = {
    udid: id,
    width: size.width,
    height: size.height,
    lines: ocr.lines,
    text: ocr.lines.map((l) => l.text),
    runningApps,
    currentApp,
    appearance: appearance || undefined,
    contentSize: contentSize || undefined,
    statusBar: statusBar || undefined,
    ocrEngine: ocr.engine
  }
  if (opts.includeImage) res.screenshotDataUrl = 'data:image/png;base64,' + png.toString('base64')
  return res
}

/** Booted devices helper for the pane: list + booted state (wraps simList). */
export async function simBootedDevices(): Promise<Array<{ udid: string; name: string }>> {
  const list = await simList()
  return list.filter((d) => d.state === 'Booted').map((d) => ({ udid: d.udid, name: d.name }))
}
