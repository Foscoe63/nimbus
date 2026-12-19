// MCP client behind a transport interface: stdio, streamable HTTP, legacy SSE. No electron imports.
// Supports tools/resources/prompts, async tasks (tasks/get|result polling), elicitation and sampling
// (when a run handler is installed by the host), and a per-server notification ring buffer.
import os from 'os'
import { spawn, type ChildProcess } from 'child_process'
import type { McpServerConfig, McpServerState } from '../../shared/types'
import type { McpEventRecord, McpHost, McpTaskInfo, ToolDef } from './types'
import { CalendarClient, DocsClient, DriveClient, GmailClient, SheetsClient, credentialOf, type GoogleCreds, type GoogleEndpoints, type GoogleKind, type GoogleTokenStore } from './google'
import { childEnv } from './env'
import { resolveConnectorConfig } from '../services/connectors'
import { spawnNodeScript } from '../services/nodeRunner'

const PROTOCOL = '2024-11-05'
const EVENT_BUFFER_MAX = 200

interface RawTool { name: string; description?: string; inputSchema?: Record<string, unknown> }
interface RawPrompt { name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }

function san(s: string): string { return s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'x' }

// ------------------------------------------------------------------ transports
export interface McpTransport {
  send(obj: any): void
  close(): void
  onMessage: ((msg: any) => void) | null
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

export class StdioTransport implements McpTransport {
  onMessage: McpTransport['onMessage'] = null
  onExit: McpTransport['onExit'] = null
  private proc: ChildProcess | null = null
  private buf = ''
  private tail = ''
  constructor(private cfg: McpServerConfig) {}
  start(): void {
    const env = childEnv(this.cfg.env || {})
    const nodeArgs = nodeServerArgs(this.cfg)
    let proc: ChildProcess
    if (nodeArgs) {
      // Bundled connectors (nimbus:*), DXT/extension Node servers and configs pinned to process.execPath run
      // as a real Node.js utilityProcess; no ELECTRON_RUN_AS_NODE environment variable is needed.
      proc = spawnNodeScript(nodeArgs[0], nodeArgs.slice(1), { cwd: this.cfg.cwd || os.homedir(), env })
    } else {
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

async function readSseStream(res: Response, onData: (data: string) => void): Promise<void> {
  if (!res.body) return
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) break
      buf += dec.decode(item.value, { stream: true })
      let idx: number
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        for (const line of block.split('\n')) {
          const t = line.trim()
          if (t.startsWith('data:')) onData(t.slice(5).trim())
        }
      }
    }
  } catch { /* stream closed */ }
  try { reader.releaseLock() } catch { /* ignore */ }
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
  async start(): Promise<void> {
    if (this.legacySse) { void this.openLegacyStream(); return }
    this.openGetStream()
  }
  private endpointUrl: string | null = null
  private endpointWaiters: Array<(u: string) => void> = []
  private async openLegacyStream(): Promise<void> {
    try {
      const res = await fetch(this.url, { headers: { accept: 'text/event-stream', ...(this.headers || {}) }, signal: this.ac.signal })
      if (!res.ok || !res.body) throw new Error('HTTP ' + res.status)
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const item = await reader.read()
        if (item.done) break
        buf += dec.decode(item.value, { stream: true })
        let idx: number
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          let ev = ''
          const datas: string[] = []
          for (const line of block.split('\n')) {
            const t = line.trim()
            if (t.startsWith('event:')) ev = t.slice(6).trim()
            else if (t.startsWith('data:')) datas.push(t.slice(5).trim())
          }
          const data = datas.join('\n')
          if (ev === 'endpoint' || (!ev && data && (data.startsWith('http') || data.startsWith('/')) && !this.endpointUrl)) {
            try { this.endpointUrl = new URL(data, this.url).toString() } catch { this.endpointUrl = data }
            for (const w of this.endpointWaiters.splice(0)) w(this.endpointUrl)
          } else if (data) {
            try { this.onMessage?.(JSON.parse(data)) } catch { /* ignore */ }
          }
        }
      }
    } catch { /* stream ended */ }
  }
  private openGetStream(): void {
    if (this.streamStarted) return
    this.streamStarted = true
    void (async () => {
      try {
        const res = await fetch(this.url, { headers: this.hdrs(false), signal: this.ac.signal })
        const sid = res.headers.get('mcp-session-id')
        if (sid) this.sessionId = sid
        if (!res.ok || !res.body) return
        await readSseStream(res, (data) => { try { this.onMessage?.(JSON.parse(data)) } catch { /* ignore */ } })
      } catch { /* server notifications are best-effort */ }
    })()
  }
  async sendAsync(obj: any): Promise<void> {
    if (this.legacySse) {
      if (!this.endpointUrl) await new Promise<string>((resolve) => { this.endpointWaiters.push(resolve); setTimeout(() => resolve(this.url), 10000) })
      const target = this.endpointUrl || this.url
      try { await fetch(target, { method: 'POST', headers: this.hdrs(true), body: JSON.stringify(obj), signal: this.ac.signal }) } catch { /* surfaced via request timeout */ }
      return
    }
    try {
      const res = await fetch(this.url, { method: 'POST', headers: this.hdrs(true), body: JSON.stringify(obj), signal: this.ac.signal })
      const sid = res.headers.get('mcp-session-id')
      if (sid) this.sessionId = sid
      if (res.status === 202 || !res.body) return
      const ct = res.headers.get('content-type') || ''
      if (ct.includes('text/event-stream')) {
        await readSseStream(res, (data) => { try { this.onMessage?.(JSON.parse(data)) } catch { /* ignore */ } })
      } else {
        const text = await res.text()
        if (text.trim()) { try { this.onMessage?.(JSON.parse(text)) } catch { /* ignore */ } }
      }
    } catch { /* surfaced via request timeout */ }
  }
  send(obj: any): void { void this.sendAsync(obj) }
  close(): void { try { this.ac.abort() } catch { /* ignore */ } }
}

// ------------------------------------------------------------------ client
export class McpClient {
  status: McpServerState['status'] = 'stopped'
  error?: string
  rawTools: RawTool[] = []
  rawPrompts: RawPrompt[] = []
  hasResources = false
  hasPrompts = false
  events: McpEventRecord[] = []
  serverProtocolVersion: string | null = null
  elicitationHandler: ((params: any) => Promise<any>) | null = null
  samplingHandler: ((params: any) => Promise<any>) | null = null
  samplingCapable: (() => boolean) | null = null
  private transport: McpTransport | null = null
  private nextId = 1
  private pending = new Map<number, { resolve(v: any): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>()
  private stopping = false

  constructor(public cfg: McpServerConfig, private onChange: () => void, private resolveConnector?: (cfg: McpServerConfig) => McpServerConfig) {}

  get state(): McpServerState {
    return { ...this.cfg, status: this.status, error: this.error, tools: this.rawTools.map((t) => ({ name: t.name, description: t.description })) }
  }
  private set(status: McpServerState['status'], error?: string): void { this.status = status; this.error = error; this.onChange() }
  private stderrTail(): string { return this.transport ? this.transport.stderrTail() : '' }

  private makeTransport(): McpTransport {
    const mode = this.cfg.transport || (this.cfg.url ? 'http' : 'stdio')
    if (this.cfg.url && mode === 'sse') return new HttpTransport(this.cfg.url, this.cfg.headers || {}, true)
    if (this.cfg.url) return new HttpTransport(this.cfg.url, this.cfg.headers || {}, false)
    let spawnCfg = this.cfg
    if (/^\s*nimbus:/i.test(this.cfg.command || '')) spawnCfg = (this.resolveConnector || resolveConnectorConfig)(this.cfg)
    return new StdioTransport(spawnCfg)
  }

  async start(): Promise<void> {
    if (this.transport) return
    this.stopping = false
    this.rawTools = []
    this.set('starting')
    const mode = this.cfg.transport || (this.cfg.url ? 'http' : 'stdio')
    if (mode === 'stdio' && !(this.cfg.command || '').trim()) { this.set('error', 'No command configured'); return }
    if (this.cfg.url && !/^https?:\/\//i.test(this.cfg.url)) { this.set('error', 'Invalid server URL: ' + this.cfg.url); return }
    let transport: McpTransport
    try { transport = this.makeTransport() } catch (e) { this.set('error', e instanceof Error ? e.message : String(e)); return }
    this.transport = transport
    transport.onMessage = (msg) => this.onMessage(msg)
    transport.onExit = (why) => this.onExit(why)
    try {
      if (transport instanceof StdioTransport) transport.start()
      else if (transport instanceof HttpTransport && this.cfg.transport === 'sse') void transport.start()
      else if (transport instanceof HttpTransport) void transport.start()
    } catch (e) { this.set('error', String(e)); this.transport = null; return }
    try {
      const capabilities: Record<string, unknown> = { elicitation: { form: {}, url: {} }, roots: { listChanged: false } }
      if (this.samplingCapable ? this.samplingCapable() : this.samplingHandler) capabilities.sampling = {}
      const init = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities, clientInfo: { name: 'nimbus', version: '1.0.0' } }, 45000)
      this.serverProtocolVersion = init && typeof init.protocolVersion === 'string' ? init.protocolVersion : null
      if (transport instanceof HttpTransport && this.serverProtocolVersion) transport.setProtocolVersion(this.serverProtocolVersion)
      this.hasResources = Boolean(init && init.capabilities && init.capabilities.resources)
      this.hasPrompts = Boolean(init && init.capabilities && init.capabilities.prompts)
      this.notify('notifications/initialized')
      await this.refreshTools()
      if (this.hasPrompts) { try { await this.refreshPrompts() } catch { /* optional */ } }
      if (!this.stopping) this.set('ready')
    } catch (e) {
      if (this.stopping) return
      const msg = (e instanceof Error ? e.message : String(e)) + (this.stderrTail() ? ' \u2014 ' + this.stderrTail().trim().split('\n').slice(-3).join(' | ') : '')
      this.killTransport()
      this.set('error', msg)
    }
  }

  async refreshToolsNow(): Promise<number> { await this.refreshTools(); return this.rawTools.length }
  private async refreshPrompts(): Promise<void> {
    const all: RawPrompt[] = []
    let cursor: string | undefined
    for (let i = 0; i < 20; i++) {
      const r = await this.request('prompts/list', cursor ? { cursor } : {}, 30000)
      all.push(...((r && r.prompts) || []))
      cursor = r && r.nextCursor
      if (!cursor) break
    }
    this.rawPrompts = all
  }
  private async refreshTools(): Promise<void> {
    const all: RawTool[] = []
    let cursor: string | undefined
    for (let i = 0; i < 20; i++) {
      const r = await this.request('tools/list', cursor ? { cursor } : {}, 30000)
      all.push(...((r && r.tools) || []))
      cursor = r && r.nextCursor
      if (!cursor) break
    }
    this.rawTools = all
  }

  private onMessage(msg: any): void {
    if (msg && msg.method && msg.id != null) { void this.onServerRequest(msg); return }
    if (msg && msg.id != null && (msg.result !== undefined || msg.error)) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new Error((msg.error && msg.error.message) || 'MCP error ' + (msg.error && msg.error.code)))
      else p.resolve(msg.result)
      return
    }
    if (msg && msg.method) {
      this.events.push({ server: this.cfg.name, method: msg.method, params: msg.params, at: Date.now() })
      if (this.events.length > EVENT_BUFFER_MAX) this.events.splice(0, this.events.length - EVENT_BUFFER_MAX)
      if (msg.method === 'notifications/tools/list_changed' && this.status === 'ready') void this.refreshTools().then(() => this.onChange()).catch(() => undefined)
      if (msg.method === 'notifications/prompts/list_changed' && this.status === 'ready') void this.refreshPrompts().then(() => this.onChange()).catch(() => undefined)
    }
  }

  private async onServerRequest(msg: any): Promise<void> {
    const reply = (obj: any): void => { try { this.transport?.send(obj) } catch { /* gone */ } }
    try {
      if (msg.method === 'ping') reply({ jsonrpc: '2.0', id: msg.id, result: {} })
      else if (msg.method === 'roots/list') reply({ jsonrpc: '2.0', id: msg.id, result: { roots: [] } })
      else if (msg.method === 'elicitation/create') {
        const res = this.elicitationHandler ? await this.elicitationHandler(msg.params || {}) : { action: 'cancel' }
        reply({ jsonrpc: '2.0', id: msg.id, result: res })
      } else if (msg.method === 'sampling/createMessage') {
        if (!this.samplingHandler) { reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Sampling is not available in this client' } }); return }
        const out = await this.samplingHandler(msg.params || {})
        reply({ jsonrpc: '2.0', id: msg.id, result: { model: out.model || 'nimbus', stopReason: 'endTurn', role: 'assistant', content: [{ type: 'text', text: out.text || '' }] } })
      } else reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported' } })
    } catch (e) {
      reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } })
    }
  }

  private notify(method: string, params?: unknown): void { try { this.transport?.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) } catch { /* gone */ } }

  request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.transport) return reject(new Error('MCP server is not running'))
      const id = this.nextId++
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('MCP request "' + method + '" timed out after ' + Math.round(timeoutMs / 1000) + 's')) }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      if (signal) {
        const onAbort = (): void => {
          const p = this.pending.get(id)
          if (!p) return
          this.pending.delete(id)
          clearTimeout(p.timer)
          this.notify('notifications/cancelled', { requestId: id, reason: 'aborted' })
          reject(new Error('aborted'))
        }
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      try { this.transport.send({ jsonrpc: '2.0', id, method, params }) } catch (e) { this.pending.delete(id); clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))) }
    })
  }

  private onExit(why: string): void {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('MCP server ' + why)) }
    this.pending.clear()
    this.transport = null
    if (this.stopping) { this.rawTools = []; this.set('stopped'); return }
    this.rawTools = []
    this.set('error', 'Server ' + why + (this.stderrTail() ? ': ' + this.stderrTail().trim().split('\n').slice(-2).join(' | ') : ''))
  }

  private killTransport(): void { try { this.transport?.close() } catch { /* ignore */ } this.transport = null }
  stop(): void {
    this.stopping = true
    this.killTransport()
    if (this.status !== 'stopped') { this.rawTools = []; this.set('stopped') }
  }
}


// ---- built-in Google connectors (in-process MCP servers) ----
export const GOOGLE_SERVER_IDS: Record<string, GoogleKind> = { 'google-gmail': 'gmail', 'google-calendar': 'calendar', 'google-sheets': 'sheets', 'google-docs': 'docs', 'google-drive': 'drive' }
export function isGoogleServerId(id: string): boolean { return id in GOOGLE_SERVER_IDS }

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
interface TaskRecord extends McpTaskInfo { poller?: Promise<void> }

export class McpManager implements McpHost {
  private clients = new Map<string, McpClient>()
  private taskRecords = new Map<string, TaskRecord>()
  onChange?: () => void
  elicitationHandler?: McpHost['elicitationHandler']
  samplingHandler?: McpHost['samplingHandler']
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
    const sig = (c: McpServerConfig): string => JSON.stringify([c.command, c.args, c.env, c.cwd, c.enabled, c.name, c.url, c.headers, c.transport])
    for (const cfg of configs) {
      if (isGoogleServerId(cfg.id)) {
        let gc = this.clients.get(cfg.id)
        if (!gc) { gc = new McpClient(cfg, this.changed); this.clients.set(cfg.id, gc) }
        this.refreshGoogleClient(gc)
        continue
      }
      const cur = this.clients.get(cfg.id)
      if (cur && sig(cur.cfg) === sig(cfg)) { if (cfg.enabled && (cur.status === 'error' || cur.status === 'stopped')) starting.push(cur.start()); continue }
      if (cur) cur.stop()
      const client = new McpClient(cfg, this.changed, this.connectorResolver)
      client.elicitationHandler = (params) => this.elicitationHandler ? this.elicitationHandler(cfg.name, params) : Promise.resolve({ action: 'cancel' })
      client.samplingHandler = (params) => this.samplingHandler ? this.samplingHandler(cfg.name, params) : Promise.reject(new Error('Sampling is not available in this client'))
      client.samplingCapable = () => Boolean(this.samplingHandler)
      this.clients.set(cfg.id, client)
      if (cfg.enabled) starting.push(client.start())
    }
    await Promise.race([Promise.allSettled(starting), new Promise((r) => setTimeout(r, 20000))])
    return configs.map((c) => (this.clients.get(c.id) as McpClient).state)
  }

  private refreshGoogleClient(client: McpClient): void {
    const kind = GOOGLE_SERVER_IDS[client.cfg.id]
    const provider = this.googleProvider
    const tok = provider ? credentialOf(provider.store()) : undefined
    const connected = Boolean(provider && tok && tok.refreshToken)
    client.rawTools = connected ? (GOOGLE_TOOL_DEFS[kind] as any) : []
    client.status = connected ? 'ready' : 'stopped'
    client.error = connected ? undefined : 'Not connected'
    this.onChange?.()
  }

  stopAll(): void { for (const c of this.clients.values()) c.stop() }

  // ---- tools ----
  private exposed(): Array<ToolDef & { server: string; serverId: string; tool: string; client: McpClient }> {
    const out: Array<ToolDef & { server: string; serverId: string; tool: string; client: McpClient }> = []
    for (const c of this.clients.values()) {
      if (c.status !== 'ready') continue
      for (const t of c.rawTools) {
        out.push({ name: ('mcp__' + san(c.cfg.name) + '__' + san(t.name)).slice(0, 64), description: (t.description || t.name) + ' (MCP server: ' + c.cfg.name + ')', schema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }, server: c.cfg.name, serverId: c.cfg.id, tool: t.name, client: c })
      }
    }
    return out
  }
  tools(): Array<ToolDef & { server: string; serverId: string; tool: string }> { return this.exposed().map(({ client: _c, ...rest }) => rest) }

  private extractTaskId(result: any): string | null {
    if (!result || typeof result !== 'object') return null
    const meta = result._meta || {}
    const v = meta.taskId || meta.relatedTaskId || result.taskId || (result.structuredContent && result.structuredContent.taskId)
    return typeof v === 'string' && v ? v : null
  }

  async call(exposedName: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; isError: boolean }> {
    const t = this.exposed().find((x) => x.name === exposedName)
    if (!t) return { text: 'MCP tool ' + exposedName + ' is not available (server stopped?)', isError: true }
    if (isGoogleServerId(t.client.cfg.id)) {
      try {
        if (!this.googleProvider) return { text: 'Google connector is not configured', isError: true }
        const result = await dispatchGoogleTool(GOOGLE_SERVER_IDS[t.client.cfg.id], t.tool, args || {}, this.googleProvider)
        return { text: typeof result === 'string' ? result : JSON.stringify(result, null, 1), isError: false }
      } catch (e) { return { text: 'Google tool failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
    }
    try {
      const r = await t.client.request('tools/call', { name: t.tool, arguments: args || {} }, 300000, signal)
      const taskId = this.extractTaskId(r)
      if (taskId) {
        this.registerTask(t.client, taskId)
        void this.pollTask(taskId)
        return { text: contentToText(r) + '\n[Async MCP task ' + taskId + ' started on ' + t.server + '; use McpTaskCheck / McpTaskResumePolling for its result.]', isError: Boolean(r && r.isError) }
      }
      return { text: contentToText(r), isError: Boolean(r && r.isError) }
    } catch (e) { return { text: 'MCP call failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }

  // ---- async tasks ----
  private registerTask(client: McpClient, taskId: string): TaskRecord {
    let rec = this.taskRecords.get(taskId)
    if (!rec) { rec = { taskId, server: client.cfg.name, status: 'working' }; this.taskRecords.set(taskId, rec) }
    return rec
  }
  private clientForTask(rec: TaskRecord): McpClient | undefined {
    return Array.from(this.clients.values()).find((c) => c.cfg.name === rec.server)
  }
  private async pollOnce(rec: TaskRecord): Promise<McpTaskInfo> {
    const client = this.clientForTask(rec)
    if (!client) { rec.status = 'failed'; rec.result = 'MCP server is no longer connected'; return rec }
    try {
      const r = await client.request('tasks/get', { taskId: rec.taskId }, 30000)
      if (r && typeof r.status === 'string') rec.status = r.status
      if (r && r.elicitation) rec.elicitation = r.elicitation
      if (rec.status === 'input-required' && rec.elicitation && this.elicitationHandler) {
        const answer = await this.elicitationHandler(rec.server, rec.elicitation).catch(() => ({ action: 'cancel' }))
        try { await client.request('tasks/respond', { taskId: rec.taskId, result: answer }, 30000) } catch { /* best effort */ }
        rec.elicitation = undefined
      }
      if (rec.status === 'completed' && !rec.result) {
        const res = await client.request('tasks/result', { taskId: rec.taskId }, 30000)
        rec.result = contentToText(res)
      }
      if (rec.status === 'failed' && r && r.error) rec.result = String(r.error.message || r.error)
    } catch (e) { rec.status = 'failed'; rec.result = e instanceof Error ? e.message : String(e) }
    return rec
  }
  private async pollTask(taskId: string): Promise<void> {
    const rec = this.taskRecords.get(taskId)
    if (!rec || rec.poller) return
    rec.poller = (async () => {
      const deadline = Date.now() + 10 * 60 * 1000
      while (Date.now() < deadline) {
        const info = await this.pollOnce(rec)
        if (['completed', 'failed', 'cancelled'].includes(info.status)) { this.onTaskNotice?.('MCP task ' + taskId + ' on ' + rec.server + ' ' + info.status); return }
        await new Promise((r) => setTimeout(r, 2000))
      }
      this.onTaskNotice?.('MCP task ' + taskId + ' on ' + rec.server + ' still running after 10 minutes')
    })()
    await rec.poller.catch(() => undefined)
  }
  async taskCheck(taskId: string): Promise<McpTaskInfo> {
    const rec = this.taskRecords.get(taskId)
    if (!rec) return { taskId, server: '', status: 'unknown', result: 'Unknown task ' + taskId + ' (not started by this session)' }
    return this.pollOnce(rec)
  }
  async taskResumePolling(taskId: string, signal: AbortSignal): Promise<McpTaskInfo> {
    const rec = this.taskRecords.get(taskId)
    if (!rec) return { taskId, server: '', status: 'unknown', result: 'Unknown task ' + taskId }
    while (!signal.aborted) {
      const info = await this.pollOnce(rec)
      if (['completed', 'failed', 'cancelled'].includes(info.status)) return info
      await new Promise((r) => setTimeout(r, 1000))
    }
    return rec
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
      if (settled || Date.now() >= deadline || (signal && signal.aborted)) {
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
    for (const c of this.matchingClients(server ? [server] : undefined)) out.push(...c.events)
    return out.sort((a, b) => a.at - b.at)
  }
  async waitForEvent(match: { server?: string; event?: string }, timeoutMs: number, signal: AbortSignal): Promise<McpEventRecord | null> {
    const started = Date.now()
    const deadline = started + Math.max(0, timeoutMs)
    const matches = (e: McpEventRecord): boolean => {
      if (match.server && e.server !== match.server && !this.matchingClients([match.server]).some((c) => c.cfg.name === e.server)) return false
      if (match.event && e.method !== match.event && !e.method.includes(match.event)) return false
      return true
    }
    for (;;) {
      const hit = this.eventsFor(match.server).filter((e) => e.at >= started && matches(e))[0]
      if (hit) return hit
      if (Date.now() >= deadline || signal.aborted) return null
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  // ---- prompts ----
  listPrompts(): Array<{ server: string; name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }> {
    const out: Array<{ server: string; name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }> = []
    for (const c of this.clients.values()) {
      if (c.status !== 'ready' || !c.hasPrompts) continue
      for (const p of c.rawPrompts) out.push({ server: c.cfg.name, name: p.name, description: p.description, arguments: p.arguments })
    }
    return out
  }
  async getPrompt(server: string, prompt: string, args: Record<string, string>): Promise<string> {
    const c = Array.from(this.clients.values()).find((x) => x.status === 'ready' && (x.cfg.name === server || x.cfg.id === server))
    if (!c) throw new Error('No connected MCP server "' + server + '" with prompts')
    const r = await c.request('prompts/get', { name: prompt, arguments: args || {} }, 30000)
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
  private resourceClients(server?: string): McpClient[] {
    return Array.from(this.clients.values()).filter((c) => c.status === 'ready' && c.hasResources && (!server || c.cfg.name === server || c.cfg.id === server))
  }
  async listResources(server?: string): Promise<Array<{ server: string; uri: string; name?: string; description?: string; mimeType?: string }>> {
    const out: Array<{ server: string; uri: string; name?: string; description?: string; mimeType?: string }> = []
    for (const c of this.resourceClients(server)) {
      try {
        const r = await c.request('resources/list', {}, 20000)
        for (const x of (r && r.resources) || []) out.push({ server: c.cfg.name, uri: x.uri, name: x.name, description: x.description, mimeType: x.mimeType })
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
        const r = await c.request('resources/read', { uri }, 30000)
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
