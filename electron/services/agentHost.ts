// Wires the electron-free agent core (electron/agent/**) to app state: config, memory, MCP, skills, scheduler.
import { app, shell } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { MemoryItem, SkillInfo } from '../../shared/types'
import { getConfigSync, getConversationsSync, saveConfig } from '../store'
import type { Memo } from '../agent/permissions'
import { smallRoute, type SmallUse } from '../agent/modRoute'
import type { SmallModel } from '../agent/sideModel'
import { AgentHost } from '../agent/host'
import { modHost } from '../mods/host'
import { McpManager } from '../agent/mcp'
import { Scheduler } from '../agent/scheduler'
import { copySkillFolder, createSkillFile, ensureBuiltinSkills, isInsideSkillsRoot } from '../agent/skills'
import type { McpHost } from '../agent/types'
import { skillRegistry } from '../agent/skillRegistry'
export { parsePromptArgs } from '../agent/skillRegistry'
import { listModels } from '../providers/registry'
import { updateConfig } from './appConfig'
import { broadcast, sendToMain } from './windows'
import { notify } from './notify'
import { bindSideSessionHost, initSideSessions, sideSessions } from './sideSessions'
import { setActiveRuns } from './power'
import { ElectronBrowserDriver, capturePrimaryScreen } from './browserDriver'
import { electronComputerDriver } from './computer'
import { simulatorDriver } from './simulator'
import { artifactsDir } from './artifacts'
import { windowLayoutDriver } from './windowLayout'
import { resolveConnectorConfig } from './connectors'
import { routinesHost } from './routines'
import { googleCreds, loadGoogleTokens, saveGoogleTokens } from './google'
import { postBuddy } from './buddy'
import { discoverPluginDirs, discoverPlugins, enabledPluginDirs, pluginAgentDirs, pluginHooks, pluginMcpServers, pluginSearchDirs } from '../agent/plugins'
import { createPluginManager, parsePluginCommand } from '../agent/pluginInstall'
import { loadAgents } from '../agent/agents'
import type { AgentDef, McpServerConfig, PluginCheck, PluginInfo, PluginMigration } from '../../shared/types'
import { disposeLsp } from '../agent/tools/lsp'
import { memoryIndexAsInstruction, readMemoryFiles, writeMemoryFile } from '../agent/memoryFiles'
import { log } from './log'

export const mcpManager = new McpManager()
mcpManager.connectorResolver = resolveConnectorConfig

export function skillDirs(): string[] {
  return [
    path.join(app.getPath('userData'), 'skills'),
    path.join(os.homedir(), '.nimbus', 'skills'),
    path.join(os.homedir(), '.claude', 'skills'),
    path.join(os.homedir(), '.agents', 'skills'),
    path.join(os.homedir(), '.config', 'opencode', 'skills')
  ]
}

/** Roots whose skills may be deleted (imported ~/.claude skills are read-only discoveries). */
export function deletableSkillRoots(): string[] {
  return [path.join(app.getPath('userData'), 'skills'), path.join(os.homedir(), '.nimbus', 'skills')]
}
export function userAgentsDir(): string {
  return path.join(os.homedir(), '.nimbus', 'agents')
}

export function pluginDirs(): string[] {
  return pluginSearchDirs(app.getPath('userData'), path.join(os.homedir(), '.nimbus', 'plugins'), path.join(os.homedir(), '.claude', 'plugins'))
}

export function pluginsList(): PluginInfo[] {
  return discoverPlugins(pluginDirs(), getConfigSync().capabilities.disabledPlugins, getConfigSync().capabilities.enabledPlugins || [])
}

export async function pluginsSetEnabled(ids: string[]): Promise<PluginInfo[]> {
  const all = discoverPluginDirs(pluginDirs())
  const disabled = all.filter((p) => !ids.includes(p.id)).map((p) => p.id)
  const enabledClaude = all.filter((p) => p.rootKind === 'claude' && ids.includes(p.id)).map((p) => p.id)
  await updateConfig((c) => {
    c.capabilities.disabledPlugins = disabled
    c.capabilities.enabledPlugins = enabledClaude
  })
  startMcpFromConfig()
  return pluginsList()
}

const plugins = createPluginManager({
  pluginsDir: path.join(app.getPath('userData'), 'plugins'),
  stagingDir: path.join(app.getPath('userData'), 'plugin-staging'),
  marketplacesFile: path.join(app.getPath('userData'), 'plugin-marketplaces.json'),
  list: () => pluginsList(),
  setEnabled: async (id, on) => {
    const ids = pluginsList().filter((p) => p.enabled && p.id !== id).map((p) => p.id)
    await pluginsSetEnabled(on ? [...ids, id] : ids)
  },
  trash: (dir) => shell.trashItem(dir),
  skillDirs
})
export const pluginCheck = (target: string): Promise<PluginCheck> => plugins.check(String(target || ''))
export const pluginMigrate = (target: string): Promise<PluginMigration> => plugins.migrate(String(target || ''))

/** "/plugin …" typed by the user. */
export async function pluginCommand(text: string): Promise<{ ok: boolean; text: string }> {
  const cmd = parsePluginCommand(String(text || ''))
  if ('error' in cmd) return { ok: false, text: cmd.error }
  try { return { ok: true, text: await plugins.run(cmd) } } catch (e) { return { ok: false, text: e instanceof Error ? e.message : String(e) } }
}

/** The installed .app this process runs from. */
function appBundle(): string | undefined {
  const i = process.execPath.indexOf('.app/Contents/')
  return app.isPackaged && i > 0 ? process.execPath.slice(0, i + 4) : undefined
}

function enabledPlugins(): ReturnType<typeof enabledPluginDirs> {
  const cfg = getConfigSync()
  return enabledPluginDirs(pluginDirs(), cfg.capabilities.disabledPlugins, cfg.capabilities.enabledPlugins || [])
}

export function openPluginsFolder(): void {
  const dir = path.join(app.getPath('userData'), 'plugins')
  fs.mkdirSync(dir, { recursive: true })
  void shell.openPath(dir)
}

export function pluginMcpConfigs(): McpServerConfig[] {
  try { return pluginMcpServers(enabledPlugins()) } catch { return [] }
}

export function enabledPluginHooksList() {
  try { return pluginHooks(enabledPlugins()) } catch { return [] }
}

export function allAgentsList(cwd?: string): AgentDef[] {
  const base = loadAgents(cwd, userAgentsDir())
  try {
    for (const def of loadAgents(undefined, path.join(os.homedir(), '.claude', 'agents'))) {
      if (def.source === 'builtin') continue
      const i = base.findIndex((x) => x.name.toLowerCase() === def.name.toLowerCase())
      if (i < 0) base.push(def)
    }
  } catch { /* claude agents optional */ }
  try {
    const dirs = pluginAgentDirs(enabledPlugins())
    for (const dir of dirs) {
      for (const def of loadAgents(undefined, dir)) {
        if (def.source === 'builtin') continue
        const pluginDef: AgentDef = { ...def, source: 'plugin' }
        const i = base.findIndex((x) => x.name.toLowerCase() === pluginDef.name.toLowerCase())
        if (i >= 0) base[i] = pluginDef
        else base.push(pluginDef)
      }
    }
  } catch { /* plugin agents are best-effort */ }
  const disabledAgents = getConfigSync().capabilities.disabledAgents || []
  return base.filter((d) => !disabledAgents.some((x) => x.toLowerCase() === d.name.toLowerCase()))
}

function catalog(mcp?: Pick<McpHost, 'listPrompts' | 'getPrompt'>) {
  return skillRegistry(skillDirs(), enabledPlugins(), getConfigSync().capabilities.disabledSkills, mcp)
}

export function skillsList(): SkillInfo[] {
  return catalog(mcpManager).list()
}

export async function expandMcpPromptSkill(name: string, argsText = '', mcpEnabled = true): Promise<string | null> {
  if (!mcpEnabled || !/^mcp__/i.test(name)) return null
  return (await catalog(mcpManager).load(name, argsText, 'manual'))?.body ?? null
}

export function deleteSkill(skillPath: string): SkillInfo[] {
  const trimmed = String(skillPath || '').trim()
  if (!trimmed) throw new Error('No skill path given')
  const roots = deletableSkillRoots()
  const pluginRoots: string[] = []
  try { for (const p of enabledPlugins()) { const sk = path.join(p.path, 'skills'); if (!sk.startsWith(path.join(os.homedir(), '.claude'))) pluginRoots.push(sk) } } catch { /* ignore */ }
  const allRoots = [...roots, ...pluginRoots]
  const folder = path.dirname(path.resolve(trimmed))
  const found = skillsList().find((s) => path.resolve(s.path) === path.resolve(trimmed))
  if (found) {
    if (found.source === 'mcp') throw new Error('MCP prompt skills cannot be deleted from disk; disable the MCP server instead.')
    if (found.source === 'builtin') throw new Error('Built-in skills cannot be deleted.')
  }
  if (!isInsideSkillsRoot(folder, allRoots)) throw new Error('Refusing to delete a folder outside the skills directories: ' + folder)
  if (!found || path.basename(trimmed) !== 'SKILL.md' || allRoots.some((r) => folder === path.resolve(r))) {
    throw new Error('Only individual skill folders can be deleted.')
  }
  try { fs.statSync(path.join(folder, 'SKILL.md')) } catch { throw new Error('No SKILL.md found at ' + trimmed) }
  fs.rmSync(folder, { recursive: true, force: false })
  // Legacy aliases can still disable other sources. Only this source's ID is unambiguous.
  if (found.disabledBy?.includes(found.id)) {
    void updateConfig((c) => { c.capabilities.disabledSkills = c.capabilities.disabledSkills.filter((x) => x !== found.id) })
  }
  return skillsList()
}

export function createSkill(input: { name: string; description: string; body: string }): SkillInfo[] {
  if (!input || !String(input.name || '').trim()) throw new Error('A skill name is required')
  createSkillFile(skillDirs()[0], { name: String(input.name), description: String(input.description || ''), body: String(input.body || '') })
  return skillsList()
}

export function importSkillFromFolder(srcDir: string): SkillInfo[] {
  const skillFile = path.join(srcDir, 'SKILL.md')
  let ok = false
  try { ok = fs.statSync(skillFile).isFile() } catch { ok = false }
  if (!ok) throw new Error('No SKILL.md found in that folder')
  copySkillFolder(srcDir, skillDirs()[0])
  return skillsList()
}

export function openSkillsFolder(): void {
  const dir = skillDirs()[0]
  fs.mkdirSync(dir, { recursive: true })
  void shell.openPath(dir)
}

function addMemory(text: string): MemoryItem {
  const item: MemoryItem = { id: 'mem_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text, createdAt: Date.now() }
  void updateConfig((c) => { c.yourNimbus.memory.items = [...c.yourNimbus.memory.items, item] })
  // reflect immediately for the running agent
  getConfigSync().yourNimbus.memory.items.push(item)
  return item
}

export const scheduler: Scheduler = new Scheduler({
  file: path.join(app.getPath('userData'), 'nimbus-schedules.json'),
  fire: (job) => {
    // late-bound: agentHost is defined below and only used when a timer fires
    if (job.runId && agentHost.injectPrompt(job.runId, '[Scheduled ' + (job.kind === 'wakeup' ? 'wakeup' : 'job') + (job.reason ? ': ' + job.reason : '') + '] ' + job.prompt)) return
    notify('Scheduled task', job.reason || job.prompt.slice(0, 120), { bounce: true })
    sendToMain({ id: 'scheduled-prompt', payload: { prompt: job.prompt, runId: job.runId, cwd: job.cwd, jobId: job.id, reason: job.reason } })
  }
})

function makeBrowserDriver(): ElectronBrowserDriver { return new ElectronBrowserDriver() }
;(globalThis as any).__nimbusMakeBrowser = makeBrowserDriver
;(globalThis as any).__nimbusShowBrowser = (url: string) => { try { broadcast('browser:open-url', String(url || '')) } catch { /* no window */ } }

export function toolOutputsDir(): string {
  return path.join(app.getPath('userData'), 'tool-outputs')
}

export function spillOutput(runId: string, callId: string, fullText: string): string {
  const dir = path.join(toolOutputsDir(), runId.replace(/[^A-Za-z0-9_-]+/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, callId.replace(/[^A-Za-z0-9_-]+/g, '-') + '.txt')
  fs.writeFileSync(file, fullText, 'utf8')
  return file
}

// Persist "Always allow" memos to config (serialized; deduped; capped). Loaded back at run start (run.ts).
function smallModelFor(c: ReturnType<typeof getConfigSync>, use: SmallUse): SmallModel | undefined {
  const route = smallRoute(c, use)
  return route && { ...route, failed: (why) => log.warn(`small model request failed (${route.providerId}:${route.model}): ${why.slice(0, 500)}`) }
}

let rememberChain: Promise<unknown> = Promise.resolve()
function persistRemembered(memo: Memo): void {
  rememberChain = rememberChain.then(async () => {
    const cfg = getConfigSync()
    const list = [...(cfg.code.rememberedPermissions || [])]
    const exists = list.some((m) => m.kind === memo.kind && !!m.risky === !!memo.risky && Array.isArray(m.keys) && m.keys.length === memo.keys.length && m.keys.every((k, i) => k === memo.keys[i]))
    if (exists) return
    list.push({ kind: memo.kind, keys: [...memo.keys], risky: !!memo.risky })
    await saveConfig({ ...cfg, code: { ...cfg.code, rememberedPermissions: list.slice(-200) } })
  }).catch(() => undefined)
}

export const agentHost: AgentHost = new AgentHost({
  mcp: mcpManager,
  browser: undefined,
  captureScreen: capturePrimaryScreen,
  computer: electronComputerDriver,
  layout: windowLayoutDriver,
  simulator: simulatorDriver,
  artifactsDir: () => artifactsDir(),
  searchChats: (query: string, excludeConversationId?: string): string => {
    const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3)
    if (!words.length) return ''
    const scored: Array<{ score: number; text: string; title: string }> = []
    let scanned = 0
    const MAX_SCAN = 20000
    for (const c of getConversationsSync()) {
      if (scanned >= MAX_SCAN) break
      if (c.id === excludeConversationId || c.ephemeral) continue
      for (const m of c.messages || []) {
        if (++scanned > MAX_SCAN) break
        if (m.role !== 'user' && m.role !== 'assistant') continue
        const body = (m.content || '').trim()
        if (!body) continue
        const lower = body.toLowerCase()
        const score = words.reduce((n, w) => n + (lower.includes(w) ? 1 : 0), 0)
        if (score >= 2) scored.push({ score, text: body.slice(0, 300), title: c.title || 'Untitled' })
      }
    }
    if (!scored.length) return ''
    scored.sort((a, b) => b.score - a.score)
    return '# Relevant excerpts from past chats\n' + scored.slice(0, 3).map((s) => '- (' + s.title + ') ' + s.text).join('\n')
  },
  appDataDir: app.getPath('userData'),
  configPath: path.join(app.getPath('userData'), 'nimbus-config.json'),
  homeDir: os.homedir(),
  appBundle: appBundle(),
  self: {
    settings: () => getConfigSync(),
    update: async (mutate) => {
      const before = JSON.stringify(getConfigSync().capabilities)
      const saved = await updateConfig(mutate)
      if (JSON.stringify(saved.capabilities) !== before) startMcpFromConfig()
    },
    plugins: (cmd) => plugins.run(cmd)
  },
  chatWorkspaceDir: path.join(app.getPath('userData'), 'chat-workspace'),
  routinesHost,
  pluginHooksProvider: () => enabledPluginHooksList(),
  listAgentDefs: (cwd: string) => [...allAgentsList(cwd), ...modHost.customAgentDefs()],
  buddy: (e) => postBuddy(e),
  rememberPermission: (memo) => persistRemembered(memo as Memo),
  workflowJournalDir: path.join(app.getPath('userData'), 'workflows'),
  sideSessions,
  spillOutput,
  toolOutputsDir: toolOutputsDir(),
  skills: {
    list: (mcpEnabled = true) => catalog(mcpEnabled ? mcpManager : undefined).list('model'),
    read: (name) => catalog().read(name),
    load: (name, args, mcp) => catalog(mcp).load(name, args),
    loadManual: (name, args, mcp) => catalog(mcp).load(name, args, 'manual')
  },
  config: () => {
    const c = getConfigSync()
    return {
      smallModels: { memory: smallModelFor(c, 'memory'), web: smallModelFor(c, 'web'), agent: smallModelFor(c, 'agent') },
      allowedSites: c.capabilities.allowedSites,
      autoMemory: c.code.autoMemory,
      useMemory: c.yourNimbus.memory.useMemory,
      compactThreshold: Math.min(0.95, Math.max(0.5, (c.desktop.compactionThreshold ?? 80) / 100)),
      generateFromChats: c.yourNimbus.memory.generateFromChats,
      memoryIncludeSensitive: c.yourNimbus.memory.includeSensitive,
      searchChats: c.yourNimbus.memory.searchChats,
      scheduledTaskNotify: c.notifications.events.scheduledTasks !== false,
      worktreeLocation: c.code.worktreeLocation,
      branchPrefix: c.code.branchPrefix,
      outputStyle: c.code.outputStyle,
      codeMode: Boolean(c.code.codeMode),
      summaryAndNextSteps: c.code.summaryAndNextSteps,
      unrelatedTask: c.code.unrelatedTask,
      dynamicWorkflows: c.code.dynamicWorkflows,
      maxAgentSteps: c.code.maxAgentSteps,
      projectMemory: c.code.projectMemory,
      autoClassifier: c.code.autoClassifier,
      hooks: c.code.hooks || [],
      sandbox: c.code.sandbox || 'off',
      autoBestModel: c.code.autoBestModel,
      rememberedPermissions: c.code.rememberedPermissions || [],
      providersEnabled: Object.fromEntries(Object.entries(c.providers).map(([id, p]) => [id, (p as any).enabled !== false])),
      computerUse: c.capabilities.computerUse,
      computerAllowedApps: c.capabilities.computerAllowedApps || [],
      iosSimulator: c.capabilities.iosSimulator,
      androidEmulator: c.capabilities.androidEmulator !== false,
      artifacts: c.capabilities.artifacts !== false,
      charts: c.capabilities.charts !== false,
      createFiles: c.capabilities.createFiles !== false,
      mcpToolPolicies: c.capabilities.mcpToolPolicies || {},
      disabledAgents: c.capabilities.disabledAgents || []
    }
  },
  listModels: (providerId, baseURL, apiKey) => listModels(providerId, { baseURL, apiKey }),
  notifyPush: (title, body) => notify(title, body, { bounce: true }),
  memory: {
    list: () => getConfigSync().yourNimbus.memory.items,
    add: addMemory,
    saveToFile: (cwd, item) => { try { writeMemoryFile(path.join(app.getPath('userData'), 'memory'), cwd, item) } catch { /* best effort */ } },
    listFiles: (cwd) => { try { return readMemoryFiles(path.join(app.getPath('userData'), 'memory'), cwd) } catch { return [] } },
    readIndex: (cwd) => { try { return memoryIndexAsInstruction(path.join(app.getPath('userData'), 'memory'), cwd) } catch { return null } }
  },
  scheduler,
  userAgentsDir: userAgentsDir(),
  notify: (title, body) => notify(title, body, { bounce: true })
})

bindSideSessionHost(agentHost)
mcpManager.googleProvider = { store: () => loadGoogleTokens(), save: (s) => saveGoogleTokens(s), creds: () => googleCreds() }

export function initAgentHost(): void {
  try { ensureBuiltinSkills(path.join(app.getPath('userData'), 'skills')) } catch { /* best effort */ }
  void initSideSessions()
  agentHost.onActiveChange = (n) => setActiveRuns(n)
  scheduler.load()
}

export function googleServerConfigs(): McpServerConfig[] {
  return [
    { id: 'google-gmail', name: 'Gmail', command: '', args: [], env: {}, enabled: true },
    { id: 'google-calendar', name: 'Google Calendar', command: '', args: [], env: {}, enabled: true },
    { id: 'google-sheets', name: 'Google Sheets', command: '', args: [], env: {}, enabled: true },
    { id: 'google-docs', name: 'Google Docs', command: '', args: [], env: {}, enabled: true },
    { id: 'google-drive', name: 'Google Drive', command: '', args: [], env: {}, enabled: true }
  ]
}

/** User overrides (including disabled servers) take precedence. Names need not be unique. */
export function configuredMcpServers(user: McpServerConfig[] = getConfigSync().capabilities.mcpServers): McpServerConfig[] {
  const servers = new Map<string, McpServerConfig>()
  for (const cfg of [...user, ...pluginMcpConfigs(), ...googleServerConfigs()]) {
    if (!servers.has(cfg.id)) servers.set(cfg.id, cfg)
  }
  return [...servers.values()]
}

export function startMcpFromConfig(): void {
  mcpManager.apply(configuredMcpServers()).catch((e) => log.warn('MCP startup failed', e))
}

export function shutdownAgents(): void {
  void disposeLsp()
  agentHost.shutdown()
  scheduler.stop()
  mcpManager.stopAll()
}
