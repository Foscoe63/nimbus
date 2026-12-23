// Reading and changing Nimbus's own settings from a chat (electron-free).
// Changes are named by dotted path and checked against the default config, so a typo cannot corrupt the settings.
import { DEFAULT_CONFIG } from '../../shared/defaults'
import type { AppConfig } from '../../shared/types'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = (o: unknown, k: string): boolean => isObj(o) && Object.prototype.hasOwnProperty.call(o, k)

export const HIDDEN = '[hidden]'
/** Typed by the user in Settings, never by the agent. */
const SECRET = /^(providers\.[^.]+\.apiKey|capabilities\.googleConnectors\.clientSecret)$/
/** Live app state, or values that have their own tool or screen. */
const INTERNAL = /^(activeConversationId|ui|modsEnabled|yourNimbus\.memory\.items|code\.rememberedPermissions)(\.|$)/
/** Maps with free-form keys. */
const OPEN: Record<string, (v: unknown) => boolean> = {
  'desktop.shortcuts': (v) => typeof v === 'string',
  'capabilities.mcpToolPolicies': (v) => ['allow', 'ask', 'deny'].includes(v as string)
}
const ENUMS: Record<string, string[]> = {
  theme: ['system', 'light', 'dark'],
  codeTheme: ['default', 'github', 'dracula', 'monokai'],
  'defaults.effort': ['low', 'medium', 'high'],
  'defaults.permissionMode': ['manual', 'acceptEdits', 'plan', 'auto', 'dontAsk'],
  'appearance.colorTheme': ['default', 'gold-noir'],
  'appearance.interfaceFont': ['system', 'serif', 'mono'],
  'appearance.responseFont': ['match', 'system', 'serif', 'mono'],
  'appearance.transcriptWidth': ['narrow', 'normal', 'wide'],
  'appearance.motion': ['system', 'reduce', 'full'],
  'appearance.contrast': ['system', 'more', 'normal'],
  'appearance.popups': ['auto-dismiss', 'persist'],
  'capabilities.voice.speed': ['slow', 'normal', 'fast'],
  'capabilities.keepCookies': ['quit', 'forever', 'per-session'],
  'code.unrelatedTask': ['ask', 'ignore', 'new-chat'],
  'code.defaultTranscriptView': ['normal', 'focus', 'thinking', 'verbose'],
  'code.archiveInactive': ['never', '7d', '30d'],
  'code.worktreeLocation': ['inside', 'home'],
  'code.sandbox': ['off', 'sandbox', 'strict']
}
const RANGES: Record<string, [number, number]> = {
  fontSize: [10, 32], 'appearance.zoom': [75, 150], 'appearance.codeFontSize': [8, 32],
  'desktop.compactionThreshold': [50, 95], 'code.maxAgentSteps': [1, 1000]
}
/** Look, sound and convenience only. Everything else changes what Nimbus may do or where data goes, so the user approves it. */
const EVERYDAY = /^(theme|fontSize|codeTheme|profile\.name|defaults\.(model|effort)|appearance\..+|notifications\..+|wellbeing\..+|capabilities\.(artifacts|charts|createFiles|autoOpenFiles)|capabilities\.voice\.(readAloud|language|voiceName|speed)|code\.(promptSuggestions|summaryAndNextSteps|unrelatedTask|prAsDraft|outputStyle|branchPrefix|labelSessions|defaultTranscriptView|keepAwake|keepAwakeOnBattery)|desktop\.(menuBar|askWhereToSave|compactionThreshold|enterSendsMessage|locale))$/

export interface SettingChange { path: string; value: unknown }

function checkList(path: string, v: unknown[]): string | undefined {
  if (path === 'capabilities.mcpServers') {
    return v.every((s) => isObj(s) && typeof s.name === 'string' && s.name.trim() && ((typeof s.command === 'string' && s.command.trim()) || (typeof s.url === 'string' && /^https?:\/\//.test(s.url))))
      ? undefined : 'every MCP server needs a name and a command or an http(s) url'
  }
  if (path === 'code.hooks') return v.every((h) => isObj(h) && typeof h.event === 'string' && (typeof h.command === 'string' || typeof h.type === 'string')) ? undefined : 'every hook needs an event and a command'
  if (path === 'wellbeing.quietHours.days') return v.length === 7 && v.every((d) => typeof d === 'boolean') ? undefined : 'days needs 7 booleans, Sunday first'
  if (/^(capabilities\.(allowedSites|disabled\w+|enabledPlugins)|code\.\w+Folders|mlx\.extraFolders)$/.test(path)) return v.every((x) => typeof x === 'string') ? undefined : path + ' is a list of strings'
  return v.every(isObj) ? undefined : path + ' is a list of objects'
}

/** Flatten and check requested changes. */
export function parseChanges(raw: unknown): { changes: SettingChange[] } | { error: string } {
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { return { error: 'changes must be an object of setting path → new value' } } }
  if (!isObj(raw) || !Object.keys(raw).length) return { error: 'changes must be an object of setting path → new value' }
  const changes: SettingChange[] = []
  const visit = (path: string, value: unknown): string | undefined => {
    if (INTERNAL.test(path)) return path + ' cannot be changed here'
    if (SECRET.test(path)) return path + ' is a secret: ask the user to enter it in Settings'
    let tpl: unknown = DEFAULT_CONFIG
    const parts = path.split('.')
    for (let i = 0; i < parts.length; i++) {
      const open = OPEN[parts.slice(0, i).join('.')]
      if (open) {
        if (parts.slice(i).some((k) => !k || ['__proto__', 'constructor', 'prototype'].includes(k))) return 'Unknown setting: ' + path
        if (isObj(value)) { for (const [k, v] of Object.entries(value)) { const e = visit(path + '.' + k, v); if (e) return e } return undefined }
        const depth = parts[0] === 'desktop' ? 3 : 4
        if (parts.length !== depth || !open(value)) return 'Invalid value for ' + path
        changes.push({ path, value })
        return undefined
      }
      if (!own(tpl, parts[i])) return 'Unknown setting: ' + path + (isObj(tpl) ? ' (available here: ' + Object.keys(tpl).slice(0, 40).join(', ') + ')' : '')
      tpl = (tpl as Obj)[parts[i]]
    }
    if (isObj(tpl)) {
      if (!isObj(value)) return path + ' is a group of settings, not a single value'
      for (const [k, v] of Object.entries(value)) { const e = visit(path + '.' + k, v); if (e) return e }
      return undefined
    }
    if (Array.isArray(tpl)) {
      if (!Array.isArray(value)) return path + ' must be a list'
      const e = checkList(path, value)
      if (e) return e
    } else if (typeof value !== typeof tpl) return path + ' must be a ' + typeof tpl
    if (ENUMS[path] && !ENUMS[path].includes(value as string)) return path + ' must be one of: ' + ENUMS[path].join(', ')
    if (typeof value === 'number') {
      const [lo, hi] = RANGES[path] || [0, 1e6]
      if (!Number.isFinite(value) || value < lo || value > hi) return path + ' must be between ' + lo + ' and ' + hi
    }
    changes.push({ path, value })
    return undefined
  }
  for (const [path, value] of Object.entries(raw)) { const error = visit(path, value); if (error) return { error } }
  return changes.length ? { changes } : { error: 'No settings given' }
}

export const isEveryday = (changes: SettingChange[]): boolean => changes.every((c) => EVERYDAY.test(c.path))

/** Replace secret values so they never reach the model or an approval card. */
function redact(path: string, v: unknown): unknown {
  if (SECRET.test(path) || path === 'code.buddyWebhook') return v ? HIDDEN : v
  if (path === 'capabilities.mcpServers' || path === 'code.hooks') {
    return (v as unknown[]).map((s) => {
      if (!isObj(s)) return s
      const o: Obj = { ...s }
      for (const k of ['env', 'headers']) if (isObj(o[k])) o[k] = Object.fromEntries(Object.keys(o[k] as Obj).map((n) => [n, HIDDEN]))
      return o
    })
  }
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(path ? path + '.' + k : k, x)]))
  return v
}

export function describeChanges(changes: SettingChange[]): string {
  return changes.map((c) => { const s = JSON.stringify(redact(c.path, c.value)); return c.path + ' → ' + (s.length > 500 ? s.slice(0, 500) + '…' : s) }).join('\n')
}

export function readSettings(cfg: AppConfig, path = ''): { value: unknown } | { error: string } {
  let v: unknown = cfg
  for (const k of path ? path.split('.') : []) {
    if (!own(v, k)) return { error: 'Unknown setting: ' + path + (isObj(v) ? ' (available here: ' + Object.keys(v).join(', ') + ')' : '') }
    v = (v as Obj)[k]
  }
  if (path) return { value: redact(path, v) }
  const all = redact('', cfg) as Obj
  for (const k of ['activeConversationId', 'ui']) delete all[k]
  const mem = (all.yourNimbus as { memory?: { items?: unknown[] } } | undefined)?.memory
  if (mem) mem.items = [(mem.items || []).length + ' saved memories (see memory_list)']
  return { value: all }
}

export function applyChanges(cfg: AppConfig, changes: SettingChange[]): void {
  for (const { path, value } of changes) {
    const parts = path.split('.')
    let at = cfg as unknown as Obj
    for (const k of parts.slice(0, -1)) { if (!isObj(at[k])) at[k] = {}; at = at[k] as Obj }
    const last = parts[parts.length - 1]
    let next = JSON.parse(JSON.stringify(value))
    if (path === 'capabilities.mcpServers' || path === 'code.hooks') {
      const old = (Array.isArray(at[last]) ? at[last] : []) as Obj[]
      const same = (a: Obj, b: Obj): boolean => path === 'code.hooks' ? a.event === b.event && a.url === b.url && a.command === b.command : a.id ? a.id === b.id : a.name === b.name
      next = (next as Obj[]).map((s) => {
        const prev = old.find((o) => same(s, o))
        // the model only ever saw [hidden]: put the real value back
        for (const k of ['env', 'headers']) {
          if (isObj(s[k])) for (const [n, v] of Object.entries(s[k] as Obj)) if (v === HIDDEN) (s[k] as Obj)[n] = isObj(prev?.[k]) ? (prev![k] as Obj)[n] ?? '' : ''
        }
        if (path === 'code.hooks') return s
        const name = String(s.name).trim()
        return { ...s, id: s.id || prev?.id || name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'), name, command: s.command || '', args: Array.isArray(s.args) ? s.args.map(String) : [], env: isObj(s.env) ? s.env : {}, enabled: s.enabled !== false }
      })
    }
    at[last] = next
  }
}
