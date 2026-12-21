// Mod host: Nimbus's implementation of the Claude Code "mods" engine (function-hook plugins).
// Mods are found in Nimbus's own mods folder, in Claude Code's install folders and in GrizzyCode's mods folder
// (so one install serves every app), and a Claude/GrizzyCode mod can be ported into Nimbus's folder to edit here.
// Each enabled mod runs in its own worker thread; this file raises events through the mods' hook chains and answers
// the `$` calls a mod makes (display, session, model, files, processes, store, state, tools, commands).
import { Worker } from 'node:worker_threads'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { Conversation, ModInfo, ModsUiInfo } from '../../shared/types'

const HOME = os.homedir()
export const NATIVE_DIR = path.join(HOME, '.nimbus', 'mods')
const GRIZZY_DIR = path.join(HOME, '.GrizzyCode', 'mods')
const CC_MODS = path.join(HOME, '.claude', 'mods')
const CC_MODS_DATA = path.join(HOME, '.claude', 'mods-data')       // where mods keep their settings (cut from their own root)
const CC_MODS_LOGS = path.join(HOME, '.claude', 'mods-logs')
const NATIVE_DATA = path.join(HOME, '.nimbus', 'mods-data')        // Nimbus's copy, so mod data never lands in ~/.claude
const NATIVE_LOGS = path.join(HOME, '.nimbus', 'mods-logs')
const CC_MODS_STATE = path.join(HOME, '.claude', 'mods-state')
const NATIVE_STATE = path.join(HOME, '.nimbus', 'mods-state')
const CC_HANDOFFS = path.join(HOME, '.claude', 'handoffs')
const NATIVE_HANDOFFS = path.join(HOME, '.nimbus', 'handoffs')
const EVENT_TIMEOUT = 15000

type ModUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }
const ZERO_USAGE: ModUsage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
/** Engine-shaped usage (snake_case), whatever shape the loop hands us. */
function normalizeUsage(raw: any): ModUsage {
  if (!raw || typeof raw !== 'object') return { ...ZERO_USAGE }
  return {
    input_tokens: raw.input_tokens ?? raw.inputTokens ?? 0,
    output_tokens: raw.output_tokens ?? raw.outputTokens ?? 0,
    cache_read_input_tokens: raw.cache_read_input_tokens ?? raw.cacheReadTokens ?? 0,
    cache_creation_input_tokens: raw.cache_creation_input_tokens ?? raw.cacheCreationTokens ?? 0,
  }
}

export interface ModRecord {
  name: string
  version: string
  description: string
  root: string
  entry: string
  entries: string[]
  source: string
  options: Record<string, any>
  userConfig: Record<string, any>
  native: boolean
  id?: string
}

export interface ModEnv {
  getSettings(): { modsEnabled: Record<string, boolean>; model: string; displayName: string }
  saveModsEnabled(map: Record<string, boolean>): void
  getConversation(id: string): Conversation | null
  root(): string
  version(): string
  fullPath(): string
  log(msg: string): void
  push(channel: string, payload: unknown): void
  ask(q: { plugin: string; question: string; options: string[]; header?: string; multiSelect?: boolean }): Promise<string>
  notify(plugin: string, text: string, title?: string): Promise<unknown>
  builtinToolNames(): string[]
  builtinCommands(): Array<{ name: string; description?: string; source?: string; plugin?: string }>
  mcpCall(server: string, tool: string, args: any): Promise<string>
  sessionUsage(convId: string): any
  modelComplete(req: any): Promise<any>
  modelFork(convId: string, req: any, liveMessages?: any[]): Promise<any>
  modelClassify(text: string, labels: string[], o?: any): Promise<string | undefined>
  configRows?(): any[]
  configSet?(key: string, value: any): Promise<any>
  toolCheck?(tool: string, input: any, cwd: string): Promise<any>
  spawnAgent?(convId: string, req: any): Promise<any>
  appendMessage?(convId: string, message: any): Promise<any>
  compactSession?(convId: string): Promise<any>
  abortTurn?(convId: string): Promise<any>
  toolCall?(convId: string, name: string, input: any): Promise<any>
  settingsRead?(): Promise<any>
}

interface RunningMod extends ModRecord {
  status: string
  error: string | null
  hooks: Array<{ event: string; matcher?: any }>
  chains: Map<number, any>
  pressWait: Map<number, (m: any) => void>
  inflight: number
  tools: Map<string, any>
  seq: number
  rpcCount: number
  worker?: Worker
}

export class ModHost {
  mods = new Map<string, RunningMod>()
  env!: ModEnv
  state = new Map<string, { value: any; version: number }>()
  panes = new Map<string, { plugin: string; title: string }>()
  statusLines = new Map<string, string>()
  commands = new Map<string, { name: string; description: string; plugin: string; argumentHint?: string }>()
  session = { convId: '', cwd: '' }
  chains = 0
  dirtyTimer: ReturnType<typeof setTimeout> | null = null
  working = false
  stepUsage = new Map<string, ModUsage>()
  lastContextTokens = 0
  agents = new Map<string, { id: string; description: string; type: string; status: string; model: string }>()
  transcript: { convId: string; messages: any[] } | null = null
  customAgents = new Map<string, any>()
  extensions = new Set<string>()
  private enginePromise: Promise<void> | null = null
  promptText = ''
  promptCursor = 0
  promptBoxMounted = false
  currentTurnId = ''
  mountSeq = 0
  workerPath: string

  constructor(workerPath?: string) {
    this.workerPath = workerPath || path.join(__dirname, 'worker.js')
  }
  init(env: ModEnv): this { this.env = env; return this }
  log(msg: string): void { try { this.env?.log?.(msg) } catch { /* ignore */ } }

  // ---------- discovery ----------
  readJson(p: string): any {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null }
  }
  inspectRoot(root: string, source: string, extra: { id?: string } = {}): ModRecord | null {
    const legacyM = this.readJson(path.join(root, '.claude-plugin', 'plugin.json'))
    const nativeM = this.readJson(path.join(root, 'plugin.json'))
    const m = source === 'Claude Code' ? legacyM || nativeM : nativeM || legacyM
    const hk = this.readJson(path.join(root, 'hooks', 'hooks.json'))
    if (!m || !m.name || !hk || !Array.isArray(hk.modules) || !hk.modules.length) return null
    const native = m.nimbus === true || m.engine === 'nimbus'
    const base = path.resolve(root)
    const entries = hk.modules.map((x: string) => path.resolve(path.join(base, 'hooks'), String(x)))
    if (entries.some((e: string) => !e.startsWith(base + path.sep) || !fs.existsSync(e))) return null
    const options: Record<string, any> = {}
    for (const [k, def] of Object.entries<any>(m.userConfig || {})) if (def && def.default !== undefined) options[k] = def.default
    return { name: String(m.name), version: String(m.version || ''), description: String(m.description || ''), root: base, entry: entries[0], source, options, entries, userConfig: m.userConfig || {}, native, ...extra }
  }
  discover(): ModRecord[] {
    const found = new Map<string, ModRecord>()
    const inst = this.readJson(path.join(HOME, '.claude', 'plugins', 'installed_plugins.json'))
    for (const [id, list] of Object.entries<any>(inst?.plugins || {})) for (const rec of list || []) {
      if (!rec.installPath) continue
      const m = this.inspectRoot(rec.installPath, 'Claude Code', { id })
      if (m && !found.has(m.name)) found.set(m.name, m)
    }
    try { for (const d of fs.readdirSync(CC_MODS, { withFileTypes: true })) if (d.isDirectory()) { const m = this.inspectRoot(path.join(CC_MODS, d.name), 'Claude Code'); if (m && !found.has(m.name)) found.set(m.name, m) } } catch { /* no folder */ }
    try { for (const d of fs.readdirSync(GRIZZY_DIR, { withFileTypes: true })) if (d.isDirectory()) { const m = this.inspectRoot(path.join(GRIZZY_DIR, d.name), 'GrizzyCode'); if (m) found.set(m.name, m) } } catch { /* no folder */ }
    try { for (const d of fs.readdirSync(NATIVE_DIR, { withFileTypes: true })) if (d.isDirectory()) { const m = this.inspectRoot(path.join(NATIVE_DIR, d.name), 'Nimbus'); if (m) found.set(m.name, m) } } catch { /* no folder */ }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
  enabledMap(): Record<string, boolean> { return this.env.getSettings().modsEnabled || {} }
  list(): ModInfo[] {
    const en = this.enabledMap()
    return this.discover().map((m) => { const r = this.mods.get(m.name); return { name: m.name, version: m.version, description: m.description, source: m.source, root: m.root, enabled: !!en[m.name], status: r?.status || 'off', error: r?.error || null, hooks: r?.hooks?.length || 0, native: !!m.native } })
  }

  // ---------- lifecycle ----------
  async startEnabled(): Promise<void> { const en = this.enabledMap(); for (const m of this.discover()) if (en[m.name]) await this.start(m) }
  async setEnabled(name: string, on: boolean): Promise<{ ok?: boolean; error?: string }> {
    this.env.saveModsEnabled({ ...this.enabledMap(), [name]: !!on })
    if (on) { const m = this.discover().find((x) => x.name === name); if (!m) return { error: 'Mod not found.' }; await this.start(m) } else await this.stop(name)
    this.dirty(); return { ok: true }
  }
  // Re-read a mod from disk and restart it if it is switched on (after its files were edited or replaced).
  async reload(name: string): Promise<{ ok?: boolean; error?: string }> {
    const m = this.discover().find((x) => x.name === name); if (!m) { await this.stop(name); return { error: 'Mod not found.' } }
    if (this.enabledMap()[name]) await this.start(m); else await this.stop(name)
    this.dirty(); return { ok: true }
  }
  start(m: ModRecord): Promise<RunningMod> {
    return new Promise((resolve) => {
      void this.stop(m.name, true)
      const rec: RunningMod = { ...m, status: 'starting', error: null, hooks: [], chains: new Map(), pressWait: new Map(), inflight: 0, tools: new Map(), seq: 0, rpcCount: 0 }
      this.mods.set(m.name, rec)
      let w: Worker
      try { w = new Worker(this.workerPath, { workerData: { name: m.name, root: m.root, pluginRoot: this.pluginRoot(m), entry: m.entry, entries: m.entries || [m.entry], options: m.options } }) }
      catch (e) { rec.status = 'failed'; rec.error = e instanceof Error ? e.message : String(e); return resolve(rec) }
      rec.worker = w
      const fail = (err: unknown): void => {
        if (rec.status !== 'failed') {
          rec.status = 'failed'; rec.error = String(err).slice(0, 600); this.log(`mod ${m.name}: ${rec.error}`)
          for (const c of rec.chains.values()) c.fail(new Error('mod stopped')); rec.chains.clear()
        }
        this.dirty(); resolve(rec)
      }
      const timeout = setTimeout(() => fail('timed out while loading'), 10000)
      w.on('message', (msg: any) => {
        if (msg.t === 'ready') { clearTimeout(timeout); rec.status = 'running'; rec.hooks = msg.hooks || []; this.dirty(); resolve(rec); void this.raiseOne(rec, 'session.start', this.sessionStartInput()); this.invalidateEngine(); void this.buildEngine() }
        else if (msg.t === 'failed') { clearTimeout(timeout); fail(msg.error) }
        else if (msg.t === 'log') this.log(`mod ${m.name}: ${msg.msg}`)
        else if (msg.t === 'rpc') void this.onRpc(rec, msg)
        else if (msg.t === 'next') this.onNext(rec, msg)
        else if (msg.t === 'eventRet') { const c = rec.chains.get(msg.chain); if (c) { rec.chains.delete(msg.chain); msg.error ? c.fail(new Error(msg.error)) : c.done(msg.value) } }
        else if (msg.t === 'pressRet') { const p = rec.pressWait.get(msg.id); if (p) { rec.pressWait.delete(msg.id); p(msg) } }
      })
      w.on('error', (e: Error) => fail(e.stack || e.message))
      w.on('exit', () => { if (rec.status === 'running') { rec.status = 'stopped'; for (const c of rec.chains.values()) c.fail(new Error('mod stopped')); rec.chains.clear(); this.dirty() } })
    })
  }
  async stop(name: string, quiet = false): Promise<void> {
    const rec = this.mods.get(name); if (!rec) return
    this.mods.delete(name); this.invalidateEngine()
    try { rec.status = 'stopped'; await rec.worker?.terminate() } catch { /* ignore */ }
    for (const c of rec.chains.values()) c.fail(new Error('mod stopped')); rec.chains.clear()
    this.statusLines.delete(name)
    for (const [id, p] of [...this.panes]) if (p.plugin === name) this.panes.delete(id)
    for (const k of [...this.commands.keys()]) if (k.startsWith(name + ':')) this.commands.delete(k)
    if (!quiet) this.dirty()
  }
  async stopAll(): Promise<void> { for (const n of [...this.mods.keys()]) await this.stop(n, true) }
  running(): RunningMod[] { return [...this.mods.values()].filter((m) => m.status === 'running').sort((a, b) => a.name.localeCompare(b.name)) }
  hasHook(event: string, filter?: (h: any) => boolean): boolean { return this.running().some((m) => m.hooks.some((h) => h.event === event && (!filter || filter(h)))) }

  // ---------- events ----------
  sessionStartInput(): any { return { cwd: this.session.cwd || HOME, surface: 'desktop', isInteractive: true } }
  onNext(rec: RunningMod, msg: any): void {
    const c = rec.chains.get(msg.chain); if (!c) return
    rec.inflight++
    Promise.resolve().then(() => c.next(msg.input)).then(
      (value) => rec.worker?.postMessage({ t: 'nextRet', id: msg.id, value }),
      (err) => rec.worker?.postMessage({ t: 'nextRet', id: msg.id, error: String(err?.message || err) })
    ).finally(() => { rec.inflight--; c.touch() })
  }
  // Run one mod's hooks for an event; `next` continues to the rest of the chain.
  callMod(rec: RunningMod, event: string, input: any, next: (e: any) => Promise<any>, timeoutMs = EVENT_TIMEOUT): Promise<any> {
    return new Promise((resolve) => {
      if (rec.status !== 'running') { void next(input).then(resolve); return }
      const chain = ++this.chains; let deadline = Date.now() + timeoutMs; let finished = false
      const end = (fn: () => void): void => { if (finished) return; finished = true; clearInterval(timer); rec.chains.delete(chain); fn() }
      const c = { next, touch: () => { deadline = Date.now() + timeoutMs }, done: (v: any) => end(() => resolve(v)), fail: (e: Error) => end(() => { this.log(`mod ${rec.name}: ${event} skipped (${e.message})`); void next(input).then(resolve) }) }
      rec.chains.set(chain, c)
      const timer = setInterval(() => { if (!rec.inflight && !rec.rpcCount && Date.now() > deadline) c.fail(new Error('timed out')) }, 500)
      try { rec.worker?.postMessage({ t: 'event', chain, event, input }) } catch { c.fail(new Error('worker gone')) }
    })
  }
  async raise(event: string, input: any, bottom: (e: any) => Promise<any>, o: { timeoutMs?: number; exclude?: string } = {}): Promise<any> {
    const mods = this.running().filter((m) => m.name !== o.exclude && m.hooks.some((h) => h.event === event))
    const run = (i: number, e: any): Promise<any> => (i >= mods.length ? bottom(e) : this.callMod(mods[i], event, e, (e2) => run(i + 1, e2), o.timeoutMs))
    return run(0, input)
  }
  raiseOne(rec: RunningMod, event: string, input: any): Promise<any> { return this.callMod(rec, event, input, async () => ({})).catch(() => undefined) }
  raiseAll(event: string, input: any): Promise<any[]> { return Promise.all(this.running().filter((m) => m.hooks.some((h) => h.event === event)).map((m) => this.raiseOne(m, event, input))) }

  // ---------- engine-side behaviours the app calls ----------
  setSession(s: { convId?: string; cwd?: string }): void {
    // An empty id never overwrites a real session: the renderer re-reports the session on every
    // conversation-state change, and a report that lands before navigation settles would orphan
    // mod state written under the real id mid-run.
    const convId = s.convId || this.session.convId
    const changed = convId !== this.session.convId
    this.session = { convId, cwd: s.cwd || this.session.cwd }
    if (changed) { this.lastContextTokens = 0; this.agents.clear(); void this.raiseAll('session.start', this.sessionStartInput()); void this.raiseMeasure().catch(() => undefined); this.dirty() }
  }
  async promptSubmit(text: string, origin: any = { kind: 'composer' }): Promise<{ text: string; drop?: string }> {
    if (!this.hasHook('prompt.submit')) return { text }
    try { const r = await this.raise('prompt.submit', { text, wait: false, origin }, async (e) => ({ text: e.text })); return r && (r.drop !== undefined || typeof r.text === 'string') ? r : { text } } catch { return { text } }
  }
  async promptCompose(model: string): Promise<Array<{ text: string }>> {
    if (!this.hasHook('prompt.compose')) return []
    try { const r = await this.raise('prompt.compose', { model, promptModel: model, surfaces: ['desktop'], tools: [], outputStyle: null, traits: [] }, async () => ({ sections: [] })); return (r?.sections || []).filter((s: any) => s && typeof s.text === 'string') } catch { return [] }
  }
  async commandRun(_plugin: string, command: string, args: string): Promise<{ text: string }> {
    const input = { command, args: args || '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } }
    try { return await this.raise('command.run', input, async () => ({ text: `No mod handled /${command}.` }), { timeoutMs: 60000 }) } catch (e) { return { text: `/${command} failed: ${e instanceof Error ? e.message : String(e)}` } }
  }
  // tool.call results may carry `context`: what the model reads after the tool's result
  // (the mod contract) — e.g. helper-desk's "update your plan" nudges. Append it to the text.
  private appendCtx(text: string, r: any): string {
    const ctx = r?.context
    const notes = Array.isArray(ctx) ? ctx.filter((x: any) => typeof x === 'string' && x) : typeof ctx === 'string' && ctx ? [ctx] : []
    if (!notes.length) return text
    return text ? text + '\n' + notes.join('\n') : notes.join('\n')
  }
  // The structured result the Claude Code mod contract gives tool.call hooks (and ui.render ToolUse rows).
  private toolResultFor(tool: string, input: any, out: string): any {
    if (tool === 'Read') {
      const filePath = String(input?.file_path || '')
      const numLines = out ? out.split('\n').length : 0
      let totalLines = numLines
      try {
        if (filePath) { const st = fs.statSync(filePath); if (st.isFile() && st.size <= 8 * 1024 * 1024) totalLines = fs.readFileSync(filePath, 'utf8').split('\n').length }
      } catch { /* remote or missing file: keep the read line count */ }
      return { type: 'text', file: { filePath, content: out, numLines, startLine: Math.max(1, Number(input?.offset) || 1), totalLines } }
    }
    if (tool === 'Bash') return { stdout: out, stderr: '', interrupted: false }
    return [{ type: 'text', text: out }]
  }
  private toolResultText(r: any): string | null {
    if (!r || typeof r !== 'object') return null
    const res = r.result
    if (typeof res === 'string') return res
    if (Array.isArray(res)) {
      const parts: string[] = []
      for (const b of res) {
        if (typeof b === 'string') { parts.push(b); continue }
        if (b && typeof b === 'object' && (b as any).type === 'text' && typeof (b as any).text === 'string') parts.push((b as any).text)
      }
      if (parts.length) return parts.join('\n')
    } else if (res && typeof res === 'object') {
      if (typeof res.stdout === 'string') return res.stdout + (typeof res.stderr === 'string' && res.stderr.trim() ? (res.stdout ? '\n' : '') + res.stderr : '')
      if (res.type === 'text' && res.file && typeof res.file.content === 'string') return res.file.content
      if (typeof res.text === 'string') return res.text
      if (typeof res.content === 'string') return res.content
    }
    if (typeof r.text === 'string') return r.text
    return null
  }
  // Wrap a tool execution so mods see (and may rewrite or refuse) the call. exec() performs it; returns the tool's text.
  async toolCall(name: string, input: any, toolUseId: string, exec: (input: any) => Promise<string>, agentId?: string, exclude?: string): Promise<string> {
    if (!this.hasHook('tool.call')) return exec(input)
    const ranBox: { current: { text?: string; error?: any } | null } = { current: null }
    const e = { tool: name, tool_use_id: toolUseId, ...input, ...(agentId ? { agentId } : {}) }
    const r = await this.raise('tool.call', e, async () => {
      try {
        const out = String(await exec(input))
        ranBox.current = { text: out }
        return { result: this.toolResultFor(name, input, out), text: out }
      } catch (err) {
        ranBox.current = { error: err }
        const message = String(err instanceof Error ? err.message : err)
        return { isError: true, result: { error: message }, text: 'ERROR: ' + message }
      }
    }, { timeoutMs: 20000, exclude })
    if (r && r.deny) throw new Error(String(r.deny))
    if (ranBox.current?.error) throw ranBox.current.error
    // Prefer the result the mods returned when they rewrote it (e.g. Input Router's notes); otherwise the tool's text.
    const rewritten = this.toolResultText(r)
    if (ranBox.current) return this.appendCtx(rewritten !== null ? rewritten : (ranBox.current.text as string), r)
    return this.appendCtx(rewritten !== null ? rewritten : '', r)
  }
  async turnStart(info: any): Promise<void> { this.working = true; this.currentTurnId = String(info.turnId || ''); await Promise.race([this.raiseAll('turn.start', info), new Promise((r) => setTimeout(r, 2000))]); this.dirty() }
  setPromptBox(detail: any): void {
    this.promptBoxMounted = detail?.mounted !== false
    this.promptText = this.promptBoxMounted ? String(detail?.text || '') : ''
    this.promptCursor = this.promptBoxMounted ? Number(detail?.cursor || 0) : 0
  }
  async turnComplete(info: any): Promise<void> {
    this.working = false
    if (!info.agentId && this.currentTurnId && String(info.turnId || '') === this.currentTurnId) this.currentTurnId = ''
    let input = info
    const key = `${info.turnId || ''}|${info.agentId || ''}`
    const acc = this.stepUsage.get(key)
    if (acc) { this.stepUsage.delete(key); if (!input.usage) input = { ...info, usage: { ...acc } } }
    if (info.agentId) { const a = this.agents.get(String(info.agentId)); if (a) a.status = info.isAborted ? 'killed' : info.reason === 'error' || info.reason === 'refusal' ? 'failed' : 'completed' }
    if (!info.agentId && Array.isArray(info.messages)) {
      // Snapshot the finished turn's transcript for $.model.fork / $.session.messages: the renderer's
      // persisted copy races the fork (it is saved on 'done', the fork runs on turn.complete).
      this.transcript = { convId: this.session.convId, messages: (info.messages as any[]).map((m) => ({ ...m })) }
      const { messages: _drop, ...rest } = input as any
      input = rest
    }
    await this.raise('turn.complete', input, async () => ({}))
    if (!info.agentId) await this.raiseMeasure().catch(() => undefined)
    this.dirty()
  }
  async turnStep(info: any, exec: () => Promise<any>): Promise<any> {
    return this.raise('turn.step', info, async () => {
      const usage = normalizeUsage(await exec())
      const key = `${info.turnId || ''}|${info.agentId || ''}`
      const acc = this.stepUsage.get(key) || { ...ZERO_USAGE }
      acc.input_tokens += usage.input_tokens; acc.output_tokens += usage.output_tokens; acc.cache_read_input_tokens += usage.cache_read_input_tokens; acc.cache_creation_input_tokens += usage.cache_creation_input_tokens
      this.stepUsage.set(key, acc)
      if (!info.agentId) this.lastContextTokens = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
      return { usage }
    })
  }
  // The engine raises agent.spawn when a subagent starts; the bottom of the chain answers with its id and model.
  async agentSpawn(info: any): Promise<any> {
    const r = await this.raise('agent.spawn', info, async (e) => ({ ...e }))
    if (r?.deny) return r
    const id = String(r?.agentId || info.agentId || '')
    if (id) this.agents.set(id, { id, description: String(r.description || info.description || ''), type: String(r.subagentType || info.subagentType || info.type || 'subagent'), status: 'running', model: String(r.model || info.model || '') })
    this.dirty()
    return r || { agentId: id }
  }
  private offerProvider(def: any): { plugin: string; tier: string } {
    return def?.source === 'builtin' ? { plugin: 'engine', tier: 'core' } : { plugin: 'engine', tier: 'community' }
  }
  private offerSource(def: any): string { return def?.source === 'builtin' ? 'built-in' : String(def?.source || 'user') }
  async agentOffer(info: any): Promise<any> {
    const r = await this.raise('agent.offer', info, async () => ({ isOffered: true }))
    return r && typeof r.isOffered === 'boolean' ? r : { isOffered: true }
  }
  async agentOfferList(defs: any[]): Promise<string[]> {
    if (!this.hasHook('agent.offer')) return defs.map((d) => d.name)
    const offered: string[] = []
    for (const d of defs) {
      const r = await this.agentOffer({ agent: d.name, description: d.description || '', source: this.offerSource(d), provider: this.offerProvider(d) }).catch(() => ({ isOffered: true }))
      if (r?.isOffered !== false) offered.push(d.name)
    }
    return offered
  }
  customAgentDefs(): any[] {
    const seen = new Set<string>(); const out: any[] = []
    for (const spec of this.customAgents.values()) {
      const full = spec.fullName || spec.name
      if (!full || seen.has(full)) continue
      seen.add(full)
      out.push({
        name: full,
        description: String(spec.description || ''),
        tools: Array.isArray(spec.tools) && spec.tools.length ? [...spec.tools] : 'all',
        disallowedTools: Array.isArray(spec.disallowedTools) ? [...spec.disallowedTools] : undefined,
        model: spec.model && spec.model !== 'inherit' ? String(spec.model) : undefined,
        permissionMode: spec.permissionMode,
        systemPrompt: String(spec.prompt || ''),
        source: 'plugin',
        maxTurns: typeof spec.maxTurns === 'number' ? spec.maxTurns : undefined,
        initialPrompt: spec.initialPrompt ? String(spec.initialPrompt) : undefined,
        background: spec.background === true ? true : undefined,
        omitClaudeMd: spec.omitClaudeMd === true ? true : undefined,
      })
    }
    return out
  }

  // ---------- session.append / session.compact / session.measure / engine.create ----------
  async sessionAppend(info: any, exec: () => Promise<any>): Promise<any> { return this.raise('session.append', info, exec) }
  async sessionCompact(info: any, exec: () => Promise<any>): Promise<any> {
    const r = await this.raise('session.compact', info, exec)
    // The measured context size is stale once earlier turns are summarised: reset it to the post-compact estimate
    // so mods (token counter) and the context pill drop immediately instead of at the next completed turn.
    if (r && typeof r.tokensAfter === 'number' && !info?.agentId) {
      this.lastContextTokens = Math.max(1, r.tokensAfter)
      void this.raiseMeasure().catch(() => undefined)
      this.dirty()
    }
    return r
  }
  usageNow(): any {
    const u = this.env.sessionUsage(this.session.convId) || {}
    if (this.lastContextTokens > 0 && u.context) { const window = u.context.window || 200000; u.context = { tokens: this.lastContextTokens, window, percent: Math.round((this.lastContextTokens / window) * 100) } }
    return u
  }
  async raiseMeasure(): Promise<void> {
    if (!this.hasHook('session.measure')) return
    const u = this.usageNow()
    await this.raise('session.measure', { context: u.context, cost: u.cost }, async () => ({}))
  }
  // engine.create: mods augment the built engine object with namespaces (e.g. skins adds $.skins);
  // the host records the names and proxies "<ns>.<method>(...)" calls back as events in the owner's worker.
  invalidateEngine(): void { this.enginePromise = null; this.extensions.clear() }
  buildEngine(): Promise<void> {
    if (this.enginePromise) return this.enginePromise
    this.enginePromise = (async () => {
      try {
        const r = await this.raise('engine.create', {}, async () => ({}))
        if (r && typeof r === 'object') for (const k of Object.keys(r)) this.extensions.add(k)
      } catch { /* ignore */ }
      const names = [...this.extensions]
      for (const m of this.running()) { try { m.worker?.postMessage({ t: 'extensions', names }) } catch { /* ignore */ } }
      this.dirty()
    })()
    return this.enginePromise
  }
  customAgent(name: string): any { return this.customAgents.get(name) }

  // ---------- mod tools ----------
  toolDefs(): Array<{ name: string; description: string; input_schema: any }> {
    const out: Array<{ name: string; description: string; input_schema: any }> = []
    for (const m of this.running()) for (const [n, spec] of m.tools) out.push({ name: `mcp__${m.name}__${n}`, description: String(spec.description || '').slice(0, 1000), input_schema: spec.inputSchema && typeof spec.inputSchema === 'object' ? spec.inputSchema : { type: 'object', properties: {} } })
    return out
  }
  isModTool(full: string): boolean { const [, plugin, ...rest] = String(full).split('__'); return !!(plugin && this.mods.get(plugin)?.tools.has(rest.join('__'))) }
  async callModTool(full: string, input: any, toolUseId: string, agentId?: string): Promise<string> {
    const r = await this.raise('tool.call', { tool: full, tool_use_id: toolUseId, ...input, ...(agentId ? { agentId } : {}) }, async () => ({ isError: true, result: 'This tool has no handler.', text: 'This tool has no handler.' }), { timeoutMs: 30000 })
    if (r?.deny) throw new Error(String(r.deny))
    const extracted = this.toolResultText(r)
    const fallback = r?.result !== undefined ? JSON.stringify(r.result) : ''
    const text = this.appendCtx(extracted !== null ? extracted : String(fallback), r)
    return r?.isError ? 'ERROR: ' + text : text
  }

  // ---------- UI ----------
  dirty(): void { if (this.dirtyTimer) clearTimeout(this.dirtyTimer); this.dirtyTimer = setTimeout(() => { try { this.env?.push('mods:dirty', this.info()) } catch { /* ignore */ } }, 80) }
  info(): ModsUiInfo {
    return {
      working: this.working,
      band: this.hasHook('ui.render', (h) => h.matcher?.component === 'AbovePrompt'),
      messageHooks: this.hasHook('ui.render', (h) => ['UserMessage', 'AssistantMessage', 'ToolUse', 'ToolResult', 'ToolGroup', 'CommandOutput'].includes(h.matcher?.component)),
      panes: [...this.panes].map(([id, p]) => ({ id, plugin: p.plugin, title: p.title })),
      status: [...this.statusLines].map(([plugin, text]) => ({ plugin, text })),
      commands: [...this.commands.values()].map((c) => ({ name: c.name, description: c.description, plugin: c.plugin, argumentHint: c.argumentHint || '' })),
      extensions: [...this.extensions],
    }
  }
  async render(component: string, requestId?: string, props?: any): Promise<any> {
    const input = { surface: 'desktop', component, requestId: requestId || component, viewport: { columns: 120, rows: 40 }, props: props || {} }
    try { return await this.raise('ui.render', input, async (e) => ({ type: 'engine', props: e.props }), { timeoutMs: 8000 }) } catch { return { type: 'engine', props: input.props } }
  }
  closePane(id: string): void { if (this.panes.delete(String(id))) void this.raiseAll('ui.close', { id: String(id), origin: 'person' }); this.dirty() }
  async press(a: { plugin: string; handle: number; element?: any; component?: string; requestId?: string; text?: string; value?: any }): Promise<any> {
    const { plugin, handle, element, component, requestId, text, value } = a
    const rec = this.mods.get(plugin); if (!rec || rec.status !== 'running') return { error: 'That mod is not running.' }
    const arg = { plugin, element, component, requestId, surface: 'desktop', ...(text !== undefined ? { text } : {}), ...(value !== undefined ? { value } : {}) }
    const core = (e: any) => new Promise<any>((resolve) => { const id = ++rec.seq; rec.pressWait.set(id, (m: any) => resolve({ element: e.element, error: m.error })); rec.worker?.postMessage({ t: 'press', id, handle, arg: { ...arg, element: e.element } }) })
    const r = await this.raise('ui.press', { plugin, element, component, requestId, surface: 'desktop' }, core, { timeoutMs: 120000 })
    this.dirty(); return r || {}
  }

  // ---------- shared mod home ----------
  // Mods find the shared home (switches.json, the /mods list, open requests) by cutting their own root at "/.claude/".
  // A mod in Nimbus's folder would cut at nothing, so it sees itself at ~/.claude/mods/<folder> instead; the paths
  // below map that view back to the real folder, and map switches.json / .open-* to ~/.nimbus/mods so Nimbus's
  // switches stay separate from Claude Code's. Likewise ~/.claude/mods-data (mod settings) maps to
  // ~/.nimbus/mods-data and ~/.claude/mods-logs to ~/.nimbus/mods-logs. Nothing is written to ~/.claude by a
  // Nimbus/GrizzyCode mod; a genuine Claude Code mod keeps its real paths.
  pluginRoot(m: ModRecord): string { return m.source === 'Claude Code' || m.native ? m.root : path.join(CC_MODS, path.basename(m.root)) }
  nativeFolders(dir: string): string[] {
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && (fs.existsSync(path.join(dir, d.name, 'plugin.json')) || fs.existsSync(path.join(dir, d.name, '.claude-plugin', 'plugin.json'))))
        .map((d) => d.name)
    } catch { return [] }
  }
  mapPath(p: string, exactModsDir = false): string {
    p = String(p)
    if (p === CC_MODS_DATA || p.startsWith(CC_MODS_DATA + path.sep)) return path.join(NATIVE_DATA, p.slice(CC_MODS_DATA.length))
    if (p === CC_MODS_LOGS || p.startsWith(CC_MODS_LOGS + path.sep)) return path.join(NATIVE_LOGS, p.slice(CC_MODS_LOGS.length))
    if (p === CC_MODS_STATE || p.startsWith(CC_MODS_STATE + path.sep)) return path.join(NATIVE_STATE, p.slice(CC_MODS_STATE.length))
    if (p === CC_HANDOFFS || p.startsWith(CC_HANDOFFS + path.sep)) return path.join(NATIVE_HANDOFFS, p.slice(CC_HANDOFFS.length))
    if (p === CC_MODS) return exactModsDir ? NATIVE_DIR : p
    if (!p.startsWith(CC_MODS + path.sep)) return p
    const rest = p.slice(CC_MODS.length + 1), name = rest.split(path.sep)[0]
    if (name === 'switches.json' || name.startsWith('.open-')) return path.join(NATIVE_DIR, rest) // Nimbus keeps its own switches and open requests
    if (!name || fs.existsSync(path.join(CC_MODS, name))) return p
    if (this.nativeFolders(NATIVE_DIR).includes(name)) return path.join(NATIVE_DIR, rest)
    if (this.nativeFolders(GRIZZY_DIR).includes(name)) return path.join(GRIZZY_DIR, rest)
    return p
  }
  listDir(p: string): Array<{ name: string; kind: string; size: number; mtimeMs: number; isLink: boolean }> {
    const real = this.mapPath(p); let out: fs.Dirent[] = []
    try { out = fs.readdirSync(real, { withFileTypes: true }) } catch (e) { if (path.resolve(real) !== CC_MODS) throw e }
    const rows = out.map((d) => {
      let st: any = {}
      try { st = fs.statSync(path.join(real, d.name)) } catch { /* ignore */ }
      return { name: d.name, kind: d.isDirectory() || (d.isSymbolicLink() && st.isDirectory?.()) ? 'dir' : d.isFile() ? 'file' : 'other', size: st.size || 0, mtimeMs: st.mtimeMs || 0, isLink: d.isSymbolicLink() }
    })
    if (path.resolve(real) === CC_MODS) {
      for (const n of [...this.nativeFolders(NATIVE_DIR), ...this.nativeFolders(GRIZZY_DIR)]) if (!rows.some((r) => r.name === n)) rows.push({ name: n, kind: 'dir', size: 0, mtimeMs: 0, isLink: true })
    }
    return rows
  }

  // ---------- services behind `$` ----------
  async onRpc(rec: RunningMod, msg: any): Promise<void> {
    const reply = (value: any, error?: string): void => { if (msg.id) { try { rec.worker?.postMessage({ t: 'ret', id: msg.id, value, error }) } catch { /* ignore */ } } }
    rec.rpcCount++
    try { reply(await this.service(rec, msg.noun, msg.method, msg.args || [])) } catch (e) { reply(undefined, String((e as any)?.message || e)) } finally { rec.rpcCount-- }
  }
  convRows(): Array<{ role: string; text: string; toolUses: any[]; toolResults?: any[] }> {
    const c = this.session.convId ? this.env.getConversation(this.session.convId) : null
    if (!c && this.transcript && this.transcript.convId === this.session.convId) {
      return (this.transcript.messages as any[]).map((m: any) => m.role === 'tool'
        ? { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: m.toolCallId || '', text: String(m.content || ''), isError: !!m.isError }] }
        : { role: m.role, text: String(m.content || ''), toolUses: (m.toolCalls || []).filter((t: any) => t && t.name).map((b: any) => ({ tool_use_id: b.id, tool: b.name, input: b.input || {} })) })
    }
    if (!c) return []
    const rows: Array<{ role: string; text: string; toolUses: any[]; toolResults?: any[] }> = []
    for (const m of c.messages || []) {
      if (m.role === 'tool') {
        rows.push({ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: m.toolCallId || '', text: String(m.content || ''), isError: !!(m as any).isError }] })
        continue
      }
      const uses = (m.toolCalls || []).filter((t) => t && t.name).map((b) => ({ tool_use_id: b.id, tool: b.name, input: b.input || {} }))
      rows.push({ role: m.role, text: String(m.content || ''), toolUses: uses })
    }
    return rows
  }
  stKey(rec: RunningMod, ref: any): string { return `${this.session.convId || '_'}|${ref.plugin || rec.name}|${ref.key}|${ref.id || ''}` }
  async service(rec: RunningMod, noun: string, method: string, a: any[]): Promise<any> {
    const k = `${noun}.${method}`
    switch (k) {
      // display
      case 'ui.status': if (a[0]) this.statusLines.set(rec.name, String(a[0]).slice(0, 2000)); else this.statusLines.delete(rec.name); this.dirty(); return undefined
      case 'ui.toast': this.env.push('mods:toast', { plugin: rec.name, text: String(a[0] || '').slice(0, 2000), timeoutMs: a[1]?.timeoutMs }); return undefined
      case 'ui.log': if (a[1]?.to === 'debug') this.log(`mod ${rec.name}: ${a[0]}`); else this.env.push('mods:log', { plugin: rec.name, text: String(a[0] || '').slice(0, 4000) }); return undefined
      case 'ui.invalidate': this.dirty(); return undefined
      case 'ui.ask': return this.env.ask({ plugin: rec.name, question: String(a[0] || ''), options: Array.isArray(a[1]) ? a[1] : a[1]?.options || [], header: a[1]?.header, multiSelect: !!a[1]?.multiSelect })
      case 'ui.notify': return this.env.notify(rec.name, String(a[0] || ''), a[1]?.title)
      case 'ui.open': { const p = a[0] || {}; if (!p.id) throw new Error('ui.open needs an id'); this.panes.set(String(p.id), { plugin: rec.name, title: String(p.title || p.id) }); this.env.push('mods:openPane', { id: String(p.id) }); this.dirty(); return { isPlaced: true } }
      case 'ui.close': { const id = String(a[0]?.id || ''); const had = this.panes.delete(id); if (had) void this.raiseAll('ui.close', { id, origin: 'plugin' }); this.dirty(); return undefined }
      case 'ui.panes': return [...this.panes].map(([id, p]) => ({ id, title: p.title, isShown: true, isFocused: false, isPlaced: true }))
      case 'ui.mount': {
        const req = a[0] || {}
        const id = String(req.id || `${rec.name}:${++this.mountSeq}`)
        const tree = await this.render(String(req.component || 'Pane'), String(req.requestId || req.plugin || rec.name), req.props || {})
        return { id, component: req.component, surface: req.surface, tree }
      }
      case 'turn.abort': {
        const req = a[0] || {}; const turnId = String(req.turnId || '')
        if (!this.currentTurnId || turnId !== this.currentTurnId) throw new Error(`turn.abort: turn ${turnId || '(none)'} is not the running turn (${this.currentTurnId || 'none'})`)
        await this.raise('turn.abort', { turnId }, async () => { if (this.env.abortTurn) await this.env.abortTurn(this.session.convId); return {} }, { exclude: rec.name })
        return {}
      }
      case 'ui.scroll': case 'ui.focus': case 'ui.copy': case 'ui.view': case 'ui.blit': return {}
      // prompt.*: hand text back to the app's composer. submit sends it as the user's next message, fill only places it there.
      case 'prompt.submit': {
        const req = a[0] || {}
        const text = String(req.text ?? (typeof a[0] === 'string' ? a[0] : '') ?? '')
        if (!text.trim()) return { text: '', isSent: false }
        const r = await this.raise('prompt.submit', { text, wait: false, origin: { kind: 'plugin', name: rec.name } }, async (e) => ({ text: e.text }), { exclude: rec.name })
        if (r && r.drop !== undefined) return { text: typeof r.text === 'string' ? r.text : text, isSent: false, drop: r.drop }
        const finalText = typeof r?.text === 'string' ? r.text : text
        this.env.push('mods:sendPrompt', { convId: this.session.convId, text: finalText })
        return { text: finalText, isSent: true, ...(r?.context ? { context: r.context } : {}) }
      }
      case 'prompt.fill': {
        const req = a[0] || {}
        const text = String(req.text ?? '')
        const mode = String(req.mode || 'replace')
        return this.raise('prompt.fill', { text, mode, origin: { kind: 'plugin', name: rec.name } }, async (e) => {
          if (!this.promptBoxMounted) return { isFilled: false, text: this.promptText, cursor: this.promptCursor }
          const m = String(e.mode || 'replace'); const t = String(e.text || '')
          this.env.push('mods:prefill', { convId: this.session.convId, text: t, mode: m })
          const next = m === 'append' ? this.promptText + t : m === 'insert' ? this.promptText.slice(0, this.promptCursor) + t + this.promptText.slice(this.promptCursor) : t
          return { isFilled: true, text: next, cursor: m === 'insert' ? this.promptCursor + t.length : next.length }
        }, { exclude: rec.name })
      }
      case 'prompt.read': return { text: this.promptBoxMounted ? this.promptText : '', cursor: this.promptBoxMounted ? this.promptCursor : 0 }
      case 'prompt.suggest': {
        const req = a[0] || {}
        const text = String(req.text ?? '')
        return this.raise('prompt.suggest', { text, origin: { kind: 'plugin', name: rec.name } }, async () => {
          if (!text.trim() || this.promptText || this.working || !this.promptBoxMounted) return { isShown: false }
          this.env.push('mods:suggest', { convId: this.session.convId, text })
          return { isShown: true }
        }, { exclude: rec.name })
      }
      case 'prompt.compose': {
        const args = (a[0] && typeof a[0] === 'object') ? a[0] : {}
        const model = String(args.model || args.promptModel || this.env.getSettings().model || '')
        const r = await this.raise('prompt.compose', { model, promptModel: model, surfaces: args.surfaces || ['desktop'], tools: args.tools || [], outputStyle: args.outputStyle ?? null, traits: args.traits || [] }, async () => ({ sections: [] }), { exclude: rec.name })
        return { sections: (Array.isArray(r?.sections) ? r.sections : []).filter((s: any) => s && typeof s.text === 'string') }
      }
      case 'session.send': {
        const text = String(a[0]?.text ?? (typeof a[0] === 'string' ? a[0] : '') ?? '')
        if (!text.trim()) return { isSent: false, reason: 'empty' }
        this.env.push('mods:sendPrompt', { convId: this.session.convId, text })
        return { isSent: true }
      }
      case 'ui.selection': return undefined
      // session
      case 'session.id': return this.session.convId || 'nimbus'
      case 'session.cwd': case 'session.root': return this.session.cwd || HOME
      case 'session.model': return this.env.getSettings().model
      case 'session.turns': return this.convRows().filter((r) => r.role === 'user' && r.text).length
      case 'session.messages': return this.convRows()
      case 'session.repo': return null
      case 'session.surfaces': return ['desktop']
      case 'session.surface': return 'desktop'
      case 'session.version': return { version: this.env.version(), build: 'Nimbus' }
      case 'session.usage': return this.usageNow()
      case 'session.append': {
        const req = a[0] || {}
        const message = req.message || { role: req.role || 'user', content: req.content ?? req.text ?? '' }
        return this.raise('session.append', { door: String(req.door || 'mod'), message }, async () => {
          const stored = this.env.appendMessage ? await this.env.appendMessage(this.session.convId, message) : null
          return stored || { uuid: '' }
        })
      }
      case 'session.compact': {
        const req = a[0] || {}
        return this.raise('session.compact', { trigger: String(req.trigger || 'manual') }, async () => {
          const r = this.env.compactSession ? await this.env.compactSession(this.session.convId) : { compacted: false }
          return r?.compacted ? { tokensBefore: req.tokensBefore ?? null, tokensAfter: req.tokensAfter ?? null } : { skip: true }
        })
      }
      case 'session.identity': return { name: this.env.getSettings().displayName || '', email: '' }
      case 'session.authorize': return { isAuthorized: true }
      // model
      case 'model.complete': return this.env.modelComplete(a[0] || {})
      case 'model.fork': return this.env.modelFork(this.session.convId, a[0] || {}, this.transcript && this.transcript.convId === this.session.convId ? this.transcript.messages : undefined)
      case 'model.classify': return this.env.modelClassify(String(a[0] || ''), a[1] || [], a[2])
      case 'config.list': return this.env.configRows ? this.env.configRows() : []
      case 'config.set': {
        const row = a[0] || {}; const key = String(row.key || ''), value = row.value
        return this.raise('config.set', { key, value }, async () => {
          const r = this.env.configSet ? await this.env.configSet(key, value) : { isApplied: false }
          const applied = !(r && r.isApplied === false)
          return applied ? { key, value, isApplied: true } : { key, value, isApplied: false, deny: String(r?.error || r?.deny || 'Config write was refused.') }
        })
      }
      case 'tool.check': {
        const req = a[0] || {}; const tool = String(req.tool || req.name || ''); const input = req.input || {}
        return this.raise('tool.check', { tool, input, origin: { kind: 'plugin', name: rec.name } }, async () => {
          if (!this.env.toolCheck) return { decision: 'ask', reason: 'tool check unavailable' }
          try { return await this.env.toolCheck(tool, input, this.session.cwd || HOME) } catch (e) { return { decision: 'ask', reason: String((e as any)?.message || e) } }
        }, { exclude: rec.name })
      }
      case 'tool.call': {
        const req = a[0] || {}; const toolName = String(req.tool || req.name || '')
        const toolInput: any = (req.input && typeof req.input === 'object') ? { ...req.input } : { ...req }
        delete toolInput.tool; delete toolInput.name; delete toolInput.tool_use_id; delete toolInput.input
        const toolUseId = String(req.tool_use_id || `modcall_${(++this.mountSeq).toString(36)}`)
        const out = await this.toolCall(toolName, toolInput, toolUseId, async (inp) => {
          if (!this.env.toolCall) throw new Error('$.tool.call is not available in Nimbus')
          const r = await this.env.toolCall(this.session.convId, toolName, inp)
          if (r?.isError) throw new Error(String(r.text || r.output || 'Tool call failed'))
          return String(r?.text ?? r?.output ?? '')
        }, undefined, rec.name)
        return { text: out }
      }
      case 'http.fetch': {
        const arg = a[0] || {}
        const url = typeof arg === 'string' ? arg : String(arg.url || '')
        if (!url) throw new Error('http.fetch needs a url')
        const res = await fetch(url, { method: typeof arg === 'string' ? undefined : arg.method, headers: typeof arg === 'string' ? undefined : arg.headers, body: typeof arg === 'string' ? undefined : arg.body, signal: AbortSignal.timeout(30000) })
        const text = (await res.text()).slice(0, 2_000_000)
        return { ok: res.ok, status: res.status, statusText: res.statusText, text }
      }
      // tools and commands
      case 'tool.register': { const s = a[0] || {}; if (!/^[A-Za-z0-9_-]{1,40}$/.test(s.name || '')) throw new Error('tool names are letters, digits, _ and -'); rec.tools.set(s.name, s); return { name: `mcp__${rec.name}__${s.name}` } }
      case 'tool.list': return [...this.env.builtinToolNames().map((n) => ({ name: n, description: '', mcp: false })), ...this.toolDefs().map((t) => ({ name: t.name, description: t.description, mcp: true }))]
      case 'command.register': { const s = a[0] || {}; if (!/^[A-Za-z0-9_-]{1,40}$/.test(s.name || '')) throw new Error('command names are letters, digits, _ and -'); this.commands.set(`${rec.name}:${s.name}`, { ...s, plugin: rec.name }); this.dirty(); return {} }
      case 'command.list': return [...this.env.builtinCommands(), ...[...this.commands.values()].map((c) => ({ name: c.name, description: c.description, source: 'plugin', plugin: c.plugin }))]
      case 'command.run': { const r = a[0] || {}; return this.commandRun(String(r.plugin || ''), String(r.name || r.command || ''), String(r.args || '')) }
      case 'agent.list': return [...this.agents.values()].map((a) => ({ ...a }))
      case 'agent.spawn': {
        if (!this.env.spawnAgent) throw new Error('$.agent.spawn is not available in Nimbus')
        return this.env.spawnAgent(this.session.convId, a[0] || {})
      }
      case 'agent.register': {
        const s = a[0] || {}; const short = String(s.name || '')
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(short)) throw new Error('agent.register: name must be 1-64 letters, digits, _ or -')
        if (!String(s.description || '').trim()) throw new Error('agent.register: description is required')
        if (!String(s.prompt || '').trim()) throw new Error('agent.register: prompt is required')
        const fullName = rec.name + ':' + short
        const spec: any = { ...s, name: short, fullName, plugin: rec.name }
        const r = await this.raise('agent.register', { agent: fullName, ...spec }, async () => {
          this.customAgents.set(fullName, spec); this.customAgents.set(short, spec); this.dirty()
          return { agent: fullName }
        }, { exclude: rec.name })
        if (r?.deny) throw new Error(String(r.deny))
        return r && typeof r === 'object' && 'agent' in r ? r : { agent: fullName }
      }
      case 'engine.call': {
        const extName = String(a[0] || ''), method = String(a[1] || ''), callArgs = Array.isArray(a[2]) ? a[2] : []
        if (!extName || !method) throw new Error('engine.call needs a namespace and method')
        await this.buildEngine()
        const r = await this.raise(`${extName}.${method}`, callArgs[0] ?? {}, async () => ({ value: undefined }))
        return r && typeof r === 'object' && 'value' in r ? r.value : r
      }
      // files
      case 'fs.read': return fs.readFileSync(this.mapPath(a[0]), 'utf8')
      case 'fs.write': { const p = this.mapPath(a[0]); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, String(a[1] ?? '')); return undefined }
      case 'fs.exists': return fs.existsSync(this.mapPath(a[0]))
      case 'fs.list': return this.listDir(String(a[0] || this.session.cwd || '.'))
      case 'fs.stat': { const p = this.mapPath(a[0]); const l = fs.lstatSync(p), s = fs.statSync(p); return { kind: s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other', size: s.size, mtimeMs: s.mtimeMs, isLink: l.isSymbolicLink() } }
      case 'fs.ancestors': { let d = path.resolve(this.mapPath(String(a[0] || this.session.cwd || '.'))); const out: string[] = []; for (let i = 0; i < 64; i++) { out.push(d); const parent = path.dirname(d); if (parent === d) break; d = parent } return out }
      // storage
      case 'store.get': return this.storeRead()[rec.name]?.[String(a[0])]
      case 'store.set': { const s = this.storeRead(); (s[rec.name] ||= {})[String(a[0])] = a[1]; this.storeWrite(s); return undefined }
      case 'store.delete': { const s = this.storeRead(); delete s[rec.name]?.[String(a[0])]; this.storeWrite(s); return undefined }
      case 'store.keys': return Object.keys(this.storeRead()[rec.name] || {})
      case 'state.get': { const v = this.state.get(this.stKey(rec, a[0] || {})); return { value: v?.value, version: v?.version || 0 } }
      case 'state.set': { const key = this.stKey(rec, a[0] || {}); const cur = this.state.get(key); if (a[2]?.ifVersion !== undefined && (cur?.version || 0) !== a[2].ifVersion) return { isApplied: false, version: cur?.version || 0 }; const next = { value: a[1], version: (cur?.version || 0) + 1 }; this.state.set(key, next); this.dirty(); return { isApplied: true, version: next.version } }
      // environment
      case 'env.get': { const k = String(a[0]); return process.env[k] ?? (k.startsWith('NIMBUS_') ? process.env[k.replace('NIMBUS_', 'CLAUDE_CODE_')] : undefined) }
      case 'env.set': { const k = String(a[0]); if (a[1] === undefined) delete process.env[k]; else process.env[k] = String(a[1]); return undefined }
      case 'settings.read': return this.env.settingsRead ? this.env.settingsRead() : {}
      case 'process.run': return this.run(a[0], a[1] || {})
      case 'mcp.call': return { text: await this.env.mcpCall(String(a[0]), String(a[1]), a[2] || {}) }
      case 'audio.play': case 'audio.speak': return {}
      default: throw new Error(`$.${noun}.${method} is not available in Nimbus`)
    }
  }
  storeFile(): string { return path.join(this.env.root(), 'mods-store.json') }
  storeRead(): Record<string, Record<string, any>> { return this.readJson(this.storeFile()) || {} }
  storeWrite(s: Record<string, Record<string, any>>): void { fs.mkdirSync(this.env.root(), { recursive: true }); fs.writeFileSync(this.storeFile(), JSON.stringify(s)) }
  run(argv: any, init: any): Promise<any> {
    return new Promise((resolve) => {
      if (Array.isArray(argv)) argv = argv.map((x: any) => (typeof x === 'string' ? this.mapPath(x, true) : x))
      if (init.cwd) init = { ...init, cwd: this.mapPath(init.cwd) }
      if (!Array.isArray(argv) || !argv.length || argv.some((x: any) => typeof x !== 'string')) return resolve({ exitCode: 127, stdout: '', stderr: 'process.run needs an argv array of strings', isStdoutTruncated: false, isStderrTruncated: false })
      const cap = 8 * 1024 * 1024; let out = '', err = '', tOut = false, tErr = false, done = false
      const env = { ...process.env, ...(init.env || {}), PATH: this.env.fullPath() }
      let p: any
      try { p = spawn(argv[0], argv.slice(1), { cwd: init.cwd || this.session.cwd || HOME, env }) }
      catch (e) { return resolve({ exitCode: 127, stdout: '', stderr: String(e instanceof Error ? e.message : e), isStdoutTruncated: false, isStderrTruncated: false }) }
      const finish = (code: number | null): void => { if (done) return; done = true; clearTimeout(t); resolve({ exitCode: code ?? 1, stdout: out, stderr: err, isStdoutTruncated: tOut, isStderrTruncated: tErr }) }
      const t = setTimeout(() => { try { p.kill('SIGKILL') } catch { /* ignore */ } err += '\n[timed out]'; finish(124) }, init.timeoutMs || 120000)
      p.stdout.on('data', (d: any) => { if (out.length < cap) out += d; else tOut = true })
      p.stderr.on('data', (d: any) => { if (err.length < cap) err += d; else tErr = true })
      p.on('error', (e: Error) => { err += String(e.message); finish(127) })
      p.on('close', finish)
      p.stdin.on('error', () => { /* ignore */ }); p.stdin.end(typeof init.stdin === 'string' ? init.stdin : '')
    })
  }
}

export const modHost = new ModHost()