// Electron-side computer driver: wraps the compiled CGEvent helper (agent/computerSwift.ts) and AX helper.
import { app } from 'electron'
import path from 'path'
import {
  ensureComputerHelper, type ComputerHelper, type ExtendedComputerDriver, type ScreenInfo, type WindowInfo, type AppInfo,
  type CaptureResult, type PreflightInfo, type AxSelector, type AxMatchedInfo, type AxActionResult, type AppClickResult
} from '../agent/computerSwift'
import { axBinDir, runAxTree, runAxAction } from '../agent/axSwift'

let helperPromise: Promise<ComputerHelper> | null = null

export function computerBinDir(): string {
  return path.join(app.getPath('userData'), 'bin')
}

export async function getComputerHelper(): Promise<ComputerHelper> {
  if (!helperPromise) helperPromise = ensureComputerHelper(computerBinDir()).catch((e) => { helperPromise = null; throw e })
  return helperPromise
}

const clampZoom = (z: unknown): number => {
  const n = Number(z)
  return Number.isFinite(n) ? Math.max(1, Math.min(4, n)) : 1
}

function normalizeButton(b: unknown): 'left' | 'right' | 'middle' {
  const s = String(b || 'left').toLowerCase()
  return s === 'right' ? 'right' : s === 'middle' || s === 'center' ? 'middle' : 'left'
}

function describeMatch(m?: AxMatchedInfo): string {
  if (!m) return 'element'
  const parts: string[] = []
  if (m.role) parts.push(m.role)
  if (m.subrole) parts.push(m.subrole)
  if (m.title) parts.push('"' + m.title + '"')
  if (m.desc) parts.push('desc "' + m.desc + '"')
  if (m.value) parts.push('value "' + m.value.slice(0, 60) + '"')
  return parts.join(' ') || 'element'
}

function normalizeCapture(r: CaptureResult): CaptureResult {
  if (!r || typeof r.data !== 'string') throw new Error('screen capture returned no image data')
  return { ...r, mime: r.mime || 'image/png' }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class ElectronComputerDriver implements ExtendedComputerDriver {
  private async run(args: string[]): Promise<string> {
    const h = await getComputerHelper()
    const r = await h.run(args)
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || 'nimbus-input exited ' + r.code).trim().slice(0, 600))
    return r.stdout
  }
  private async runJson<T>(args: string[]): Promise<T> {
    const out = await this.run(args)
    try {
      return JSON.parse(out.trim()) as T
    } catch {
      throw new Error('nimbus-input returned unreadable output: ' + out.slice(0, 120))
    }
  }

  // ---------------------------------------------------------------- base input
  async click(x: number, y: number, button = 'left', clicks = 1): Promise<void> {
    await this.run(['click', String(x), String(y), button, String(Math.max(1, Math.min(3, Math.floor(Number(clicks)) || 1)))])
  }
  async drag(x1: number, y1: number, x2: number, y2: number): Promise<void> { await this.run(['drag', String(x1), String(y1), String(x2), String(y2)]) }
  async move(x: number, y: number): Promise<void> { await this.run(['move', String(x), String(y)]) }
  async type(text: string): Promise<void> { await this.run(['type', text]) }
  async key(keys: string[]): Promise<void> { await this.run(['key', keys.join('+')]) }
  async scroll(x: number, y: number, dy: number): Promise<void> { await this.run(['scroll', String(x), String(y), String(dy)]) }
  async axTree(maxNodes = 80): Promise<string> { return runAxTree(axBinDir(app.getPath('userData')), maxNodes) }

  async preflight(): Promise<PreflightInfo> {
    return this.runJson<PreflightInfo>(['preflight'])
  }

  // ---------------------------------------------------------------- clipboard + mouse lifecycle + hold
  async clipboardRead(): Promise<string> {
    const r = await this.runJson<{ text?: string; length?: number; truncated?: boolean }>(['clipboard-read'])
    return typeof r.text === 'string' ? r.text : ''
  }
  async clipboardWrite(text: string): Promise<void> {
    const t = String(text)
    if (t.length > 200000) throw new Error('Refused: clipboard text exceeds the 200000-character limit.')
    await this.run(['clipboard-write', t])
  }
  async mouseDown(x: number, y: number, button = 'left'): Promise<void> {
    await this.run(['mouse-down', String(x), String(y), normalizeButton(button)])
  }
  async mouseUp(x: number, y: number, button = 'left'): Promise<void> {
    await this.run(['mouse-up', String(x), String(y), normalizeButton(button)])
  }
  async holdKey(keys: string[], ms = 500): Promise<void> {
    if (!Array.isArray(keys) || !keys.length) throw new Error('keys is required')
    const combo = keys.map((k) => String(k).trim()).filter(Boolean).join('+')
    if (!combo) throw new Error('keys is required')
    const dur = Math.max(50, Math.min(5000, Math.round(Number(ms) || 500)))
    await this.run(['hold', combo, String(dur)])
  }

  // ---------------------------------------------------------------- displays + capture
  async screens(): Promise<ScreenInfo[]> {
    const r = await this.runJson<{ displays?: ScreenInfo[] }>(['screens'])
    return Array.isArray(r.displays) ? r.displays : []
  }
  async windows(): Promise<WindowInfo[]> {
    const r = await this.runJson<{ windows?: WindowInfo[] }>(['windows'])
    return Array.isArray(r.windows) ? r.windows : []
  }
  async captureRegion(x: number, y: number, w: number, h: number, zoom = 1): Promise<CaptureResult> {
    const vals = [x, y, w, h].map(Number)
    if (vals.some((n) => !Number.isFinite(n))) throw new Error('x, y, w and h must be finite numbers')
    if (vals[2] <= 0 || vals[3] <= 0) throw new Error('Region width and height must be positive')
    if (vals[2] > 8000 || vals[3] > 8000) throw new Error('Refused: capture region is too large (max 8000x8000 points).')
    const r = await this.runJson<CaptureResult>(['capture-region', String(vals[0]), String(vals[1]), String(vals[2]), String(vals[3]), String(clampZoom(zoom))])
    return normalizeCapture(r)
  }
  async captureDisplay(displayId?: number | 'main', zoom = 1): Promise<CaptureResult> {
    let spec = 'main'
    if (displayId !== undefined && displayId !== 'main' && displayId !== null) {
      const id = Number(displayId)
      if (!Number.isFinite(id)) throw new Error('display must be a display id from computer_screens or "main"')
      const screens = await this.screens()
      if (!screens.some((s) => s.id === id)) throw new Error('Unknown display id ' + String(displayId) + '. Use computer_screens to list active display ids.')
      spec = String(Math.floor(id))
    }
    const r = await this.runJson<CaptureResult>(['capture-display', spec, String(clampZoom(zoom))])
    return normalizeCapture(r)
  }
  async captureWindow(windowId: number, zoom = 1): Promise<CaptureResult> {
    const id = Number(windowId)
    if (!Number.isFinite(id) || id <= 0) throw new Error('window_id must be a positive window id from computer_apps/computer_app_screenshot')
    const r = await this.runJson<CaptureResult>(['capture-window', String(Math.floor(id)), String(clampZoom(zoom))])
    return normalizeCapture(r)
  }

  // ---------------------------------------------------------------- apps + app-targeted AX actions
  async apps(): Promise<AppInfo[]> {
    const r = await this.runJson<{ apps?: AppInfo[] }>(['apps'])
    return Array.isArray(r.apps) ? r.apps : []
  }
  async appActivate(spec: string): Promise<AppInfo> {
    const s = String(spec || '').trim()
    if (!s) throw new Error('app is required (bundle id, app name, or pid)')
    const r = await this.runJson<{ ok?: boolean; alreadyFrontmost?: boolean; name?: string; bundleId?: string; pid?: number }>(['activate', s])
    return { name: r.name || s, bundleId: r.bundleId || '', pid: Number(r.pid) || 0, frontmost: true, alreadyFrontmost: Boolean(r.alreadyFrontmost) }
  }
  async appAx(appSpec: string | undefined, maxNodes = 80): Promise<string> {
    return runAxTree(axBinDir(app.getPath('userData')), maxNodes, appSpec?.trim() || undefined)
  }
  private async frontmostInfo(): Promise<AppInfo> {
    const r = await this.runJson<{ app?: string; bundleId?: string; pid?: number }>(['frontmost'])
    return { name: r.app || 'frontmost app', bundleId: r.bundleId || '', pid: Number(r.pid) || 0, frontmost: true }
  }
  private async ensureTargetFront(appSpec?: string): Promise<AppInfo> {
    if (!appSpec || !appSpec.trim()) return this.frontmostInfo()
    return this.appActivate(appSpec.trim())
  }
  private assertFrontmost(target: AppInfo, pf: PreflightInfo): void {
    if (pf.screenLocked) throw new Error('Refused: the screen is locked or this session is not on the console.')
    if (pf.passwordManager) throw new Error('Refused: ' + (pf.passwordManagerReason || '1Password is active') + '. Password managers and approval prompts are off-limits to computer use.')
    const pidMatch = Boolean(target.pid && pf.frontPid && target.pid === pf.frontPid)
    const bundleMatch = Boolean(target.bundleId && pf.frontBundleId && target.bundleId.toLowerCase() === pf.frontBundleId.toLowerCase())
    if (!pidMatch && !bundleMatch && target.pid !== 0) {
      throw new Error('Refused: ' + target.name + ' is not frontmost (frontmost is ' + (pf.frontApp || 'unknown') + ').')
    }
  }
  async appClick(appSpec: string | undefined, match: AxSelector): Promise<AppClickResult> {
    const target = await this.ensureTargetFront(appSpec)
    let pf = await this.preflight()
    this.assertFrontmost(target, pf)
    if (pf.passwordField) throw new Error('Refused: ' + (pf.passwordFieldDetail || 'a secure password field is focused') + '.')
    const binDir = axBinDir(app.getPath('userData'))
    const appRef = target.bundleId || target.name || String(target.pid)
    const res: AxActionResult = await runAxAction(binDir, { app: appRef, action: 'press', match })
    if (res.ok) {
      return { ok: true, matched: res.matched, message: 'Pressed ' + describeMatch(res.matched) + (res.app ? ' in ' + res.app : '') + ' via Accessibility.' }
    }
    if (res.secure) throw new Error(res.error || 'Refused: the matched element is a secure password field.')
    if (res.needsClick && res.matched?.frame) {
      const f = res.matched.frame
      if (!(f.width > 0) || !(f.height > 0)) throw new Error(res.error || 'The matched element has no clickable bounds.')
      pf = await this.preflight()
      this.assertFrontmost(target, pf)
      if (pf.passwordField) throw new Error('Refused: ' + (pf.passwordFieldDetail || 'a secure password field is focused') + '.')
      // AX frames are in global screen points, which is what the helper click expects.
      const cx = Math.round((f.x + f.width / 2) * 100) / 100
      const cy = Math.round((f.y + f.height / 2) * 100) / 100
      await this.click(cx, cy, 'left', 1)
      return {
        ok: true,
        matched: res.matched,
        fallbackClick: true,
        message: 'Clicked center of ' + describeMatch(res.matched) + ' at ' + cx + ',' + cy + ' in ' + target.name + ' (AXPress was not supported by the element).'
      }
    }
    throw new Error(res.error || ('No accessibility element matched the selector in ' + target.name + '. Run computer_ax with app="' + target.name + '" to inspect its elements.'))
  }
  async appType(appSpec: string | undefined, text: string, match?: AxSelector): Promise<string> {
    const body = String(text ?? '')
    if (!body) throw new Error('text is required')
    if (body.length > 4000) throw new Error('Refused: text exceeds the 4000-character limit.')
    const target = await this.ensureTargetFront(appSpec)
    let pf = await this.preflight()
    this.assertFrontmost(target, pf)
    if (pf.secureInput) throw new Error('Refused: macOS secure keyboard entry is active (password field or secure input). Nothing was typed.')
    if (pf.passwordField) throw new Error('Refused: ' + (pf.passwordFieldDetail || 'a secure password field is focused') + '. Typing into password fields is blocked.')
    let focusedDesc = ''
    if (match && Object.keys(match).length > 0) {
      const binDir = axBinDir(app.getPath('userData'))
      const res = await runAxAction(binDir, { app: target.bundleId || target.name || String(target.pid), action: 'focus', match })
      if (res.secure) throw new Error(res.error || 'Refused: the matched field is a secure password field.')
      if (!res.ok) throw new Error(res.error || ('Could not find a matching field to focus in ' + target.name + '. Run computer_ax with app="' + target.name + '" to inspect its elements.'))
      focusedDesc = ' into ' + describeMatch(res.matched)
      // Re-check after focusing: the field may now be a secure field or the app may have changed.
      pf = await this.preflight()
      this.assertFrontmost(target, pf)
      if (pf.secureInput) throw new Error('Refused: macOS secure keyboard entry is active (password field or secure input). Nothing was typed.')
      if (pf.passwordField) throw new Error('Refused: ' + (pf.passwordFieldDetail || 'a secure password field is focused') + '. Typing into password fields is blocked.')
    }
    await this.type(body)
    return 'Typed ' + body.length + ' characters into ' + target.name + focusedDesc + '.'
  }
  async appKey(appSpec: string | undefined, keys: string[]): Promise<void> {
    if (!Array.isArray(keys) || !keys.length) throw new Error('keys is required')
    const target = await this.ensureTargetFront(appSpec)
    const pf = await this.preflight()
    this.assertFrontmost(target, pf)
    await this.key(keys)
  }
  async appScreenshot(appSpec: string, opts?: { zoom?: number; windowId?: number }): Promise<CaptureResult & { window?: WindowInfo }> {
    const spec = String(appSpec || '').trim()
    if (!spec) throw new Error('app is required')
    const apps = await this.apps()
    const wanted = spec.toLowerCase()
    const info = apps.find((a) => (a.bundleId || '').toLowerCase() === wanted || (a.name || '').toLowerCase() === wanted || String(a.pid) === wanted)
    if (!info) throw new Error('App is not running: ' + spec + '. Use computer_apps to list running apps.')
    if (info.passwordManager) throw new Error('Refused: ' + info.name + ' is a password manager and cannot be captured by computer use.')
    const wins = (await this.windows()).filter((w) => w.pid === info.pid && w.layer === 0 && w.bounds.width > 20 && w.bounds.height > 20)
    let win: WindowInfo | undefined
    if (opts?.windowId !== undefined) win = wins.find((w) => w.id === Math.floor(Number(opts.windowId)))
    if (!win) win = wins.slice().sort((a, b) => (b.bounds.width * b.bounds.height) - (a.bounds.width * a.bounds.height))[0]
    if (!win) throw new Error('No on-screen window found for ' + info.name + '. Bring the app or one of its windows on screen first.')
    const shot = await this.captureWindow(win.id, opts?.zoom)
    return { ...shot, window: win }
  }

  // ---------------------------------------------------------------- permissions
  async permissions(): Promise<{ accessibility: 'granted' | 'denied' | 'unknown'; screenRecording: 'granted' | 'denied' | 'unknown' }> {
    try {
      const h = await getComputerHelper()
      const r = await h.run(['permissions'])
      if (r.code !== 0) return { accessibility: 'unknown', screenRecording: 'unknown' }
      const v = JSON.parse(r.stdout.trim())
      const norm = (x: unknown): 'granted' | 'denied' | 'unknown' => (x === 'granted' || x === 'denied' ? x : 'unknown')
      return { accessibility: norm(v.accessibility), screenRecording: norm(v.screenRecording) }
    } catch {
      return { accessibility: 'unknown', screenRecording: 'unknown' }
    }
  }
}

export const electronComputerDriver = new ElectronComputerDriver()

// Small helper used by future callers wanting the preflight snapshot without importing the driver class.
export async function computerPreflight(): Promise<PreflightInfo> {
  return electronComputerDriver.preflight()
}

// Re-exported for tests/tools that need a short wait helper.
export { sleep as computerSleep }