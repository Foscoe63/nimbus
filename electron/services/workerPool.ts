// Reusable worker_threads pool for offloading CPU-heavy work from the Electron main thread.
// Workers are plain Node .cjs scripts shipped in electron/workers (extraResources -> resources/workers).
import { Worker } from 'node:worker_threads'
import fs from 'node:fs'
import path from 'node:path'

export interface WorkerPoolOptions {
  /** Max concurrent worker threads (default 1). */
  size?: number
  /** Default per-request timeout in ms (default 30000). */
  timeoutMs?: number
  /** Explicit worker script directory (tests / custom layouts). */
  workerDir?: string
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface Slot {
  worker: Worker
  pending: Map<number, Pending>
  busy: number
  dead: boolean
}

interface WorkerReply {
  id: number
  ok: boolean
  result?: unknown
  error?: { message?: string; stack?: string; handlerError?: boolean }
}

function makeError(message: string, code: string): Error & { code?: string } {
  const e = new Error(message) as Error & { code?: string }
  e.code = code
  return e
}

function electronAppInfo(): { isPackaged?: boolean; getAppPath?: () => string } | null {
  try {
    // Lazy require so this module stays usable under plain Node (tests) and ESM fallbacks.
    const req = typeof require === 'function' ? require : null
    if (!req) return null
    const e = req('electron') as { app?: { isPackaged?: boolean; getAppPath?: () => string } } | string
    if (e && typeof e === 'object' && e.app) return e.app
  } catch { /* not running inside Electron */ }
  return null
}

function candidateDirs(explicit?: string): string[] {
  const dirs: string[] = []
  if (explicit) dirs.push(explicit)
  if (process.env.NIMBUS_WORKERS_DIR) dirs.push(process.env.NIMBUS_WORKERS_DIR)
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  // Packaged: process.resourcesPath/workers (extraResources). Checked before dev paths below.
  if (resPath) dirs.push(path.join(resPath, 'workers'))
  const appInfo = electronAppInfo()
  if (appInfo) {
    try { const appPath = appInfo.getAppPath?.(); if (appPath) dirs.push(path.join(appPath, 'electron', 'workers')) } catch { /* ignore */ }
  }
  // Dev fallbacks relative to this module (out/main -> project root) and cwd.
  dirs.push(path.join(__dirname, '..', 'workers'))
  dirs.push(path.join(__dirname, '..', '..', 'electron', 'workers'))
  dirs.push(path.join(process.cwd(), 'electron', 'workers'))
  return dirs
}

/** Resolve a worker script shipped in electron/workers/<file> (also works under plain Node/tests). */
export function resolveWorkerScript(file: string, workerDir?: string): string | null {
  for (const dir of candidateDirs(workerDir)) {
    const candidate = path.join(dir, file)
    try { if (fs.existsSync(candidate)) return candidate } catch { /* ignore */ }
  }
  return null
}

const registry = new Set<WorkerPool>()
let exitHook = false

function installExitHook(): void {
  if (exitHook) return
  exitHook = true
  process.once('exit', () => { for (const pool of registry) pool.terminateNow() })
}

export class WorkerPool {
  private scriptFile: string
  private scriptPath: string | null = null
  private opts: WorkerPoolOptions
  private slots: Slot[] = []
  private seq = 0
  private closed = false

  constructor(scriptFile: string, opts: WorkerPoolOptions = {}) {
    this.scriptFile = scriptFile
    this.opts = opts
    registry.add(this)
    installExitHook()
  }

  private maxSize(): number {
    return Math.max(1, Math.floor(this.opts.size || 1))
  }

  private resolve(): string | null {
    if (this.scriptPath && fs.existsSync(this.scriptPath)) return this.scriptPath
    this.scriptPath = resolveWorkerScript(this.scriptFile, this.opts.workerDir)
    return this.scriptPath
  }

  private spawn(): Slot | null {
    const script = this.resolve()
    if (!script) return null
    let worker: Worker
    try {
      worker = new Worker(script)
    } catch {
      return null
    }
    const slot: Slot = { worker, pending: new Map(), busy: 0, dead: false }
    worker.on('message', (msg: WorkerReply) => this.onMessage(slot, msg))
    worker.on('error', (err: Error) => this.failSlot(slot, makeError(err?.message || 'Worker error', 'WORKER_CRASH')))
    worker.on('exit', (code: number) => {
      if (!slot.dead) this.failSlot(slot, makeError('Worker exited unexpectedly (code ' + code + ')', 'WORKER_CRASH'))
    })
    // Idle workers must not keep the process alive; ref() is called while a request is in flight.
    worker.unref()
    return slot
  }

  private removeSlot(slot: Slot): void {
    slot.dead = true
    this.slots = this.slots.filter((s) => s !== slot)
  }

  private failSlot(slot: Slot, err: Error): void {
    if (slot.dead) return
    this.removeSlot(slot)
    for (const p of slot.pending.values()) { clearTimeout(p.timer); p.reject(err) }
    slot.pending.clear()
    try { void slot.worker.terminate() } catch { /* ignore */ }
  }

  private onMessage(slot: Slot, msg: WorkerReply): void {
    if (!msg || typeof msg.id !== 'number') return
    const p = slot.pending.get(msg.id)
    if (!p) return
    slot.pending.delete(msg.id)
    clearTimeout(p.timer)
    slot.busy = Math.max(0, slot.busy - 1)
    if (slot.busy === 0 && !slot.dead) { try { slot.worker.unref() } catch { /* ignore */ } }
    if (msg.ok) { p.resolve(msg.result); return }
    const message = String(msg.error?.message || 'Worker handler failed')
    p.reject(makeError(message, msg.error?.handlerError ? 'WORKER_HANDLER_ERROR' : 'WORKER_ERROR'))
  }

  private pickSlot(): Slot | null {
    let best: Slot | null = null
    for (const s of this.slots) {
      if (s.dead) continue
      if (!best || s.busy < best.busy) best = s
    }
    if (best && best.busy === 0) return best
    if (this.slots.length < this.maxSize()) {
      const fresh = this.spawn()
      if (fresh) { this.slots.push(fresh); return fresh }
    }
    return best
  }

  request<T = unknown>(type: string, payload?: unknown, opts?: { timeoutMs?: number }): Promise<T> {
    if (this.closed) return Promise.reject(makeError('Worker pool is shut down', 'WORKER_CLOSED'))
    const slot = this.pickSlot()
    if (!slot) {
      return Promise.reject(makeError('Worker script not found: ' + this.scriptFile, 'WORKER_NOT_FOUND'))
    }
    const id = ++this.seq
    const timeoutMs = opts?.timeoutMs ?? this.opts.timeoutMs ?? 30000
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const p = slot.pending.get(id)
        if (!p) return
        slot.pending.delete(id)
        slot.busy = Math.max(0, slot.busy - 1)
        p.reject(makeError('Worker request timed out after ' + timeoutMs + 'ms (' + type + ')', 'WORKER_TIMEOUT'))
        // A stuck worker is replaced on the next request.
        this.failSlot(slot, makeError('Worker terminated after timeout', 'WORKER_TIMEOUT'))
      }, Math.max(1, timeoutMs))
      if (typeof timer.unref === 'function') timer.unref()
      slot.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      slot.busy++
      try { slot.worker.ref() } catch { /* ignore */ }
      try {
        slot.worker.postMessage({ id, type, payload })
      } catch (e) {
        slot.pending.delete(id)
        clearTimeout(timer)
        slot.busy = Math.max(0, slot.busy - 1)
        if (slot.busy === 0 && !slot.dead) { try { slot.worker.unref() } catch { /* ignore */ } }
        reject(makeError(e instanceof Error ? e.message : String(e), 'WORKER_ERROR'))
      }
    })
  }

  async terminate(): Promise<void> {
    this.closed = true
    registry.delete(this)
    const slots = this.slots.slice()
    this.slots = []
    const jobs: Promise<number>[] = []
    for (const slot of slots) {
      slot.dead = true
      for (const [id, p] of slot.pending) {
        slot.pending.delete(id)
        clearTimeout(p.timer)
        p.reject(makeError('Worker pool terminated', 'WORKER_CLOSED'))
      }
      try { jobs.push(slot.worker.terminate()) } catch { /* ignore */ }
    }
    await Promise.allSettled(jobs)
  }

  /** Best-effort synchronous termination for process exit. */
  terminateNow(): void {
    this.closed = true
    for (const slot of this.slots) {
      slot.dead = true
      try { void slot.worker.terminate() } catch { /* ignore */ }
    }
    this.slots = []
  }
}

/** Terminate every pool (call on app quit). */
export async function terminateWorkerPools(): Promise<void> {
  await Promise.allSettled([...registry].map((p) => p.terminate()))
}
