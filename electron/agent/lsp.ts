// Generic LSP-over-stdio client: one server per workspace root, Content-Length framing. Electron-free.
import fs from 'fs'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import { childEnv } from './env'

const REQUEST_TIMEOUT = 10000
const IDLE_MS = 60000
const TICK3 = String.fromCharCode(96).repeat(3)

const EXT_SERVERS: Record<string, Array<{ cmd: string; args: string[] }>> = {
  '.ts': [{ cmd: 'typescript-language-server', args: ['--stdio'] }],
  '.tsx': [{ cmd: 'typescript-language-server', args: ['--stdio'] }],
  '.js': [{ cmd: 'typescript-language-server', args: ['--stdio'] }],
  '.jsx': [{ cmd: 'typescript-language-server', args: ['--stdio'] }],
  '.mjs': [{ cmd: 'typescript-language-server', args: ['--stdio'] }],
  '.cjs': [{ cmd: 'typescript-language-server', args: ['--stdio'] }],
  '.swift': [{ cmd: 'sourcekit-lsp', args: [] }],
  '.go': [{ cmd: 'gopls', args: [] }],
  '.rs': [{ cmd: 'rust-analyzer', args: [] }],
  '.py': [{ cmd: 'pylsp', args: [] }, { cmd: 'pyright-langserver', args: ['--stdio'] }],
  '.c': [{ cmd: 'clangd', args: [] }],
  '.cpp': [{ cmd: 'clangd', args: [] }],
  '.cc': [{ cmd: 'clangd', args: [] }],
  '.h': [{ cmd: 'clangd', args: [] }],
  '.hpp': [{ cmd: 'clangd', args: [] }]
}

const whichCache = new Map<string, string | null>()
export function which(cmd: string): string | null {
  const hit = whichCache.get(cmd)
  if (hit !== undefined) return hit
  let found: string | null = null
  const dirs = (childEnv().PATH || '').split(path.delimiter)
  for (const d of [...dirs, '/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin']) {
    if (!d) continue
    const p = path.join(d, cmd)
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) { found = p; break } } catch { /* next */ }
  }
  whichCache.set(cmd, found)
  return found
}

export function serverForFile(filePath: string): { cmd: string; args: string[]; bin: string } | { error: string } {
  const ext = path.extname(filePath).toLowerCase()
  const candidates = EXT_SERVERS[ext] || []
  if (!candidates.length) return { error: 'No language server is configured for "' + (ext || '(no extension)') + '" files.' }
  for (const c of candidates) { const bin = which(c.cmd); if (bin) return { ...c, bin } }
  return { error: 'No language server found for ' + ext + ' files (looked for: ' + candidates.map((c) => c.cmd).join(', ') + '). Install one and it will be used automatically.' }
}

export function fileUri(p: string): string { return 'file://' + p.split(path.sep).join('/') }
export function uriToPath(uri: string): string {
  if (!uri.startsWith('file://')) return uri
  try { return decodeURIComponent(new URL(uri).pathname) } catch { return uri.slice(7) }
}

interface Pending { resolve(v: any): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }

export class LspServer {
  private proc: ChildProcess | null = null
  private buffer = Buffer.alloc(0)
  private nextId = 1
  private pending = new Map<number, Pending>()
  private opened = new Map<string, number>()
  private startPromise: Promise<void> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  readonly callHierarchyItems = new Map<string, any[]>()

  constructor(public root: string, private serverBin: string, private serverArgs: string[]) {}

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => { void this.dispose().catch(() => undefined) }, IDLE_MS)
    this.idleTimer.unref?.()
  }

  async start(): Promise<void> {
    if (this.startPromise) return this.startPromise
    this.startPromise = (async () => {
      const proc = spawn(this.serverBin, this.serverArgs, { cwd: this.root, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
      this.proc = proc
      proc.stdout?.on('data', (d: Buffer) => this.onData(d))
      proc.stderr?.on('data', () => undefined)
      proc.stdin?.on('error', () => undefined)
      proc.on('close', () => {
        for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('language server exited')) }
        this.pending.clear(); this.proc = null; this.startPromise = null; this.opened.clear()
      })
      await this.request('initialize', {
        processId: process.pid,
        rootUri: fileUri(this.root),
        rootPath: this.root,
        workspaceFolders: [{ uri: fileUri(this.root), name: path.basename(this.root) }],
        capabilities: {
          textDocument: {
            definition: { linkSupport: true },
            references: { dynamicRegistration: false },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            workspaceSymbol: { dynamicRegistration: false },
            implementation: { linkSupport: true },
            synchronization: { didOpen: true, didChange: false, didClose: false }
          },
          workspace: { symbol: { dynamicRegistration: false } }
        }
      })
      this.notify('initialized', {})
    })()
    return this.startPromise
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      const header = this.buffer.subarray(0, headerEnd).toString('ascii')
      const m = /Content-Length:\s*(\d+)/i.exec(header)
      if (!m) { this.buffer = this.buffer.subarray(headerEnd + 4); continue }
      const len = Number(m[1]); const start = headerEnd + 4
      if (this.buffer.length < start + len) return
      const body = this.buffer.subarray(start, start + len).toString('utf8')
      this.buffer = this.buffer.subarray(start + len)
      let msg: any
      try { msg = JSON.parse(body) } catch { continue }
      this.onMessage(msg)
    }
  }

  private onMessage(msg: any): void {
    if (msg.id != null && (msg.result !== undefined || msg.error)) {
      const p = this.pending.get(msg.id); if (!p) return
      this.pending.delete(msg.id); clearTimeout(p.timer)
      if (msg.error) p.reject(new Error(msg.error.message || 'LSP error')); else p.resolve(msg.result)
      return
    }
    if (msg.method && msg.id != null) {
      if (msg.method === 'window/workDoneProgress/create' || msg.method === 'client/registerCapability') this.write({ jsonrpc: '2.0', id: msg.id, result: null })
      else if (msg.method === 'workspace/configuration') {
        const n = Array.isArray(msg.params?.items) ? msg.params.items.length : 1
        this.write({ jsonrpc: '2.0', id: msg.id, result: Array.from({ length: n }, () => ({})) })
      } else this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported' } })
    }
  }

  private write(obj: unknown): void {
    const body = JSON.stringify(obj)
    try { this.proc?.stdin?.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body) } catch { /* gone */ }
  }
  private notify(method: string, params?: unknown): void { this.write({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) }) }

  request(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT): Promise<any> {
    this.touch()
    return new Promise((resolve, reject) => {
      if (!this.proc) return reject(new Error('language server is not running'))
      const id = this.nextId++
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('LSP request "' + method + '" timed out after ' + Math.round(timeoutMs / 1000) + 's')) }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  async ensureOpen(absPath: string): Promise<string> {
    const uri = fileUri(absPath)
    if (!this.opened.has(uri)) {
      let text = ''
      try { text = fs.readFileSync(absPath, 'utf8') } catch { /* missing: open empty */ }
      this.notify('textDocument/didOpen', { textDocument: { uri, languageId: langId(absPath), version: 1, text } })
      this.opened.set(uri, 1)
    }
    return uri
  }

  async call(method: string, params: unknown): Promise<any> { await this.start(); return this.request(method, params) }

  async prepareCallHierarchy(absPath: string, line: number, character: number): Promise<any[]> {
    const uri = await this.ensureOpen(absPath)
    const items = await this.request('textDocument/prepareCallHierarchy', { textDocument: { uri }, position: { line, character } })
    const arr = Array.isArray(items) ? items : items ? [items] : []
    this.callHierarchyItems.set(absPath + ':' + line + ':' + character, arr)
    return arr
  }

  async callHierarchy(method: 'callHierarchy/incomingCalls' | 'callHierarchy/outgoingCalls', absPath: string, line: number, character: number): Promise<any> {
    await this.start()
    const key = absPath + ':' + line + ':' + character
    let items = this.callHierarchyItems.get(key)
    if (!items || !items.length) items = await this.prepareCallHierarchy(absPath, line, character)
    const item = items[0]
    if (!item) throw new Error('No call hierarchy item at ' + absPath + ':' + (line + 1) + ':' + (character + 1) + '. The position may not be on a callable symbol.')
    return this.request(method, { item })
  }

  async dispose(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    const proc = this.proc
    if (!proc) return
    try {
      await Promise.race([
        this.request('shutdown', null, 3000).catch(() => undefined).then(() => this.notify('exit')),
        new Promise((r) => setTimeout(r, 3000))
      ])
    } catch { /* ignore */ }
    try { proc.kill('SIGTERM') } catch { /* gone */ }
    this.proc = null; this.startPromise = null
  }
}

function langId(p: string): string {
  switch (path.extname(p).toLowerCase()) {
    case '.ts': return 'typescript'
    case '.tsx': return 'typescriptreact'
    case '.js': case '.mjs': case '.cjs': return 'javascript'
    case '.jsx': return 'javascriptreact'
    case '.swift': return 'swift'
    case '.go': return 'go'
    case '.rs': return 'rust'
    case '.py': return 'python'
    case '.c': case '.h': return 'c'
    case '.cpp': case '.cc': case '.hpp': return 'cpp'
    default: return 'plaintext'
  }
}

export class LspManager {
  private servers = new Map<string, LspServer>()
  rootFor(absPath: string, cwd: string): string {
    const markers = ['Package.swift', 'go.mod', 'Cargo.toml', 'pyproject.toml', 'setup.py', 'tsconfig.json', 'package.json', '.git']
    let dir = path.dirname(absPath)
    const stop = path.resolve(cwd)
    for (;;) {
      for (const m of markers) if (fs.existsSync(path.join(dir, m))) return dir
      if (dir === stop || dir === path.dirname(dir)) break
      dir = path.dirname(dir)
    }
    return path.dirname(absPath)
  }
  async serverFor(absPath: string, cwd: string): Promise<{ server: LspServer | null; error?: string }> {
    const found = serverForFile(absPath)
    if ('error' in found) return { server: null, error: found.error }
    const root = this.rootFor(absPath, cwd)
    const key = root + '|' + found.bin
    let s = this.servers.get(key)
    if (!s) { s = new LspServer(root, found.bin, found.args); this.servers.set(key, s) }
    await s.start()
    return { server: s }
  }
  async disposeAll(): Promise<void> {
    await Promise.allSettled(Array.from(this.servers.values()).map((s) => s.dispose()))
    this.servers.clear()
  }
}

export function normalizeLocations(result: unknown): Array<{ uri: string; range?: any }> {
  if (!result) return []
  const arr = Array.isArray(result) ? result : [result]
  const out: Array<{ uri: string; range?: any }> = []
  for (const a of arr) {
    if (!a || typeof a !== 'object') continue
    if (a.uri && a.range) out.push(a)
    else if (a.targetUri) out.push({ uri: a.targetUri, range: a.targetSelectionRange || a.targetRange })
    else if (a.location) out.push(a.location)
  }
  return out
}

export function formatLocations(result: unknown): string {
  const locs = normalizeLocations(result)
  if (!locs.length) return '(no results)'
  return locs.map((l) => {
    const p = uriToPath(l.uri)
    const line = (l.range?.start?.line ?? 0) + 1
    const col = (l.range?.start?.character ?? 0) + 1
    let snippet = ''
    try {
      const lines = fs.readFileSync(p, 'utf8').split('\n')
      const text = (lines[l.range?.start?.line ?? 0] || '').trim()
      if (text) snippet = '  ' + text.slice(0, 160)
    } catch { /* missing */ }
    return p + ':' + line + ':' + col + (snippet ? '\n' + snippet : '')
  }).join('\n')
}

export function formatSymbols(symbols: unknown): string {
  if (!symbols || (Array.isArray(symbols) && !symbols.length)) return '(no symbols)'
  const lines: string[] = []
  const walk = (s: any, depth: number): void => {
    if (!s || typeof s !== 'object') return
    if (Array.isArray(s)) { s.forEach((x) => walk(x, depth)); return }
    const range = s.range || s.location?.range
    const at = range ? ':' + (range.start.line + 1) + ':' + (range.start.character + 1) : ''
    lines.push('  '.repeat(depth) + (s.name ?? '?') + (s.kind != null ? ' [' + symbolKindName(s.kind) + ']' : '') + at)
    if (Array.isArray(s.children)) s.children.forEach((c: any) => walk(c, depth + 1))
  }
  walk(symbols, 0)
  return lines.join('\n')
}

const KINDS = ['', 'File', 'Module', 'Namespace', 'Package', 'Class', 'Interface', 'Method', 'Function', 'Variable', 'Constant', 'String', 'Number', 'Boolean', 'Array', 'Object', 'Key', 'Null', 'EnumMember', 'Enum', 'Struct', 'Interface2', 'TypeParameter', 'Type', 'Operator', 'Constructor']
export function symbolKindName(k: number): string { return KINDS[k] || 'Symbol' }

export function formatHover(result: unknown): string {
  const c = result && typeof result === 'object' ? (result as any).contents : undefined
  if (!c) return '(no hover information)'
  const parts: string[] = []
  const push = (v: any): void => {
    if (typeof v === 'string') parts.push(v)
    else if (Array.isArray(v)) v.forEach(push)
    else if (v && typeof v === 'object') {
      if (typeof v.value === 'string') parts.push(v.value)
      else if (Array.isArray(v.value)) v.value.forEach((x: string) => parts.push(x))
    }
  }
  push(c)
  const text = parts.join('\n').split('\n').filter((l) => l.trim() !== TICK3 && !l.startsWith(TICK3)).join('\n').trim()
  return text || '(no hover information)'
}

export function formatCallHierarchy(result: unknown, kind: 'incoming' | 'outgoing'): string {
  if (!Array.isArray(result) || !result.length) return '(no ' + kind + ' calls)'
  return result.map((r: any) => {
    const i = r.from || r.to || {}
    const uri = i.uri ? uriToPath(i.uri) : '?'
    const range = i.selectionRange || i.range
    const at = range ? ':' + (range.start.line + 1) + ':' + (range.start.character + 1) : ''
    const count = Array.isArray(r.fromRanges) ? ' (' + r.fromRanges.length + ' call site(s))' : ''
    return (i.name || '(symbol)') + ' [' + symbolKindName(i.kind) + ']  ' + uri + at + count
  }).join('\n')
}
