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


// ---------------------------------------------------------------- idb (Meta iOS Debug Bridge) integration
export type SimBridgeKind = 'idb' | 'helper'

export interface SimUiElement {
  role: string
  label: string
  value?: string
  identifier?: string
  /** normalized 0..1 rect, top-left origin */
  bounds?: { x: number; y: number; w: number; h: number }
  /** device frame in points (idb AX) or pixels (OCR fallback) */
  frame?: { x: number; y: number; width: number; height: number }
  source: 'ax' | 'ocr'
  confidence?: number
}

export interface SimUiDescribeResult {
  udid: string
  bridge: SimBridgeKind
  source: 'idb-ax' | 'ocr'
  width: number
  height: number
  elements: SimUiElement[]
  note?: string
}

export interface SimIdbStatus {
  idbAvailable: boolean
  idbPath?: string
  idbVersion?: string
  companionAvailable: boolean
  companionPath?: string
  connected: boolean
  udid?: string
  bridge: SimBridgeKind
  detail: string
}

function isExecutableFile(p: string): boolean {
  try { return fs.statSync(p).isFile() && (fs.accessSync(p, fs.constants.X_OK), true) } catch { return false }
}

function whichBin(name: string): string | null {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'))
  for (const d of dirs) {
    const p = path.join(d, name)
    if (isExecutableFile(p)) return p
  }
  return null
}

interface IdbDetection { idb: string | null; companion: string | null; version?: string; at: number }
let idbDetected: IdbDetection | null = null

async function detectIdb(force = false): Promise<IdbDetection> {
  if (!force && idbDetected && Date.now() - idbDetected.at < 15000) return idbDetected
  const idbOverride = process.env.NIMBUS_IDB_PATH
  const compOverride = process.env.NIMBUS_IDB_COMPANION_PATH
  const idb = idbOverride !== undefined ? (isExecutableFile(idbOverride) ? idbOverride : null) : whichBin('idb')
  const companion = compOverride !== undefined ? (isExecutableFile(compOverride) ? compOverride : null) : whichBin('idb_companion')
  let version: string | undefined
  if (idb) {
    const r = await runBin(idb, ['--version'], 5000)
    const line = (r.code === 0 ? (r.stdout || r.stderr) : '').trim().split(/\r?\n/)[0]
    if (line) version = line.slice(0, 100)
  }
  idbDetected = { idb, companion, version, at: Date.now() }
  return idbDetected
}

const idbConnected = new Map<string, number>()
const IDB_CONNECT_TTL = 5 * 60 * 1000

async function ensureIdbConnected(udid: string, idbPath: string): Promise<boolean> {
  const at = idbConnected.get(udid)
  if (at && Date.now() - at < IDB_CONNECT_TTL) return true
  const r = await runBin(idbPath, ['connect', udid], 12000)
  if (r.code === 0 || /already|connected/i.test((r.stderr || '') + (r.stdout || ''))) {
    idbConnected.set(udid, Date.now())
    return true
  }
  return false
}

async function runIdb(udid: string, args: string[], timeout = 30000): Promise<HelperRun> {
  const d = await detectIdb()
  if (!d.idb) return { code: 127, stdout: '', stderr: 'idb not installed' }
  if (!(await ensureIdbConnected(udid, d.idb))) return { code: 1, stdout: '', stderr: 'idb could not connect to ' + udid }
  const r = await runBin(d.idb, [...args, '--udid', udid], timeout)
  if (r.code !== 0 && /usage|unrecognized|arguments|option/i.test((r.stderr || '') + (r.stdout || ''))) {
    return runBin(d.idb, ['--udid', udid, ...args], timeout)
  }
  return r
}

function firstString(...vals: unknown[]): string {
  for (const v of vals) {
    if (v === undefined || v === null) continue
    const s = String(v).trim()
    if (s) return s
  }
  return ''
}

function parseIdbFrameString(raw: unknown): { x: number; y: number; width: number; height: number } | null {
  if (typeof raw !== 'string') return null
  const nums = raw.match(/-?\d+(?:\.\d+)?/g)
  if (!nums || nums.length < 4) return null
  const [x, y, width, height] = nums.slice(0, 4).map(Number)
  if (![x, y, width, height].every(Number.isFinite) || width < 0 || height < 0) return null
  return { x, y, width, height }
}

function frameFromIdbItem(item: any): { x: number; y: number; width: number; height: number } | null {
  const f = item?.frame
  if (f && typeof f === 'object') {
    const r = {
      x: Number(f.x ?? f.origin?.x ?? NaN),
      y: Number(f.y ?? f.origin?.y ?? NaN),
      width: Number(f.width ?? f.size?.width ?? NaN),
      height: Number(f.height ?? f.size?.height ?? NaN)
    }
    if ([r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width >= 0 && r.height >= 0) return r
  }
  for (const k of ['AXFrame', 'axFrame', 'Frame']) {
    const parsed = parseIdbFrameString(item?.[k])
    if (parsed) return parsed
  }
  return null
}

function flattenIdbTree(root: any, out: any[] = [], depth = 0): any[] {
  if (!root || typeof root !== 'object' || depth > 80) return out
  out.push(root)
  const children = (root as any).children
  if (Array.isArray(children)) for (const c of children) flattenIdbTree(c, out, depth + 1)
  return out
}

/** Parse `idb ui describe-all --json` output into structured elements with normalized bounds + device frames. */
export function parseIdbDescribeAll(input: unknown, opts: { maxElements?: number } = {}): { width: number; height: number; elements: SimUiElement[] } {
  let data: any = input
  if (typeof input === 'string') {
    try { data = JSON.parse(input) } catch { return { width: 0, height: 0, elements: [] } }
  }
  let list: any[] = []
  if (Array.isArray(data)) list = data
  else if (data && typeof data === 'object') {
    if (Array.isArray((data as any).elements)) list = (data as any).elements
    else if (Array.isArray((data as any).tree)) list = (data as any).tree
    else if ((data as any).children) list = flattenIdbTree(data)
    else if (data !== null && typeof data === 'object') list = [data]
  }
  const raw: Array<{ item: any; frame: { x: number; y: number; width: number; height: number } | null }> = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const children = (item as any).children
    if (Array.isArray(children) && (item as any).role === undefined && (item as any).type === undefined) {
      for (const c of flattenIdbTree(item)) raw.push({ item: c, frame: frameFromIdbItem(c) })
      continue
    }
    raw.push({ item, frame: frameFromIdbItem(item) })
  }
  let width = 0
  let height = 0
  for (const r of raw) {
    const role = String(r.item.role || r.item.role_description || r.item.type || r.item.AXRole || '')
    if (/^AXApplication$/i.test(role) || /^application$/i.test(role)) {
      if (r.frame && r.frame.width > 0 && r.frame.height > 0) {
        width = Math.round(r.frame.width)
        height = Math.round(r.frame.height)
        break
      }
    }
  }
  if (!width || !height) {
    let maxX = 0
    let maxY = 0
    for (const r of raw) {
      if (!r.frame) continue
      maxX = Math.max(maxX, r.frame.x + r.frame.width)
      maxY = Math.max(maxY, r.frame.y + r.frame.height)
    }
    width = Math.round(maxX)
    height = Math.round(maxY)
  }
  const maxElements = Math.max(1, Math.min(Number(opts.maxElements) || 600, 5000))
  const elements: SimUiElement[] = []
  for (const { item, frame } of raw) {
    if (elements.length >= maxElements) break
    const role = firstString(item.role, item.role_description, item.type, item.AXRole) || 'element'
    const label = firstString(item.label, item.AXLabel, item.title, item.displayName, item.name)
    const value = firstString(item.value, item.AXValue, item.text)
    const identifier = firstString(item.identifier, item.AXUniqueId, item.uniqueId, item.accessibilityIdentifier, item.name)
    if (!label && !value && !identifier && !frame) continue
    let bounds: SimUiElement['bounds']
    if (frame && width > 0 && height > 0) {
      bounds = {
        x: clamp01(frame.x / width),
        y: clamp01(frame.y / height),
        w: clamp01(frame.width / width),
        h: clamp01(frame.height / height)
      }
    }
    elements.push({
      role, label,
      ...(value ? { value } : {}),
      ...(identifier ? { identifier } : {}),
      ...(frame ? { frame } : {}),
      ...(bounds ? { bounds } : {}),
      source: 'ax'
    })
  }
  return { width, height, elements }
}

export function ocrElementsFromLines(lines: OcrLine[], width: number, height: number): SimUiElement[] {
  return (lines || []).filter((l) => l && typeof l.text === 'string' && l.text.trim()).map((l) => ({
    role: 'text',
    label: l.text.trim(),
    source: 'ocr' as const,
    confidence: Number(l.confidence) || 0,
    bounds: { x: clamp01(l.x), y: clamp01(l.y), w: Math.max(0, Math.min(1, Number(l.w) || 0)), h: Math.max(0, Math.min(1, Number(l.h) || 0)) },
    ...(width > 0 && height > 0 ? { frame: { x: Math.round(l.x * width), y: Math.round(l.y * height), width: Math.round(l.w * width), height: Math.round(l.h * height) } } : {})
  }))
}

const idbSizeCache = new Map<string, { width: number; height: number; at: number }>()

async function idbScreenSize(udid: string): Promise<{ width: number; height: number } | null> {
  const hit = idbSizeCache.get(udid)
  if (hit && Date.now() - hit.at < 60000) return { width: hit.width, height: hit.height }
  const r = await runIdb(udid, ['ui', 'describe-all', '--json'], 20000)
  if (r.code === 0) {
    const parsed = parseIdbDescribeAll(r.stdout)
    if (parsed.width > 0 && parsed.height > 0) {
      idbSizeCache.set(udid, { width: parsed.width, height: parsed.height, at: Date.now() })
      return { width: parsed.width, height: parsed.height }
    }
  }
  try {
    const sz = pngSize(await simScreenshotPng(udid))
    if (sz && sz.width > 0 && sz.height > 0) return sz
  } catch { /* ignore */ }
  return null
}

async function tryIdbTap(udid: string, nx: number, ny: number): Promise<string | null> {
  const d = await detectIdb()
  if (!d.idb) return null
  const size = await idbScreenSize(udid)
  if (!size) return null
  const x = Math.round(clamp01(nx) * Math.max(0, size.width - 1))
  const y = Math.round(clamp01(ny) * Math.max(0, size.height - 1))
  const r = await runIdb(udid, ['ui', 'tap', String(x), String(y)], 15000)
  return r.code === 0 ? 'Tapped ' + x + ',' + y + ' (idb)' : null
}

async function tryIdbSwipe(udid: string, ax: number, ay: number, bx: number, by: number, dur: number): Promise<string | null> {
  const d = await detectIdb()
  if (!d.idb) return null
  const size = await idbScreenSize(udid)
  if (!size) return null
  const pt = (nx: number, ny: number): [string, string] => [
    String(Math.round(clamp01(nx) * Math.max(0, size.width - 1))),
    String(Math.round(clamp01(ny) * Math.max(0, size.height - 1)))
  ]
  const [x1, y1] = pt(ax, ay)
  const [x2, y2] = pt(bx, by)
  let r = await runIdb(udid, ['ui', 'swipe', x1, y1, x2, y2, '--duration', (Math.max(60, dur) / 1000).toFixed(2)], 20000)
  if (r.code !== 0) r = await runIdb(udid, ['ui', 'swipe', x1, y1, x2, y2], 20000)
  return r.code === 0 ? 'Swiped ' + x1 + ',' + y1 + ' -> ' + x2 + ',' + y2 + ' (idb)' : null
}

async function tryIdbType(udid: string, text: string): Promise<string | null> {
  const d = await detectIdb()
  if (!d.idb) return null
  const r = await runIdb(udid, ['ui', 'text', text], 30000)
  return r.code === 0 ? 'Typed ' + text.length + ' chars (idb)' : null
}

const IDB_KEY_MAP: Record<string, string> = {
  home: 'HOME', lock: 'LOCK', 'volume-up': 'VOLUME_UP', 'volume-down': 'VOLUME_DOWN',
  return: 'RETURN', enter: 'RETURN', escape: 'ESCAPE', tab: 'TAB', space: 'SPACE', delete: 'DELETE',
  backspace: 'DELETE', up: 'UP', down: 'DOWN', left: 'LEFT', right: 'RIGHT'
}

async function tryIdbKey(udid: string, key: string): Promise<string | null> {
  const d = await detectIdb()
  if (!d.idb) return null
  const mapped = IDB_KEY_MAP[key]
  if (!mapped) return null
  const r = await runIdb(udid, ['ui', 'key', mapped], 15000)
  return r.code === 0 ? 'Pressed ' + key + ' (idb)' : null
}

export async function simIdbStatus(udid?: string): Promise<SimIdbStatus> {
  const d = await detectIdb()
  let id = ''
  let devState = ''
  let connected = false
  if (udid) {
    try {
      id = validateUdid(udid)
      if (d.idb) {
        const devs = await simList().catch(() => [])
        const dev = devs.find((x) => x.udid === id)
        devState = dev?.state || ''
        if (devState === 'Booted') connected = await ensureIdbConnected(id, d.idb)
      }
    } catch { id = '' }
  }
  let bridge: SimBridgeKind = d.idb ? 'idb' : 'helper'
  if (d.idb && id && devState === 'Booted' && !connected) bridge = 'helper'
  let detail: string
  if (!d.idb) detail = 'idb not installed — using nimbus-sim helper (CGEvent + Vision OCR)'
  else if (!d.companion) detail = 'idb installed (' + (d.version || 'version unknown') + ') but idb_companion was not found on PATH' + (connected ? '; idb connected' : '')
  else if (id && devState === 'Booted') detail = connected ? 'idb ' + (d.version || '') + ' connected to ' + id : 'idb present but could not connect to ' + id + ' — falling back to nimbus-sim helper'
  else if (id && devState && devState !== 'Booted') detail = 'idb available; device is ' + devState + ' (boot it to connect)'
  else detail = 'idb ' + (d.version || '') + ' with idb_companion available'
  return {
    idbAvailable: Boolean(d.idb),
    idbPath: d.idb || undefined,
    idbVersion: d.version,
    companionAvailable: Boolean(d.companion),
    companionPath: d.companion || undefined,
    connected,
    udid: id || undefined,
    bridge,
    detail
  }
}

export async function simIdbScreenshot(udid: string): Promise<Buffer> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const file = path.join(os.tmpdir(), 'nimbus-idb-shot-' + id + '-' + Date.now() + '.png')
  try {
    const r = await runIdb(id, ['screenshot', file], 30000)
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || 'idb screenshot failed').trim().slice(-400))
    return fs.readFileSync(file)
  } finally { try { fs.unlinkSync(file) } catch { /* ignore */ } }
}

export async function simUiDescribe(udid: string, opts: { maxElements?: number } = {}): Promise<SimUiDescribeResult> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const maxElements = Math.max(1, Math.min(Number(opts.maxElements) || 400, 3000))
  const d = await detectIdb()
  if (d.idb) {
    const r = await runIdb(id, ['ui', 'describe-all', '--json'], 30000)
    if (r.code === 0) {
      const parsed = parseIdbDescribeAll(r.stdout, { maxElements })
      if (parsed.elements.length) {
        if (parsed.width > 0 && parsed.height > 0) idbSizeCache.set(id, { width: parsed.width, height: parsed.height, at: Date.now() })
        return { udid: id, bridge: 'idb', source: 'idb-ax', width: parsed.width, height: parsed.height, elements: parsed.elements }
      }
    }
  }
  const png = await simScreenshotPng(id)
  const size = pngSize(png) || { width: 0, height: 0 }
  const tmp = path.join(os.tmpdir(), 'nimbus-sim-desc-' + id + '-' + Date.now() + '.png')
  fs.writeFileSync(tmp, png)
  let lines: OcrLine[] = []
  try { lines = (await ocrImageFile(tmp)).lines } finally { try { fs.unlinkSync(tmp) } catch { /* ignore */ } }
  const elements = ocrElementsFromLines(lines, size.width, size.height)
  return {
    udid: id, bridge: 'helper', source: 'ocr', width: size.width, height: size.height, elements,
    note: d.idb ? 'idb describe-all failed or returned no elements; used Vision OCR' : 'idb not installed; used Vision OCR'
  }
}

export async function simTap(udid: string, x: number, y: number, opts: SimGestureOptions & { holdMs?: number } = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const nx = coord(x, 'x')
  const ny = coord(y, 'y')
  if (!opts.bounds && !opts.window) {
    const viaIdb = await tryIdbTap(id, nx, ny)
    if (viaIdb) return viaIdb
  }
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
  if (!opts.bounds && !opts.window) {
    const viaIdb = await tryIdbSwipe(id, ax, ay, bx, by, dur)
    if (viaIdb) return viaIdb
  }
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
  if (!opts.bounds && !opts.window) {
    const viaIdb = await tryIdbType(id, t)
    if (viaIdb) return viaIdb
  }
  const r = await runSimHelperOrThrow(['type', '--text', t, '--method', method, ...(await commonArgs(id, opts))], 45000)
  return r.stdout.trim() || 'Typed ' + t.length + ' chars'
}

export async function simPressKey(udid: string, key: string, opts: SimGestureOptions = {}): Promise<string> {
  const id = validateUdid(udid)
  await simBootedName(id)
  const k = String(key || '').trim().toLowerCase()
  if (!k || !/^[a-z0-9-]{1,40}$/.test(k)) throw new Error('key must be a key name like home, lock, volume-up, volume-down, rotate-left, return, escape')
  if (!opts.bounds && !opts.window) {
    const viaIdb = await tryIdbKey(id, k)
    if (viaIdb) return viaIdb
  }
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

export async function simUiInfo(udid: string, opts: { includeImage?: boolean } = {}): Promise<SimUiResult & { bridge?: SimBridgeKind }> {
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
  let bridge: SimBridgeKind = 'helper'
  try {
    const d = await detectIdb()
    if (d.idb && (await ensureIdbConnected(id, d.idb))) bridge = 'idb'
  } catch { /* helper */ }
  const res: SimUiResult & { bridge?: SimBridgeKind } = {
    bridge,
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
