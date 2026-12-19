import type { Tool } from '../instance'
import type { ExtendedComputerDriver, AxSelector, ScreenInfo, CaptureResult, AppInfo } from '../computerSwift'

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return null
}
function errText(e: unknown): string { return e instanceof Error ? e.message : String(e) }
function ext(inst: import('../instance').AgentInstance): ExtendedComputerDriver | undefined {
  return inst.ctx.deps.computer as ExtendedComputerDriver | undefined
}
const gate = (inst: import('../instance').AgentInstance): boolean => Boolean(inst.ctx.deps.config().computerUse && inst.ctx.deps.computer)
const NOTE = ' Coordinates are screenshot pixels; on non-Retina displays pixels == points.'

function clampZoom(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(1, Math.min(4, n)) : 1
}
function normalizeKeys(v: unknown): string[] | null {
  const arr = Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? v.split('+').map((s) => s.trim()) : null
  if (!arr || !arr.length || arr.length > 6) return null
  const keys = arr.map((k) => k.trim()).filter(Boolean)
  if (!keys.length || keys.some((k) => k.length > 40)) return null
  return keys
}
function selectorFrom(input: Record<string, unknown>): { sel: AxSelector; has: boolean } {
  const sel: AxSelector = {}
  let has = false
  for (const k of ['role', 'title', 'description', 'value', 'identifier'] as const) {
    const v = input[k]
    if (typeof v === 'string' && v.trim() !== '') { sel[k] = v.trim(); has = true }
  }
  if (input.index !== undefined && input.index !== null && input.index !== '') {
    const idx = Number(input.index)
    if (Number.isFinite(idx) && idx >= 0) { sel.index = Math.floor(idx); has = true }
  }
  return { sel, has }
}
function selectorSchema(): Record<string, unknown> {
  return {
    role: { type: 'string', description: 'Accessibility role, e.g. AXButton, AXTextField, AXCheckBox, or short form button/textfield.' },
    title: { type: 'string', description: 'Element title/label (exact preferred, substring also matches).' },
    description: { type: 'string', description: 'Accessibility description/help text.' },
    value: { type: 'string', description: 'Element value (e.g. text field contents).' },
    identifier: { type: 'string', description: 'Accessibility identifier.' },
    index: { type: 'number', description: 'Which match to use when several elements match (0-based, default 0).' }
  }
}
function appParam(description: string): Record<string, unknown> {
  return { type: 'string', description }
}

// ---------------------------------------------------------------- existing tools
export const ComputerClick: Tool = {
  name: 'computer_click',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Click at screen coordinates (x, y in screenshot pixels). button: left|right. clicks: 1-3 (2 = double-click, 3 = triple-click). Requires Computer Use to be enabled in Settings and asks for permission. Refused while the screen is locked, a secure password field is focused, or 1Password/a 1Password approval prompt is active.' + NOTE,
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string', enum: ['left', 'right'] }, clicks: { type: 'number' } }, required: ['x', 'y'] },
  async run(inst, input) {
    const d = inst.ctx.deps.computer
    if (!d) return { output: 'computer-use driver unavailable', isError: true }
    try {
      const clicks = Math.max(1, Math.min(3, Math.floor(Number(input.clicks) || 1)))
      await d.click(num(input.x), num(input.y), String(input.button || 'left'), clicks)
      return { output: 'Clicked at ' + num(input.x) + ',' + num(input.y) + (clicks > 1 ? ' (' + clicks + 'x)' : '') }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerDrag: Tool = {
  name: 'computer_drag',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Drag from (x1,y1) to (x2,y2) in screenshot pixels (press, move, release).' + NOTE,
  schema: { type: 'object', properties: { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' } }, required: ['x1', 'y1', 'x2', 'y2'] },
  async run(inst, input) {
    try {
      await inst.ctx.deps.computer?.drag(num(input.x1), num(input.y1), num(input.x2), num(input.y2))
      return { output: 'Dragged ' + num(input.x1) + ',' + num(input.y1) + ' -> ' + num(input.x2) + ',' + num(input.y2) }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerType: Tool = {
  name: 'computer_type',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Type text at the current keyboard focus (Unicode characters, max 4000). Refused when secure keyboard entry is active, a secure password field is focused, or 1Password is active.',
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(inst, input) {
    const text = String(input.text || '')
    if (!text) return { output: 'text is required', isError: true }
    try {
      await inst.ctx.deps.computer?.type(text)
      return { output: 'Typed ' + text.length + ' characters' }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerKey: Tool = {
  name: 'computer_key',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Press a key combination, e.g. keys ["cmd","v"] or ["ctrl","c"]. Modifiers: cmd/command, ctrl/control, alt/option, shift. Keys: letters, digits, return, tab, space, escape, delete, arrows, home/end/pageup/pagedown.',
  schema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string' } } }, required: ['keys'] },
  async run(inst, input) {
    const keys = Array.isArray(input.keys) ? input.keys.map(String) : []
    if (!keys.length) return { output: 'keys is required', isError: true }
    try {
      await inst.ctx.deps.computer?.key(keys)
      return { output: 'Pressed ' + keys.join('+') }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerScroll: Tool = {
  name: 'computer_scroll',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Scroll at (x,y) by dy lines (positive = down, negative = up; clamped to +/-10 per call).' + NOTE,
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, dy: { type: 'number' } }, required: ['x', 'y', 'dy'] },
  async run(inst, input) {
    try {
      await inst.ctx.deps.computer?.scroll(num(input.x), num(input.y), num(input.dy))
      return { output: 'Scrolled ' + num(input.dy) + ' lines at ' + num(input.x) + ',' + num(input.y) }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerMove: Tool = {
  name: 'computer_move',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Move the mouse cursor to (x,y) without clicking.' + NOTE,
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
  async run(inst, input) {
    try {
      await inst.ctx.deps.computer?.move(num(input.x), num(input.y))
      return { output: 'Moved cursor to ' + num(input.x) + ',' + num(input.y) }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerAx: Tool = {
  name: 'computer_ax',
  group: 'browser',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'Inspect an app via the macOS Accessibility tree (roles, subroles, titles, descriptions, values, enabled/secure flags, frames). Defaults to the frontmost app; pass app (bundle id, app name, or pid) to inspect another running app without activating it. Prefer this over blind coordinate clicking when the UI is accessible. max_nodes defaults to 80.',
  schema: { type: 'object', properties: { max_nodes: { type: 'number' }, app: appParam('Optional target app: bundle id, app name, or pid. Defaults to the frontmost app.') } },
  async run(inst, input) {
    const d = ext(inst)
    if (!d?.axTree) return { output: 'accessibility tree unavailable', isError: true }
    try {
      const max = Math.max(10, Math.min(Number(input.max_nodes) || 80, 400))
      const appSpec = typeof input.app === 'string' && input.app.trim() ? input.app.trim() : undefined
      if (appSpec) {
        if (typeof d.appAx !== 'function') return { output: 'accessibility tree for a specific app is unavailable', isError: true }
        return { output: await d.appAx(appSpec, max) }
      }
      return { output: await d.axTree(max) }
    } catch (e) { return { output: 'Accessibility tree failed (grant Accessibility permission in System Settings): ' + errText(e), isError: true } }
  }
}

// ---------------------------------------------------------------- clipboard
export const ComputerClipboardRead: Tool = {
  name: 'computer_clipboard_read',
  group: 'browser',
  readOnly: true,
  parallel: false,
  available: gate,
  description: () => 'Read the plain-text contents of the macOS clipboard (NSPasteboard). Asks for permission. Refused while 1Password is frontmost or a 1Password approval prompt is active.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const d = ext(inst)
    if (!d || typeof d.clipboardRead !== 'function') return { output: 'computer-use clipboard driver unavailable', isError: true }
    try {
      const text = await d.clipboardRead()
      if (!text) return { output: '(clipboard is empty or contains no plain text)' }
      const limit = 50000
      return { output: text.length > limit ? text.slice(0, limit) + '\n...(' + (text.length - limit) + ' more characters truncated)' : text }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerClipboardWrite: Tool = {
  name: 'computer_clipboard_write',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Replace the macOS clipboard with plain text (max 200000 characters). Asks for permission. Use computer_key ["cmd","v"] afterwards to paste it.',
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  async run(inst, input) {
    if (typeof input.text !== 'string') return { output: 'text is required', isError: true }
    if (input.text.length > 200000) return { output: 'Refused: clipboard text exceeds the 200000-character limit.', isError: true }
    const d = ext(inst)
    if (!d || typeof d.clipboardWrite !== 'function') return { output: 'computer-use clipboard driver unavailable', isError: true }
    try {
      await d.clipboardWrite(input.text)
      return { output: 'Copied ' + input.text.length + ' characters to the clipboard' }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

// ---------------------------------------------------------------- mouse lifecycle + hold key
export const ComputerMouseDown: Tool = {
  name: 'computer_mouse_down',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Press and hold a mouse button at (x,y) without releasing it. Use computer_mouse_up to release (for drag-and-drop, marquee selection, or holding a control). button: left (default), right, middle. Refused on locked screen, secure password fields, or active 1Password prompts.' + NOTE,
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string', enum: ['left', 'right', 'middle'] } }, required: ['x', 'y'] },
  async run(inst, input) {
    const d = ext(inst)
    if (!d || typeof d.mouseDown !== 'function') return { output: 'computer-use mouse driver unavailable', isError: true }
    try {
      const button = String(input.button || 'left')
      await d.mouseDown(num(input.x), num(input.y), button)
      return { output: 'Mouse down (' + button + ') at ' + num(input.x) + ',' + num(input.y) }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerMouseUp: Tool = {
  name: 'computer_mouse_up',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Release a mouse button previously pressed with computer_mouse_down at (x,y). button: left (default), right, middle.',
  schema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string', enum: ['left', 'right', 'middle'] } }, required: ['x', 'y'] },
  async run(inst, input) {
    const d = ext(inst)
    if (!d || typeof d.mouseUp !== 'function') return { output: 'computer-use mouse driver unavailable', isError: true }
    try {
      const button = String(input.button || 'left')
      await d.mouseUp(num(input.x), num(input.y), button)
      return { output: 'Mouse up (' + button + ') at ' + num(input.x) + ',' + num(input.y) }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerHoldKey: Tool = {
  name: 'computer_hold_key',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Hold a key or key combination down for duration_ms (50-5000, default 500) and release it. E.g. keys ["shift"] for shift-select, keys ["space"] for push-to-talk. Modifiers: cmd/command, ctrl/control, alt/option, shift.',
  schema: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string' } }, duration_ms: { type: 'number' } }, required: ['keys'] },
  async run(inst, input) {
    const keys = normalizeKeys(input.keys)
    if (!keys) return { output: 'keys is required (1-6 key parts)', isError: true }
    const d = ext(inst)
    if (!d || typeof d.holdKey !== 'function') return { output: 'computer-use hold-key driver unavailable', isError: true }
    const ms = Math.max(50, Math.min(5000, Math.round(Number(input.duration_ms) || 500)))
    try {
      await d.holdKey(keys, ms)
      return { output: 'Held ' + keys.join('+') + ' for ' + ms + ' ms' }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

// ---------------------------------------------------------------- screens + capture
export const ComputerScreens: Tool = {
  name: 'computer_screens',
  group: 'browser',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'List active displays with id, index, main flag, global bounds in points, pixel dimensions and backing scale. Use these to map screenshot pixels to global click points (point = display bounds origin + pixel / scale).',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const d = ext(inst)
    if (!d || typeof d.screens !== 'function') return { output: 'computer-use display driver unavailable', isError: true }
    try {
      const screens: ScreenInfo[] = await d.screens()
      if (!screens.length) return { output: 'No active displays reported.' }
      const lines = screens.map((s) => (s.index + 1) + '. id=' + s.id + (s.main ? ' (main)' : '') + ' bounds=' + s.bounds.x + ',' + s.bounds.y + ' ' + s.bounds.width + 'x' + s.bounds.height + 'pt pixels=' + s.pixelWidth + 'x' + s.pixelHeight + ' scale=' + s.scale + 'px/pt')
      return { output: 'Active displays: ' + screens.length + '\n' + lines.join('\n') + '\nClick coordinates are global screen points: point = display bounds origin + screenshot pixel / scale. computer_capture accepts display=<id> or region x,y,w,h in these points.' }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

function captureSummary(shot: CaptureResult, label: string): string {
  const scale = shot.displayScale ?? 1
  const zoom = shot.zoom && shot.zoom > 0 ? shot.zoom : 1
  const w = shot.width ?? 0
  const h = shot.height ?? 0
  let s = label + ' -> image ' + w + 'x' + h + ' px (display scale ' + scale + ', zoom ' + zoom + ').'
  if (typeof shot.x === 'number' && typeof shot.y === 'number' && typeof shot.w === 'number' && typeof shot.h === 'number') {
    const eff = scale * zoom
    s += ' To click at image pixel (px,py) of THIS image use screen point x=' + shot.x + '+px/' + eff + ', y=' + shot.y + '+py/' + eff + ' (or use screenshot pixel coordinates if your click tool matches the image scale you are looking at; computer_click expects global screen points).'
    s += ' Region: origin ' + shot.x + ',' + shot.y + ' size ' + shot.w + 'x' + shot.h + ' pt.'
  }
  return s
}

export const ComputerCapture: Tool = {
  name: 'computer_capture',
  group: 'browser',
  readOnly: true,
  parallel: false,
  available: gate,
  description: () => 'Capture a screenshot via the computer-use helper and return it as an image. target: "screen" (main display, default), "display" (set display=<id or index from computer_screens>), or "region" (x,y,w,h in global screen points). zoom 1-4 upscales the returned image (region capture works as a magnifier for precision). Refused while the screen is locked or 1Password/a 1Password prompt is active.',
  schema: {
    type: 'object',
    properties: {
      target: { type: 'string', enum: ['screen', 'display', 'region'] },
      display: { type: ['number', 'string'], description: 'Display id or 0-based index from computer_screens (for target display).' },
      x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' },
      zoom: { type: 'number', description: 'Upscale factor 1-4 (default 1).' }
    }
  },
  async run(inst, input) {
    const d = ext(inst)
    if (!d) return { output: 'computer-use driver unavailable', isError: true }
    try {
      const zoom = clampZoom(input.zoom)
      const target = String(input.target || (input.w !== undefined ? 'region' : 'screen')).toLowerCase()
      if (target === 'region') {
        if (typeof d.captureRegion !== 'function') return { output: 'computer-use region capture unavailable', isError: true }
        const x = finiteNum(input.x), y = finiteNum(input.y), w = finiteNum(input.w), h = finiteNum(input.h)
        if (x === null || y === null || w === null || h === null) return { output: 'region capture requires numeric x, y, w and h (global screen points)', isError: true }
        if (w <= 0 || h <= 0) return { output: 'Region width and height must be positive', isError: true }
        if (w > 8000 || h > 8000) return { output: 'Refused: capture region is too large (max 8000x8000 points)', isError: true }
        const shot = await d.captureRegion(x, y, w, h, zoom)
        return { output: captureSummary(shot, 'Captured region ' + x + ',' + y + ' ' + w + 'x' + h + ' pt'), image: { mime: shot.mime, data: shot.data } }
      }
      if (typeof d.captureDisplay !== 'function') return { output: 'computer-use display capture unavailable', isError: true }
      let displaySpec: number | 'main' = 'main'
      if (target === 'display' && input.display !== undefined && input.display !== null && input.display !== '') {
        if (String(input.display).toLowerCase() === 'main') displaySpec = 'main'
        else {
          const n = Number(input.display)
          if (!Number.isFinite(n)) return { output: 'display must be a display id or index from computer_screens (or "main")', isError: true }
          if (typeof d.screens !== 'function') return { output: 'computer-use display listing unavailable', isError: true }
          const screens = await d.screens()
          const pick = screens.find((s) => s.id === n) || screens.find((s) => s.index === n)
          if (!pick) return { output: 'Unknown display ' + String(input.display) + '. Use computer_screens to list display ids/indices.', isError: true }
          displaySpec = pick.id
        }
      }
      const shot = await d.captureDisplay(displaySpec, zoom)
      return { output: captureSummary(shot, 'Captured display ' + (displaySpec === 'main' ? 'main' : 'id=' + displaySpec)), image: { mime: shot.mime, data: shot.data } }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

// ---------------------------------------------------------------- app listing + targeted actions
export const ComputerApps: Tool = {
  name: 'computer_apps',
  group: 'browser',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'List running macOS apps with name, bundleId, pid and frontmost flag (password managers such as 1Password are flagged and blocked from control).',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const d = ext(inst)
    if (!d || typeof d.apps !== 'function') return { output: 'computer-use app driver unavailable', isError: true }
    try {
      const apps: AppInfo[] = await d.apps()
      if (!apps.length) return { output: 'No running apps reported.' }
      const lines = apps.map((a) => (a.frontmost ? '* ' : '  ') + (a.name || '(unnamed)') + ' - ' + (a.bundleId || '(no bundle id)') + ' (pid ' + a.pid + ')' + (a.passwordManager ? ' [password manager: blocked]' : ''))
      return { output: 'Running apps (' + apps.length + '), * = frontmost:\n' + lines.join('\n') }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerAppActivate: Tool = {
  name: 'computer_app_activate',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Bring a running app (or launch an installed app) to the front by bundle id, app name, or pid, and wait until it is actually frontmost. Refused for password managers such as 1Password and while a 1Password approval prompt is active.',
  schema: { type: 'object', properties: { app: appParam('Bundle id, app name, or pid (e.g. com.apple.TextEdit, Safari, 1234).') }, required: ['app'] },
  async run(inst, input) {
    const spec = typeof input.app === 'string' ? input.app.trim() : ''
    if (!spec) return { output: 'app is required (bundle id, app name, or pid)', isError: true }
    const d = ext(inst)
    if (!d || typeof d.appActivate !== 'function') return { output: 'computer-use app driver unavailable', isError: true }
    try {
      const info = await d.appActivate(spec)
      return { output: 'Activated ' + info.name + ' (' + (info.bundleId || 'pid ' + info.pid) + ')' + (info.alreadyFrontmost ? ' - was already frontmost' : '') }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerAppClick: Tool = {
  name: 'computer_app_click',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Click a control in an app through Accessibility: activates the target app (or uses the frontmost app when app is omitted), finds the best matching element by role/title/description/value/identifier (every given field must match; exact matches win; index picks among matches), performs AXPress, and falls back to clicking the element center in screen points when AXPress is unsupported. Refuses secure password fields and 1Password. Use computer_ax first if unsure of labels.',
  schema: { type: 'object', properties: { app: appParam('Optional target app (bundle id, name, or pid). Omit to use the frontmost app.'), ...selectorSchema() } },
  async run(inst, input) {
    const { sel, has } = selectorFrom(input)
    if (!has) return { output: 'Provide at least one of role, title, description, value, identifier (and optionally index) to identify the element.', isError: true }
    const d = ext(inst)
    if (!d || typeof d.appClick !== 'function') return { output: 'computer-use app click driver unavailable', isError: true }
    const appSpec = typeof input.app === 'string' && input.app.trim() ? input.app.trim() : undefined
    try {
      const r = await d.appClick(appSpec, sel)
      return { output: r.message }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerAppType: Tool = {
  name: 'computer_app_type',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Type text into an app: activates the target app first (or uses the frontmost app when app is omitted), optionally focuses a field matched via Accessibility (role/title/description/value/identifier), re-checks safety guards, then types Unicode characters (max 4000). Refuses password managers, secure password fields and secure keyboard entry.',
  schema: { type: 'object', properties: { app: appParam('Optional target app (bundle id, name, or pid). Omit to use the frontmost app.'), text: { type: 'string' }, ...selectorSchema() } , required: ['text'] },
  async run(inst, input) {
    if (typeof input.text !== 'string' || !input.text) return { output: 'text is required', isError: true }
    if (input.text.length > 4000) return { output: 'Refused: text exceeds the 4000-character limit.', isError: true }
    const d = ext(inst)
    if (!d || typeof d.appType !== 'function') return { output: 'computer-use app type driver unavailable', isError: true }
    const appSpec = typeof input.app === 'string' && input.app.trim() ? input.app.trim() : undefined
    const { sel, has } = selectorFrom(input)
    try {
      const msg = await d.appType(appSpec, input.text, has ? sel : undefined)
      return { output: msg }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerAppKey: Tool = {
  name: 'computer_app_key',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Press a key combination in an app after activating it (or in the frontmost app when app is omitted), e.g. keys ["cmd","s"] or ["cmd","shift","t"]. Same key names as computer_key. Refuses password managers, secure password fields and secure keyboard entry.',
  schema: { type: 'object', properties: { app: appParam('Optional target app (bundle id, name, or pid). Omit to use the frontmost app.'), keys: { type: 'array', items: { type: 'string' } } }, required: ['keys'] },
  async run(inst, input) {
    const keys = normalizeKeys(input.keys)
    if (!keys) return { output: 'keys is required (1-6 key parts)', isError: true }
    const d = ext(inst)
    if (!d || typeof d.appKey !== 'function') return { output: 'computer-use app key driver unavailable', isError: true }
    const appSpec = typeof input.app === 'string' && input.app.trim() ? input.app.trim() : undefined
    try {
      await d.appKey(appSpec, keys)
      return { output: 'Pressed ' + keys.join('+') + (appSpec ? ' in ' + appSpec : ' in the frontmost app') }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

export const ComputerAppScreenshot: Tool = {
  name: 'computer_app_screenshot',
  group: 'browser',
  readOnly: true,
  parallel: false,
  available: gate,
  description: () => 'Capture a screenshot of a running app window (the largest on-screen window unless window_id is given) and return it as an image. Refuses password managers and active 1Password prompts.',
  schema: { type: 'object', properties: { app: appParam('Target app (bundle id, app name, or pid) from computer_apps.'), window_id: { type: 'number', description: 'Optional specific window id (only useful after inspecting; defaults to the app main/largest window).' }, zoom: { type: 'number', description: 'Upscale factor 1-4 (default 1).' } }, required: ['app'] },
  async run(inst, input) {
    const appSpec = typeof input.app === 'string' ? input.app.trim() : ''
    if (!appSpec) return { output: 'app is required (bundle id, app name, or pid)', isError: true }
    const d = ext(inst)
    if (!d || typeof d.appScreenshot !== 'function') return { output: 'computer-use app screenshot driver unavailable', isError: true }
    try {
      const opts: { zoom?: number; windowId?: number } = { zoom: clampZoom(input.zoom) }
      if (input.window_id !== undefined && input.window_id !== null && finiteNum(input.window_id) !== null) opts.windowId = Math.floor(finiteNum(input.window_id)!)
      const shot = await d.appScreenshot(appSpec, opts)
      const win = shot.window
      const label = 'Captured window' + (win ? ' "' + (win.title || win.owner) + '" (id ' + win.id + ', ' + Math.round(win.bounds.width) + 'x' + Math.round(win.bounds.height) + ' pt at ' + Math.round(win.bounds.x) + ',' + Math.round(win.bounds.y) + ')' : '') + ' of ' + appSpec
      return { output: captureSummary(shot, label), image: { mime: shot.mime, data: shot.data } }
    } catch (e) { return { output: errText(e), isError: true } }
  }
}

// ---------------------------------------------------------------- batch
const BATCH_ACTIONS = ['move', 'click', 'drag', 'scroll', 'type', 'key', 'hold_key', 'clipboard_read', 'clipboard_write', 'wait'] as const

interface NormalizedStep {
  action: string
  x?: number; y?: number; x1?: number; y1?: number; x2?: number; y2?: number; dy?: number
  button?: string; clicks?: number; text?: string; keys?: string[]; duration_ms?: number; ms?: number
}

function normalizeSteps(raw: unknown): { steps: NormalizedStep[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'steps must be a non-empty array (1-40 steps)' }
  if (raw.length > 40) return { error: 'Refused: a batch is limited to 40 steps.' }
  const steps: NormalizedStep[] = []
  let totalText = 0
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i]
    const at = 'Step ' + (i + 1)
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: at + ': each step must be an object with an action field.' }
    const o = r as Record<string, unknown>
    const action = String(o.action || '').toLowerCase()
    if (!(BATCH_ACTIONS as readonly string[]).includes(action)) return { error: at + ': unknown action "' + String(o.action || '') + '". Allowed: ' + BATCH_ACTIONS.join(', ') }
    const s: NormalizedStep = { action }
    switch (action) {
      case 'move': {
        const x = finiteNum(o.x), y = finiteNum(o.y)
        if (x === null || y === null) return { error: at + ': move requires numeric x and y.' }
        s.x = x; s.y = y
        break
      }
      case 'click': {
        const x = finiteNum(o.x), y = finiteNum(o.y)
        if (x === null || y === null) return { error: at + ': click requires numeric x and y.' }
        s.x = x; s.y = y
        const button = String(o.button || 'left').toLowerCase()
        if (button !== 'left' && button !== 'right') return { error: at + ': click button must be left or right.' }
        s.button = button
        const clicks = o.clicks === undefined ? 1 : Math.floor(Number(o.clicks))
        if (!Number.isFinite(clicks) || clicks < 1 || clicks > 3) return { error: at + ': click clicks must be 1..3.' }
        s.clicks = clicks
        break
      }
      case 'drag': {
        const x1 = finiteNum(o.x1), y1 = finiteNum(o.y1), x2 = finiteNum(o.x2), y2 = finiteNum(o.y2)
        if (x1 === null || y1 === null || x2 === null || y2 === null) return { error: at + ': drag requires numeric x1, y1, x2 and y2.' }
        s.x1 = x1; s.y1 = y1; s.x2 = x2; s.y2 = y2
        break
      }
      case 'scroll': {
        const x = finiteNum(o.x), y = finiteNum(o.y), dy = finiteNum(o.dy)
        if (x === null || y === null || dy === null) return { error: at + ': scroll requires numeric x, y and dy.' }
        s.x = x; s.y = y; s.dy = Math.max(-10, Math.min(10, dy))
        break
      }
      case 'type': {
        if (typeof o.text !== 'string') return { error: at + ': type requires a text string.' }
        if (o.text.length > 4000) return { error: at + ': type text exceeds the 4000-character per-step limit.' }
        totalText += o.text.length
        if (totalText > 12000) return { error: 'Refused: batch typing exceeds the 12000-character total limit.' }
        s.text = o.text
        break
      }
      case 'key': {
        const keys = normalizeKeys(o.keys)
        if (!keys) return { error: at + ': key requires a keys array of 1-6 key parts (letters, digits, modifiers, named keys).' }
        s.keys = keys
        break
      }
      case 'hold_key': {
        const keys = normalizeKeys(o.keys)
        if (!keys) return { error: at + ': hold_key requires a keys array of 1-6 key parts.' }
        const d = o.duration_ms === undefined ? 500 : Math.round(Number(o.duration_ms))
        if (!Number.isFinite(d) || d < 50 || d > 5000) return { error: at + ': hold_key duration_ms must be 50..5000.' }
        s.keys = keys; s.duration_ms = d
        break
      }
      case 'clipboard_read':
        break
      case 'clipboard_write': {
        if (typeof o.text !== 'string') return { error: at + ': clipboard_write requires a text string.' }
        if (o.text.length > 200000) return { error: at + ': clipboard_write text exceeds the 200000-character limit.' }
        s.text = o.text
        break
      }
      case 'wait': {
        const rawMs = o.ms !== undefined ? o.ms : o.duration_ms
        const ms = rawMs === undefined ? null : finiteNum(rawMs)
        if (ms === null || ms < 0 || ms > 5000) return { error: at + ': wait requires ms between 0 and 5000.' }
        s.ms = Math.round(ms)
        break
      }
    }
    steps.push(s)
  }
  return { steps }
}

function stepLabel(s: NormalizedStep): string {
  switch (s.action) {
    case 'move': return 'move ' + s.x + ',' + s.y
    case 'click': return 'click ' + s.x + ',' + s.y + ' (' + s.button + ' x' + s.clicks + ')'
    case 'drag': return 'drag ' + s.x1 + ',' + s.y1 + ' -> ' + s.x2 + ',' + s.y2
    case 'scroll': return 'scroll ' + s.dy + ' at ' + s.x + ',' + s.y
    case 'type': return 'type ' + (s.text || '').length + ' chars'
    case 'key': return 'key ' + (s.keys || []).join('+')
    case 'hold_key': return 'hold ' + (s.keys || []).join('+') + ' for ' + s.duration_ms + ' ms'
    case 'clipboard_read': return 'clipboard_read'
    case 'clipboard_write': return 'clipboard_write ' + (s.text || '').length + ' chars'
    case 'wait': return 'wait ' + s.ms + ' ms'
    default: return s.action
  }
}

export const ComputerBatch: Tool = {
  name: 'computer_batch',
  group: 'browser',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Run a sequence of computer-use input steps in order and stop at the first error (1-40 steps). Each step is {action, ...}: move {x,y}; click {x,y,button?,clicks?}; drag {x1,y1,x2,y2}; scroll {x,y,dy}; type {text (max 4000, total 12000)}; key {keys}; hold_key {keys,duration_ms?}; clipboard_read {}; clipboard_write {text}; wait {ms 0-5000}. Every step uses the same safety guards as the single tools (locked screen, secure password fields, secure input and 1Password prompts are refused). Steps are validated up front before anything runs.',
  schema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        maxItems: 40,
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: [...BATCH_ACTIONS] },
            x: { type: 'number' }, y: { type: 'number' }, x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' },
            dy: { type: 'number' }, button: { type: 'string', enum: ['left', 'right'] }, clicks: { type: 'number' },
            text: { type: 'string' }, keys: { type: 'array', items: { type: 'string' } }, duration_ms: { type: 'number' }, ms: { type: 'number' }
          },
          required: ['action']
        }
      }
    },
    required: ['steps']
  },
  async run(inst, input) {
    const norm = normalizeSteps(input.steps)
    if ('error' in norm) return { output: norm.error, isError: true }
    const d = inst.ctx.deps.computer
    if (!d) return { output: 'computer-use driver unavailable', isError: true }
    const dx = ext(inst)
    const lines: string[] = []
    const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
    for (let i = 0; i < norm.steps.length; i++) {
      const s = norm.steps[i]
      try {
        let extra = ''
        switch (s.action) {
          case 'move': await d.move(s.x!, s.y!); break
          case 'click': await d.click(s.x!, s.y!, s.button || 'left', s.clicks || 1); break
          case 'drag': await d.drag(s.x1!, s.y1!, s.x2!, s.y2!); break
          case 'scroll': await d.scroll(s.x!, s.y!, s.dy!); break
          case 'type': await d.type(s.text!); break
          case 'key': await d.key(s.keys!); break
          case 'hold_key':
            if (!dx || typeof dx.holdKey !== 'function') throw new Error('hold-key driver unavailable')
            await dx.holdKey(s.keys!, s.duration_ms)
            break
          case 'clipboard_read': {
            if (!dx || typeof dx.clipboardRead !== 'function') throw new Error('clipboard driver unavailable')
            const text = await dx.clipboardRead()
            extra = ': ' + (text.length > 500 ? text.slice(0, 500) + '...(' + (text.length - 500) + ' more)' : text || '(empty)')
            break
          }
          case 'clipboard_write':
            if (!dx || typeof dx.clipboardWrite !== 'function') throw new Error('clipboard driver unavailable')
            await dx.clipboardWrite(s.text!)
            break
          case 'wait': await sleep(s.ms || 0); break
          default: throw new Error('unknown action ' + s.action)
        }
        lines.push((i + 1) + '. ' + stepLabel(s) + extra)
      } catch (e) {
        const done = lines.length ? 'Completed before failure:\n' + lines.join('\n') + '\n' : ''
        return { output: done + 'Step ' + (i + 1) + ' (' + s.action + ') failed: ' + errText(e), isError: true }
      }
    }
    return { output: 'Completed ' + norm.steps.length + ' step(s):\n' + lines.join('\n') }
  }
}