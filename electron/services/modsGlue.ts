// Connects the mod host to the rest of the app: the services a mod can call, and the IPC the renderer uses.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { app, BrowserWindow, dialog, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { modHost, NATIVE_DIR, type ModEnv } from '../mods/host'
import * as author from '../mods/author'
import { modsBridge } from '../mods/bridge'
import { dataDir, getConfigSync, readConversationSync, upsertConversation } from '../store'
import { updateConfig } from './appConfig'
import { broadcast } from './windows'
import { notify } from './notify'
import { log } from './log'
import { mcpManager, agentHost } from './agentHost'
import { spawnAgent } from '../agent/subagents'
import { maybeCompact, modelContextWindow } from '../agent/compact'
import { oneShot } from '../agent/oneshot'
import { modRoute, smallRoute } from '../agent/modRoute'
import { canRemember, PermissionPolicy } from '../agent/permissions'
import { STATIC_TOOLS, collectTools } from '../agent/tools'
import type { Conversation } from '../../shared/types'
// @ts-ignore - raw text asset bundled into the main process
import seedRegister from '../mods-seed/mods/hooks/register.tsx?raw'
// @ts-ignore - raw text asset bundled into the main process
import seedHooks from '../mods-seed/mods/hooks/hooks.json?raw'
// @ts-ignore - raw text asset bundled into the main process
import seedPlugin from '../mods-seed/mods/.claude-plugin/plugin.json?raw'
// @ts-ignore - raw text asset bundled into the main process
import seedSkill from '../mods-seed/mod-authoring/SKILL.md?raw'
// @ts-ignore - raw text asset bundled into the main process
import seedArtifactSkill from '../mods-seed/artifact-api/SKILL.md?raw'

const ZERO = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const textOf = (v: any): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((b: any) => b.text || '').join('\n') : String(v || ''))
const usageOf = (u: any): any => ({ input_tokens: u?.inputTokens || 0, output_tokens: u?.outputTokens || 0, cache_read_input_tokens: u?.cacheReadTokens || 0, cache_creation_input_tokens: u?.cacheCreationTokens || 0 })

const asks = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>()

// Conversations are read through the store (authoritative in-memory cache, then per-session file / legacy fallback).
function conversationById(id: string): Conversation | null {
  return readConversationSync(id)
}

function fullPath(): string {
  const home = app.getPath('home')
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'), path.join(home, '.nimbus/bin'), path.join(home, '.bun/bin')]
  const cur = process.env.PATH || ''
  return [cur, ...extra.filter((p) => !cur.split(':').includes(p))].join(':')
}

// Seed the /mods switchboard mod into Nimbus's own mods folder on first run (only if absent everywhere, so a
// Claude/GrizzyCode switchboard keeps serving and nothing is overwritten).
function seedSwitchboard(): void {
  try {
    const dest = path.join(NATIVE_DIR, 'mods')
    if (fs.existsSync(path.join(dest, 'plugin.json')) || fs.existsSync(path.join(dest, '.claude-plugin', 'plugin.json'))) return
    const home = app.getPath('home')
    if (fs.existsSync(path.join(home, '.GrizzyCode', 'mods', 'mods', '.claude-plugin', 'plugin.json'))) return
    if (fs.existsSync(path.join(home, '.claude', 'mods', 'mods', '.claude-plugin', 'plugin.json'))) return
    fs.mkdirSync(path.join(dest, 'hooks'), { recursive: true })
    // Seeded in native Nimbus form: the bundled legacy source is rewritten like any other migration.
    fs.writeFileSync(path.join(dest, 'hooks', 'register.tsx'), author.migrateSourceText(String(seedRegister)))
    fs.writeFileSync(path.join(dest, 'hooks', 'hooks.json'), String(seedHooks))
    const manifest = JSON.parse(String(seedPlugin)) as Record<string, unknown>
    manifest.nimbus = true
    fs.writeFileSync(path.join(dest, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n')
  } catch (e) { log.warn('mod switchboard seed failed', e) }
}

// Seed the bundled mod-authoring skill into ~/.nimbus/skills on first run (discovered like any user skill).
function seedModAuthoringSkill(): void {
  try {
    const home = app.getPath('home')
    if (fs.existsSync(path.join(home, '.claude', 'skills', 'mod-authoring', 'SKILL.md'))) return
    const dest = path.join(home, '.nimbus', 'skills', 'mod-authoring', 'SKILL.md')
    if (fs.existsSync(dest)) return
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, String(seedSkill))
  } catch (e) { log.warn('mod-authoring skill seed failed', e) }
}

// Seed the bundled artifact-api skill (in-page API reference moved out of the CreateArtifact tool description).
function seedArtifactApiSkill(): void {
  try {
    const home = app.getPath('home')
    if (fs.existsSync(path.join(home, '.claude', 'skills', 'artifact-api', 'SKILL.md'))) return
    const dest = path.join(home, '.nimbus', 'skills', 'artifact-api', 'SKILL.md')
    if (fs.existsSync(dest)) return
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, String(seedArtifactSkill))
  } catch (e) { log.warn('artifact-api skill seed failed', e) }
}

// A small local model gets only the recent part of a forked chat.
const SMALL_FORK_CHARS = 24000

// A mod's model request. It goes to the Small model when one is set and falls back to the usual one.
// Failures are logged: mods usually drop them without telling the user.
async function answer(req: any, chat?: Conversation | null, useSmall = true): Promise<any> {
  const cfg = getConfigSync()
  const want = String(req.model || '')
  const route = modRoute(cfg, want, chat, useSmall)
  const small = smallRoute(cfg, 'mods')
  const isSmall = useSmall && !!small && route.providerId === small.providerId && route.model === small.model
  const failed = (why: string): void => log.warn(`mod model request failed (${route.providerId}:${route.model}): ${why.slice(0, 500)}`)
  let result: any
  try {
    const fake: any = { providerId: route.providerId, model: route.model, baseURL: route.baseURL, apiKey: route.apiKey, signal: AbortSignal.timeout(req.timeoutMs || 90000) }
    const prompt = typeof req.prompt === 'function' ? req.prompt(isSmall) : textOf(req.prompt)
    const res = await oneShot(fake, textOf(req.system) || 'You are a helpful assistant.', [{ role: 'user', content: prompt }] as any)
    if (res.text.trim()) return { isAnswered: true, text: res.text, usage: usageOf(res.result.usage) }
    failed('empty reply')
    result = { isAnswered: false, reason: 'empty-reply', usage: usageOf(res.result.usage) }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    failed(message)
    result = { isAnswered: false, reason: 'api-error', status: null, error: { message }, usage: ZERO }
  }
  return isSmall ? answer(req, chat, false) : result
}

const env: ModEnv = {
  getSettings: () => { const c = getConfigSync(); return { modsEnabled: c.modsEnabled || {}, model: c.defaults.model || '', displayName: c.profile.name || '' } },
  saveModsEnabled: (map) => { void updateConfig((c) => { c.modsEnabled = map }) },
  getConversation: (id) => conversationById(id),
  root: () => dataDir(),
  version: () => app.getVersion(),
  fullPath,
  log: (m) => log.info(m),
  push: (ch, payload) => broadcast(ch, payload),
  ask: (q) => new Promise<string>((resolve, reject) => {
    const id = crypto.randomUUID()
    asks.set(id, { resolve, reject })
    broadcast('mods:ask', { id, ...q })
    setTimeout(() => { if (asks.delete(id)) reject(new Error('The question timed out.')) }, 10 * 60 * 1000)
  }),
  notify: async (plugin, text, title) => { notify(title || plugin, text); return { isSent: true, channel: 'system' } },
  builtinToolNames: () => STATIC_TOOLS.map((t) => t.name),
  builtinCommands: () => ['btw', 'ultrareview', 'rewind', 'fork', 'subtask', 'mcp', 'plugin', 'feedback', 'model', 'effort', 'fast', 'focus', 'plan', 'compact', 'clear'].map((name) => ({ name, description: '', source: 'builtin' })),
  mcpCall: async (server, tool, args) => {
    const r = await mcpManager.call(`mcp__${server}__${tool}`, args || {}, AbortSignal.timeout(120000))
    if (r.isError) throw new Error(r.text || 'MCP call failed')
    return r.text
  },
  sessionUsage: (convId) => {
    const c = convId ? conversationById(convId) : null
    const used = c?.usage?.inputTokens || 0
    const window = modelContextWindow(c?.model || getConfigSync().defaults.model || '')
    // No pricing ledger: cost is unknown (null), never a fake $0. The host overlays the live context size.
    return { startedAt: c?.createdAt || Date.now(), context: { tokens: used, window, percent: window ? Math.round((used / window) * 100) : 0 }, rateLimits: [], cost: { usd: null } }
  },
  configRows: () => {
    const c = getConfigSync()
    return [
      { key: 'effort', label: 'Effort', kind: 'choice', options: ['low', 'medium', 'high'], value: c.defaults.effort, isLocked: false },
      { key: 'theme', label: 'Theme', kind: 'choice', options: ['system', 'light', 'dark'], value: c.theme, isLocked: false },
    ]
  },
  configSet: async (key, value) => {
    if (key === 'effort' && ['low', 'medium', 'high'].includes(value)) { await updateConfig((c) => { c.defaults.effort = value }); return { isApplied: true } }
    if (key === 'theme' && ['system', 'light', 'dark'].includes(value)) { await updateConfig((c) => { c.theme = value }); return { isApplied: true } }
    return { isApplied: false }
  },
  toolCheck: async (tool, input, cwd) => {
    const cfg = getConfigSync()
    const policy = new PermissionPolicy({
      mode: cfg.defaults.permissionMode,
      bypass: false,
      cwd: cwd || dataDir(),
      trusted: cfg.code.trustedFolders || [],
      appDirs: [dataDir(), path.join(process.env.HOME || '', '.nimbus')],
      allowedSites: () => cfg.capabilities?.allowedSites || [],
    })
    const v = policy.evaluate(tool, input || {})
    return { decision: v.decision, reason: 'reason' in v ? v.reason : undefined }
  },
  // $.agent.spawn: run a subagent under the active run for this conversation (the agent.spawn event fires from execute()).
  spawnAgent: async (convId, req) => {
    const runs = [...agentHost.runs.values()]
    const run = runs.find((r) => r.ctx.req.conversationId === convId) || runs[0]
    const parent = run?.ctx?.root as any
    if (!parent) return { error: 'No agent run is active to spawn under.' }
    const type = String(req.subagentType || req.subagent_type || req.type || req.agentType || 'general-purpose')
    const custom = modHost.customAgent(type)
    const specEffort = typeof custom?.effort === 'number' ? 'high' : custom?.effort
    const input: Record<string, unknown> = {
      description: req.description,
      prompt: req.prompt ?? req.message,
      subagent_type: custom?.fullName || type,
      model: req.model || custom?.model,
      effort: req.effort ?? specEffort,
      name: req.name,
      mode: req.mode,
      isolation: req.isolation,
      team_name: req.team_name,
      cwd: req.cwd,
      // Reference: a plugin's spawn always runs in the background and resolves once started.
      run_in_background: true,
    }
    const before = new Set(modHost.agents.keys())
    const out = await spawnAgent(parent, input, { id: 'mod-spawn' } as any)
    if (out.isError) return { deny: out.output }
    const agentId = [...modHost.agents.keys()].find((id) => !before.has(id))
    return { agentId, model: agentId ? modHost.agents.get(agentId)?.model : undefined }
  },
  appendMessage: async (convId, message) => {
    const c = convId ? conversationById(convId) : null; if (!c) return null
    const msg: any = { id: crypto.randomUUID(), role: message?.role === 'assistant' ? 'assistant' : 'user', content: textOf(message?.content), ts: Date.now() }
    c.messages.push(msg)
    await upsertConversation(c)
    return { uuid: msg.id }
  },
  compactSession: async (convId) => {
    const runs = [...agentHost.runs.values()]
    const run = runs.find((r) => r.ctx.req.conversationId === convId) || runs[0]
    const root = run?.ctx?.root as any
    if (!root) return { compacted: false, reason: 'no active run' }
    const ok = await maybeCompact(root, true)
    return { compacted: ok }
  },
  abortTurn: async (convId) => {
    const runs = [...agentHost.runs.values()]
    const run = runs.find((r) => r.ctx.req.conversationId === convId) || runs[0]
    if (!run) return { aborted: false }
    run.abort()
    return { aborted: true }
  },
  toolCall: async (convId, name, input) => {
    const runs = [...agentHost.runs.values()]
    const run = runs.find((r) => r.ctx.req.conversationId === convId) || runs[0]
    const inst = run?.ctx?.root as any
    if (!inst) throw new Error('No active run to call tools under.')
    if (modsBridge.isModTool(name)) { const text = await modsBridge.callModTool(name, input || {}, crypto.randomUUID()); return { text } }
    const set = collectTools(inst)
    const tool = set.tools.find((t) => t.name === name)
    if (!tool) throw new Error(`No tool named ${name} is available in this session.`)
    const verdict = inst.policy.evaluate(name, input || {})
    if (verdict.decision === 'deny') throw new Error(verdict.reason || 'Permission denied.')
    if (verdict.decision === 'ask') {
      const req: any = { id: crypto.randomUUID(), runId: inst.ctx.req.runId, tool: name, kind: verdict.kind, summary: verdict.summary, input: input || {}, canRemember: canRemember(verdict.memo) }
      inst.ctx.emitRoot({ type: 'permission', request: req })
      const d = await inst.ctx.deps.askPermission(req, inst.signal)
      if (d === 'deny') throw new Error('User denied this action')
      if (d === 'allow-always') inst.policy.remember(verdict.memo)
    }
    const r = await tool.run(inst, input || {}, { id: crypto.randomUUID(), progress: () => undefined })
    return { text: r.output, isError: !!r.isError }
  },
  settingsRead: async () => {
    const c = JSON.parse(JSON.stringify(getConfigSync()))
    for (const p of Object.values(c.providers || {})) (p as any).apiKey = ''
    return c
  },
  // One-shot completion with the Small model, else the user's default model (a mod's `model` field is a hint; only a "provider:model" id is honoured).
  modelComplete: (req) => answer(req),
  // The chat so far (as a transcript) plus the prompt, answered by the Small model, else the chat's own: how a mod asks "write a handoff of this conversation".
  modelFork: async (convId, req, liveMessages) => {
    const c = convId ? conversationById(convId) : null
    const src: any[] = c && c.messages?.length ? c.messages : (Array.isArray(liveMessages) ? liveMessages : [])
    if (!src.length) return { isAnswered: false, reason: 'nothing-to-fork' }
    const lines: string[] = []
    for (const m of src) {
      if (m.role === 'tool') { lines.push(`[result ${String(m.content || '').slice(0, 400)}]`); continue }
      if (m.content) lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
      for (const t of m.toolCalls || []) lines.push(`[tool ${t.name} ${JSON.stringify(t.input || {}).slice(0, 300)}]`)
    }
    const full = lines.join('\n\n')
    const recent = (max: number): string => (full.length > max ? '…\n' + full.slice(-max) : full)
    return answer({ model: req?.model, prompt: (isSmall: boolean) => `Here is the conversation so far:\n\n<conversation>\n${recent(isSmall ? SMALL_FORK_CHARS : 300000)}\n</conversation>\n\n${textOf(req?.prompt)}`, maxTokens: 4000, timeoutMs: 180000 }, c)
  },
  modelClassify: async (text, labels, o) => {
    const r = await env.modelComplete({ model: o?.model, prompt: `Classify the text with exactly one of these labels: ${labels.join(', ')}.\nAnswer with the label only.\n\nText:\n${text}`, maxTokens: 20, timeoutMs: 30000 })
    if (!r.isAnswered) return undefined
    const a = String(r.text).trim().toLowerCase(); return labels.find((l: string) => a.includes(String(l).toLowerCase()))
  },
}

let inited = false
export function initMods(): void {
  if (inited) return
  inited = true
  modHost.init(env)

  // Wire the agent loop bridge.
  modsBridge.promptSubmit = (text) => modHost.promptSubmit(text)
  modsBridge.promptCompose = (model) => modHost.promptCompose(model)
  modsBridge.toolCall = (name, input, id, exec, agentId) => modHost.toolCall(name, input, id, exec, agentId)
  modsBridge.turnStart = (info) => modHost.turnStart(info)
  modsBridge.turnStep = (info, exec) => modHost.turnStep(info, exec)
  modsBridge.turnComplete = (info) => modHost.turnComplete(info)
  modsBridge.agentSpawn = (info) => modHost.agentSpawn(info)
  modsBridge.agentOffer = (info) => modHost.agentOffer(info)
  modsBridge.agentOfferList = (defs) => modHost.agentOfferList(defs)
  modsBridge.sessionAppend = (info, exec) => modHost.sessionAppend(info, exec)
  modsBridge.sessionCompact = (info, exec) => modHost.sessionCompact(info, exec)
  modsBridge.setSession = (convId, cwd) => modHost.setSession({ convId, cwd })
  modsBridge.toolDefs = () => modHost.toolDefs().map((t) => ({ name: t.name, description: t.description, schema: t.input_schema }))
  modsBridge.isModTool = (n) => modModIsModTool(n)
  modsBridge.callModTool = (n, i, id, agentId) => modHost.callModTool(n, i, id, agentId)

  seedSwitchboard()
  seedModAuthoringSkill()
  seedArtifactApiSkill()
  void modHost.startEnabled().catch((e) => log.warn('mods start failed', e))
}
function modModIsModTool(n: string): boolean { return modHost.isModTool(n) }

export function registerModsIpc(ipcMain: Electron.IpcMain): void {
  const h = ipcMain.handle.bind(ipcMain)
  const win = (e: IpcMainInvokeEvent): BrowserWindow | undefined => BrowserWindow.fromWebContents(e.sender) ?? undefined
  const find = (name: string): any => modHost.discover().find((x) => x.name === name)
  // After files change on disk: restart the mod if it is on, and refresh the lists.
  const refreshed = async (name: string): Promise<void> => { if (modHost.enabledMap()[name] || modHost.mods.has(name)) await modHost.reload(name); modHost.dirty() }

  h('mods:list', () => modHost.list())
  h('mods:info', () => modHost.info())
  h('mods:set-enabled', async (_e, name: string, on: boolean) => {
    if (on && !find(name)) return { error: 'Mod not found.' }
    const out = await modHost.setEnabled(name, on); const rec = modHost.mods.get(name)
    return { ...out, status: rec?.status || 'off', error: rec?.error || null }
  })
  h('mods:session', (_e, s: { convId?: string; cwd?: string }) => modHost.setSession(s || {}))
  h('mods:prompt-box', (_e, detail: any) => modHost.setPromptBox(detail || {}))
  h('mods:render', (_e, component: string, requestId: string, props: any) => modHost.render(component, requestId, props))
  h('mods:press', (_e, a: any) => modHost.press(a || {}))
  h('mods:close-pane', (_e, id: string) => modHost.closePane(id))
  h('mods:command', (_e, plugin: string, name: string, args: string) => modHost.commandRun(plugin, name, args))
  h('mods:ask-answer', (_e, id: string, answer: string | null) => { const p = asks.get(id); if (!p) return; asks.delete(id); if (answer === null) p.reject(new Error('dismissed')); else p.resolve(answer) })
  h('mods:pick-install', async (e) => {
    const r = await dialog.showOpenDialog(win(e) as BrowserWindow, { properties: ['openFile', 'openDirectory'], filters: [{ name: 'Mod', extensions: ['plugin', 'zip'] }] })
    if (r.canceled) return null
    const out = author.install(r.filePaths[0], (root) => modHost.inspectRoot(root, 'Nimbus'))
    if (out.ok && out.name) await refreshed(out.name)
    return out
  })
  // A brand-new mod is written to Nimbus's own mods folder, never to Claude Code's plugins or a marketplace.
  h('mods:create', async (_e, spec: { name?: string; description?: string }) => {
    const out = author.create(spec || {}, { taken: modHost.discover().map((m) => m.name) })
    if (out.ok) modHost.dirty()
    return out
  })
  h('mods:reload', async (_e, name: string) => (find(name) ? modHost.reload(name) : { error: 'Mod not found.' }))
  h('mods:reveal', (_e, name: string) => {
    const m = find(name)
    if (!m) return { error: 'Mod not found.' }
    // Native Nimbus mods keep plugin.json at the root; legacy Claude/GrizzyCode mods keep it under .claude-plugin.
    const candidates = m.native
      ? [path.join(m.root, 'plugin.json'), path.join(m.root, '.claude-plugin', 'plugin.json')]
      : [path.join(m.root, '.claude-plugin', 'plugin.json'), path.join(m.root, 'plugin.json')]
    const manifest = candidates.find((p) => fs.existsSync(p))
    if (manifest) shell.showItemInFolder(manifest)
    else if (fs.existsSync(m.root)) void shell.openPath(m.root)
    else return { error: 'Mod folder not found.' }
    return { ok: true }
  })
  h('mods:export', async (e, name: string) => {
    const m = find(name); if (!m) return { error: 'Mod not found.' }
    const r = await dialog.showSaveDialog(win(e) as BrowserWindow, { defaultPath: `${m.name}${m.version ? '-' + m.version : ''}.zip`, filters: [{ name: 'Mod', extensions: ['zip'] }] })
    if (r.canceled || !r.filePath) return null
    return author.exportZip(m, r.filePath)
  })
  // Port a Claude Code / GrizzyCode mod into Nimbus's own mods folder so it can be edited and deleted here.
  h('mods:port', async (_e, name: string) => {
    const m = find(name); if (!m) return { error: 'Mod not found.' }
    if (m.source === 'Nimbus') return { ok: true, name: m.name, root: m.root, unchanged: true }
    const wasRunning = modHost.mods.has(m.name)
    const out = author.portToNimbus(m)
    if (out.ok && !out.unchanged) {
      await modHost.stop(m.name, true)
      const nm = find(m.name)
      if (nm && (modHost.enabledMap()[m.name])) await modHost.start(nm)
      else modHost.dirty()
      void wasRunning
    }
    return out
  })
  // Migrate = port (when the mod lives elsewhere) + rewrite into native Nimbus form, then restart it if it was on.
  h('mods:migrate', async (_e, name: string) => {
    const m = find(name); if (!m) return { error: 'Mod not found.' }
    if (m.native) return { ok: true, name: m.name, root: m.root, unchanged: true }
    const wasOn = modHost.mods.has(m.name) || !!modHost.enabledMap()[m.name]
    await modHost.stop(name, true)
    const out = author.migrateMod(m)
    if (out.ok && wasOn) { const nm = find(m.name); if (nm) await modHost.start(nm) }
    modHost.dirty()
    return out
  })
  h('mods:publish', async (e, name: string) => {
    const m = find(name); if (!m) return { error: 'Mod not found.' }
    const pick = await dialog.showOpenDialog(win(e) as BrowserWindow, { title: `Publish “${m.name}” to a marketplace folder`, message: 'Choose a marketplace folder (one with .claude-plugin/marketplace.json), or an empty folder to start a new one.', properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Choose' })
    if (pick.canceled) return null
    const dir = pick.filePaths[0], plan = author.planPublish(m, dir); if (plan.error) return plan
    const ok = await dialog.showMessageBox(win(e) as BrowserWindow, { type: 'question', message: `Publish “${m.name}” to “${plan.marketName}”?`, detail: `${plan.isNew ? 'This starts a new marketplace' : 'This adds the mod to the existing marketplace'} in:\n${dir}\n\n${plan.replaces ? `A mod called “${m.name}” is already there and will be replaced.\n\n` : ''}Nothing else in the folder changes.`, buttons: [plan.replaces ? 'Replace and publish' : 'Publish', 'Cancel'], defaultId: 1, cancelId: 1 })
    if (ok.response !== 0) return { cancelled: true }
    return author.publish(m, dir)
  })
  h('mods:remove', async (_e, name: string) => {
    const m = find(name); if (!m) return { error: 'Mod not found.' }
    if (m.source !== 'Nimbus') return { error: 'Only mods in Nimbus’s mods folder can be removed here. Use “Port to Nimbus” first if you want your own copy, or remove the original in its own app.' }
    await modHost.stop(name, true)
    const out = author.removeNative(m)
    if (out.ok) { const en = { ...modHost.enabledMap() }; delete en[name]; env.saveModsEnabled(en); modHost.dirty() }
    return out
  })
}

export async function shutdownMods(): Promise<void> {
  await modHost.stopAll().catch(() => undefined)
}