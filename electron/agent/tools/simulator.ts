import type { Tool } from '../instance'
import {
  simAppearanceGet, simAppearanceSet, simBuild, simBuildRun, simCreateDevice, simDeleteDevice, simGetAppContainer, simListApps,
  simListDeviceTypes, simListRuntimes, simPushNotification, simResetDevice, simStatusBar, simStatusBarList
} from '../../agent/simulator'
import {
  simIdbStatus, simLongPress, simPinch, simPressKey, simScroll, simSwipe, simTap, simTypeText, simUiDescribe, simUiInfo
} from '../../services/simInteraction'
import type { DeviceRect } from '../../../shared/deviceUi'
import { tailText } from '../../../shared/deviceUi'

function out(e: unknown): string { return e instanceof Error ? e.message : String(e) }

async function resolveUdid(inst: import('../instance').AgentInstance, v: unknown): Promise<{ udid: string } | { output: string; isError: true }> {
  const raw = String(v || '').trim()
  if (!raw) return { output: 'udid is required', isError: true }
  if (/^[0-9A-Fa-f-]{20,}$/.test(raw)) return { udid: raw }
  const devs = await inst.ctx.deps.simulator?.list()
  const hits = (devs || []).filter((d) => d.name.toLowerCase().includes(raw.toLowerCase()))
  if (hits.length === 1) return { udid: hits[0].udid }
  if (!hits.length) return { output: 'No simulator device matches "' + raw + '". Use simulator_list to see devices.', isError: true }
  return { output: 'Multiple devices match "' + raw + '": ' + hits.map((h) => h.name + ' (' + h.udid + ')').join(', ') + '. Be specific.', isError: true }
}

const gate = (inst: import('../instance').AgentInstance): boolean => inst.ctx.deps.config().iosSimulator && Boolean(inst.ctx.deps.simulator)

export const SimulatorList: Tool = {
  name: 'simulator_list',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'List iOS Simulator devices (name, udid, runtime, state).',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    try {
      const devs = await inst.ctx.deps.simulator?.list()
      return { output: devs && devs.length ? devs.map((d) => d.name + ' (' + d.udid + ') \u2014 ' + d.state + (d.runtime ? ' \u00b7 ' + d.runtime : '')).join('\n') : '(no simulator devices available)' }
    } catch (e) { return { output: 'simulator_list failed: ' + out(e), isError: true } }
  }
}

export const SimulatorBoot: Tool = {
  name: 'simulator_boot',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Boot an iOS Simulator device by udid or device-name substring (e.g. "iPhone 17"). Waits until boot completes. Asks for permission once per device.',
  schema: { type: 'object', properties: { udid: { type: 'string', description: 'udid or device name substring' }, name: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid || input.name)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.boot(r.udid); return { output: 'Simulator booted: ' + r.udid } } catch (e) { return { output: 'simulator_boot failed: ' + out(e), isError: true } }
  }
}

export const SimulatorShutdown: Tool = {
  name: 'simulator_shutdown',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Shut down an iOS Simulator device by udid or name substring.',
  schema: { type: 'object', properties: { udid: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.shutdown(r.udid); return { output: 'Simulator shut down: ' + r.udid } } catch (e) { return { output: 'simulator_shutdown failed: ' + out(e), isError: true } }
  }
}

export const SimulatorInstall: Tool = {
  name: 'simulator_install',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Install a built .app bundle onto a booted simulator (installs take a while on first boot).',
  schema: { type: 'object', properties: { udid: { type: 'string' }, app_path: { type: 'string' } }, required: ['udid', 'app_path'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.install(r.udid, String(input.app_path || '')); return { output: 'Installed ' + String(input.app_path) + ' on ' + r.udid } } catch (e) { return { output: 'simulator_install failed: ' + out(e), isError: true } }
  }
}

export const SimulatorLaunch: Tool = {
  name: 'simulator_launch',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Launch an app on a booted simulator by bundle id (terminates a running copy first).',
  schema: { type: 'object', properties: { udid: { type: 'string' }, bundle_id: { type: 'string' } }, required: ['udid', 'bundle_id'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.launch(r.udid, String(input.bundle_id || '')); return { output: 'Launched ' + String(input.bundle_id) + ' on ' + r.udid } } catch (e) { return { output: 'simulator_launch failed: ' + out(e), isError: true } }
  }
}

export const SimulatorScreenshot: Tool = {
  name: 'simulator_screenshot',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'Screenshot a booted simulator and return it as an image you can see. To interact with the UI use simulator_ui (OCR text + boxes) and simulator_gesture (tap/swipe/type/key); use simulator_build_run to build and launch an Xcode project.',
  schema: { type: 'object', properties: { udid: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const shot = await inst.ctx.deps.simulator?.screenshot(r.udid)
      if (!shot) return { output: 'Screenshot unavailable', isError: true }
      return { output: 'Simulator screenshot (' + r.udid + ').', image: shot }
    } catch (e) { return { output: 'simulator_screenshot failed: ' + out(e), isError: true } }
  }
}

export const SimulatorOpenUrl: Tool = {
  name: 'simulator_open_url',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Open a URL (http/https or app deep link) in a booted simulator.',
  schema: { type: 'object', properties: { udid: { type: 'string' }, url: { type: 'string' } }, required: ['udid', 'url'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.openUrl(r.udid, String(input.url || '')); return { output: 'Opened ' + String(input.url) + ' on ' + r.udid } } catch (e) { return { output: 'simulator_open_url failed: ' + out(e), isError: true } }
  }
}

// ---------------------------------------------------------------- UI inspection
export const SimulatorUi: Tool = {
  name: 'simulator_ui',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'Inspect the current iOS Simulator screen: Vision OCR text lines with normalized bounding boxes (x,y,w,h in 0..1, top-left origin), running/foreground app bundle ids, appearance and content size, plus overall status bar overrides. Optionally attaches the screenshot. Use the box centers as normalized coordinates for simulator_gesture.',
  schema: {
    type: 'object',
    properties: {
      udid: { type: 'string' },
      include_image: { type: 'boolean', description: 'Attach the screenshot as an image (default true)' },
      max_lines: { type: 'number', description: 'Limit OCR lines returned (default 80)' }
    },
    required: ['udid']
  },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const info = await simUiInfo(r.udid, { includeImage: input.include_image !== false })
      const maxLines = Math.max(1, Math.min(Number(input.max_lines) || 80, 300))
      const lines = info.lines.slice(0, maxLines).map((l) => {
        const cx = (l.x + l.w / 2).toFixed(3), cy = (l.y + l.h / 2).toFixed(3)
        const box = l.w > 0 && l.h > 0 ? ' box=(' + l.x.toFixed(3) + ',' + l.y.toFixed(3) + ',' + l.w.toFixed(3) + ',' + l.h.toFixed(3) + ')' : ''
        return '- "' + l.text + '" center=(' + cx + ',' + cy + ')' + box + (l.confidence ? ' conf=' + l.confidence.toFixed(2) : '')
      })
      const meta: string[] = [
        'Simulator UI (' + r.udid + ') ' + info.width + 'x' + info.height,
        'OCR engine: ' + info.ocrEngine + ', ' + info.lines.length + ' line(s)',
        'Running apps: ' + (info.runningApps.join(', ') || '(unknown)'),
        'Foreground app: ' + (info.currentApp || '(unknown)'),
        'Appearance: ' + (info.appearance || '(unknown)') + (info.contentSize ? ', content size: ' + info.contentSize : '')
      ]
      if (info.statusBar) meta.push('Status bar overrides: ' + info.statusBar.replace(/\s+/g, ' ').slice(0, 300))
      const body = lines.length ? '\nOCR lines (normalized 0..1, center is tap target):\n' + lines.join('\n') : '\n(no text recognized)'
      const extra = info.lines.length > lines.length ? '\n… ' + (info.lines.length - lines.length) + ' more lines (raise max_lines)' : ''
      const image = info.screenshotDataUrl ? { mime: 'image/png', data: info.screenshotDataUrl.replace(/^data:image\/png;base64,/, '') } : undefined
      return { output: meta.join('\n') + body + extra, ...(image ? { image } : {}) }
    } catch (e) { return { output: 'simulator_ui failed: ' + out(e), isError: true } }
  }
}

// ---------------------------------------------------------------- gestures / input
function parseBounds(v: unknown): DeviceRect | undefined {
  if (!v) return undefined
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const rect = { x: Number(o.x), y: Number(o.y), width: Number(o.width), height: Number(o.height) }
    if ([rect.x, rect.y, rect.width, rect.height].every((n) => Number.isFinite(n)) && rect.width > 0 && rect.height > 0) return rect
    return undefined
  }
  const parts = String(v).split(',').map((s) => Number(s.trim()))
  if (parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2] > 0 && parts[3] > 0) return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] }
  return undefined
}

export const SimulatorGesture: Tool = {
  name: 'simulator_gesture',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Send an interactive gesture/input to the visible Simulator window (CGEvent): action = tap | long_press | swipe | scroll | pinch | type | key. Coordinates are normalized 0..1 relative to the device screen (top-left origin; use simulator_ui boxes). key accepts home, lock, volume-up, volume-down, rotate-left, rotate-right, screenshot, toggle-keyboard, return, escape, tab, space, delete, up/down/left/right. Requires the Simulator window open (Simulator.app) and Accessibility permission. Returns an error if Simulator is not running or the device is not booted.',
  schema: {
    type: 'object',
    properties: {
      udid: { type: 'string', description: 'booted device udid or name substring' },
      action: { type: 'string', enum: ['tap', 'long_press', 'swipe', 'scroll', 'pinch', 'type', 'key'] },
      x: { type: 'number', description: 'normalized x (0..1) for tap/long_press/swipe start/scroll/pinch' },
      y: { type: 'number', description: 'normalized y (0..1)' },
      x2: { type: 'number', description: 'swipe end normalized x' },
      y2: { type: 'number', description: 'swipe end normalized y' },
      text: { type: 'string', description: 'text for action=type' },
      type_method: { type: 'string', enum: ['paste', 'keys'], description: 'type via pasteboard+Cmd+V (default) or CGEvent unicode keys' },
      key: { type: 'string', description: 'key/button name for action=key' },
      hold_ms: { type: 'number', description: 'hold duration for tap/long_press' },
      duration_ms: { type: 'number', description: 'swipe duration (default 300)' },
      dy: { type: 'number', description: 'scroll amount in pixels (positive scrolls down)' },
      scale: { type: 'number', description: 'pinch scale (>1 zoom in, <1 zoom out)' },
      window: { type: 'string', description: 'Simulator window title substring if multiple device windows are open' },
      bounds: { type: 'string', description: 'optional explicit device-screen rect "x,y,w,h" in global screen points' }
    },
    required: ['udid', 'action']
  },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    const opts = { window: input.window ? String(input.window) : undefined, bounds: parseBounds(input.bounds) }
    try {
      const action = String(input.action || '').toLowerCase()
      let msg = ''
      if (action === 'tap') {
        if (input.x === undefined || input.y === undefined) return { output: 'x and y (normalized 0..1) are required for tap', isError: true }
        msg = await simTap(r.udid, Number(input.x), Number(input.y), { ...opts, holdMs: input.hold_ms ? Number(input.hold_ms) : undefined })
      } else if (action === 'long_press') {
        if (input.x === undefined || input.y === undefined) return { output: 'x and y (normalized 0..1) are required for long_press', isError: true }
        msg = await simLongPress(r.udid, Number(input.x), Number(input.y), { ...opts, holdMs: input.hold_ms ? Number(input.hold_ms) : undefined })
      } else if (action === 'swipe') {
        if (input.x === undefined || input.y === undefined || input.x2 === undefined || input.y2 === undefined) return { output: 'x, y, x2, y2 (normalized 0..1) are required for swipe', isError: true }
        msg = await simSwipe(r.udid, Number(input.x), Number(input.y), Number(input.x2), Number(input.y2), { ...opts, durationMs: input.duration_ms ? Number(input.duration_ms) : undefined })
      } else if (action === 'scroll') {
        if (input.x === undefined || input.y === undefined || input.dy === undefined) return { output: 'x, y and dy are required for scroll', isError: true }
        msg = await simScroll(r.udid, Number(input.x), Number(input.y), Number(input.dy), opts)
      } else if (action === 'pinch') {
        if (input.x === undefined || input.y === undefined || input.scale === undefined) return { output: 'x, y and scale are required for pinch', isError: true }
        msg = await simPinch(r.udid, Number(input.x), Number(input.y), Number(input.scale), opts)
      } else if (action === 'type') {
        const text = String(input.text ?? '')
        if (!text) return { output: 'text is required for type', isError: true }
        msg = await simTypeText(r.udid, text, { ...opts, method: input.type_method === 'keys' ? 'keys' : 'paste' })
      } else if (action === 'key') {
        const key = String(input.key ?? '')
        if (!key) return { output: 'key is required for action=key (e.g. home, lock, volume-up, return)', isError: true }
        msg = await simPressKey(r.udid, key, opts)
      } else {
        return { output: 'Unknown gesture action "' + action + '" (use tap, long_press, swipe, scroll, pinch, type, key)', isError: true }
      }
      return { output: msg + ' on ' + r.udid }
    } catch (e) { return { output: 'simulator_gesture failed: ' + out(e), isError: true } }
  }
}

// ---------------------------------------------------------------- apps / push / appearance / status bar
export const SimulatorListApps: Tool = {
  name: 'simulator_list_apps',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'List user/installed apps on a booted iOS Simulator with bundle id, name, version and app bundle path.',
  schema: { type: 'object', properties: { udid: { type: 'string' }, filter: { type: 'string', description: 'optional substring to match bundle id or name' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      let apps = await simListApps(r.udid)
      const q = String(input.filter || '').trim().toLowerCase()
      if (q) apps = apps.filter((a) => a.bundleId.toLowerCase().includes(q) || a.name.toLowerCase().includes(q))
      if (!apps.length) return { output: q ? 'No installed apps match "' + q + '"' : '(no installed apps reported)' }
      return { output: apps.slice(0, 200).map((a) => a.name + ' — ' + a.bundleId + (a.version ? ' v' + a.version : '') + (a.path ? ' · ' + a.path : '')).join('\n') }
    } catch (e) { return { output: 'simulator_list_apps failed: ' + out(e), isError: true } }
  }
}

export const SimulatorGetAppContainer: Tool = {
  name: 'simulator_get_app_container',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'Get the on-disk app bundle or data container path for an installed simulator app (container: app | data | groups | app_data).',
  schema: { type: 'object', properties: { udid: { type: 'string' }, bundle_id: { type: 'string' }, container: { type: 'string', enum: ['app', 'data', 'groups', 'app_data'] } }, required: ['udid', 'bundle_id'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const p = await simGetAppContainer(r.udid, String(input.bundle_id || ''), String(input.container || 'app'))
      return { output: p }
    } catch (e) { return { output: 'simulator_get_app_container failed: ' + out(e), isError: true } }
  }
}

export const SimulatorPush: Tool = {
  name: 'simulator_push',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Send a simulated remote push notification to an app on a booted simulator (simctl push). Provide a full APNs payload object/string with "aps", or a shorthand {title, body, badge, sound}.',
  schema: {
    type: 'object',
    properties: {
      udid: { type: 'string' },
      bundle_id: { type: 'string' },
      payload: { description: 'APNs payload JSON string or object containing an aps key' },
      title: { type: 'string' },
      body: { type: 'string' },
      badge: { type: 'number' },
      sound: { type: 'string' }
    },
    required: ['udid', 'bundle_id']
  },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const payload = input.payload !== undefined
        ? (input.payload as string | Record<string, unknown>)
        : { title: input.title ? String(input.title) : 'Nimbus', body: input.body ? String(input.body) : 'Test notification', badge: input.badge, sound: input.sound }
      await simPushNotification(r.udid, String(input.bundle_id || ''), payload)
      return { output: 'Push notification sent to ' + String(input.bundle_id) + ' on ' + r.udid }
    } catch (e) { return { output: 'simulator_push failed: ' + out(e), isError: true } }
  }
}

export const SimulatorAppearance: Tool = {
  name: 'simulator_appearance',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Get or set the iOS Simulator appearance (light or dark). Omit mode to read the current appearance.',
  schema: { type: 'object', properties: { udid: { type: 'string' }, mode: { type: 'string', enum: ['light', 'dark'] } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      if (input.mode === undefined || input.mode === '') return { output: 'Appearance: ' + ((await simAppearanceGet(r.udid)) || '(unknown)') }
      const m = await simAppearanceSet(r.udid, String(input.mode))
      return { output: 'Appearance set to ' + m + ' on ' + r.udid }
    } catch (e) { return { output: 'simulator_appearance failed: ' + out(e), isError: true } }
  }
}

export const SimulatorStatusBar: Tool = {
  name: 'simulator_status_bar',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Override or clear the iOS Simulator status bar (for deterministic screenshots): time, batteryLevel (0-100), batteryState (charging|charged|discharging), wifiMode, wifiBars, cellularMode, cellularBars, dataNetwork, operatorName. Pass clear=true to reset, or no fields to list current overrides.',
  schema: {
    type: 'object',
    properties: {
      udid: { type: 'string' },
      clear: { type: 'boolean' },
      time: { type: 'string' },
      batteryLevel: { type: 'number' },
      batteryState: { type: 'string' },
      wifiMode: { type: 'string' },
      wifiBars: { type: 'number' },
      cellularMode: { type: 'string' },
      cellularBars: { type: 'number' },
      dataNetwork: { type: 'string' },
      operatorName: { type: 'string' }
    },
    required: ['udid']
  },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const fields = ['time', 'batteryLevel', 'batteryState', 'wifiMode', 'wifiBars', 'cellularMode', 'cellularBars', 'dataNetwork', 'operatorName']
      const opts: Record<string, unknown> = {}
      if (input.clear === true) opts.clear = true
      for (const k of fields) if (input[k] !== undefined && input[k] !== '') opts[k] = input[k]
      if (!opts.clear && Object.keys(opts).length === 0) {
        const cur = await simStatusBarList(r.udid)
        return { output: cur ? 'Current status bar overrides:\n' + tailText(cur, 20, 2000) : 'No status bar overrides set' }
      }
      return { output: await simStatusBar(r.udid, opts) }
    } catch (e) { return { output: 'simulator_status_bar failed: ' + out(e), isError: true } }
  }
}

// ---------------------------------------------------------------- xcodebuild build / run
function buildOpts(inst: import('../instance').AgentInstance, input: Record<string, unknown>): import('../../agent/simulator').SimBuildOptions {
  return {
    cwd: inst.cwd,
    projectPath: input.project_path ? String(input.project_path) : undefined,
    workspacePath: input.workspace_path ? String(input.workspace_path) : undefined,
    scheme: String(input.scheme || ''),
    configuration: input.configuration ? String(input.configuration) : 'Debug',
    derivedDataPath: input.derived_data_path ? String(input.derived_data_path) : undefined,
    timeoutMs: input.timeout_ms ? Number(input.timeout_ms) : undefined
  }
}

const BUILD_PROPS = {
  scheme: { type: 'string', description: 'Xcode scheme to build' },
  project_path: { type: 'string', description: '.xcodeproj path (relative to the project folder)' },
  workspace_path: { type: 'string', description: '.xcworkspace path (use instead of project_path for CocoaPods/SPM workspaces)' },
  configuration: { type: 'string', description: 'Build configuration (default Debug)' },
  derived_data_path: { type: 'string', description: 'DerivedData folder (default a temp folder)' },
  timeout_ms: { type: 'number', description: 'Build timeout in ms (default 600000)' }
}

export const SimulatorBuild: Tool = {
  name: 'simulator_build',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Build an Xcode project/workspace for the iOS Simulator with xcodebuild (Debug, iphonesimulator). Returns the built .app path and CFBundleIdentifier. Paths are resolved inside the current project folder; execFile only, no shell. To also install+launch use simulator_build_run.',
  schema: { type: 'object', properties: { ...BUILD_PROPS, udid: { type: 'string', description: 'optional simulator udid for the build destination' } }, required: ['scheme'] },
  async run(inst, input) {
    try {
      const opts = buildOpts(inst, input)
      if (input.udid) {
        const r = await resolveUdid(inst, input.udid)
        if ('output' in r) return r
        opts.udid = r.udid
      }
      const built = await simBuild(opts)
      return { output: 'Built ' + built.bundleId + '\nApp: ' + built.appPath + '\nElapsed: ' + Math.round(built.elapsedMs / 1000) + 's\n\n' + tailText(built.output, 25, 3000) }
    } catch (e) { return { output: 'simulator_build failed: ' + out(e), isError: true } }
  }
}

export const SimulatorBuildRun: Tool = {
  name: 'simulator_build_run',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Build an Xcode project/workspace for the iOS Simulator (xcodebuild -sdk iphonesimulator -destination id=UDID), read CFBundleIdentifier from the built Info.plist, then install and launch it on the booted simulator. Paths must exist inside the current project folder; execFile only. Asks for permission via the simulator rule.',
  schema: { type: 'object', properties: { ...BUILD_PROPS, udid: { type: 'string', description: 'booted simulator udid or name substring' } }, required: ['udid', 'scheme'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const res = await simBuildRun(r.udid, { ...buildOpts(inst, input), udid: r.udid })
      return { output: 'Built, installed and launched ' + res.bundleId + ' on ' + r.udid + '\nApp: ' + (res.appPath || '') + '\nElapsed: ' + Math.round((res.elapsedMs || 0) / 1000) + 's\n\n' + tailText(res.output, 25, 3000) }
    } catch (e) { return { output: 'simulator_build_run failed: ' + out(e), isError: true } }
  }
}

// ---------------------------------------------------------------- structured UI tree / element tap
export const SimulatorUiTree: Tool = {
  name: 'simulator_ui_tree',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'Return a structured UI element tree from a booted iOS Simulator: role, label, value, accessibility id, normalized bounds (x,y,w,h in 0..1, top-left origin) and device frame (points for idb AX; pixels for the OCR fallback). Prefers idb ui describe-all --json when idb is installed and connected to the device; otherwise falls back to Vision OCR text lines from a screenshot. Use simulator_tap_element to tap a matched element.',
  schema: {
    type: 'object',
    properties: {
      udid: { type: 'string' },
      max_elements: { type: 'number', description: 'maximum elements to return (default 80, cap 600)' },
      filter: { type: 'string', description: 'optional case-insensitive substring matched against label/value/id/role' }
    },
    required: ['udid']
  },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const maxElements = Math.max(1, Math.min(Number(input.max_elements) || 80, 600))
      const desc = await simUiDescribe(r.udid, { maxElements: Math.max(maxElements, 300) })
      const q = String(input.filter || '').trim().toLowerCase()
      const matched = q ? desc.elements.filter((e) => [e.label, e.value, e.identifier, e.role].some((v) => (v || '').toLowerCase().includes(q))) : desc.elements
      const els = matched.slice(0, maxElements)
      const head = 'Simulator UI tree (' + r.udid + ') ' + desc.width + 'x' + desc.height + ' \u00b7 bridge: ' + desc.bridge + ' \u00b7 source: ' + desc.source + ' \u00b7 ' + desc.elements.length + ' element(s)' + (q ? ' \u00b7 matching "' + q + '": ' + matched.length : '') + (desc.note ? '\n' + desc.note : '')
      if (!els.length) return { output: head + '\n(no elements)' }
      const lines = els.map((e, i) => {
        const b = e.bounds ? ' bounds=(' + e.bounds.x.toFixed(3) + ',' + e.bounds.y.toFixed(3) + ',' + e.bounds.w.toFixed(3) + ',' + e.bounds.h.toFixed(3) + ')' : ''
        const f = e.frame ? ' frame=(' + Math.round(e.frame.x) + ',' + Math.round(e.frame.y) + ',' + Math.round(e.frame.width) + ',' + Math.round(e.frame.height) + ')' : ''
        const center = e.bounds ? ' center=(' + (e.bounds.x + e.bounds.w / 2).toFixed(3) + ',' + (e.bounds.y + e.bounds.h / 2).toFixed(3) + ')' : ''
        const label = e.label ? ' "' + e.label.replace(/\s+/g, ' ').slice(0, 100) + '"' : ''
        const value = e.value ? ' value="' + String(e.value).replace(/\s+/g, ' ').slice(0, 80) + '"' : ''
        return '[' + i + '] ' + e.role + label + value + (e.identifier ? ' id=' + e.identifier : '') + b + f + center + (e.confidence ? ' conf=' + e.confidence.toFixed(2) : '')
      })
      const extra = matched.length > els.length ? '\n\u2026 ' + (matched.length - els.length) + ' more (raise max_elements or filter)' : ''
      return { output: head + '\n' + lines.join('\n') + extra }
    } catch (e) { return { output: 'simulator_ui_tree failed: ' + out(e), isError: true } }
  }
}

export const SimulatorTapElement: Tool = {
  name: 'simulator_tap_element',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Find a UI element on a booted iOS Simulator by label/text or accessibility id (idb AX tree when idb is installed, otherwise Vision OCR lines) and tap its center using the active gesture bridge (idb when available, else the nimbus-sim helper). Exact matches win over substring matches; index selects among multiple matches.',
  schema: {
    type: 'object',
    properties: {
      udid: { type: 'string' },
      label: { type: 'string', description: 'visible text/label to match (case-insensitive; exact match preferred)' },
      id: { type: 'string', description: 'accessibility identifier to match (idb AX tree only)' },
      role: { type: 'string', description: 'optional role/type filter, e.g. button, staticText, text' },
      index: { type: 'number', description: '0-based index among matches (default 0)' }
    },
    required: ['udid']
  },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    const label = String(input.label ?? '').trim()
    const idq = String(input.id ?? '').trim()
    if (!label && !idq) return { output: 'Provide label or id to find an element', isError: true }
    try {
      const desc = await simUiDescribe(r.udid, { maxElements: 1500 })
      const role = String(input.role || '').trim().toLowerCase()
      const pool = role ? desc.elements.filter((e) => e.role.toLowerCase().includes(role)) : desc.elements
      const rank = (e: typeof pool[number]): number => {
        const hayLabel = (e.label || '').toLowerCase()
        const hayId = (e.identifier || '').toLowerCase()
        const hayValue = (e.value || '').toLowerCase()
        if (idq && hayId && hayId === idq.toLowerCase()) return 2
        if (label && (hayLabel === label.toLowerCase() || hayValue === label.toLowerCase())) return 2
        if (idq && hayId.includes(idq.toLowerCase())) return 1
        if (label && (hayLabel.includes(label.toLowerCase()) || hayValue.includes(label.toLowerCase()))) return 1
        return 0
      }
      const exact = pool.filter((e) => rank(e) === 2)
      const partial = pool.filter((e) => rank(e) === 1)
      const hits = exact.length ? exact : partial
      if (!hits.length) {
        return { output: 'No element matched ' + (label ? 'label "' + label + '" ' : '') + (idq ? 'id "' + idq + '" ' : '') + 'in ' + desc.elements.length + ' ' + desc.source + ' element(s) (bridge: ' + desc.bridge + ')', isError: true }
      }
      const idx = Math.max(0, Math.min(Math.floor(Number(input.index) || 0), hits.length - 1))
      const el = hits[idx]
      const b = el.bounds
      if (!b || (b.w <= 0 && b.h <= 0)) {
        return { output: 'Matched element has no usable bounds: ' + JSON.stringify({ role: el.role, label: el.label, id: el.identifier, frame: el.frame }), isError: true }
      }
      const cx = b.x + b.w / 2
      const cy = b.y + b.h / 2
      const msg = await simTap(r.udid, cx, cy, {})
      return { output: 'Matched ' + hits.length + ' element(s) via ' + desc.source + ' (' + desc.bridge + '); tapped [' + idx + '] ' + el.role + ' "' + (el.label || el.identifier || el.value || '') + '" at center (' + cx.toFixed(3) + ',' + cy.toFixed(3) + '): ' + msg }
    } catch (e) { return { output: 'simulator_tap_element failed: ' + out(e), isError: true } }
  }
}

export const SimulatorBridgeStatus: Tool = {
  name: 'simulator_bridge_status',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'Report which iOS Simulator interaction bridge is active: Meta idb (idb + idb_companion on PATH, connected to the booted device) or the nimbus-sim CGEvent helper with Vision OCR fallback.',
  schema: { type: 'object', properties: { udid: { type: 'string' } } },
  async run(_inst, input) {
    try {
      const s = await simIdbStatus(input.udid ? String(input.udid) : undefined)
      return { output: 'Bridge: ' + s.bridge + '\n' + s.detail + '\nidb: ' + (s.idbAvailable ? (s.idbPath + (s.idbVersion ? ' (' + s.idbVersion + ')' : '')) : 'not found') + '\nidb_companion: ' + (s.companionAvailable ? s.companionPath : 'not found') + (s.udid ? '\nconnected to ' + s.udid + ': ' + (s.connected ? 'yes' : 'no') : '') }
    } catch (e) { return { output: 'simulator_bridge_status failed: ' + out(e), isError: true } }
  }
}

// ---------------------------------------------------------------- device lifecycle (simctl)
export const SimulatorListRuntimes: Tool = {
  name: 'simulator_list_runtimes',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'List installed iOS Simulator runtimes (identifier, name, version, available) for creating simulators with simulator_create.',
  schema: { type: 'object', properties: {} },
  async run() {
    try {
      const rts = await simListRuntimes()
      if (!rts.length) return { output: '(no simulator runtimes installed)' }
      return { output: rts.map((r) => r.name + (r.version && !r.name.includes(r.version) ? ' (' + r.version + ')' : '') + ' \u2014 ' + r.identifier + (r.available ? '' : ' \u00b7 unavailable')).join('\n') }
    } catch (e) { return { output: 'simulator_list_runtimes failed: ' + out(e), isError: true } }
  }
}

export const SimulatorListDeviceTypes: Tool = {
  name: 'simulator_list_device_types',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'List iOS Simulator device types (identifier, name, product family) for creating simulators with simulator_create.',
  schema: { type: 'object', properties: { filter: { type: 'string', description: 'optional case-insensitive substring on name/identifier' } } },
  async run(_inst, input) {
    try {
      let types = await simListDeviceTypes()
      const q = String(input.filter || '').trim().toLowerCase()
      if (q) types = types.filter((t) => t.name.toLowerCase().includes(q) || t.identifier.toLowerCase().includes(q))
      if (!types.length) return { output: '(no device types match)' }
      return { output: types.map((t) => t.name + ' \u2014 ' + t.identifier + (t.productFamily ? ' \u00b7 ' + t.productFamily : '')).join('\n') }
    } catch (e) { return { output: 'simulator_list_device_types failed: ' + out(e), isError: true } }
  }
}

export const SimulatorCreate: Tool = {
  name: 'simulator_create',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Create a new iOS Simulator device with xcrun simctl create. Validates the name (1-64 letters/digits/space/._()+-), resolves the device type and runtime (identifier, name or version) against installed simctl runtimes, and refuses duplicate names.',
  schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'new simulator name (e.g. "Nimbus iPhone 17")' },
      device_type: { type: 'string', description: 'device type name or identifier from simulator_list_device_types (e.g. "iPhone 17")' },
      runtime: { type: 'string', description: 'runtime identifier, name or version from simulator_list_runtimes (e.g. "iOS 27.0" or com.apple.CoreSimulator.SimRuntime.iOS-27-0)' }
    },
    required: ['name', 'device_type', 'runtime']
  },
  async run(_inst, input) {
    try {
      const created = await simCreateDevice(String(input.name || ''), String(input.device_type || ''), String(input.runtime || ''))
      return { output: 'Created simulator "' + created.name + '" \u2014 udid ' + created.udid + ' \u00b7 ' + created.deviceType + ' \u00b7 ' + created.runtime }
    } catch (e) { return { output: 'simulator_create failed: ' + out(e), isError: true } }
  }
}

export const SimulatorDelete: Tool = {
  name: 'simulator_delete',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Delete an iOS Simulator device by udid (xcrun simctl delete). Refuses to delete a booted device: shut it down first. Destructive — asks for permission.',
  schema: { type: 'object', properties: { udid: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { return { output: await simDeleteDevice(r.udid) } } catch (e) { return { output: 'simulator_delete failed: ' + out(e), isError: true } }
  }
}

export const SimulatorReset: Tool = {
  name: 'simulator_reset',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Reset an iOS Simulator device to factory state: shuts it down if booted, then erases all content and settings (simctl shutdown + erase).',
  schema: { type: 'object', properties: { udid: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { return { output: await simResetDevice(r.udid) } } catch (e) { return { output: 'simulator_reset failed: ' + out(e), isError: true } }
  }
}
