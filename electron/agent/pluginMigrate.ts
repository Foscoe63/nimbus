// Compatibility check and migration for plugins made for Claude or OpenCode (electron-free).
// planMigration only reads; writePlan builds the converted copy. Nothing from a plugin runs here.
import fs from 'fs'
import path from 'path'
import { BUILTIN_AGENTS } from './agents'
import { parseJsonc, splitHeader } from './miniYaml'
import { isRegistrableMcpEntry, NIMBUS_HOOK_EVENTS, slugifyPluginName } from './plugins'
import type { PluginCheck, PluginCheckItem, PluginNoteCode } from '../../shared/types'

type Notes = PluginCheckItem['notes']
type Json = Record<string, any>

export interface MigrationPlan {
  check: PluginCheck
  /** folders and files to copy: from (absolute) → to (inside the new plugin) */
  copies: Array<{ from: string; to: string }>
  /** files to write after copying */
  files: Map<string, string>
  changes: string[]
}

export interface PlanOptions {
  /** folder the migrated plugin will live in */
  dest: string
  home: string
  /** skill folders Nimbus already reads */
  skillDirs?: string[]
  /** marketplace entry, for a plugin without its own manifest */
  manifest?: Json
}

const ADAPTED = '<!-- adapted for Nimbus -->'
/** Slash names both composers keep for themselves. */
const RESERVED = new Set(['btw', 'ultrareview', 'rewind', 'fork', 'subtask', 'mcp', 'plugin', 'feedback', 'model', 'effort', 'fast', 'focus', 'plan', 'compact', 'clear'])
/** Events whose hooks run in Nimbus while their answer is not used. */
const ANSWER_IGNORED = new Set(['PostToolUse', 'UserPromptSubmit', 'Stop', 'SubagentStart', 'SubagentStop', 'PermissionRequest', 'PreCompact', 'TaskCreated', 'TaskCompleted', 'Elicitation'])
const MAX_TEXT = 1024 * 1024

const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory() } catch { return false } }
const isFile = (p: string): boolean => { try { return fs.statSync(p).isFile() } catch { return false } }
const isMap = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v: unknown): unknown[] => v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]
const note = (code: PluginNoteCode, arg?: string): Notes[number] => arg ? { code, arg } : { code }
const real = (p: string): string => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
const inside = (root: string, p: string): boolean => p === root || p.startsWith(root + path.sep)
const readText = (p: string): string => { if (fs.statSync(p).size > MAX_TEXT) throw new Error('Too large'); return fs.readFileSync(p, 'utf8') }
const readJson = (p: string): any => { try { return parseJsonc(readText(p)) } catch { return undefined } }

/** Files under dir, as paths relative to it. Links and hidden folders are skipped. */
function walk(dir: string, depth = 6, rel = ''): string[] {
  let entries: fs.Dirent[] = []
  try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1) } catch { return [] }
  return entries.flatMap((e) => {
    if (e.name.startsWith('.') || e.name === 'node_modules') return []
    const p = rel ? rel + '/' + e.name : e.name
    return e.isDirectory() ? depth ? walk(dir, depth - 1, p) : [] : e.isFile() ? [p] : []
  })
}

const quote = (s: string): string => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s*\n\s*/g, ' ') + '"'
function header(meta: Json): string {
  const lines = Object.entries(meta).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => k + ': ' + (typeof v === 'string' ? quote(v) : String(v)))
  return '---\n' + lines.join('\n') + '\n---\n\n'
}

/** Slash-command text only makes sense to the agent with these rules. */
const HOW_TO_READ = ADAPTED + '\n> How to read this: `$ARGUMENTS` is what the user typed after the command (see "User arguments"); `$1`, `$2` … are its first, second … words. ' +
  'Where a command stands in backticks after an exclamation mark, run it first with the Bash tool and use its output there. `@path` means: read that file.\n\n'
const SHELL_LINE = /(^|\s)!`[^`\n]+`/m
const COMMAND_SYNTAX = /\$ARGUMENTS\b|\$[1-9]\b/
const adaptBody = (body: string, test: RegExp): string => !body.includes(ADAPTED) && (test.test(body) || SHELL_LINE.test(body)) ? HOW_TO_READ + body.trimStart() : body

const firstLine = (body: string): string => (body.split('\n').map((l) => l.replace(/^[#>*\s-]+/, '').trim()).find(Boolean) || '').slice(0, 200)

function commandSkill(name: string, meta: Json, body: string, manual: boolean): string {
  return header({
    name,
    description: String(meta.description || firstLine(body) || name),
    'argument-hint': typeof meta['argument-hint'] === 'string' ? meta['argument-hint'] : list(meta['argument-hint']).join(' '),
    'disable-model-invocation': manual || meta['disable-model-invocation'] === true ? true : undefined
  }) + adaptBody(body, COMMAND_SYNTAX).trim() + '\n'
}

function skillName(raw: string, plugin: string, taken: Set<string>): string {
  let name = slugifyPluginName(raw.replace(/\//g, '-'))
  if (RESERVED.has(name) || taken.has(name)) name = plugin + '-' + name
  for (let i = 2, base = name; taken.has(name); i++) name = base + '-' + i
  taken.add(name)
  return name
}

/** Apply fn to every string in a JSON value. */
function deep(v: any, fn: (s: string) => string): any {
  if (typeof v === 'string') return fn(v)
  if (Array.isArray(v)) return v.map((x) => deep(x, fn))
  return isMap(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, fn)])) : v
}

/** Names in ${NAME} that have neither a default nor a value. */
function missingEnv(entry: unknown): string[] {
  const names = [...JSON.stringify(entry).matchAll(/\$\{([A-Za-z_]\w*)\}/g)].map((m) => m[1])
  return [...new Set(names)].filter((n) => !['CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT', 'PLUGIN_DIR'].includes(n) && process.env[n] === undefined)
}

const SECRET = /key|token|secret|password|authorization|credential/i
/** True when a header or variable holds a key itself instead of naming one. */
function holdsSecret(map: unknown): boolean {
  return isMap(map) && Object.entries(map).some(([k, v]) => typeof v === 'string' && SECRET.test(k) && v.replace(/\$\{[^}]*\}|^(Bearer|Basic|token)\s+/gi, '').trim().length >= 8)
}

class Builder {
  copies: MigrationPlan['copies'] = []
  files = new Map<string, string>()
  changes: string[] = []
  items: PluginCheckItem[] = []
  taken = new Set<string>()
  add(kind: PluginCheckItem['kind'], name: string, status: PluginCheckItem['status'], notes: Notes = []): void {
    const item = { kind, name, status, notes }
    if (!this.items.some((x) => JSON.stringify(x) === JSON.stringify(item))) this.items.push(item)
  }
  write(file: string, text: string, change: string): void { this.files.set(file, text); this.changes.push(change) }
}

// ---------------------------------------------------------------- Claude

const CLAUDE_TOOLS: Record<string, string> = { Task: 'Agent', MultiEdit: 'Edit', LS: 'Glob' }

function claudePlan(dir: string, o: PlanOptions): MigrationPlan {
  const b = new Builder()
  const own = readJson(path.join(dir, '.claude-plugin', 'plugin.json'))
  const manifest: Json = { ...(isMap(own) ? own : o.manifest || {}) }
  const name = typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : path.basename(dir)
  const plugin = slugifyPluginName(name)
  const root = real(dir)
  /** a path from the manifest, kept inside the plugin */
  const local = (p: unknown): string | null => {
    if (typeof p !== 'string') return null
    const abs = real(path.resolve(root, p))
    return inside(root, abs) && fs.existsSync(abs) ? abs : null
  }
  const relative = (abs: string): string => path.relative(root, abs)
  const options = isMap(manifest.userConfig) ? manifest.userConfig : {}
  /** Replace Claude's path and option placeholders. */
  const fill = (text: string, inText: boolean): string => {
    let t = text.replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, path.join(o.dest, '.data'))
      .replace(/\$\{user_config\.([\w-]+)\}/g, (_m, k: string) => options[k]?.default !== undefined ? String(options[k].default) : '${' + k.toUpperCase().replace(/-/g, '_') + '}')
    if (inText) t = t.replace(/\$\{CLAUDE_PLUGIN_ROOT\}|\$CLAUDE_PLUGIN_ROOT\b/g, o.dest)
    return t
  }
  b.copies.push({ from: root, to: '' })

  // skills
  const skills: Array<{ file: string; to: string; id: string }> = []
  const addSkill = (file: string, id: string, to: string): void => { if (!skills.some((s) => s.file === file)) { skills.push({ file, to, id }); b.taken.add(id.toLowerCase()) } }
  if (isFile(path.join(root, 'SKILL.md'))) addSkill(path.join(root, 'SKILL.md'), plugin, 'SKILL.md')
  const scanSkills = (at: string, target: string): void => {
    if (isFile(path.join(at, 'SKILL.md'))) { addSkill(path.join(at, 'SKILL.md'), path.basename(at), target + '/' + path.basename(at) + '/SKILL.md'); return }
    for (const e of fs.readdirSync(at).sort()) {
      const p = path.join(at, e)
      if (e.startsWith('.')) continue
      if (isFile(path.join(p, 'SKILL.md'))) addSkill(path.join(p, 'SKILL.md'), e, target + '/' + e + '/SKILL.md')
      else if (/\.md$/i.test(e) && isFile(p)) addSkill(p, path.parse(e).name, target + '/' + e)
    }
  }
  if (isDir(path.join(root, 'skills'))) scanSkills(path.join(root, 'skills'), 'skills')
  for (const p of list(manifest.skills)) { const at = local(p); if (at && isDir(at) && at !== root) scanSkills(at, 'skills') }
  for (const s of skills) {
    const from = relative(s.file)
    try {
      const text = readText(s.file)
      let next = fill(text, true)
      const { header: head, body } = splitHeader(next)
      const adapted = adaptBody(body, /\$ARGUMENTS\b/)
      if (adapted !== body) next = (head ? '---\n' + head + '\n---\n\n' : '') + adapted
      const moved = from !== s.to
      if (moved && path.basename(s.file) === 'SKILL.md') b.copies.push({ from: path.dirname(s.file), to: path.dirname(s.to) })
      if (moved || next !== text) { b.write(s.to, next, moved ? from + ' → ' + s.to : s.to); b.add('skill', s.id, 'converts', [note('adapted')]) } else b.add('skill', s.id, 'works')
    } catch { b.add('skill', s.id, 'no', [note('invalid')]) }
  }

  // slash commands become skills
  const command = (id: string, from: string, text: string, extra: Json = {}): void => {
    const plain = slugifyPluginName(id.replace(/\//g, '-'))
    // a reserved name was given the plugin's name in front by an earlier migration
    if (b.taken.has(RESERVED.has(plain) ? plugin + '-' + plain : plain)) { b.add('command', '/' + id, 'works', [note('exists')]); return }
    const { meta, body } = splitHeader(fill(text, true))
    const n = skillName(id, plugin, b.taken)
    const to = 'skills/' + n + '/SKILL.md'
    b.write(to, commandSkill(n, { ...meta, ...extra }, body, false), from + ' → ' + to)
    b.add('command', '/' + id, 'converts', [note('command', '/' + n)])
  }
  const commandFile = (abs: string, id: string, extra?: Json): void => { try { command(id, relative(abs), readText(abs), extra) } catch { b.add('command', '/' + id, 'no', [note('invalid')]) } }
  const commandPath = (abs: string): void => {
    if (isDir(abs)) for (const f of walk(abs)) { if (/\.md$/i.test(f)) commandFile(path.join(abs, f), f.replace(/\.md$/i, '')) }
    else if (/\.md$/i.test(abs)) commandFile(abs, path.parse(abs).name)
  }
  // a declared path replaces the standard folder
  if (isMap(manifest.commands)) {
    for (const [id, c] of Object.entries(manifest.commands)) {
      if (typeof c?.content === 'string') command(id, 'plugin.json', c.content, { description: c.description })
      else { const at = local(c?.source); if (at) commandFile(at, id, c.description ? { description: c.description } : {}); else b.add('command', '/' + id, 'no', [note('invalid')]) }
    }
  } else for (const p of manifest.commands === undefined ? ['commands'] : list(manifest.commands)) { const at = local(p); if (at) commandPath(at) }

  // agents
  for (const p of manifest.agents === undefined ? ['agents'] : list(manifest.agents)) {
    const at = local(p)
    if (!at) continue
    for (const abs of isDir(at) ? walk(at).filter((f) => /\.md$/i.test(f)).map((f) => path.join(at, f)) : [at]) {
      const from = relative(abs), to = 'agents/' + path.basename(abs)
      const fallback = path.parse(abs).name
      try {
        const text = readText(abs)
        const { meta, body } = splitHeader(text)
        const limits: string[] = []
        const names = (v: unknown, keepLimits: boolean): string => list(typeof v === 'string' ? v.replace(/^\[|\]$/g, '').match(/[^,(]+(?:\([^)]*\))?/g) : v).map((x) => {
          const m = /^([^(]+)(\(.*\))?$/.exec(String(x).trim())
          if (!m) return ''
          if (m[2]) { limits.push(m[0]); if (!keepLimits) return '' }
          return (CLAUDE_TOOLS[m[1]] || m[1]).replace(/^mcp__plugin_/, 'mcp__' ).replace('mcp__' + manifest.name + '_', 'mcp__')
        }).filter((x, i, all) => x && all.indexOf(x) === i).join(', ')
        // a limit such as Bash(git *) keeps the tool; a ban of only some calls cannot be kept
        const tools = names(meta.tools, true), banned = names(meta.disallowedTools, false)
        const before = (v: unknown): string => typeof v === 'string' ? v.split(',').map((x) => x.trim()).join(', ') : v === undefined || v === null ? '' : '\n'
        const nextBody = fill(body, true)
        const same = from === to && tools === before(meta.tools) && banned === before(meta.disallowedTools) && nextBody === body
        const notes: Notes = limits.length ? [note('limits', limits.join(', '))] : []
        const id = String(meta.name || fallback)
        if (!same) {
          const keep = { name: id, description: meta.description ? String(meta.description) : undefined, tools: tools || undefined, disallowedTools: banned || undefined, model: meta.model, permissionMode: meta.permissionMode, maxTurns: meta.maxTurns }
          b.write(to, header(keep) + nextBody.trim() + '\n', from === to ? to : from + ' → ' + to)
        }
        b.add('agent', id, limits.length ? 'partial' : same ? 'works' : 'converts', limits.length || same ? notes : [note('adapted')])
      } catch { b.add('agent', fallback, 'no', [note('invalid')]) }
    }
  }

  // MCP servers: .mcp.json first, then what the manifest declares
  const servers = new Map<string, { entry: any; moved: boolean }>()
  const collect = (v: any, moved: boolean): void => { if (isMap(v)) for (const [k, e] of Object.entries(isMap(v.mcpServers) ? v.mcpServers : v)) if (isMap(e)) servers.set(k, { entry: e, moved }) }
  const mcpFile = path.join(root, '.mcp.json')
  if (isFile(mcpFile)) { const v = readJson(mcpFile); if (v === undefined) b.add('mcp', '.mcp.json', 'no', [note('invalid')]); else collect(v, false) }
  for (const p of list(manifest.mcpServers)) {
    if (isMap(p)) { collect(typeof p.name === 'string' && isRegistrableMcpEntry(p) ? { [p.name]: p } : p, Array.isArray(manifest.mcpServers)); continue }
    const at = local(p)
    if (at && /\.json$/i.test(at)) { if (at !== mcpFile) collect(readJson(at), true) } else b.add('mcp', String(p), 'no', [note(at || /^https?:/.test(String(p)) ? 'none' : 'invalid')])
  }
  let mcpChanged = false
  const outServers: Json = {}
  for (const [id, { entry, moved }] of servers) {
    if (!isRegistrableMcpEntry(entry) || entry.type === 'ws' || entry.headersHelper) { b.add('mcp', id, 'no', [note('none')]); continue }
    const next = deep(entry, (s) => fill(s, false))
    const changed = moved || JSON.stringify(next) !== JSON.stringify(entry)
    mcpChanged ||= changed
    outServers[id] = next
    const env = missingEnv(next)
    b.add('mcp', id, changed ? 'converts' : 'works', [...(changed ? [note('adapted')] : []), ...(env.length ? [note('env', env.join(', '))] : [])])
  }
  if (mcpChanged) { b.write('.mcp.json', JSON.stringify({ mcpServers: outServers }, null, 2), '.mcp.json'); delete manifest.mcpServers }

  // hooks
  const groups: Json = {}
  let hooksChanged = false
  const hookFile = path.join(root, 'hooks', 'hooks.json')
  const addHooks = (v: any, moved: boolean, from: string): void => {
    const events = isMap(v?.hooks) ? v.hooks : v
    if (!isMap(events)) { b.add('hook', from, 'no', [note('invalid')]); return }
    for (const [event, entries] of Object.entries(events)) {
      if (!Array.isArray(entries)) continue
      hooksChanged ||= moved
      for (const g of entries) {
        const inner = list(g?.hooks).filter(isMap)
        const label = event + (g?.matcher && g.matcher !== '*' ? ' (' + g.matcher + ')' : '')
        const out = inner.map((h) => {
          const runs = NIMBUS_HOOK_EVENTS.has(event) && h.type === 'command' && typeof h.command === 'string' && h.command.trim()
          if (!runs) { b.add('hook', label, 'no', [note('none')]); return h }
          let next: Json = h
          if (Array.isArray(h.args)) {
            // exec form: keep every argument whole, still filling in ${…}
            const word = (s: unknown): string => '"' + String(s).replace(/["\\`]|\$(?!\{)/g, '\\$&') + '"'
            const { args, ...rest } = h
            next = { ...rest, command: [h.command, ...args].map(word).join(' ') }
          }
          next = deep(next, (s) => fill(s, false))
          const changed = moved || JSON.stringify(next) !== JSON.stringify(h)
          hooksChanged ||= changed
          const limits: Notes = [...(h.if ? [note('filter')] : []), ...(ANSWER_IGNORED.has(event) ? [note('reply')] : [])]
          b.add('hook', label, limits.length ? 'partial' : changed ? 'converts' : 'works', limits.length ? limits : changed ? [note('adapted')] : [])
          return next
        })
        ;(groups[event] ||= []).push({ ...g, hooks: out })
      }
    }
  }
  if (isFile(hookFile)) addHooks(readJson(hookFile), false, 'hooks/hooks.json')
  for (const p of list(manifest.hooks)) {
    if (isMap(p)) { addHooks(p, true, 'plugin.json'); continue }
    const at = local(p)
    if (at !== real(hookFile)) addHooks(at ? readJson(at) : null, true, String(p))
  }
  if (hooksChanged) { b.write('hooks/hooks.json', JSON.stringify({ hooks: groups }, null, 2), 'hooks/hooks.json'); delete manifest.hooks }

  // parts of a Claude plugin that have no counterpart here
  for (const [key, at] of [['lspServers', '.lsp.json'], ['outputStyles', 'output-styles'], ['monitors', 'monitors'], ['themes', 'themes'], ['workflows', 'workflows'], ['channels', '']]) {
    if (manifest[key] || manifest.experimental?.[key] || (at && fs.existsSync(path.join(root, at)))) b.add('other', key, 'no', [note('none')])
  }
  if (!isMap(own) || JSON.stringify(own) !== JSON.stringify(manifest)) b.files.set('.claude-plugin/plugin.json', JSON.stringify({ ...manifest, name }, null, 2))
  return { check: { name, madeFor: 'claude', items: b.items }, copies: b.copies, files: b.files, changes: b.changes }
}

// ---------------------------------------------------------------- OpenCode

const OPENCODE_TOOLS: Record<string, string[]> = {
  shell: ['Bash', 'Monitor'], edit: ['Write', 'Edit', 'NotebookEdit'], read: ['Read'], glob: ['Glob'], grep: ['Grep'],
  webfetch: ['WebFetch'], websearch: ['WebSearch'], subagent: ['Agent'], skill: ['Skill']
}
const OLD_ACTIONS: Record<string, string> = { bash: 'shell', write: 'edit', patch: 'edit', multiedit: 'edit', task: 'subagent' }

/** Tools an OpenCode agent may not use, and the finer rules Nimbus cannot keep. */
function openCodeLimits(meta: Json): { banned: string[]; lost: string[] } {
  const rules: Array<{ action: string; resource: string; effect: string }> = []
  const push = (action: string, resource: string, effect: string): void => { rules.push({ action: OLD_ACTIONS[action] || action, resource, effect }) }
  if (isMap(meta.tools)) for (const [k, v] of Object.entries(meta.tools)) push(k, '*', v === false ? 'deny' : 'allow')
  if (typeof meta.permission === 'string') push('*', '*', meta.permission)
  if (isMap(meta.permission)) for (const [k, v] of Object.entries(meta.permission)) {
    if (isMap(v)) for (const [r, e] of Object.entries(v)) push(k, r, String(e)); else push(k, '*', String(v))
  }
  for (const r of list(meta.permissions)) if (isMap(r)) push(String(r.action), String(r.resource ?? '*'), String(r.effect))
  const banned: string[] = [], lost = new Set<string>()
  for (const action of [...Object.keys(OPENCODE_TOOLS), 'mcp']) {
    let state = 'allow'
    for (const r of rules) {
      const pattern = new RegExp('^' + r.action.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
      if (action === 'mcp' ? r.action !== '*' : !pattern.test(action)) continue
      if (r.resource === '*') state = r.effect
      else if ((r.effect !== 'allow') !== (state === 'deny')) lost.add(action + ' ' + r.resource + ': ' + r.effect)
    }
    if (state === 'deny') banned.push(...(OPENCODE_TOOLS[action] || ['mcp']))
  }
  for (const r of rules) if (!r.action.includes('*') && !OPENCODE_TOOLS[r.action] && r.effect !== 'allow') lost.add(r.action + ' ' + r.resource + ': ' + r.effect)
  return { banned, lost: [...lost] }
}

/** {env:NAME} → ${NAME}. */
const openCodeVars = (v: string): string => v.replace(/\{env:([A-Za-z_]\w*)\}/g, '${$1}')

function openCodePlan(dir: string, o: PlanOptions): MigrationPlan {
  const b = new Builder()
  const base = real(dir)
  const nested = path.join(base, '.opencode')
  const content = isDir(nested) ? nested : base
  const pkg = readJson(path.join(base, 'package.json'))
  const global = base === real(path.join(o.home, '.config', 'opencode'))
  const project = path.basename(base) === '.opencode' ? path.dirname(base) : base
  const name = global ? 'opencode-setup' : isOpenCodePackage(base) && typeof pkg?.name === 'string' ? pkg.name.replace(/^@/, '').replace('/', '-') : path.basename(project) + '-opencode'
  const plugin = slugifyPluginName(name)

  const config: Json = {}
  for (const f of [...new Set([base, content])].flatMap((d) => ['opencode.json', 'opencode.jsonc'].map((n) => path.join(d, n)))) {
    if (!isFile(f)) continue
    const v = readJson(f)
    if (!isMap(v)) { b.add('other', path.basename(f), 'no', [note('invalid')]); continue }
    for (const [k, x] of Object.entries(v)) config[k] = isMap(x) && isMap(config[k]) ? { ...config[k], ...x, ...(isMap(x.servers) ? { servers: { ...config[k].servers, ...x.servers } } : {}) } : Array.isArray(x) && Array.isArray(config[k]) ? [...config[k], ...x] : x
  }

  // skills
  const readable = (o.skillDirs || []).map(real)
  const skill = (from: string, id: string): void => {
    const file = isDir(from) ? path.join(from, 'SKILL.md') : from
    if (readable.some((d) => inside(d, real(file))) && isDir(from)) { b.taken.add(id.toLowerCase()); b.add('skill', id, 'works', [note('exists')]); return }
    try {
      const { meta, header: head, body } = splitHeader(readText(file))
      const n = skillName(id, plugin, b.taken)
      const to = 'skills/' + n + '/SKILL.md'
      if (isDir(from)) b.copies.push({ from: real(from), to: 'skills/' + n })
      const hidden = String(isMap(meta.metadata) ? meta.metadata['opencode/autoinvoke'] ?? '' : '') === 'false' && meta['disable-model-invocation'] === undefined
      b.write(to, '---\n' + (head || 'name: ' + quote(n) + '\ndescription: ' + quote(firstLine(body) || n)) + (hidden ? '\ndisable-model-invocation: true' : '') + '\n---\n\n' + adaptBody(body, /\$ARGUMENTS\b/).trim() + '\n', path.relative(base, file) + ' → ' + to)
      b.add('skill', id, 'converts', n === id ? [note('adapted')] : [note('command', '/' + n)])
    } catch { b.add('skill', id, 'no', [note('invalid')]) }
  }
  const scan = (root: string, depth = 6): void => {
    let names: string[] = []
    try { names = fs.readdirSync(root).sort() } catch { return }
    for (const e of names) {
      const p = path.join(root, e)
      if (e.startsWith('.') || e === 'node_modules') continue
      if (isFile(path.join(p, 'SKILL.md'))) skill(p, e)
      else if (isDir(p)) { if (depth) scan(p, depth - 1) } else if (depth === 6 && /\.md$/i.test(e)) skill(p, path.parse(e).name)
    }
  }
  for (const d of ['skills', 'skill']) scan(path.join(content, d))
  for (const s of isMap(config.skills) ? [...list(config.skills.paths), ...list(config.skills.urls)] : list(config.skills)) {
    const p = String(s)
    if (/^https?:/i.test(p)) { b.add('skill', p, 'no', [note('none')]); continue }
    const at = p.startsWith('~/') ? path.join(o.home, p.slice(2)) : path.resolve(project, p)
    if (isDir(at)) scan(at); else b.add('skill', p, 'no', [note('invalid')])
  }

  /** Markdown files of a kind, by their OpenCode id. */
  const markdown = (dirs: string[]): Array<{ id: string; file: string; dir: string }> => dirs.flatMap((d) => walk(path.join(content, d)).filter((f) => /\.md$/i.test(f)).map((f) => ({ id: f.replace(/\.md$/i, ''), file: path.join(content, d, f), dir: d })))

  // commands
  const commands = new Map<string, { meta: Json; body: string; from: string }>()
  for (const [id, c] of Object.entries({ ...(isMap(config.command) ? config.command : {}), ...(isMap(config.commands) ? config.commands : {}) })) {
    if (typeof c?.template === 'string') commands.set(id, { meta: c, body: c.template, from: 'opencode.json (' + id + ')' })
  }
  for (const f of markdown(['command', 'commands'])) {
    try { commands.set(f.id, { ...splitHeader(readText(f.file)), from: path.relative(base, f.file) }) } catch { b.add('command', '/' + f.id, 'no', [note('invalid')]) }
  }
  for (const [id, c] of commands) {
    const n = skillName(id, plugin, b.taken)
    const to = 'skills/' + n + '/SKILL.md'
    // OpenCode commands only ever run when the user types them
    b.write(to, commandSkill(n, c.meta, c.body, true), c.from + ' → ' + to)
    b.add('command', '/' + id, 'converts', [note('command', '/' + n)])
  }

  // agents
  const agents = new Map<string, { meta: Json; body: string; from: string }>()
  for (const key of ['mode', 'agent', 'agents']) if (isMap(config[key])) for (const [id, a] of Object.entries(config[key])) {
    if (isMap(a)) agents.set(id, { meta: a, body: String(a.system || a.prompt || ''), from: 'opencode.json (' + id + ')' })
  }
  for (const f of markdown(['mode', 'modes', 'agent', 'agents'])) {
    try {
      const { meta, body } = splitHeader(readText(f.file))
      const id = typeof meta.name === 'string' ? meta.name : f.id
      agents.set(id, { meta: { ...agents.get(id)?.meta, ...meta }, body, from: path.relative(base, f.file) })
    } catch { b.add('agent', f.id, 'no', [note('invalid')]) }
  }
  const builtin = new Set(BUILTIN_AGENTS.map((a) => a.name.toLowerCase()))
  const usedAgents = new Set<string>()
  for (const [id, a] of agents) {
    if (a.meta.disabled === true || a.meta.disable === true) { b.add('agent', id, 'no', [note('off')]); continue }
    // settings for an OpenCode built-in, not an agent of its own
    if (!a.body.trim()) { b.add('agent', id, 'no', [note('none')]); continue }
    const prompt = /^\{file:(.+)\}$/.exec(a.body.trim())
    let body = a.body
    if (prompt) {
      const at = real(path.resolve(content, prompt[1]))
      try { if (!inside(real(project), at)) throw new Error('outside'); body = readText(at) } catch { b.add('agent', id, 'no', [note('invalid')]); continue }
    }
    let n = slugifyPluginName(id.replace(/\//g, '-'))
    if (builtin.has(n) || usedAgents.has(n)) n = plugin + '-' + n
    usedAgents.add(n)
    const { banned, lost } = openCodeLimits(a.meta)
    const to = 'agents/' + n + '.md'
    const steps = Number(a.meta.steps ?? a.meta.maxSteps)
    b.write(to, header({ name: n, description: String(a.meta.description || firstLine(body)), disallowedTools: banned.join(', '), maxTurns: Number.isInteger(steps) && steps > 0 ? steps : undefined }) + body.trim() + '\n', a.from + ' → ' + to)
    b.add('agent', id, lost.length ? 'partial' : 'converts', lost.length ? [note('limits', lost.join(', '))] : [note('adapted')])
  }

  // MCP servers
  const mcp: Json = isMap(config.mcp) ? config.mcp : {}
  const servers: Json = {}
  for (const [id, s] of Object.entries<any>({ ...Object.fromEntries(Object.entries(mcp).filter(([k, v]) => k !== 'servers' && k !== 'timeout' && isMap(v))), ...(isMap(mcp.servers) ? mcp.servers : {}) })) {
    if (s?.disabled === true || s?.enabled === false) { b.add('mcp', id, 'no', [note('off')]); continue }
    const notes: Notes = [note('adapted')]
    const vars = (m: unknown): Record<string, string> => Object.fromEntries(Object.entries(isMap(m) ? m : {}).map(([k, v]) => [k, openCodeVars(String(v))]))
    const cmd = list(s?.command).map((x) => openCodeVars(String(x)))
    let entry: Json
    if (typeof s?.url === 'string') entry = { type: 'http', url: openCodeVars(s.url), headers: vars(s.headers) }
    else if (cmd.length && cmd[0]) {
      const cwd = path.resolve(project, typeof s.cwd === 'string' ? s.cwd.replace(/^~(?=\/|$)/, o.home) : '.')
      // plugin servers start in the plugin's folder, so point at the original files
      const full = cmd.map((a) => { const at = path.resolve(cwd, a); return /^\.{1,2}\//.test(a) && fs.existsSync(at) ? at : a })
      if (full.some((a, i) => a !== cmd[i])) notes.push(note('original'))
      entry = { command: full[0], args: full.slice(1), env: vars(s.environment ?? s.env) }
    } else { b.add('mcp', id, 'no', [note('invalid')]); continue }
    if (/\{file:/.test(JSON.stringify(entry))) { b.add('mcp', id, 'no', [note('none')]); continue }
    if (isMap(s.oauth)) notes.push(note('signin'))
    if (holdsSecret(entry.headers) || holdsSecret(entry.env)) notes.push(note('secret'))
    const env = missingEnv(entry)
    if (env.length) notes.push(note('env', env.join(', ')))
    servers[id] = entry
    b.add('mcp', id, 'converts', notes)
  }
  if (Object.keys(servers).length) b.write('.mcp.json', JSON.stringify({ mcpServers: servers }, null, 2), 'opencode.json → .mcp.json')

  // programs written against OpenCode's own API
  const code = new Set<string>()
  if (isOpenCodePackage(base)) code.add(String(pkg?.name || path.basename(base)))
  for (const d of ['plugins', 'plugin', 'tools', 'tool']) {
    let names: string[] = []
    try { names = fs.readdirSync(path.join(content, d)).sort() } catch { continue }
    for (const e of names) if (!e.startsWith('.') && e !== 'node_modules' && (/\.[cm]?[jt]sx?$/.test(e) || isDir(path.join(content, d, e)))) code.add(d + '/' + e)
  }
  for (const p of [...list(config.plugin), ...list(config.plugins)]) {
    const id = String(Array.isArray(p) ? p[0] : isMap(p) ? p.package : p)
    if (id && !id.startsWith('-') && id !== '*' && !id.startsWith('opencode.')) code.add(id)
  }
  for (const c of code) b.add('code', c, 'no', [note('code', 'OpenCode')])
  if (config.permission || config.permissions) b.add('other', 'permissions', 'no', [note('none')])
  if (list(config.instructions).length) b.add('other', 'instructions', 'no', [note('none')])

  b.files.set('.claude-plugin/plugin.json', JSON.stringify({ name, version: typeof pkg?.version === 'string' ? pkg.version : '1.0.0', description: typeof pkg?.description === 'string' && isOpenCodePackage(base) ? pkg.description : 'Migrated from OpenCode' }, null, 2))
  return { check: { name, madeFor: 'opencode', items: b.items }, copies: b.copies, files: b.files, changes: b.changes }
}

function isOpenCodePackage(dir: string): boolean {
  const pkg = readJson(path.join(dir, 'package.json'))
  return isMap(pkg) && [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies].some((d) => isMap(d) && (d['@opencode/plugin'] || d['@opencode-ai/plugin'])) && !!(pkg.exports || pkg.main)
}

// ---------------------------------------------------------------- both

export function planMigration(dir: string, o: PlanOptions): MigrationPlan {
  if (!isDir(dir)) throw new Error('No folder at ' + dir)
  const has = (...names: string[]): boolean => names.some((n) => fs.existsSync(path.join(dir, n)))
  if (o.manifest || has('.claude-plugin/plugin.json')) return claudePlan(dir, o)
  if (has('.claude-plugin/marketplace.json')) throw new Error('This folder is a marketplace with several plugins. Choose the folder of one plugin.')
  if (has('.opencode', 'opencode.json', 'opencode.jsonc') || path.basename(dir) === '.opencode' || isOpenCodePackage(dir)) return openCodePlan(dir, o)
  if (has('SKILL.md', 'skills', 'commands', 'agents', 'hooks/hooks.json', '.mcp.json')) return claudePlan(dir, o)
  throw new Error('Nothing here looks like a Claude or OpenCode plugin: ' + dir)
}

/** Build the converted copy in out (an empty folder). The original is only read. */
export function writePlan(plan: MigrationPlan, out: string): void {
  for (const c of plan.copies) {
    const to = path.join(out, c.to)
    fs.cpSync(c.from, to, { recursive: true, verbatimSymlinks: true, filter: (src) => !['.git', '.DS_Store', '.nimbus-install.json'].includes(path.basename(src)) })
  }
  for (const [file, text] of plan.files) {
    const to = path.join(out, file)
    // never write through a link that came with the plugin
    if (!inside(real(out), real(path.dirname(nearest(to))))) throw new Error('The plugin has a link that leaves its folder: ' + file)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.rmSync(to, { force: true })
    fs.writeFileSync(to, text, { mode: file === '.mcp.json' ? 0o600 : 0o644 })
  }
}

function nearest(p: string): string {
  let at = p
  while (!fs.existsSync(path.dirname(at))) at = path.dirname(at)
  return at
}

const STATUS: Array<[PluginCheckItem['status'], string]> = [['works', 'Works as it is'], ['converts', 'Works after migration'], ['partial', 'Works only partly'], ['no', "Won't work"]]
const KIND: Record<PluginCheckItem['kind'], string> = { skill: 'skill', command: 'command', agent: 'agent', mcp: 'MCP server', hook: 'hook', code: 'code', other: 'other' }
const NOTE: Record<PluginNoteCode, string> = {
  command: 'you run it as {x}', exists: 'already available in Nimbus', adapted: 'adjusted for Nimbus', env: 'needs {x} set in the environment',
  limits: 'these limits are not enforced: {x}', filter: 'its "if" filter is ignored, so it runs more often', reply: 'it runs, but Nimbus ignores its answer',
  code: 'a program written for {x}; it has to be rewritten', none: 'Nimbus has no equivalent', off: 'turned off in the original, so left out',
  original: 'still uses files in the original folder', invalid: 'could not be read', signin: 'its sign-in is not carried over', secret: 'the key saved in the original is copied along'
}

/** Plain-text report for chat. */
export function describeCheck(c: PluginCheck): string {
  if (!c.items.length) return c.name + ': nothing here that Nimbus can use.'
  const lines = [c.name + ' was made for ' + (c.madeFor === 'claude' ? 'Claude' : 'OpenCode') + '.']
  for (const [status, title] of STATUS) {
    const items = c.items.filter((i) => i.status === status)
    if (!items.length) continue
    lines.push('', title + ':', ...items.map((i) => '- ' + KIND[i.kind] + ' ' + i.name + (i.notes.length ? ' (' + i.notes.map((n) => NOTE[n.code].replace('{x}', n.arg || '')).join('; ') + ')' : '')))
  }
  return lines.join('\n')
}
