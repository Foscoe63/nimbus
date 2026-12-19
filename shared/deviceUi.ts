// Pure helpers shared by device services, agent tools, IPC and the renderer (no Node/DOM imports).

export interface DeviceRect { x: number; y: number; width: number; height: number }
export interface UiBounds { x1: number; y1: number; x2: number; y2: number }

export interface UiNode {
  className: string
  text: string
  desc: string
  resourceId: string
  package: string
  bounds: UiBounds
  clickable: boolean
  longClickable: boolean
  checkable: boolean
  checked: boolean
  enabled: boolean
  focusable: boolean
  focused: boolean
  scrollable: boolean
  selected: boolean
  children: UiNode[]
}

export interface OcrLine { text: string; confidence: number; x: number; y: number; w: number; h: number }

export interface SimWindowInfo {
  id: number
  pid: number
  title: string
  bounds: DeviceRect
  screen: DeviceRect
  frontmost?: boolean
}

export interface SimUiResult {
  udid: string
  width: number
  height: number
  screenshots?: number
  lines: OcrLine[]
  text: string[]
  runningApps: string[]
  currentApp?: string
  appearance?: string
  contentSize?: string
  statusBar?: string
  ocrEngine: 'nimbus-sim' | 'nimbus-ocr' | 'none'
  screenshotDataUrl?: string
}

export interface SimAppInfo { bundleId: string; name: string; version?: string; path?: string; dataContainer?: string }

export interface AndroidDeviceInfo { serial: string; state: string; model?: string }
export interface AndroidAvdList { avds: string[]; devices: AndroidDeviceInfo[]; tools: boolean }
export interface AndroidImageInfo { id: string; api?: string; tag?: string; abi?: string }
export interface AndroidPackageInfo { package: string; activity?: string }
export interface AndroidUiResult { tree: string; xml: string; nodes: number; width?: number; height?: number; focus?: string }
export interface AndroidFocusInfo { package: string; activity: string; raw: string }

export interface DeviceBuildResult {
  ok: boolean
  output: string
  elapsedMs: number
  appPath?: string
  bundleId?: string
  apkPath?: string
  package?: string
  installed?: boolean
  launched?: boolean
}

// ---------------------------------------------------------------- coordinate mapping
export function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
}

/** Map normalized device coords (0..1) onto a screen rect (e.g. the Simulator window's device-screen rect). */
export function mapNormalizedToScreen(rect: DeviceRect, nx: number, ny: number): { x: number; y: number } {
  return { x: rect.x + clamp01(nx) * rect.width, y: rect.y + clamp01(ny) * rect.height }
}

/** Map normalized device coords to integer device pixels for a screenshot/screen of size w x h. */
export function mapNormalizedToDevice(w: number, h: number, nx: number, ny: number): { x: number; y: number } {
  const cw = Math.max(1, Math.round(w))
  const ch = Math.max(1, Math.round(h))
  return { x: Math.min(cw - 1, Math.max(0, Math.round(clamp01(nx) * (cw - 1)))), y: Math.min(ch - 1, Math.max(0, Math.round(clamp01(ny) * (ch - 1)))) }
}

/** Inverse: device pixel coords -> normalized (0..1). */
export function mapDeviceToNormalized(w: number, h: number, x: number, y: number): { nx: number; ny: number } {
  const cw = Math.max(1, w)
  const ch = Math.max(1, h)
  return { nx: clamp01(x / cw), ny: clamp01(y / ch) }
}

/** Fit an aspect ratio (w/h) inside a rect, centered (mirrors the Swift helper's screen rect heuristic). */
export function fitAspectInRect(rect: DeviceRect, aspect: number): DeviceRect {
  if (!(aspect > 0.05 && aspect < 20)) return rect
  const ra = rect.width / Math.max(1, rect.height)
  let w = rect.width
  let h = rect.height
  if (ra > aspect) w = rect.height * aspect
  else h = rect.width / aspect
  return { x: rect.x + (rect.width - w) / 2, y: rect.y + (rect.height - h) / 2, width: w, height: h }
}

/** Parse PNG width/height from the IHDR chunk. */
export function pngSize(bytes: Uint8Array | null | undefined): { width: number; height: number } | null {
  if (!bytes || bytes.length < 24) return null
  const sig = [137, 80, 78, 71, 13, 10, 26, 10]
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = dv.getUint32(16, false)
  const height = dv.getUint32(20, false)
  if (!width || !height) return null
  return { width, height }
}

// ---------------------------------------------------------------- Android UIAutomator XML
function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e: string) => {
    if (e === 'amp') return '&'
    if (e === 'lt') return '<'
    if (e === 'gt') return '>'
    if (e === 'quot') return '"'
    if (e === 'apos') return "'"
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16) || 32)
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10) || 32)
    return m
  })
}

export function parseBoundsAttr(raw: string | undefined): UiBounds {
  const m = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec((raw || '').trim())
  if (!m) return { x1: 0, y1: 0, x2: 0, y2: 0 }
  return { x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) }
}

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z0-9_:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) out[m[1]] = decodeXmlEntities(m[3] !== undefined ? m[3] : (m[4] || ''))
  return out
}

function boolAttr(v: string | undefined): boolean {
  return v === 'true' || v === '1'
}

function nodeFromAttrs(a: Record<string, string>): UiNode {
  return {
    className: a.class || a['class'] || '',
    text: a.text || '',
    desc: a['content-desc'] || '',
    resourceId: a['resource-id'] || '',
    package: a.package || '',
    bounds: parseBoundsAttr(a.bounds),
    clickable: boolAttr(a.clickable),
    longClickable: boolAttr(a['long-clickable']),
    checkable: boolAttr(a.checkable),
    checked: boolAttr(a.checked),
    enabled: a.enabled === undefined ? true : boolAttr(a.enabled),
    focusable: boolAttr(a.focusable),
    focused: boolAttr(a.focused),
    scrollable: boolAttr(a.scrollable),
    selected: boolAttr(a.selected),
    children: []
  }
}

/** Parse `uiautomator dump` XML into a node tree using a tiny tag scanner (no DOM needed). */
export function parseUiXml(xml: string, maxNodes = 8000): UiNode | null {
  if (!xml) return null
  let root: UiNode | null = null
  const stack: UiNode[] = []
  let count = 0
  let i = 0
  const src = String(xml)
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt < 0) break
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      i = end < 0 ? src.length : end + 3
      continue
    }
    const gt = src.indexOf('>', lt + 1)
    if (gt < 0) break
    const raw = src.slice(lt + 1, gt).trim()
    i = gt + 1
    if (!raw || raw.startsWith('?') || raw.startsWith('!')) continue
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim().toLowerCase()
      if (name === 'node' && stack.length) stack.pop()
      continue
    }
    const selfClosing = raw.endsWith('/')
    const body = selfClosing ? raw.slice(0, -1).trim() : raw
    const sp = body.search(/\s/)
    const tag = (sp < 0 ? body : body.slice(0, sp)).toLowerCase()
    if (tag !== 'node') continue
    if (count >= maxNodes) break
    count++
    const node = nodeFromAttrs(parseAttrs(sp < 0 ? '' : body.slice(sp)))
    if (stack.length) stack[stack.length - 1].children.push(node)
    else if (!root) root = node
    else stack[0].children.push(node)
    if (!selfClosing) stack.push(node)
  }
  return root
}

export function flattenUiNodes(root: UiNode | null): UiNode[] {
  const out: UiNode[] = []
  const walk = (n: UiNode): void => {
    out.push(n)
    for (const c of n.children) walk(c)
  }
  if (root) walk(root)
  return out
}

function shortClass(cls: string): string {
  const t = cls.split('.').pop() || cls
  return t.replace(/^\w/, (c) => c.toLowerCase())
}

/** Readable indented tree summary of the UI hierarchy for tools/UI viewers. */
export function formatUiTree(root: UiNode | null, opts?: { maxLines?: number; maxText?: number }): string {
  if (!root) return '(empty UI hierarchy)'
  const maxLines = opts?.maxLines ?? 400
  const maxText = opts?.maxText ?? 120
  const lines: string[] = []
  const clip = (s: string): string => {
    const t = s.replace(/\s+/g, ' ').trim()
    return t.length > maxText ? t.slice(0, maxText - 1) + '…' : t
  }
  const walk = (n: UiNode, depth: number): void => {
    if (lines.length >= maxLines) return
    const parts: string[] = [shortClass(n.className) || 'node']
    if (n.text) parts.push('text="' + clip(n.text) + '"')
    if (n.desc) parts.push('desc="' + clip(n.desc) + '"')
    if (n.resourceId) parts.push('id=' + n.resourceId.replace(/^[^:]+:id\//, ''))
    const b = n.bounds
    parts.push('[' + b.x1 + ',' + b.y1 + '][' + b.x2 + ',' + b.y2 + ']')
    const flags: string[] = []
    if (n.clickable) flags.push('click')
    if (n.longClickable) flags.push('long')
    if (n.checkable) flags.push(n.checked ? 'checked' : 'unchecked')
    if (n.scrollable) flags.push('scroll')
    if (n.focused) flags.push('focused')
    if (n.selected) flags.push('selected')
    if (!n.enabled) flags.push('disabled')
    if (flags.length) parts.push('(' + flags.join(',') + ')')
    lines.push('  '.repeat(depth) + parts.join(' '))
    for (const c of n.children) walk(c, depth + 1)
  }
  walk(root, 0)
  const total = flattenUiNodes(root).length
  if (lines.length >= maxLines) lines.push('… (' + (total - maxLines) + ' more nodes)')
  return lines.join('\n')
}

/** Nodes with text/desc matching a substring (case-insensitive), useful to locate tap targets. */
export function findUiNodes(root: UiNode | null, query: string): UiNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return flattenUiNodes(root).filter((n) => n.text.toLowerCase().includes(q) || n.desc.toLowerCase().includes(q) || n.resourceId.toLowerCase().includes(q))
}

// ---------------------------------------------------------------- adb / android parsing
export function parseAdbDevices(stdout: string): AndroidDeviceInfo[] {
  const out: AndroidDeviceInfo[] = []
  const lines = String(stdout || '').split(/\r?\n/)
  for (const line of lines) {
    const t = line.trim()
    if (!t || t.startsWith('List of devices') || t.startsWith('*')) continue
    const parts = t.split(/\s+/)
    if (parts.length < 2) continue
    if (parts[0].startsWith('-')) continue
    out.push({ serial: parts[0], state: parts[1] })
  }
  return out
}

export function parseWmSize(stdout: string): { width: number; height: number } | null {
  const s = String(stdout || '')
  const ov = /Override size:\s*(\d+)x(\d+)/.exec(s)
  const ph = /Physical size:\s*(\d+)x(\d+)/.exec(s)
  const m = ov || ph
  if (!m) return null
  const width = Number(m[1])
  const height = Number(m[2])
  if (!(width > 0 && height > 0 && width <= 20000 && height <= 20000)) return null
  return { width, height }
}

export function parseCurrentFocus(dumpsys: string): AndroidFocusInfo | null {
  const s = String(dumpsys || '')
  const patterns = [
    /mCurrentFocus=Window\{[^}]*\s([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)\}/,
    /mFocusedApp=.*?\s([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)\}/,
    /mResumedActivity:.*?\s([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)\s/
  ]
  for (const re of patterns) {
    const m = re.exec(s)
    if (m) return { package: m[1], activity: m[2], raw: m[0].slice(0, 300) }
  }
  return null
}

export function parseAdbPackages(stdout: string): string[] {
  const set = new Set<string>()
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = /^package:(\S+)/.exec(line.trim())
    if (m) set.add(m[1])
  }
  return Array.from(set).sort()
}

export function parseInstalledImages(stdout: string): AndroidImageInfo[] {
  const seen = new Map<string, AndroidImageInfo>()
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const first = line.trim().split(/\s+/)[0] || ''
    if (!first.startsWith('system-images;')) continue
    const parts = first.split(';')
    if (parts.length < 4) continue
    const [, api, tag, abi] = parts
    if (!api || !tag || !abi) continue
    if (!seen.has(first)) seen.set(first, { id: first, api, tag, abi })
  }
  return Array.from(seen.values()).sort((a, b) => a.id.localeCompare(b.id))
}

/** Resolve a launchable activity from `cmd package resolve-activity --brief` output (pkg/.Activity). */
export function parseResolvedActivity(stdout: string): string | undefined {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const last = lines[lines.length - 1] || ''
  const m = /^([A-Za-z0-9_.]+)\/([A-Za-z0-9_.$]+)$/.exec(last)
  if (!m) return undefined
  const pkg = m[1]
  let act = m[2]
  if (act.startsWith('.')) act = pkg + act
  return pkg + '/' + act
}

/** Escape text for `adb shell input text`: spaces become %s and shell metacharacters are backslash-escaped. */
export function escapeAdbInputText(text: string): string {
  const clean = String(text ?? '').replace(/[\r\n\t]+/g, ' ')
  const spaces = clean.replace(/ /g, '%s')
  return spaces.replace(/([\\'"`$&|;<>()*?~!#\[\]{}])/g, '\\$1')
}

export function parseApkPackage(aaptOutput: string): string | undefined {
  const m = /package:\s+name='([^']+)'/.exec(String(aaptOutput || ''))
  return m ? m[1] : undefined
}

// ---------------------------------------------------------------- validators
export function validateAvdName(name: string): string {
  const n = String(name || '').trim()
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(n) || n === '.' || n === '..' || n.startsWith('-')) throw new Error('Invalid AVD name (1-64 chars: letters, digits, . _ -)')
  return n
}

export function validateAndroidPackage(pkg: string): string {
  const p = String(pkg || '').trim()
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(p)) throw new Error('Invalid Android package name: ' + p)
  return p
}

export function validateAndroidActivity(activity: string): string {
  const a = String(activity || '').trim()
  if (!/^[A-Za-z0-9_.$]+$/.test(a)) throw new Error('Invalid Android activity name: ' + a)
  return a
}

export function validateSerial(serial: string): string {
  const s = String(serial || '').trim()
  if (!s || s.startsWith('-') || !/^[A-Za-z0-9._:-]{1,80}$/.test(s)) throw new Error('Invalid adb serial: ' + s)
  return s
}

export function validateUdid(udid: string): string {
  const u = String(udid || '').trim()
  if (!/^[0-9A-Fa-f-]{8,40}$/.test(u)) throw new Error('Invalid simulator udid: ' + u)
  return u
}

export function validateBundleId(id: string): string {
  const b = String(id || '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(b)) throw new Error('Invalid bundle id: ' + b)
  return b
}

export function validateUrl(url: string): string {
  const u = String(url || '').trim()
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(u) && !/^[A-Za-z][A-Za-z0-9+.-]*:[^\s]/.test(u)) throw new Error('Invalid URL: ' + u)
  if (/[\s'"`<>|\\]/.test(u)) throw new Error('URL contains unsupported characters')
  if (u.length > 2048) throw new Error('URL is too long')
  return u
}

export function tailText(text: string, maxLines = 40, maxChars = 6000): string {
  const lines = String(text || '').replace(/\r/g, '').trimEnd().split('\n')
  let out = lines.slice(-maxLines).join('\n')
  if (out.length > maxChars) out = out.slice(-maxChars)
  return out
}
