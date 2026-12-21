// Collapsed device-control tools: one action-based tool per family instead of dozens of tiny tools.
// Each wrapper dispatches to the existing per-action Tool objects (kept internal) using the
// legacy name <family>_<action>, so permissions and call sites stay compatible.
import type { AgentInstance, Tool } from '../instance'
import * as simulatorTools from './simulator'
import * as androidTools from './android'
import * as computerTools from './computer'

function collectTools(mod: Record<string, unknown>): Tool[] {
  return Object.values(mod).filter(
    (v): v is Tool => Boolean(v && typeof v === 'object' && typeof (v as Tool).name === 'string' && typeof (v as Tool).run === 'function' && typeof (v as Tool).schema === 'object')
  )
}

const propertyCache = new WeakMap<Record<string, unknown>, Record<string, unknown>>()

function propertiesOf(tool: Tool): Record<string, unknown> {
  const cached = propertyCache.get(tool.schema)
  if (cached) return cached
  const props = (tool.schema as { properties?: Record<string, unknown> }).properties || {}
  propertyCache.set(tool.schema, props)
  return props
}

/** Agent definitions may still list legacy per-action names (simulator_boot); honor them at action level so scopes never widen. */
function actionAllowedByDef(inst: AgentInstance, family: string, action: string): boolean {
  const def = inst.def
  if (!def) return true
  const key = (family + '_' + action).toLowerCase()
  if (def.disallowedTools && def.disallowedTools.some((x) => x.toLowerCase() === key)) return false
  if (def.tools === 'all') return true
  const list = def.tools.map((x) => x.toLowerCase())
  return list.includes(family) || list.includes(key)
}

function buildFamily(
  name: 'simulator' | 'android' | 'computer',
  mod: Record<string, unknown>,
  description: string,
  available: (inst: AgentInstance) => boolean
): Tool {
  const entries = collectTools(mod)
    .filter((t) => t.name.startsWith(name + '_'))
    .map((t) => ({ action: t.name.slice(name.length + 1), tool: t }))
    .sort((a, b) => a.action.localeCompare(b.action))
  const byAction = new Map(entries.map((e) => [e.action, e.tool]))
  // Inner tools and services still mention legacy names ("use android_list"); show the model the wrapper form instead.
  const legacy = new RegExp('\\b' + name + '_(' + entries.map((e) => e.action).sort((a, b) => b.length - a.length).join('|') + ')\\b', 'g')
  const modernize = (text: string): string => text.replace(legacy, name + ' action=$1')
  const properties: Record<string, unknown> = {
    action: { type: 'string', enum: entries.map((e) => e.action), description: 'Action to perform (see the tool description)' }
  }
  const required = new Map<string, string[]>()
  for (const { action, tool } of entries) {
    for (const [key, def] of Object.entries(propertiesOf(tool))) {
      // simulator_gesture's own action parameter is renamed to "gesture" to avoid colliding with the dispatcher.
      const outKey = name === 'simulator' && action === 'gesture' && key === 'action' ? 'gesture' : key
      const prev = properties[outKey] as { enum?: unknown[]; type?: unknown } | undefined
      const next = def as { enum?: unknown[]; type?: unknown }
      const shown = typeof (def as { description?: unknown })?.description === 'string' ? { ...(def as object), description: modernize((def as { description: string }).description) } : def
      if (!prev) properties[outKey] = shown
      else if (Array.isArray(prev.enum) && Array.isArray(next?.enum) && prev.type === next.type) {
        // Same property across actions: widen enum values (e.g. button left/right vs left/right/middle).
        prev.enum = Array.from(new Set([...prev.enum, ...next.enum]))
      }
    }
    const req = Array.isArray((tool.schema as { required?: unknown }).required) ? ((tool.schema as { required: unknown[] }).required as string[]) : []
    required.set(action, req.map((k) => (name === 'simulator' && action === 'gesture' && k === 'action' ? 'gesture' : k)))
  }
  const schema: Record<string, unknown> = { type: 'object', properties, required: ['action'] }
  const readOnlyActions = entries.filter((e) => e.tool.readOnly).map((e) => e.action)
  const restricted = (inst: AgentInstance): boolean => inst.planMode || Boolean(inst.def && inst.def.readOnly)
  return {
    name,
    group: name === 'computer' ? 'browser' : 'core',
    // Offered in plan mode / to read-only agents like the old per-action read-only tools; run() rejects mutating actions there.
    readOnly: readOnlyActions.length > 0,
    // Concurrency follows the dispatched action (inspection actions stay parallel, input actions stay serial).
    parallel: (inst, input) => {
      const inner = byAction.get(String(input.action || '').trim())
      if (!inner) return false
      return typeof inner.parallel === 'function' ? inner.parallel(inst, input) : inner.parallel
    },
    defer: true,
    available,
    description: (inst) => description + (restricted(inst) ? ' Plan mode / read-only agent: only these actions are allowed: ' + readOnlyActions.join(', ') + '.' : ''),
    schema,
    async run(inst, input, h) {
      const action = String(input.action || '').trim()
      const inner = byAction.get(action)
      if (!inner) {
        return { output: 'Unknown ' + name + ' action "' + action + '". Use one of: ' + entries.map((e) => e.action).join(', '), isError: true }
      }
      if (!actionAllowedByDef(inst, name, action)) return { output: name + ' action "' + action + '" is not available to this agent.', isError: true }
      if (restricted(inst) && !inner.readOnly) return { output: name + ' action "' + action + '" is not allowed in plan mode or for read-only agents. Allowed: ' + readOnlyActions.join(', ') + '.', isError: true }
      if (inner.available && !inner.available(inst)) return { output: name + ' action "' + action + '" is not available right now.', isError: true }
      const missing = (required.get(action) || []).filter((k) => input[k] === undefined || input[k] === null || input[k] === '')
      if (missing.length) return { output: name + ' action "' + action + '" requires: ' + missing.join(', '), isError: true }
      const args: Record<string, any> = { ...input }
      delete args.action
      if (name === 'simulator' && action === 'gesture' && args.gesture !== undefined) {
        args.action = args.gesture
        delete args.gesture
      }
      try {
        const res = await inner.run(inst, args, h)
        return { ...res, output: modernize(res.output) }
      } catch (e) {
        return { output: name + ' ' + action + ' failed: ' + modernize(e instanceof Error ? e.message : String(e)), isError: true }
      }
    }
  }
}

const SIM_DESC = 'Control iOS Simulator devices (xcrun simctl/idb). action: list, boot, shutdown, install, launch, screenshot, open_url, ui, gesture, list_apps, get_app_container, push, appearance, status_bar, build, build_run, ui_tree, tap_element, bridge_status, list_runtimes, list_device_types, create, delete, reset. udid accepts a udid or device-name substring. UI flow: ui or ui_tree (OCR/AX with normalized 0..1 boxes), then tap_element or gesture (gesture = tap | long_press | swipe | scroll | pinch | type | key; coordinates x/y/x2/y2 normalized 0..1). build/build_run build an Xcode project for the simulator.'

const ANDROID_DESC = 'Control Android emulators and devices (adb/avdmanager). action: list, start, stop, install, launch, open_url, screenshot, tap, swipe, text, keyevent, ui, apps, current_focus, build, build_run, avd_images, avd_create, avd_delete, avd_reset, sdk_status, sdk_install, setup. serial selects an adb device, avd names an emulator, name/image identify AVDs, cwd/project_path point at a Gradle project; tap/swipe use normalized x/y/x2/y2 (0..1). sdk_install requires license_accepted=true.'

const COMPUTER_DESC = 'Control the Mac desktop: screenshots, mouse, keyboard, clipboard and macOS Accessibility. action: click, drag, type, key, scroll, move, ax, clipboard_read, clipboard_write, mouse_down, mouse_up, hold_key, screens, capture, apps, app_activate, app_click, app_type, app_key, app_screenshot, batch. Coordinates are screenshot pixels; call screens and capture first. Prefer ax + app_* actions over blind clicks. batch runs steps: [{action, ...}] in order.'

const simGate = (inst: AgentInstance): boolean => Boolean(inst.ctx.deps.config().iosSimulator && inst.ctx.deps.simulator)
const androidGate = (inst: AgentInstance): boolean => inst.ctx.deps.config().androidEmulator !== false
const computerGate = (inst: AgentInstance): boolean => Boolean(inst.ctx.deps.config().computerUse && inst.ctx.deps.computer)

export const Simulator: Tool = buildFamily('simulator', simulatorTools as unknown as Record<string, unknown>, SIM_DESC, simGate)
export const Android: Tool = buildFamily('android', androidTools as unknown as Record<string, unknown>, ANDROID_DESC, androidGate)
export const Computer: Tool = buildFamily('computer', computerTools as unknown as Record<string, unknown>, COMPUTER_DESC, computerGate)
