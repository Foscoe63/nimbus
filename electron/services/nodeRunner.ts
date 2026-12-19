// Runs Node scripts for MCP servers, workflows, connectors and DXT extensions.
// In the packaged app the ELECTRON_RUN_AS_NODE fuse is disabled, so Electron main
// runs scripts in utilityProcess (a real Node.js utility process). A tiny stdin/stdout
// bridge shim lets ChildProcess-style transports keep working over parentPort.
// Under plain Node (tests, dev CLI) it falls back to child_process.spawn(process.execPath, ...).
import { spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PassThrough, Writable } from 'stream'

export interface NodeRunnerOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  stdio?: unknown
  detached?: boolean
  serviceName?: string
}

const BRIDGE_SOURCE = String.raw`'use strict';
const { pathToFileURL } = require('url');
const { PassThrough } = require('stream');
const parentPort = process.parentPort;
const scriptPath = process.argv[2];
const args = process.argv.slice(3);
if (!scriptPath) {
  process.stderr.write('nimbus node runner: missing script path\n');
  process.exit(2);
}
function toText(chunk, encoding) {
  if (typeof chunk === 'string') return chunk;
  if (Buffer.isBuffer(chunk)) return chunk.toString('utf8');
  return String(chunk);
}
function post(type, data) {
  try { parentPort.postMessage({ type: type, data: data }); } catch (e) { /* parent gone */ }
}
const stdin = new PassThrough();
try { Object.defineProperty(process, 'stdin', { value: stdin, configurable: true, writable: true }); } catch (e) { /* keep original */ }
if (parentPort) {
  parentPort.on('message', function (event) {
    const m = event && event.data;
    if (!m) return;
    if (m.type === 'stdin') { try { stdin.write(String(m.data)); } catch (e) { /* closed */ } }
    else if (m.type === 'stdin-end') { try { stdin.end(); } catch (e) { /* closed */ } }
  });
}
function patchStream(name, type) {
  const stream = process[name];
  if (!stream) return;
  stream.write = function (chunk, encoding, cb) {
    if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    post(type, toText(chunk, encoding));
    if (typeof cb === 'function') { try { cb(); } catch (e) { /* ignore */ } }
    return true;
  };
}
patchStream('stdout', 'stdout');
patchStream('stderr', 'stderr');
process.argv = [process.argv[0], scriptPath].concat(args);
const target = pathToFileURL(scriptPath).href;
import(target).catch(function (err) {
  post('stderr', 'nimbus node runner: failed to load ' + scriptPath + ': ' + ((err && err.stack) || err) + '\n');
  process.exit(1);
});
`

let bridgePath: string | null = null

function ensureBridgeShim(): string {
  if (bridgePath && fs.existsSync(bridgePath)) return bridgePath
  const dir = path.join(os.tmpdir(), 'nimbus-node-runner')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const hash = crypto.createHash('sha256').update(BRIDGE_SOURCE).digest('hex').slice(0, 16)
  const file = path.join(dir, 'bridge-' + hash + '.cjs')
  try {
    if (!fs.existsSync(file)) fs.writeFileSync(file, BRIDGE_SOURCE, { mode: 0o600 })
  } catch { /* concurrent writer */ }
  bridgePath = file
  return file
}

interface UtilityProcessLike {
  pid?: number
  postMessage(message: unknown): void
  kill(): boolean
  on(event: string, listener: (...args: any[]) => void): unknown
  once(event: string, listener: (...args: any[]) => void): unknown
}

interface ElectronLike {
  utilityProcess?: { fork(modulePath: string, args?: string[], options?: Record<string, unknown>): UtilityProcessLike }
  app?: { isReady?: () => boolean }
}

function electronModule(): ElectronLike | null {
  if (!process.versions.electron) return null
  try {
    // Lazy require so this module stays importable under plain Node (tests, build scripts).
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const e = require('electron') as ElectronLike | string
    if (e && typeof e === 'object' && e.utilityProcess && typeof e.utilityProcess.fork === 'function') return e
  } catch { /* not in Electron */ }
  return null
}

/** True when Electron main can fork utility processes (the supported packaged runtime). */
export function utilityProcessAvailable(): boolean {
  const e = electronModule()
  if (!e || !e.utilityProcess) return false
  try { if (e.app && typeof e.app.isReady === 'function' && !e.app.isReady()) return false } catch { /* assume ready */ }
  return true
}

/** Minimal ChildProcess-compatible wrapper around an Electron UtilityProcess. */
class UtilityChild extends EventEmitter {
  stdin: Writable
  stdout: PassThrough
  stderr: PassThrough
  pid: number | undefined
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  connected = false
  private proc: UtilityProcessLike
  private spawned = false
  private exited = false
  private closed = false
  private queue: Array<{ type: string; data?: string }> = []

  constructor(proc: UtilityProcessLike) {
    super()
    this.proc = proc
    const send = (msg: { type: string; data?: string }): void => {
      if (!this.spawned && !this.exited) { this.queue.push(msg); return }
      try { proc.postMessage(msg) } catch { /* process gone */ }
    }
    const stdin = new Writable({
      write: (chunk: Buffer | string, _enc: BufferEncoding, cb: (err?: Error | null) => void) => {
        send({ type: 'stdin', data: typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk) })
        cb()
      },
      final: (cb: (err?: Error | null) => void) => { send({ type: 'stdin-end' }); cb() }
    })
    stdin.on('error', () => undefined)
    this.stdin = stdin
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    proc.on('spawn', () => {
      this.spawned = true
      this.pid = proc.pid
      const queued = this.queue
      this.queue = []
      for (const m of queued) { try { proc.postMessage(m) } catch { /* gone */ } }
      this.emit('spawn')
    })
    proc.on('message', (msg: unknown) => {
      if (!msg || typeof msg !== 'object') return
      const m = msg as { type?: string; data?: unknown }
      if (m.type === 'stdout') this.stdout.write(String(m.data ?? ''))
      else if (m.type === 'stderr') this.stderr.write(String(m.data ?? ''))
    })
    proc.on('exit', (code: number) => this.onExit(code))
    proc.on('error', (type: string, location: string) => {
      this.emit('error', new Error('utility process error: ' + String(type || 'FatalError') + (location ? ' at ' + location : '')))
    })
  }

  private onExit(code: number): void {
    if (this.exited) return
    this.exited = true
    this.exitCode = typeof code === 'number' ? code : 0
    this.emit('exit', this.exitCode, null)
    // Give queued parentPort stdout/stderr messages one turn to arrive, then close the streams.
    setImmediate(() => setImmediate(() => this.finishClose()))
  }

  private finishClose(): void {
    if (this.closed) return
    this.closed = true
    try { this.stdout.end() } catch { /* ignore */ }
    try { this.stderr.end() } catch { /* ignore */ }
    try { this.stdin.end() } catch { /* ignore */ }
    this.emit('close', this.exitCode, null)
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    if (this.exited) return false
    this.killed = true
    const sig = typeof signal === 'string' ? signal : 'SIGTERM'
    if (this.pid && (sig === 'SIGKILL' || sig === 'SIGTERM')) {
      try { process.kill(this.pid, sig); return true } catch { /* fall back */ }
    }
    try { return Boolean(this.proc.kill()) } catch { return false }
  }

  unref(): void { /* utility processes follow the Electron app lifetime */ }
  ref(): void { /* no-op */ }
  disconnect(): void { try { this.proc.kill() } catch { /* gone */ } }
}

/**
 * Spawn a Node.js script. Under Electron main this uses utilityProcess.fork (works with the
 * RunAsNode fuse disabled); under plain Node it falls back to child_process.spawn with
 * ELECTRON_RUN_AS_NODE=1 (used by dev CLIs and tests).
 */
export function spawnNodeScript(scriptPath: string, args: string[] = [], options: NodeRunnerOptions = {}): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...(options.env || process.env) }
  delete env.ELECTRON_RUN_AS_NODE
  const cwd = options.cwd || process.cwd()
  if (utilityProcessAvailable()) {
    const e = electronModule()
    const shim = ensureBridgeShim()
    try {
      const proc = e!.utilityProcess!.fork(shim, [scriptPath, ...args], {
        env,
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        serviceName: options.serviceName || 'Nimbus Node'
      })
      return new UtilityChild(proc) as unknown as ChildProcess
    } catch (err) {
      // Fall through to child_process only if the fuse still allows it (dev Electron / plain Node).
      if (!runAsNodeFuseEnabled()) throw err
    }
  }
  const fallbackEnv = { ...env, ELECTRON_RUN_AS_NODE: '1' }
  return spawn(process.execPath, [scriptPath, ...args], {
    cwd,
    env: fallbackEnv,
    stdio: (options.stdio as ['pipe', 'pipe', 'pipe']) || ['pipe', 'pipe', 'pipe'],
    detached: options.detached
  })
}

const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
let cachedRunAsNode: boolean | null = null

function fuseFilePath(execPath: string): string {
  if (execPath.endsWith('.app')) return path.resolve(execPath, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework')
  if (execPath.includes('.app')) return path.resolve(execPath, '..', '..', 'Frameworks', 'Electron Framework.framework', 'Electron Framework')
  return execPath
}

/**
 * Read the Electron fuse wire from the running binary (chunked scan, no full-file load).
 * Returns true when RunAsNode is enabled (dev Electron), false in the hardened package.
 * Outside Electron (plain Node) there is no fuse and Node can be spawned normally.
 */
export function runAsNodeFuseEnabled(): boolean {
  if (!process.versions.electron) return true
  if (cachedRunAsNode !== null) return cachedRunAsNode
  let enabled = false
  try {
    const file = fuseFilePath(process.execPath)
    const fd = fs.openSync(file, 'r')
    try {
      const stat = fs.fstatSync(fd)
      const chunkSize = 8 * 1024 * 1024
      const buf = Buffer.alloc(chunkSize)
      let pos = 0
      let carry = Buffer.alloc(0)
      let offset = -1
      while (pos < stat.size) {
        const n = fs.readSync(fd, buf, 0, Math.min(chunkSize, stat.size - pos), pos)
        if (n <= 0) break
        const data = Buffer.concat([carry, buf.subarray(0, n)])
        const idx = data.indexOf(SENTINEL)
        if (idx >= 0) { offset = pos - carry.length + idx; break }
        carry = data.subarray(Math.max(0, data.length - (SENTINEL.length - 1)))
        pos += n
      }
      if (offset >= 0) {
        // Sentinel + 2 bytes (version, wire length) + RunAsNode byte (first fuse).
        const hdr = Buffer.alloc(3)
        if (fs.readSync(fd, hdr, 0, 3, offset + SENTINEL.length) === 3) enabled = hdr[2] === 49
      }
    } finally { fs.closeSync(fd) }
  } catch { enabled = false }
  cachedRunAsNode = enabled
  return enabled
}
