// MCP client behind a transport interface: stdio, streamable HTTP, legacy SSE. No electron imports.
// Supports tools/resources/prompts, async tasks (tasks/get|result polling), elicitation and sampling
// (when a run handler is installed by the host), and a per-server notification ring buffer.
import { createHash, randomUUID } from 'crypto'
import { setTimeout as delay } from 'timers/promises'
import os from 'os'
import fs from 'fs'
import path from 'path'
import { restrictedCommand, sandboxEnv, sandboxTemp } from './sandbox'
import { spawn, type ChildProcess } from 'child_process'
import type { McpServerConfig, McpServerState } from '../../shared/types'
import type { McpEventRecord, McpHost, McpTaskInfo, McpToolBinding, ToolDef } from './types'
import { CalendarClient, DocsClient, DriveClient, GmailClient, SheetsClient, credentialOf, type GoogleCreds, type GoogleEndpoints, type GoogleKind, type GoogleTokenStore } from './google'
import { childEnv } from './env'
import { resolveConnectorConfig } from '../services/connectors'
import { spawnNodeScript } from '../services/nodeRunner'

const PROTOCOL = '2024-11-05'
const EVENT_BUFFER_MAX = 200
const CATALOG_EVENTS = new Set(['notifications/tools/list_changed', 'notifications/prompts/list_changed', 'notifications/resources/list_changed'])
type EventListener = (event: McpEventRecord, owner?: McpManager) => void
function metadataOnly({ server, method, at }: McpEventRecord): McpEventRecord {
  return { server, method, at }
}

interface RawTool { name: string; description?: string; inputSchema?: Record<string, unknown> }
interface RawPrompt { name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }

function san(s: string): string { return s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'x' }

// ------------------------------------------------------------------ transports
export interface McpTransport {
  send(obj: any, signal?: AbortSignal): void
  close(): void
  onMessage: ((msg: any, origin?: number) => void) | null
  onExit: ((why: string) => void) | null
  stderrTail(): string
}

/** If cfg is a Node/Electron-as-node stdio server, return [scriptPath, ...args] to run in an Electron utilityProcess. */
function nodeServerArgs(cfg: McpServerConfig): string[] | null {
  const cmd = (cfg.command || '').trim()
  if (!cmd) return null
  const envFlag = Boolean(cfg.env && cfg.env.ELECTRON_RUN_AS_NODE)
  const isExecPath = cmd === process.execPath
  const looksNode = /(^|\/)(node|nodejs|electron|Electron)(\.exe)?$/i.test(cmd)
  if (!isExecPath && !(envFlag && looksNode)) return null
  const args = [...(cfg.args || [])].map(String)
  let i = 0
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '--') { i++; break }
    i++
  }
  if (i >= args.length) return null
  const script = args[i]
  if (!/\.(mjs|cjs|js)$/i.test(script)) return null
  return [script, ...args.slice(i + 1)]
}

const STDIO_ONLY = 'Sandboxing requires a local stdio MCP server; remote and built-in connectors are not supported.'

function startSandboxedServer(cfg: McpServerConfig): ChildProcess {
  if (cfg.url || (cfg.transport && cfg.transport !== 'stdio') || isGoogleServerId(cfg.id) || /^\s*nimbus:/i.test(cfg.command)) {
    throw new Error(STDIO_ONLY)
  }
  const temp = sandboxTemp()
  try {
    const cwd = cfg.cwd ? fs.realpathSync(cfg.cwd) : temp.dir
    if (!fs.statSync(cwd).isDirectory() || cwd === fs.realpathSync(os.homedir())) {
      throw new Error('Choose a dedicated sandbox server directory, not your home directory')
    }
    const env = sandboxEnv(temp.dir)
    // Only explicit server settings, never login-shell or ambient credentials.
    for (const [key, value] of Object.entries(cfg.env || {})) {
      if (/^[a-zA-Z_]\w*$/.test(key) && !/^(DYLD_|LD_|NODE_|ELECTRON_|__)/.test(key) && !(key in env)) env[key] = value
    }
    const command = cfg.command.trim()
    const executable = command.includes('/') ? path.resolve(cwd, command)
      : env.PATH!.split(':').map(dir => path.join(dir, command)).find(file => fs.existsSync(file))
    if (!executable) throw new Error('Sandbox requires a local executable and separate arguments')
    const reads = cfg.cwd ? [cwd] : []
    const script = cfg.args[0]
    if (!cfg.cwd && script && path.isAbsolute(script) && /\.(?:[cm]?js|py|rb|sh)$/i.test(script) && fs.lstatSync(script).isFile()) {
      reads.push(script)
    }
    if (executable === process.execPath && process.versions.electron) {
      throw new Error('Sandboxed MCP servers require a standalone runtime, not Electron')
    }
    const launch = restrictedCommand(executable, cfg.args, reads, [temp.dir])
    const proc = spawn(launch.bin, launch.args, { cwd, env, stdio: 'pipe', detached: true })
    proc.once('exit', temp.cleanup)
    proc.once('error', temp.cleanup)
    return proc
  } catch (error) {
    temp.cleanup()
    throw error
  }
}

export class StdioTransport implements McpTransport {
  onMessage: McpTransport['onMessage'] = null
  onExit: McpTransport['onExit'] = null
  private proc: ChildProcess | null = null
  private buf = ''
  private tail = ''
  constructor(private cfg: McpServerConfig) {}
  start(): void {
    const nodeArgs = nodeServerArgs(this.cfg)
    let proc: ChildProcess
    if (this.cfg.sandbox) {
      proc = startSandboxedServer(this.cfg)
    } else if (nodeArgs) {
      const env = childEnv(this.cfg.env || {})
      // Bundled connectors (nimbus:*), DXT/extension Node servers and configs pinned to process.execPath run
      // as a real Node.js utilityProcess; no ELECTRON_RUN_AS_NODE environment variable is needed.
      proc = spawnNodeScript(nodeArgs[0], nodeArgs.slice(1), { cwd: this.cfg.cwd || os.homedir(), env })
    } else {
      const env = childEnv(this.cfg.env || {})
      const argv = this.cfg.args.length === 0 && /\s/.test(this.cfg.command.trim()) ? ['-lc', this.cfg.command] : ['-lc', 'exec "$0" "$@"', this.cfg.command, ...this.cfg.args]
      // Restore ELECTRON_RUN_AS_NODE only for explicit non-Node-runner configs (ignored by a fused Electron binary).
      if (this.cfg.env && this.cfg.env.ELECTRON_RUN_AS_NODE) env.ELECTRON_RUN_AS_NODE = this.cfg.env.ELECTRON_RUN_AS_NODE
      proc = spawn('/bin/zsh', argv, { cwd: this.cfg.cwd || os.homedir(), env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    }
    this.proc = proc
    proc.stdout?.on('data', (d: Buffer) => this.onData(d.toString('utf8')))
    proc.stderr?.on('data', (d: Buffer) => { this.tail = (this.tail + d.toString('utf8')).slice(-2000) })
    proc.stdin?.on('error', () => undefined)
    proc.on('error', (e) => this.onExit?.('spawn failed: ' + e.message))
    proc.on('close', (code) => this.onExit?.('exited with code ' + code))
  }
  private onData(chunk: string): void {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (!line) continue
      try { this.onMessage?.(JSON.parse(line)) } catch { /* ignore */ }
    }
  }
  send(obj: any): void { try { this.proc?.stdin?.write(JSON.stringify(obj) + '\n') } catch { /* gone */ } }
  stderrTail(): string { return this.tail }
  close(): void {
    const p = this.proc
    if (!p) return
    try { if (p.pid) process.kill(-p.pid, 'SIGTERM') } catch { try { p.kill('SIGTERM') } catch { /* gone */ } }
    const pid = p.pid
    setTimeout(() => { try { if (pid) process.kill(-pid, 'SIGKILL') } catch { /* gone */ } }, 1500).unref()
    this.proc = null
  }
}

async function readSseStream(res: Response, onData: (data: string, event: string) => void): Promise<void> {
  if (!res.body) throw new Error('Missing SSE stream')
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      buf = (buf + dec.decode(item.value, { stream: true })).replace(/\r\n/g, '\n')
      let idx: number
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const lines = buf.slice(0, idx).split('\n')
        buf = buf.slice(idx + 2)
        const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim() || ''
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (data) onData(data, event)
      }
    }
  } finally { reader.releaseLock() }
}

export class HttpTransport implements McpTransport {
  onMessage: McpTransport['onMessage'] = null
  onExit: McpTransport['onExit'] = null
  private sessionId: string | null = null
  private protocolVersion: string | null = null
  private ac = new AbortController()
  private streamStarted = false
  constructor(private url: string, private headers: Record<string, string>, private legacySse: boolean) {}
  stderrTail(): string { return '' }
  setProtocolVersion(v: string): void { this.protocolVersion = v }
  private hdrs(jsonBody: boolean): Record<string, string> {
    const h: Record<string, string> = { ...(this.headers || {}) }
    if (jsonBody) h['content-type'] = 'application/json'
    h['accept'] = 'application/json, text/event-stream'
    if (this.protocolVersion) h['MCP-Protocol-Version'] = this.protocolVersion
    if (this.sessionId) h['mcp-session-id'] = this.sessionId
    return h
  }
  private endpoint?: Promise<string>
  private retry?: ReturnType<typeof setTimeout>
  private backoff = 500

  async start(): Promise<void> {
    if (this.ac.signal.aborted) return
    if (this.legacySse && !this.endpoint) {
      this.endpoint = new Promise<string>((resolve, reject) => {
        void this.openLegacyStream(resolve).catch(error => {
          reject(error)
          if (!this.ac.signal.aborted) this.onExit?.(String(error))
        })
        this.ac.signal.addEventListener('abort', () => reject(new Error('Transport closed')), { once: true })
      })
      void this.endpoint.catch(() => undefined)
    }
  }
  private receive(data: string, origin?: number): void {
    if (this.ac.signal.aborted) return
    try { this.onMessage?.(JSON.parse(data), origin) } catch { /* ignore malformed messages */ }
  }
  private async openLegacyStream(ready: (url: string) => void): Promise<void> {
    const res = await fetch(this.url, { headers: this.hdrs(false), signal: this.ac.signal })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    await readSseStream(res, (data, event) => {
      if (event === 'endpoint' || (!event && /^(https?:|\/)/.test(data))) {
        const url = new URL(data, this.url)
        if (url.origin !== new URL(this.url).origin) throw new Error('Unexpected MCP endpoint origin')
        ready(url.href)
      } else this.receive(data)
    })
    throw new Error('Legacy SSE stream ended')
  }
  // GET is optional and session-bound. Reconnect only the listener, never replay a tool call.
  private async openGetStream(): Promise<void> {
    if (this.streamStarted || this.ac.signal.aborted) return
    this.streamStarted = true
    try {
      const res = await fetch(this.url, { headers: this.hdrs(false), signal: this.ac.signal })
      if (res.status === 405 || res.status === 501) return
      if (res.status === 404 && this.sessionId) { this.onExit?.('session expired'); return }
      if (res.ok) await readSseStream(res, data => { this.backoff = 500; this.receive(data) })
    } catch { /* transient listener failure */ }
    if (this.ac.signal.aborted) return
    this.retry = setTimeout(() => {
      this.streamStarted = false
      void this.openGetStream()
    }, this.backoff)
    this.retry.unref()
    this.backoff = Math.min(30000, this.backoff * 2)
  }
  async sendAsync(obj: any, requestSignal?: AbortSignal): Promise<void> {
    const signal = requestSignal ? AbortSignal.any([this.ac.signal, requestSignal]) : this.ac.signal
    const origin = obj.method && typeof obj.id === 'number' ? obj.id : undefined
    try {
      signal.throwIfAborted()
      const url = this.endpoint ? await this.endpoint : this.url
      signal.throwIfAborted()
      const res = await fetch(url, { method: 'POST', headers: this.hdrs(true), body: JSON.stringify(obj), signal })
      if (res.status === 404 && this.sessionId) { this.onExit?.('session expired'); return }
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const sid = res.headers.get('mcp-session-id')
      if (sid && obj.method === 'initialize') this.sessionId = sid
      if (!this.legacySse && obj.method === 'notifications/initialized') void this.openGetStream()
      if (res.status === 202 || !res.body) return
      if (res.headers.get('content-type')?.includes('text/event-stream')) {
        await readSseStream(res, data => this.receive(data, origin))
        if (origin !== undefined && !signal.aborted) throw new Error('MCP response stream ended before a reply')
      } else {
        const text = await res.text()
        if (text.trim()) this.receive(text, origin)
      }
    } catch (error) {
      if (origin !== undefined && !signal.aborted) this.onMessage?.({ id: origin, error: { message: String(error) } })
    }
  }
  send(obj: any, signal?: AbortSignal): void { void this.sendAsync(obj, signal) }
  close(): void {
    clearTimeout(this.retry)
    this.ac.abort()
  }
}

// ------------------------------------------------------------------ client
let revision = 0
interface Pending {
  signal: AbortSignal
  owner?: McpManager
  finish(error?: Error, result?: any): void
}

export class McpClient {
  status: McpServerState['status'] = 'stopped'
  error?: string
  rawTools: RawTool[] = []
  rawPrompts: RawPrompt[] = []
  hasResources = false
  hasPrompts = false
  events: McpEventRecord[] = []
  private listeners = new Set<EventListener>()
  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  serverProtocolVersion: string | null = null
  revision = ++revision
  connection = 0
  private hasTools = false
  private transport: McpTransport | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private generations = { tools: 0, prompts: 0 }
  private reconnect?: ReturnType<typeof setTimeout>
  private backoff = 500

  constructor(public cfg: McpServerConfig, private onChange: () => void, private resolveConnector?: (cfg: McpServerConfig) => McpServerConfig) {}

  get state(): McpServerState {
    return { ...this.cfg, status: this.status, error: this.error, tools: this.rawTools.map((t) => ({ name: t.name, description: t.description })) }
  }
  private set(status: McpServerState['status'], error?: string): void { this.status = status; this.error = error; this.onChange() }
  private stderrTail(): string { return this.transport ? this.transport.stderrTail() : '' }

  private makeTransport(): McpTransport {
    const mode = this.cfg.transport || (this.cfg.url ? 'http' : 'stdio')
    if (this.cfg.sandbox) return new StdioTransport(this.cfg)
    if (this.cfg.url && mode === 'sse') return new HttpTransport(this.cfg.url, this.cfg.headers || {}, true)
    if (this.cfg.url) return new HttpTransport(this.cfg.url, this.cfg.headers || {}, false)
    let spawnCfg = this.cfg
    if (/^\s*nimbus:/i.test(this.cfg.command || '')) spawnCfg = (this.resolveConnector || resolveConnectorConfig)(this.cfg)
    return new StdioTransport(spawnCfg)
  }

  async start(): Promise<void> {
    if (this.transport) return
    clearTimeout(this.reconnect)
    this.connection++
    this.rawTools = []
    this.set('starting')
    const mode = this.cfg.transport || (this.cfg.url ? 'http' : 'stdio')
    if (mode === 'stdio' && !(this.cfg.command || '').trim()) { this.set('error', 'No command configured'); return }
    if (this.cfg.url && !/^https?:\/\//i.test(this.cfg.url)) { this.set('error', 'Invalid server URL: ' + this.cfg.url); return }
    let transport: McpTransport
    try { transport = this.makeTransport() } catch (e) { this.set('error', e instanceof Error ? e.message : String(e)); return }
    this.transport = transport
    transport.onMessage = (msg, origin) => { if (transport === this.transport) this.onMessage(msg, origin) }
    transport.onExit = (why) => { if (transport === this.transport) this.onExit(why) }
    try {
      if (transport instanceof StdioTransport) transport.start()
      else if (transport instanceof HttpTransport) void transport.start()
      const capabilities = { elicitation: { form: {}, url: {} }, roots: { listChanged: false }, sampling: {} }
      const init = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities, clientInfo: { name: 'nimbus', version: '1.0.0' } }, 45000)
      if (this.transport !== transport) return
      this.hasTools = Boolean(init?.capabilities?.tools)
      this.serverProtocolVersion = init && typeof init.protocolVersion === 'string' ? init.protocolVersion : null
      if (transport instanceof HttpTransport && this.serverProtocolVersion) transport.setProtocolVersion(this.serverProtocolVersion)
      this.hasResources = Boolean(init && init.capabilities && init.capabilities.resources)
      this.hasPrompts = Boolean(init && init.capabilities && init.capabilities.prompts)
      this.notify('notifications/initialized')
      const results = await Promise.allSettled([this.refreshTools(), this.refreshPrompts()])
      if (this.transport !== transport) return
      if (results[0].status === 'rejected' && !this.hasPrompts && !this.hasResources) throw results[0].reason
      this.backoff = 500
      this.set('ready')
    } catch (e) {
      if (this.transport !== transport) return
      const msg = (e instanceof Error ? e.message : String(e)) + (this.stderrTail() ? ' \u2014 ' + this.stderrTail().trim().split('\n').slice(-3).join(' | ') : '')
      this.killTransport()
      this.set('error', msg)
    }
  }

  async refreshToolsNow(): Promise<number> { await this.refreshTools(); return this.rawTools.length }
  async pages(kind: 'tools' | 'prompts' | 'resources', owner?: McpManager): Promise<any[]> {
    const all: any[] = []
    const seen = new Set<string>()
    const epoch = this.connection
    let cursor: string | undefined
    do {
      const page = await this.request(kind + '/list', cursor ? { cursor } : {}, 30000, undefined, owner)
      if (this.connection !== epoch) throw new Error('MCP connection changed')
      if (!Array.isArray(page?.[kind])) throw new Error('Invalid MCP ' + kind + ' list')
      all.push(...page[kind])
      cursor = page.nextCursor
      if (cursor) {
        if (seen.has(cursor) || seen.size >= 999) throw new Error('Invalid MCP pagination')
        seen.add(cursor)
      }
    } while (cursor)
    return all
  }
  private async refreshPrompts(): Promise<void> {
    if (!this.hasPrompts) return
    const generation = ++this.generations.prompts
    const all = await this.pages('prompts')
    if (generation === this.generations.prompts) this.rawPrompts = all
  }
  private async refreshTools(): Promise<void> {
    if (!this.hasTools) return
    const generation = ++this.generations.tools
    const all = await this.pages('tools')
    if (generation === this.generations.tools) {
      this.rawTools = all
      this.revision = ++revision
    }
  }

  private onMessage(msg: any, origin?: number): void {
    const params = msg?.params
    const meta = params?._meta
    const related = origin ?? meta?.relatedRequestId ?? meta?.requestId ?? params?.relatedRequestId ?? params?.requestId ?? params?.progressToken ?? meta?.progressToken
    const source = this.pending.get(related)
    if (msg && msg.method && msg.id != null) { void this.onServerRequest(msg, source); return }
    if (msg && msg.id != null && (msg.result !== undefined || msg.error)) {
      if (origin !== undefined && origin !== msg.id) return
      const p = this.pending.get(msg.id)
      if (!p) return
      if (msg.error) p.finish(new Error((msg.error && msg.error.message) || 'MCP error ' + (msg.error && msg.error.code)))
      else p.finish(undefined, msg.result)
      return
    }
    if (typeof msg?.method === 'string') {
      const event = { server: this.cfg.name, method: msg.method, params: msg.params, at: Date.now() }
      if (source?.owner) source.owner.recordEvent(this, event)
      else if (related == null) this.events.push(event)
      // Stale/unknown request IDs must never fall back to an unsolicited subscription.
      if (source?.owner || related == null) {
        for (const listener of this.listeners) listener(event, source?.owner)
      }
      if (this.events.length > EVENT_BUFFER_MAX) this.events.splice(0, this.events.length - EVENT_BUFFER_MAX)
      if (msg.method === 'notifications/tools/list_changed') void this.refreshTools().then(() => this.onChange()).catch(() => undefined)
      if (msg.method === 'notifications/prompts/list_changed') void this.refreshPrompts().then(() => this.onChange()).catch(() => undefined)
    }
  }

  private async onServerRequest(msg: any, source?: Pending): Promise<void> {
    const transport = this.transport
    const owner = source?.owner
    const reply = (obj: any): void => {
      if (this.transport !== transport) return
      if (source?.signal.aborted) {
        obj = { jsonrpc: '2.0', id: msg.id, error: { code: -32800, message: 'Originating request ended' } }
      }
      try { transport?.send(obj) } catch { /* gone */ }
    }
    try {
      if (msg.method === 'ping') reply({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'roots/list') reply({ jsonrpc: '2.0', id: msg.id, result: { roots: [] } })
      else if (msg.method === 'elicitation/create') {
        const res = owner?.elicitationHandler ? await owner.elicitationHandler(this.cfg.name, msg.params || {}, source?.signal) : { action: 'cancel' }
        reply({ jsonrpc: '2.0', id: msg.id, result: res })
      } else if (msg.method === 'sampling/createMessage') {
        if (!owner?.samplingHandler) { reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Sampling is not available in this client' } }); return }
        const out = await owner.samplingHandler(this.cfg.name, msg.params || {}, source?.signal)
        reply({ jsonrpc: '2.0', id: msg.id, result: { model: out.model || 'nimbus', stopReason: 'endTurn', role: 'assistant', content: [{ type: 'text', text: out.text || '' }] } })
      } else reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported' } })
    } catch (e) {
      reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } })
    }
  }

  private notify(method: string, params?: unknown): void { try { this.transport?.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) } catch { /* gone */ } }

  request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal, owner?: McpManager): Promise<any> {
    return new Promise((resolve, reject) => {
      const transport = this.transport
      if (!transport) return reject(new Error('MCP server is not running'))
      if (owner) signal = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal
      if (signal?.aborted) return reject(new Error('aborted'))
      const id = this.nextId++
      const ac = new AbortController()
      const finish = (error?: Error, result?: any): void => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        ac.abort()
        if (error) reject(error)
        else resolve(result)
      }
      const onAbort = (): void => {
        finish(new Error('aborted'))
        this.notify('notifications/cancelled', { requestId: id, reason: 'aborted' })
      }
      const timer = setTimeout(() => finish(new Error('MCP request "' + method + '" timed out')), timeoutMs)
      this.pending.set(id, { owner, finish, signal: ac.signal })
      signal?.addEventListener('abort', onAbort, { once: true })
      if (owner) params = { ...(params as object), _meta: { progressToken: id } }
      try { transport.send({ jsonrpc: '2.0', id, method, params }, ac.signal) }
      catch (e) { finish(e instanceof Error ? e : new Error(String(e))) }
    })
  }

  private onExit(why: string): void {
    const tail = this.stderrTail()
    const retry = this.transport instanceof HttpTransport
    this.killTransport()
    if (retry) {
      this.reconnect = setTimeout(() => void this.start(), this.backoff)
      this.reconnect.unref()
      this.backoff = Math.min(this.backoff * 2, 30000)
    }
    this.set('error', 'Server ' + why + (tail ? ': ' + tail.trim().split('\n').slice(-2).join(' | ') : ''))
  }

  private killTransport(): void {
    const transport = this.transport
    this.transport = null
    this.connection++
    this.generations.tools++
    this.generations.prompts++
    this.revision = ++revision
    this.rawTools = []
    this.rawPrompts = []
    this.hasTools = this.hasPrompts = this.hasResources = false
    this.serverProtocolVersion = null
    for (const p of this.pending.values()) p.finish(new Error('MCP server stopped'))
    if (transport) {
      transport.onMessage = transport.onExit = null
      try { transport.close() } catch { /* gone */ }
    }
  }
  stop(): void {
    clearTimeout(this.reconnect)
    this.killTransport()
    if (this.status !== 'stopped') this.set('stopped')
  }
}

// ---- built-in Google connectors (in-process MCP servers) ----
export const GOOGLE_SERVER_IDS: Record<string, GoogleKind> = { 'google-gmail': 'gmail', 'google-calendar': 'calendar', 'google-sheets': 'sheets', 'google-docs': 'docs', 'google-drive': 'drive' }
export function isGoogleServerId(id: string): boolean { return Object.hasOwn(GOOGLE_SERVER_IDS, id) }

export interface GoogleProvider { store(): GoogleTokenStore; save(s: GoogleTokenStore): void; creds(): GoogleCreds; endpoints?: GoogleEndpoints }

const GOOGLE_TOOL_DEFS: Record<GoogleKind, Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>> = {
  gmail: [
    { name: 'search_messages', description: 'Search Gmail messages. q is a Gmail search query (e.g. from:bob newer_than:7d); leave empty for the inbox. Returns id/thread/from/subject/date/snippet.', inputSchema: { type: 'object', properties: { q: { type: 'string' }, maxResults: { type: 'number' } } } },
    { name: 'read_message', description: 'Read one Gmail message by id: headers plus decoded text body.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    { name: 'create_draft', description: 'Create a Gmail draft. to is required and must be a real address; cc/bcc/html optional. A missing recipient or body is refused, nothing is drafted.', inputSchema: { type: 'object', properties: { to: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, cc: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, bcc: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, subject: { type: 'string' }, body: { type: 'string' }, html: { type: 'boolean' } }, required: ['to', 'body'] } },
    { name: 'send_message', description: 'Send an email via Gmail (to, subject, body; cc/bcc/html optional). Returns the real message id, so if you do not see one it was not sent.', inputSchema: { type: 'object', properties: { to: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, cc: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, bcc: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, subject: { type: 'string' }, body: { type: 'string' }, html: { type: 'boolean' } }, required: ['to', 'body'] } }
  ],
  calendar: [
    { name: 'list_events', description: 'List calendar events. Pass query as a time window (today, tomorrow, this week, 2026-09-12, 2026-09-01..2026-09-30) or a full-text search term (“Verizon bill”) or JSON {calendarId,timeMin,timeMax,q,maxResults}; empty defaults to upcoming 30 days on primary. calendarId may be a display name, resolved against the account calendar list.', inputSchema: { type: 'object', properties: { calendarId: { type: 'string' }, query: { type: 'string' }, q: { type: 'string' }, timeMin: { type: 'string' }, timeMax: { type: 'string' }, maxResults: { type: 'number' } } } },
    { name: 'get_event', description: 'Get one calendar event by id.', inputSchema: { type: 'object', properties: { calendarId: { type: 'string' }, eventId: { type: 'string' } }, required: ['eventId'] } },
    { name: 'create_event', description: 'Create a calendar event. Timed: summary + start/end ISO datetimes (end defaults +1h). All-day: start yyyy-MM-dd with allDay true (end defaults to next day, exclusive). Day-of-month bills: day + repeat monthly pins BYMONTHDAY. repeat accepts daily/weekly/monthly/yearly or an RRULE. Returns the Google event link — if there is none, it was not created.', inputSchema: { type: 'object', properties: { calendarId: { type: 'string' }, summary: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, location: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, date: { type: 'string' }, allDay: { type: 'boolean' }, day: { type: 'number' }, repeat: { type: 'string' }, recurrence: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, timeZone: { type: 'string' }, body: { type: 'string', description: 'Optional free-form JSON / key: value event body, e.g. {"day":5,"repeat":"monthly"}' } }, required: ['summary'] } },
    { name: 'delete_event', description: 'Delete a calendar event by id (bare id or JSON {"eventId":…}). Each list result carries its [eventId].', inputSchema: { type: 'object', properties: { calendarId: { type: 'string' }, eventId: { type: 'string' } }, required: ['eventId'] } }
  ],
  sheets: [
    { name: 'read_values', description: 'Read cell values from a Google Sheet. spreadsheetId may be a bare id, a full Sheets URL, or id!Range; range defaults to A1:Z200.', inputSchema: { type: 'object', properties: { spreadsheetId: { type: 'string' }, url: { type: 'string' }, range: { type: 'string' } }, required: ['spreadsheetId'] } },
    { name: 'append_values', description: 'Append rows to a Google Sheet. Pass values as JSON string[][] or rows as TSV/CSV text.', inputSchema: { type: 'object', properties: { spreadsheetId: { type: 'string' }, url: { type: 'string' }, range: { type: 'string' }, values: { type: 'array', items: { type: 'array', items: { type: 'string' } } }, rows: { type: 'string' } }, required: ['spreadsheetId'] } }
  ],
  docs: [
    { name: 'create_document', description: 'Create a Google Doc (title + optional body text inserted at the top). Returns the document edit link.', inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } } } },
    { name: 'find_documents', description: 'Find Google Docs by full-text query (empty lists recent ones).', inputSchema: { type: 'object', properties: { q: { type: 'string' }, pageSize: { type: 'number' } } } },
    { name: 'read_document', description: 'Read one Google Doc by id as plain text.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  ],
  drive: [
    { name: 'list_files', description: 'List Google Drive files, optionally filtered by a Drive query (q).', inputSchema: { type: 'object', properties: { q: { type: 'string' }, pageSize: { type: 'number' } } } },
    { name: 'search_files', description: 'Full-text search Drive for a term. Returns id/name/mimeType.', inputSchema: { type: 'object', properties: { q: { type: 'string' }, pageSize: { type: 'number' } }, required: ['q'] } },
    { name: 'upload_file', description: 'Upload text content to Drive as a new file (name + content; mimeType guessed from extension, parent folder id optional). Returns the webViewLink.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, body: { type: 'string' }, mimeType: { type: 'string' }, parent: { type: 'string' } }, required: ['content'] } },
    { name: 'get_file_metadata', description: 'Get Drive file metadata (name, mimeType, size, links).', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    { name: 'read_file_text', description: 'Read a Drive file as text (Google Docs exported as text; small text files inline; binary files error).', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }
  ]
}

async function dispatchGoogleTool(kind: GoogleKind, tool: string, args: Record<string, any>, provider: GoogleProvider): Promise<any> {
  const store = provider.store()
  const save = (s: GoogleTokenStore): void => provider.save(s)
  const creds = provider.creds()
  const ep = provider.endpoints
  if (kind === 'gmail') {
    const c = new GmailClient(store, save, creds, ep)
    if (tool === 'search_messages') return c.searchMessages(String(args.q || ''), Number(args.maxResults || 10))
    if (tool === 'read_message') return c.readMessage(String(args.id || ''))
    if (tool === 'create_draft') return c.createDraft({ to: args.to, cc: args.cc, bcc: args.bcc, subject: args.subject ? String(args.subject) : undefined, body: args.body ? String(args.body) : undefined, html: args.html })
    if (tool === 'send_message') return c.sendMessage({ to: args.to, cc: args.cc, bcc: args.bcc, subject: args.subject ? String(args.subject) : undefined, body: args.body ? String(args.body) : undefined, html: args.html })
  } else if (kind === 'calendar') {
    const c = new CalendarClient(store, save, creds, ep)
    if (tool === 'list_events') return c.listEvents({ calendarId: args.calendarId ? String(args.calendarId) : undefined, query: args.query ? String(args.query) : undefined, q: args.q ? String(args.q) : undefined, timeMin: args.timeMin ? String(args.timeMin) : undefined, timeMax: args.timeMax ? String(args.timeMax) : undefined, maxResults: args.maxResults ? Number(args.maxResults) : undefined })
    if (tool === 'get_event') return c.getEvent(String(args.calendarId || 'primary'), String(args.eventId || ''))
    if (tool === 'create_event') return c.createEvent({ calendarId: args.calendarId ? String(args.calendarId) : undefined, summary: args.summary ? String(args.summary) : undefined, title: args.title ? String(args.title) : undefined, description: args.description ? String(args.description) : undefined, location: args.location ? String(args.location) : undefined, start: args.start ? String(args.start) : undefined, end: args.end ? String(args.end) : undefined, date: args.date ? String(args.date) : undefined, allDay: args.allDay, day: args.day, repeat: args.repeat ? String(args.repeat) : undefined, recurrence: args.recurrence, timeZone: args.timeZone ? String(args.timeZone) : undefined, body: args.body ? String(args.body) : undefined })
    if (tool === 'delete_event') { await c.deleteEvent(String(args.calendarId || 'primary'), String(args.eventId || '')); return { deleted: String(args.eventId || '') } }
  } else if (kind === 'sheets') {
    const c = new SheetsClient(store, save, creds, ep)
    if (tool === 'read_values') return c.readValues({ spreadsheetId: args.spreadsheetId ? String(args.spreadsheetId) : undefined, url: args.url ? String(args.url) : undefined, range: args.range ? String(args.range) : undefined })
    if (tool === 'append_values') return c.appendValues({ spreadsheetId: args.spreadsheetId ? String(args.spreadsheetId) : undefined, url: args.url ? String(args.url) : undefined, range: args.range ? String(args.range) : undefined, values: Array.isArray(args.values) ? args.values : undefined, rows: args.rows ? String(args.rows) : undefined })
  } else if (kind === 'docs') {
    const c = new DocsClient(store, save, creds, ep)
    if (tool === 'create_document') return c.createDocument({ title: args.title ? String(args.title) : undefined, body: args.body ? String(args.body) : undefined })
    if (tool === 'find_documents') return c.findDocuments(String(args.q || ''), args.pageSize ? Number(args.pageSize) : undefined)
    if (tool === 'read_document') return c.readDocument(String(args.id || ''))
  } else if (kind === 'drive') {
    const c = new DriveClient(store, save, creds, ep)
    if (tool === 'list_files') return c.listFiles({ q: args.q ? String(args.q) : undefined, pageSize: args.pageSize ? Number(args.pageSize) : undefined })
    if (tool === 'search_files') return c.searchFiles(String(args.q || ''), args.pageSize ? Number(args.pageSize) : undefined)
    if (tool === 'upload_file') return c.uploadFile({ name: args.name ? String(args.name) : undefined, title: args.title ? String(args.title) : undefined, content: args.content ? String(args.content) : undefined, body: args.body ? String(args.body) : undefined, mimeType: args.mimeType ? String(args.mimeType) : undefined, parent: args.parent ? String(args.parent) : undefined })
    if (tool === 'get_file_metadata') return c.getFileMetadata(String(args.id || ''))
    if (tool === 'read_file_text') return { text: await c.readFileText(String(args.id || '')) }
  }
  throw new Error('Unknown Google tool: ' + tool)
}
// ------------------------------------------------------------------ manager
interface TaskRecord extends McpTaskInfo {
  client: McpClient
  connection: number
  remoteId: string
  poller?: Promise<void>
  current?: Promise<void>
}
type Exposed = ToolDef & McpToolBinding & { server: string; client: McpClient }
function digest(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12)
}

export class McpManager implements McpHost {
  private clients = new Map<string, McpClient>()
  private taskRecords = new Map<string, TaskRecord>()
  private lifetime = new AbortController()
  private events = new WeakMap<McpClient, McpEventRecord[]>()
  get signal(): AbortSignal { return this.lifetime.signal }

  constructor(private parent?: McpManager, readonly runId?: string) {
    if (parent) {
      this.clients = parent.clients
      this.onChange = parent.changed
    }
  }
  forRun(runId: string): McpHost & { dispose(): void } {
    return new McpManager(this.parent || this, runId)
  }
  dispose(): void {
    this.lifetime.abort()
    this.taskRecords.clear()
    this.events = new WeakMap()
    this.elicitationHandler = this.samplingHandler = this.onTaskNotice = undefined
  }
  recordEvent(client: McpClient, event: McpEventRecord): void {
    const events = this.events.get(client) || []
    events.push(event)
    if (events.length > EVENT_BUFFER_MAX) events.shift()
    this.events.set(client, events)
  }
  onChange?: () => void
  elicitationHandler?: (server: string, params: any, signal?: AbortSignal) => Promise<any>
  samplingHandler?: (server: string, params: any, signal?: AbortSignal) => Promise<{ text: string; model: string }>
  onTaskNotice?: (message: string) => void
  googleProvider?: GoogleProvider | null
  /** Optional override for resolving nimbus:<connector> commands (defaults to resolveConnectorConfig). */
  connectorResolver?: (cfg: McpServerConfig) => McpServerConfig
  private changed = (): void => { this.onChange?.() }

  list(): McpServerState[] { return Array.from(this.clients.values()).map((c) => c.state) }

  async apply(configs: McpServerConfig[]): Promise<McpServerState[]> {
    const wanted = new Map(configs.map((c) => [c.id, c]))
    for (const [id, c] of Array.from(this.clients)) if (!wanted.has(id)) { c.stop(); this.clients.delete(id) }
    const starting: Promise<void>[] = []
    const sig = (c: McpServerConfig): string => JSON.stringify([c.command, c.args, c.env, c.cwd, c.enabled, c.name, c.url, c.headers, c.transport, c.sandbox])
    for (const config of configs) {
      const cfg = { ...config }
      if (isGoogleServerId(cfg.id)) {
        let gc = this.clients.get(cfg.id)
        if (!gc || sig(gc.cfg) !== sig(cfg)) { gc?.stop(); gc = new McpClient(cfg, this.changed); this.clients.set(cfg.id, gc) }
        this.refreshGoogleClient(gc)
        continue
      }
      const cur = this.clients.get(cfg.id)
      if (cur && sig(cur.cfg) === sig(cfg)) { if (cfg.enabled && (cur.status === 'error' || cur.status === 'stopped')) starting.push(cur.start()); continue }
      if (cur) cur.stop()
      const client = new McpClient(cfg, this.changed, this.connectorResolver)
      this.clients.set(cfg.id, client)
      if (cfg.enabled) starting.push(client.start())
    }
    const timeout = new AbortController()
    try { await Promise.race([Promise.allSettled(starting), delay(20000, undefined, { signal: timeout.signal })]) }
    finally { timeout.abort() }
    return this.list()
  }

  private refreshGoogleClient(client: McpClient): void {
    if (client.cfg.sandbox) {
      client.rawTools = []
      client.status = client.cfg.enabled ? 'error' : 'stopped'
      client.error = client.cfg.enabled ? STDIO_ONLY : undefined
      return
    }
    const kind = GOOGLE_SERVER_IDS[client.cfg.id]
    const provider = this.googleProvider
    const tok = provider ? credentialOf(provider.store()) : undefined
    const connected = Boolean(client.cfg.enabled && provider && tok && tok.refreshToken)
    if (connected !== (client.status === 'ready')) client.revision = ++revision
    client.rawTools = connected ? (GOOGLE_TOOL_DEFS[kind] as any) : []
    client.status = connected ? 'ready' : 'stopped'
    client.error = connected ? undefined : 'Not connected'
    this.onChange?.()
  }

  stopAll(): void { for (const c of this.clients.values()) c.stop() }

  // ---- tools ----
  private exposed(): Exposed[] {
    const out: Exposed[] = []
    const counts = new Map<string, number>()
    for (const c of this.clients.values()) {
      if (c.status !== 'ready' || c.cfg.enabled === false) continue
      const seen = new Set<string>()
      for (const t of c.rawTools) {
        if (typeof t?.name !== 'string' || !t.name || seen.has(t.name)) continue
        seen.add(t.name)
        const name = 'mcp__' + san(c.cfg.name) + '__' + san(t.name)
        counts.set(name, (counts.get(name) || 0) + 1)
        out.push({
          name, description: (t.description || t.name) + ' (MCP server: ' + c.cfg.name + ')',
          schema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
          server: c.cfg.name, serverId: c.cfg.id, tool: t.name, revision: c.revision, client: c
        })
      }
    }
    // Reserve literal names first so even a raw name resembling a suffix cannot shadow another tool.
    const used = new Set(counts.keys())
    const conflicts = out.filter(t => t.name.length > 64 || counts.get(t.name)! > 1)
    for (const t of conflicts.sort((a, b) => JSON.stringify([a.serverId, a.tool]).localeCompare(JSON.stringify([b.serverId, b.tool])))) {
      const prefix = t.name.slice(0, 50)
      let attempt = 0
      do { t.name = prefix + '__' + digest(t.serverId, t.tool, String(attempt++)) } while (used.has(t.name))
      used.add(t.name)
    }
    return out
  }
  tools(): Array<Omit<Exposed, 'client'>> { return this.exposed().map(({ client: _c, ...rest }) => rest) }

  private extractTaskId(result: any): string | null {
    if (!result || typeof result !== 'object') return null
    const meta = result._meta || {}
    const v = result.task?.taskId || meta.taskId || meta.relatedTaskId || result.taskId || (result.structuredContent && result.structuredContent.taskId)
    return typeof v === 'string' && v ? v : null
  }

  async call(exposedName: string, args: Record<string, unknown>, signal: AbortSignal, binding?: McpToolBinding): Promise<{ text: string; isError: boolean }> {
    if (signal.aborted || this.signal.aborted) return { text: 'MCP request aborted', isError: true }
    const t = this.exposed().find((x) => x.name === exposedName)
    if (binding && (!t || t.serverId !== binding.serverId || t.tool !== binding.tool || (binding.revision !== undefined && t.revision !== binding.revision))) {
      return { text: 'Stale MCP tool selection; refresh the catalog before retrying', isError: true }
    }
    if (!t) return { text: 'MCP tool ' + exposedName + ' is not available (server stopped?)', isError: true }
    if (isGoogleServerId(t.client.cfg.id)) {
      try {
        const provider = (this.parent || this).googleProvider
        if (!provider) return { text: 'Google connector is not configured', isError: true }
        const result = await dispatchGoogleTool(GOOGLE_SERVER_IDS[t.client.cfg.id], t.tool, args || {}, provider)
        return { text: typeof result === 'string' ? result : JSON.stringify(result, null, 1), isError: false }
      } catch (e) { return { text: 'Google tool failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
    }
    try {
      const connection = t.client.connection
      const r = await t.client.request('tools/call', { name: t.tool, arguments: args || {} }, 300000, signal, this)
      if (connection !== t.client.connection || this.signal.aborted || signal.aborted) throw new Error('MCP call cancelled')
      const remoteId = this.extractTaskId(r)
      if (remoteId) {
        const { taskId } = this.registerTask(t.client, remoteId)
        void this.pollTask(taskId)
        return { text: contentToText(r) + '\n[Async MCP task ' + taskId + ' started on ' + t.server + '; use McpTaskCheck / McpTaskResumePolling for its result.]', isError: Boolean(r && r.isError) }
      }
      return { text: contentToText(r), isError: Boolean(r && r.isError) }
    } catch (e) { return { text: 'MCP call failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }

  // ---- async tasks ----
  private registerTask(client: McpClient, remoteId: string): TaskRecord {
    for (const rec of this.taskRecords.values()) {
      if (rec.remoteId === remoteId && rec.client === client && rec.connection === client.connection) return rec
    }
    const taskId = 'mcp-task-' + randomUUID()
    const rec = { taskId, remoteId, server: client.cfg.name, client, connection: client.connection, status: 'working' }
    this.taskRecords.set(taskId, rec)
    return rec
  }
  private async pollOnce(rec: TaskRecord, signal = this.signal): Promise<McpTaskInfo> {
    if (signal.aborted) return this.taskShowQuestion(rec.taskId)
    if (!rec.current && !['completed', 'failed', 'cancelled'].includes(rec.status)) {
      rec.current = this.updateTask(rec).finally(() => { rec.current = undefined })
    }
    const current = rec.current
    if (current && !signal.aborted) {
      // The run owns this poll and any question it opened. A child only owns its wait.
      let detach!: () => void
      const cancelled = new Promise<void>(resolve => {
        detach = () => resolve()
        signal.addEventListener('abort', detach, { once: true })
      })
      try { await Promise.race([current, cancelled]) }
      finally { signal.removeEventListener('abort', detach) }
    }
    return this.taskShowQuestion(rec.taskId)
  }
  private async updateTask(rec: TaskRecord): Promise<void> {
    const { client, remoteId: taskId } = rec
    const send = (method: string, params: object): Promise<any> => {
      if (this.clients.get(client.cfg.id) !== client || rec.connection !== client.connection || this.signal.aborted) {
        throw new Error('MCP server is no longer connected')
      }
      return client.request(method, params, 30000, undefined, this)
    }
    try {
      const r = await send('tasks/get', { taskId })
      if (typeof r?.status === 'string') rec.status = r.status
      if (r?.elicitation) rec.elicitation = r.elicitation
      if (rec.status === 'input-required' && rec.elicitation && this.elicitationHandler) {
        const answer = await this.elicitationHandler(rec.server, rec.elicitation, this.signal).catch(() => ({ action: 'cancel' }))
        await send('tasks/respond', { taskId, result: answer })
        rec.elicitation = undefined
      }
      if (rec.status === 'completed') rec.result = contentToText(await send('tasks/result', { taskId }))
      if (rec.status === 'failed' && r?.error) rec.result = String(r.error.message || r.error)
    } catch (e) { rec.status = 'failed'; rec.result = e instanceof Error ? e.message : String(e) }
  }
  private async pollTask(taskId: string): Promise<void> {
    const rec = this.taskRecords.get(taskId)
    if (!rec || rec.poller) return
    rec.poller = (async () => {
      const deadline = Date.now() + 10 * 60 * 1000
      while (Date.now() < deadline) {
        const info = await this.pollOnce(rec)
        if (this.signal.aborted) return
        if (['completed', 'failed', 'cancelled'].includes(info.status)) { this.onTaskNotice?.('MCP task ' + taskId + ' on ' + rec.server + ' ' + info.status); return }
        await delay(2000, undefined, { signal: this.signal })
      }
      this.onTaskNotice?.('MCP task ' + taskId + ' on ' + rec.server + ' still running after 10 minutes')
    })()
    await rec.poller.catch(() => undefined)
  }
  async taskCheck(taskId: string, signal?: AbortSignal): Promise<McpTaskInfo> {
    const rec = this.taskRecords.get(taskId)
    if (!rec) return { taskId, server: '', status: 'unknown', result: 'Unknown task ' + taskId + ' (not started by this session)' }
    return this.pollOnce(rec, signal ? AbortSignal.any([signal, this.signal]) : this.signal)
  }
  async taskResumePolling(taskId: string, signal: AbortSignal): Promise<McpTaskInfo> {
    const rec = this.taskRecords.get(taskId)
    if (!rec) return { taskId, server: '', status: 'unknown', result: 'Unknown task ' + taskId }
    signal = AbortSignal.any([signal, this.signal])
    while (!signal.aborted) {
      const info = await this.pollOnce(rec, signal)
      if (signal.aborted) break
      if (['completed', 'failed', 'cancelled'].includes(info.status)) return info
      await delay(1000, undefined, { signal }).catch(() => undefined)
    }
    return this.taskShowQuestion(taskId)
  }
  taskShowQuestion(taskId: string): McpTaskInfo {
    const rec = this.taskRecords.get(taskId)
    if (!rec) return { taskId, server: '', status: 'unknown' }
    return { taskId: rec.taskId, server: rec.server, status: rec.status, elicitation: rec.elicitation, result: rec.result }
  }

  // ---- server management tools ----
  private matchingClients(servers?: string[]): McpClient[] {
    const all = Array.from(this.clients.values())
    if (!servers || !servers.length) return all
    return all.filter((c) => servers.some((s) => c.cfg.name === s || c.cfg.id === s))
  }
  async waitForServers(servers?: string[], timeoutMs = 30000, signal?: AbortSignal): Promise<Array<{ name: string; status: string; error?: string }>> {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    for (;;) {
      const cs = this.matchingClients(servers)
      const settled = cs.length > 0 && cs.every((c) => c.status === 'ready' || c.status === 'error' || c.status === 'stopped')
      if (settled || this.signal.aborted || Date.now() >= deadline || (signal && signal.aborted)) {
        return cs.map((c) => ({ name: c.cfg.name, status: c.status, error: c.error }))
      }
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  async refreshTools(server?: string): Promise<Array<{ server: string; tools: number }>> {
    const out: Array<{ server: string; tools: number }> = []
    for (const c of this.matchingClients(server ? [server] : undefined)) {
      if (c.status !== 'ready') { out.push({ server: c.cfg.name, tools: 0 }); continue }
      try { out.push({ server: c.cfg.name, tools: await c.refreshToolsNow() }) } catch { out.push({ server: c.cfg.name, tools: c.rawTools.length }) }
    }
    this.onChange?.()
    return out
  }

  // ---- events ----
  eventsFor(server?: string): McpEventRecord[] {
    const out: McpEventRecord[] = []
    if (this.signal.aborted) return out
    for (const c of this.matchingClients(server ? [server] : undefined)) {
      out.push(...(this.events.get(c) || []))
      if (this.parent) out.push(...c.events.filter(e => CATALOG_EVENTS.has(e.method)).map(metadataOnly))
      else out.push(...c.events)
    }
    return out.sort((a, b) => a.at - b.at)
  }
  async waitForEvent(match: { server?: string; event?: string }, timeoutMs: number, signal: AbortSignal): Promise<McpEventRecord | null> {
    signal = AbortSignal.any([signal, this.signal])
    if (signal.aborted || timeoutMs <= 0) return null
    const clients = this.matchingClients(match.server ? [match.server] : undefined)
    if (!clients.length) return null
    const explicit = Boolean(match.server && match.event && clients.length === 1)
    return new Promise(resolve => {
      const finish = (event: McpEventRecord | null): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        for (const unsubscribe of subscriptions) unsubscribe()
        resolve(event)
      }
      const cancel = (): void => finish(null)
      const timer = setTimeout(cancel, timeoutMs)
      signal.addEventListener('abort', cancel, { once: true })
      const subscriptions = clients.map(client => client.subscribe((event, owner) => {
        if (match.event && !event.method.includes(match.event)) return
        if (owner) {
          if (owner === this) finish(event)
          return
        }
        // Only catalog changes are public by default. Other unowned events require
        // a live, unambiguous server + exact method opt-in. Never expose their payload.
        if (!this.parent) finish(event)
        else if (CATALOG_EVENTS.has(event.method) || (explicit && event.method === match.event)) {
          finish(metadataOnly(event))
        }
      }))
    })
  }

  // ---- prompts ----
  listPrompts(): Array<RawPrompt & { server: string; serverId: string }> {
    const out: Array<RawPrompt & { server: string; serverId: string }> = []
    for (const c of this.clients.values()) {
      if (c.status !== 'ready' || !c.hasPrompts) continue
      for (const p of c.rawPrompts) out.push({ server: c.cfg.name, serverId: c.cfg.id, name: p.name, description: p.description, arguments: p.arguments })
    }
    return out
  }
  async getPrompt(server: string, prompt: string, args: Record<string, string>, serverId?: string): Promise<string> {
    const matches = this.matchingClients([server]).filter(c => c.status === 'ready' && c.hasPrompts &&
      (serverId === undefined || c.cfg.id === serverId) && c.rawPrompts.some(p => p.name === prompt))
    if (matches.length !== 1) throw new Error('Unavailable or ambiguous MCP prompt on "' + server + '"')
    const r = await matches[0].request('prompts/get', { name: prompt, arguments: args || {} }, 30000, undefined, this)
    const parts: string[] = []
    for (const msg of (r && r.messages) || []) {
      const content = msg.content || {}
      if (typeof content.text === 'string') parts.push(content.text)
      else if (content.type === 'resource' && content.resource) parts.push(typeof content.resource.text === 'string' ? content.resource.text : '[resource ' + content.resource.uri + ']')
      else if (content.type) parts.push('[' + content.type + ']')
    }
    return parts.join('\n')
  }

  // ---- resources ----
  hasResources(): boolean { return this.resourceClients().length > 0 }
  private resourceClients(server?: string): McpClient[] {
    return Array.from(this.clients.values()).filter((c) => c.status === 'ready' && c.hasResources && (!server || c.cfg.name === server || c.cfg.id === server))
  }
  async listResources(server?: string): Promise<Array<{ server: string; uri: string; name?: string; description?: string; mimeType?: string }>> {
    const out: Array<{ server: string; uri: string; name?: string; description?: string; mimeType?: string }> = []
    for (const c of this.resourceClients(server)) {
      try {
        for (const x of await c.pages('resources', this)) out.push({ server: c.cfg.name, uri: x.uri, name: x.name, description: x.description, mimeType: x.mimeType })
      } catch { /* server without resources */ }
    }
    return out
  }
  async readResource(server: string | undefined, uri: string): Promise<string> {
    const candidates = this.resourceClients(server)
    if (server && !candidates.length) throw new Error('No connected MCP server "' + server + '" with resources')
    let lastErr: unknown = null
    for (const c of candidates) {
      try {
        const r = await c.request('resources/read', { uri }, 30000, undefined, this)
        return ((r && r.contents) || []).map((x: any) => (typeof x.text === 'string' ? x.text : '[binary ' + (x.mimeType || 'data') + ' resource]')).join('\n')
      } catch (e) { lastErr = e }
    }
    throw new Error('Could not read resource ' + uri + (lastErr instanceof Error ? ': ' + lastErr.message : ''))
  }
  async readResourceDir(server: string | undefined, uri: string): Promise<string> {
    const all = await this.listResources(server)
    const prefix = uri.endsWith('/') ? uri : uri + '/'
    const under = all.filter((r) => r.uri === uri || r.uri.startsWith(prefix) || r.uri.startsWith(uri))
    const lines: string[] = []
    if (under.length) lines.push(under.map((r) => r.server + ' | ' + r.uri + (r.name ? ' | ' + r.name : '')).join('\n'))
    const exact = under.find((r) => r.uri === uri)
    if (exact) {
      try { lines.push('', await this.readResource(exact.server, uri)) } catch { /* listing only */ }
    }
    if (!under.length) lines.push('(no resources under ' + uri + ')')
    return lines.join('\n')
  }
}

function contentToText(r: any): string {
  if (!r) return ''
  const parts: string[] = []
  for (const c of r.content || []) {
    if (c.type === 'text') parts.push(String(c.text))
    else if (c.type === 'image') parts.push('[image ' + (c.mimeType || '') + ']')
    else if (c.type === 'resource' && c.resource) parts.push(typeof c.resource.text === 'string' ? c.resource.text : '[resource ' + c.resource.uri + ']')
    else parts.push(JSON.stringify(c))
  }
  if (!parts.length && r.structuredContent) parts.push(JSON.stringify(r.structuredContent))
  return parts.join('\n')
}
