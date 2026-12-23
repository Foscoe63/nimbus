// Plugin discovery (electron-free). Supports the real Claude plugin layout:
//   <root>/.../<plugin>/.claude-plugin/plugin.json  (synced/<uuid>/<plugin>/, marketplaces/<name>/plugins/<plugin>/)
//   <root>/<plugin>/manifest.json                   (Nimbus-native layout)
// Plugin contents: skills/<skill>/SKILL.md, agents/*.md, .mcp.json, hooks/hooks.json.
import fs from 'fs'
import { byRevision, directoryEntries } from './skillRevision'
import path from 'path'
import { createHash } from 'crypto'
import type { HookConfig, McpServerConfig, PluginInfo } from '../../shared/types'

export interface PluginDir {
  id: string
  name: string
  description?: string
  path: string
  manifest: Record<string, unknown>
  /** search root this plugin was found under (for trust/deletability decisions) */
  root: string
  /** 'claude' for ~/.claude/plugins (default disabled, opt-in), 'nimbus' otherwise (enabled by default) */
  rootKind: 'claude' | 'nimbus'
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.DS_Store'])
const MAX_DEPTH = 4

function readJson(file: string): Record<string, any> | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))
    return v && typeof v === 'object' ? v : null
  } catch { return null }
}

export function slugifyPluginName(name: string): string {
  const s = (name || '').toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return s || 'plugin'
}

const manifestByRevision = byRevision(readJson)
function manifestAt(file: string): Record<string, any> | null {
  try { return manifestByRevision(file) } catch { return null }
}

function isPluginRootDir(dir: string): { manifest: Record<string, any>; manifestFile: string } | null {
  const pm = manifestAt(path.join(dir, '.claude-plugin', 'plugin.json'))
  if (pm) return { manifest: pm, manifestFile: path.join(dir, '.claude-plugin', 'plugin.json') }
  const mm = manifestAt(path.join(dir, 'manifest.json'))
  if (mm) return { manifest: mm, manifestFile: path.join(dir, 'manifest.json') }
  return null
}

function walkForPlugins(root: string, rootKind: 'claude' | 'nimbus', dir: string, depth: number, out: PluginDir[], seenPaths: Set<string>, usedIds: Map<string, string>): void {
  const found = isPluginRootDir(dir)
  if (found) {
    let real = dir
    try { real = fs.realpathSync(dir) } catch { /* keep */ }
    if (!seenPaths.has(real)) {
      seenPaths.add(real)
      const rawName = typeof found.manifest.name === 'string' && found.manifest.name.trim() ? String(found.manifest.name) : path.basename(dir)
      let id = slugifyPluginName(rawName)
      const hash = createHash('sha1').update(real).digest('hex').slice(0, 8)
      if (usedIds.has(id) && usedIds.get(id) !== real) id = id + '-' + hash
      usedIds.set(id, real)
      out.push({
        id,
        name: rawName,
        description: typeof found.manifest.description === 'string' ? String(found.manifest.description) : undefined,
        path: dir,
        manifest: found.manifest,
        root,
        rootKind
      })
    }
    // installed plugins are whole repositories: folders inside them are not further plugins
    if (path.basename(path.dirname(dir)) === 'installed') return
    // keep walking: synced bundle roots can themselves look like plugins while containing real ones
  }
  if (depth >= MAX_DEPTH) return
  let entries: fs.Dirent[] = []
  try { entries = directoryEntries(dir) } catch { return }
  for (const e of entries) {
    if (!e.isDirectory() || SKIP_DIRS.has(e.name) || ['skills', 'agents', 'hooks', '.claude-plugin', 'commands'].includes(e.name)) continue
    walkForPlugins(root, rootKind, path.join(dir, e.name), depth + 1, out, seenPaths, usedIds)
  }
}

/** Tag a search root as Claude-root when it is a .claude/plugins directory. */
export function rootKindFor(searchDir: string): 'claude' | 'nimbus' {
  const norm = searchDir.replace(/\\/g, '/')
  return /(^|\/)\.claude\/plugins\/?$/.test(norm) || norm.includes('/.claude/plugins/') ? 'claude' : 'nimbus'
}

export function discoverPluginDirs(searchDirs: string[]): PluginDir[] {
  const out: PluginDir[] = []
  const seenPaths = new Set<string>()
  const usedIds = new Map<string, string>()
  for (const root of searchDirs) {
    let isDir = false
    try { isDir = fs.statSync(root).isDirectory() } catch { continue }
    if (!isDir) continue
    walkForPlugins(root, rootKindFor(root), root, 0, out, seenPaths, usedIds)
  }
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out
}

/** Include single-skill plugins, flat Markdown skills and conventional skill folders. */
export function pluginSkillFiles(pluginDir: string): string[] {
  const files: string[] = []
  const add = (file: string): void => {
    try { if (fs.statSync(file).isFile()) files.push(file) } catch { /* missing */ }
  }
  add(path.join(pluginDir, 'SKILL.md'))
  const dir = path.join(pluginDir, 'skills')
  let entries: fs.Dirent[]
  try { entries = directoryEntries(dir) } catch { return files }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    if (e.isDirectory() || e.isSymbolicLink()) add(path.join(dir, e.name, 'SKILL.md'))
    else if (e.isFile() && /\.md$/i.test(e.name)) files.push(path.join(dir, e.name))
  }
  return files
}

export function countPluginSkills(pluginDir: string): number {
  return pluginSkillFiles(pluginDir).length
}

export function countPluginAgents(pluginDir: string): number {
  try { return fs.readdirSync(path.join(pluginDir, 'agents')).filter((f) => f.toLowerCase().endsWith('.md')).length } catch { return 0 }
}

function expandVars(s: string, pluginDir: string): string {
  return s
    .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginDir)
    .replace(/\$\{PLUGIN_ROOT\}/g, pluginDir)
    .replace(/\$\{PLUGIN_DIR\}/g, pluginDir)
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, dflt: string | undefined) => (process.env[name] !== undefined ? String(process.env[name]) : dflt || ''))
}

interface RawMcpEntry { name: string; entry: any }

export function collectPluginMcpEntries(plugin: PluginDir): RawMcpEntry[] {
  const byName = new Map<string, any>()
  const addMap = (map: any): void => {
    if (!map || typeof map !== 'object') return
    for (const [name, entry] of Object.entries(map)) byName.set(name, entry)
  }
  const fromFile = readJson(path.join(plugin.path, '.mcp.json'))
  // Claude accepts the servers with or without the mcpServers wrapper
  if (fromFile) addMap(fromFile.mcpServers ?? Object.fromEntries(Object.entries(fromFile).filter(([, e]) => isRegistrableMcpEntry(e))))
  const manifestMcp = (plugin.manifest as any).mcpServers
  if (manifestMcp && typeof manifestMcp === 'object' && !Array.isArray(manifestMcp)) addMap(manifestMcp)
  else if (Array.isArray(manifestMcp)) for (const e of manifestMcp) if (e && typeof e.name === 'string') byName.set(e.name, e)
  const mcpJson = readJson(path.join(plugin.path, 'mcp.json'))
  if (mcpJson) {
    if (Array.isArray(mcpJson)) for (const e of mcpJson) if (e && typeof e.name === 'string') byName.set(e.name, e)
    else if ((mcpJson as any).mcpServers) addMap((mcpJson as any).mcpServers)
    else if ((mcpJson as any).servers) addMap((mcpJson as any).servers)
  }
  return Array.from(byName.entries()).map(([name, entry]) => ({ name, entry }))
}

export function isRegistrableMcpEntry(entry: any): boolean {
  if (!entry || typeof entry !== 'object') return false
  if (typeof entry.command === 'string' && entry.command.trim()) return true
  if (typeof entry.url === 'string' && entry.url.trim()) return true
  return false
}

export function pluginMcpConfigsFor(plugin: PluginDir): McpServerConfig[] {
  const out: McpServerConfig[] = []
  for (const { name, entry } of collectPluginMcpEntries(plugin)) {
    if (!isRegistrableMcpEntry(entry)) continue
    const isHttp = entry.type === 'http' || entry.type === 'sse' || (typeof entry.url === 'string' && entry.url.trim())
    if (isHttp && !(typeof entry.command === 'string' && entry.command.trim())) {
      out.push({
        id: plugin.id + ':' + name,
        name,
        command: '',
        args: [],
        env: {},
        cwd: plugin.path,
        enabled: true,
        url: expandVars(String(entry.url), plugin.path),
        headers: entry.headers && typeof entry.headers === 'object' ? Object.fromEntries(Object.entries(entry.headers).map(([k, v]) => [k, expandVars(String(v), plugin.path)])) : {},
        transport: entry.type === 'sse' ? 'sse' : 'http'
      })
      continue
    }
    out.push({
      id: plugin.id + ':' + name,
      name,
      command: expandVars(String(entry.command), plugin.path),
      args: Array.isArray(entry.args) ? entry.args.map((a: any) => expandVars(String(a), plugin.path)) : [],
      env: entry.env && typeof entry.env === 'object' ? Object.fromEntries(Object.entries(entry.env).map(([k, v]) => [k, expandVars(String(v), plugin.path)])) : {},
      cwd: plugin.path,
      enabled: true
    })
  }
  return out
}

export const NIMBUS_HOOK_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'StopFailure', 'Setup', 'UserPromptSubmit', 'Stop', 'SubagentStart', 'SubagentStop', 'PermissionRequest', 'Notification', 'PreCompact', 'PostCompact', 'TaskCreated', 'TaskCompleted', 'FileChanged', 'InstructionsLoaded', 'CwdChanged', 'Elicitation'])

export function parsePluginHooks(plugin: PluginDir): HookConfig[] {
  return readPluginHooks(plugin).hooks
}

/** The hooks Nimbus runs, and short labels for those it skips or only partly supports. */
export function readPluginHooks(plugin: PluginDir): { hooks: HookConfig[]; unsupported: string[] } {
  const skipped = new Set<string>()
  const out: HookConfig[] = []
  const done = (): { hooks: HookConfig[]; unsupported: string[] } => ({ hooks: out, unsupported: [...skipped] })
  const file = path.join(plugin.path, 'hooks', 'hooks.json')
  const declared = plugin.manifest.hooks
  if (declared && !(typeof declared === 'string' && path.resolve(plugin.path, declared) === file)) skipped.add('plugin.json (hooks)')
  const raw = readJson(file)
  if (!raw) {
    if (fs.existsSync(file)) skipped.add('hooks.json (invalid)')
    return done()
  }
  const wrapped = !!raw.hooks && typeof raw.hooks === 'object'
  const groups = (wrapped ? raw.hooks : raw) as Record<string, any>
  for (const [event, list] of Object.entries(groups)) {
    if (!Array.isArray(list)) continue
    if (!NIMBUS_HOOK_EVENTS.has(event)) { skipped.add(event); continue }
    for (const g of list) {
      const inner = g && Array.isArray(g.hooks) ? g.hooks : []
      for (const h of inner) {
        if (!h || typeof h !== 'object') continue
        if (h.type !== 'command') { skipped.add(event + ' (' + String(h.type || '?').slice(0, 40) + ')'); continue }
        // without its arguments the command would do something else
        if (Array.isArray(h.args)) { skipped.add(event + ' (args)'); continue }
        if (typeof h.command !== 'string' || !h.command.trim()) { skipped.add(event + ' (command)'); continue }
        // still runs, but for every call that fits the matcher
        if (h.if) skipped.add(event + ' (if)')
        out.push({
          event: event as HookConfig['event'],
          matcher: typeof g.matcher === 'string' && g.matcher ? g.matcher : undefined,
          command: h.command,
          timeoutMs: typeof h.timeout === 'number' ? h.timeout * 1000 : undefined,
          source: plugin.id,
          pluginRoot: plugin.path
        })
      }
    }
  }
  return done()
}

export function pluginSearchDirs(userDataDir: string, homeNimbusPluginsDir: string, claudePluginsDir?: string, cwd?: string): string[] {
  const dirs = [path.join(userDataDir, 'plugins'), homeNimbusPluginsDir]
  if (claudePluginsDir) dirs.push(claudePluginsDir)
  if (cwd) dirs.push(path.join(cwd, '.nimbus', 'plugins'))
  return dirs
}

export function isPluginEnabled(p: PluginDir, disabled: string[], enabledClaude: string[] = []): boolean {
  return p.rootKind === 'claude' ? enabledClaude.includes(p.id) : !disabled.includes(p.id)
}

export function discoverPlugins(searchDirs: string[], disabled: string[], enabledClaude: string[] = []): PluginInfo[] {
  return discoverPluginDirs(searchDirs).map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    path: p.path,
    skills: countPluginSkills(p.path),
    agents: countPluginAgents(p.path),
    mcpServers: collectPluginMcpEntries(p).filter((e) => isRegistrableMcpEntry(e.entry)).length,
    unsupportedHooks: readPluginHooks(p).unsupported,
    enabled: isPluginEnabled(p, disabled, enabledClaude)
  }))
}

export function enabledPluginDirs(searchDirs: string[], disabled: string[], enabledClaude: string[] = []): PluginDir[] {
  return discoverPluginDirs(searchDirs).filter((p) => isPluginEnabled(p, disabled, enabledClaude))
}

export function pluginSkillDirs(plugins: PluginDir[]): string[] {
  return plugins.map((p) => path.join(p.path, 'skills')).filter((d) => fs.existsSync(d))
}

export function pluginAgentDirs(plugins: PluginDir[]): string[] {
  return plugins.map((p) => path.join(p.path, 'agents')).filter((d) => fs.existsSync(d))
}

export function pluginMcpServers(plugins: PluginDir[]): McpServerConfig[] {
  const out: McpServerConfig[] = []
  for (const p of plugins) out.push(...pluginMcpConfigsFor(p))
  return out
}

export function pluginHooks(plugins: PluginDir[]): HookConfig[] {
  const out: HookConfig[] = []
  for (const p of plugins) out.push(...parsePluginHooks(p))
  return out
}
