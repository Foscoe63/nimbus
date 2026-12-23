// Built-in Local MLX runtime for Nimbus.
// Nimbus owns a private Python venv (userData/mlx-runtime) with the latest mlx-lm, created on first use,
// and keeps one persistent `mlx_lm.server` (OpenAI-compatible) running for the selected model.
// The server speaks the OpenAI protocol, so Nimbus's existing OpenAI-compatible client handles streaming,
// tool calling and reasoning out of the box.
import { spawn, execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'
import { childEnv } from '../agent/env'
import {
  defaultUserDataDir, getDefaultScanRoots, resolveModelPath as resolveScannedModelPath, scan
} from './mlxModels'
import type {
  MlxDownloadResult, MlxInstallResult, MlxLoadedModel, MlxLocations, MlxProgress, MlxScanReport, MlxSearchModel, MlxStatusInfo
} from '../../shared/types'

export const MLX_RUNTIME_MAX_TOKENS = 8192
const MLX_PYTHON_MIN = '3.11'
const SERVER_START_TIMEOUT_MS = 300_000

export interface MlxConfig {
  userDataDir: string
  modelsDir: string
  extraFolders: string[]
}

let mlxCfg: MlxConfig = {
  userDataDir: process.env.NIMBUS_MLX_USER_DATA || defaultUserDataDir(),
  modelsDir: '',
  extraFolders: []
}

/** Called by appConfig.applySideEffects on load/save so the service always sees the live config. */
export function configureMlx(patch: Partial<MlxConfig>): void {
  mlxCfg = {
    userDataDir: patch.userDataDir || mlxCfg.userDataDir || defaultUserDataDir(),
    modelsDir: patch.modelsDir !== undefined ? String(patch.modelsDir || '') : mlxCfg.modelsDir,
    extraFolders: Array.isArray(patch.extraFolders) ? [...new Set(patch.extraFolders.map(String).filter(Boolean))] : mlxCfg.extraFolders
  }
}

export function isAppleSilicon(): boolean {
  return process.arch === 'arm64' && process.platform === 'darwin'
}

export const unsupportedHardwareMessage = "Local MLX needs an Apple Silicon Mac. Use Ollama, LM Studio, or another provider on this machine."

function runtimeDir(): string {
  return path.join(mlxCfg.userDataDir, 'mlx-runtime')
}
function venvDir(): string {
  return path.join(runtimeDir(), 'venv')
}
function venvPython(): string {
  return path.join(venvDir(), 'bin', 'python')
}
function serverBin(): string {
  return path.join(venvDir(), 'bin', 'mlx_lm.server')
}

function run(cmd: string, args: string[], opts: { timeout?: number; env?: Record<string, string> } = {}): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const env = childEnv(opts.env)
    const localBin = path.join(os.homedir(), '.local', 'bin')
    if (env.PATH && !env.PATH.split(':').includes(localBin)) env.PATH = localBin + ':' + env.PATH
    execFile(cmd, args, { timeout: opts.timeout || 600_000, maxBuffer: 16 << 20, env }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || err?.message || '') })
    })
  })
}

async function findUv(): Promise<string | null> {
  const home = os.homedir()
  for (const p of [path.join(home, '.local/bin/uv'), '/opt/homebrew/bin/uv', '/usr/local/bin/uv']) {
    if (fs.existsSync(p)) return p
  }
  const r = await run('/usr/bin/which', ['uv'], { timeout: 5000 })
  return r.ok ? r.out.trim() || null : null
}

/** A system Python >= 3.11 (current mlx-lm requires it), used when uv is unavailable. */
async function findPython(): Promise<string | null> {
  const cands = [process.env.MLX_PYTHON_PATH, 'python3.14', 'python3.13', 'python3.12', 'python3.11', '/opt/homebrew/bin/python3', 'python3'].filter(Boolean) as string[]
  for (const c of cands) {
    const r = await run(c, ['-c', 'import sys;print(sys.version_info>=(3,11))'], { timeout: 8000 })
    if (r.ok && r.out.trim() === 'True') return c
  }
  return null
}

export async function checkMlxAvailability(): Promise<{ available: boolean; status: MlxStatusInfo['status']; message: string; version?: string }> {
  if (!isAppleSilicon()) return { available: false, status: 'UNSUPPORTED', message: unsupportedHardwareMessage }
  if (!fs.existsSync(venvPython())) return { available: false, status: 'MISSING', message: 'Local MLX runtime is not set up yet.' }
  const r = await run(venvPython(), ['-c', 'import mlx_lm;print(mlx_lm.__version__)'], { timeout: 30000 })
  const version = r.out.trim()
  if (r.ok && version) return { available: true, status: 'OK', message: 'mlx-lm ' + version + ' is ready', version }
  return { available: false, status: 'MISSING', message: 'mlx-lm is not installed in the Nimbus runtime.' }
}

let installing: Promise<MlxInstallResult> | null = null

/** Create the private venv and install/update the latest mlx-lm. Idempotent; concurrent callers share one run. */
export function ensureMlxRuntime(onProgress: (message: string) => void = () => {}, opts: { force?: boolean } = {}): Promise<MlxInstallResult> {
  // An explicit update must not be satisfied by an in-flight "is it installed?" check.
  if (installing) return opts.force ? installing.then(() => ensureMlxRuntime(onProgress, opts)) : installing
  installing = (async (): Promise<MlxInstallResult> => {
    if (!isAppleSilicon()) throw new Error(unsupportedHardwareMessage)
    const cur = await checkMlxAvailability()
    if (cur.available && !opts.force) return { ok: true, version: cur.version }
    const dir = runtimeDir()
    const venv = venvDir()
    fs.mkdirSync(dir, { recursive: true })
    const uv = await findUv()
    let r: { ok: boolean; out: string; err: string }
    if (!cur.available) {
      // A broken or too-old venv is rebuilt so the latest mlx-lm (Python >= 3.11) installs cleanly.
      if (fs.existsSync(venv)) { try { fs.rmSync(venv, { recursive: true, force: true }) } catch { /* recreate over it */ } }
      onProgress('Creating Local MLX environment…')
      if (uv) {
        r = await run(uv, ['venv', '--python', '3.12', '--allow-existing', venv], { timeout: 300_000 })
        if (!r.ok) r = await run(uv, ['venv', '--python', '3.11', '--allow-existing', venv], { timeout: 300_000 })
        if (!r.ok) throw new Error('Could not create MLX environment: ' + r.err.slice(-400))
      } else {
        const py = await findPython()
        if (!py) throw new Error('Local MLX needs Python ' + MLX_PYTHON_MIN + '+ or uv. Install uv (brew install uv) and try again.')
        r = await run(py, ['-m', 'venv', venv])
        if (!r.ok) throw new Error('Could not create MLX environment: ' + r.err.slice(-400))
      }
    }
    onProgress('Installing the latest mlx-lm (one-time, may take a minute)…')
    if (uv) r = await run(uv, ['pip', 'install', '--python', venvPython(), '-U', 'mlx-lm'], { timeout: 900_000 })
    else r = await run(venvPython(), ['-m', 'pip', 'install', '-U', 'mlx-lm'], { timeout: 900_000 })
    if (!r.ok) throw new Error('Installing mlx-lm failed: ' + r.err.slice(-400))
    // uv lists changed packages as " + name==version"; pip prints "Successfully installed".
    const changed = /^ [+-] |Successfully installed/m.test(r.out + '\n' + r.err)
    const c = await checkMlxAvailability()
    if (!c.available) throw new Error(c.message)
    // A running server still has the old packages imported; the next message reloads on the new ones.
    if (changed) await unloadMlxModel()
    return { ok: true, version: c.version, previous: cur.version, changed }
  })().finally(() => { installing = null })
  return installing
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      s.close(() => resolve(port))
    })
  })
}

interface ServerState {
  proc: ReturnType<typeof spawn> | null
  port: number
  model: string | null
  starting: Promise<void> | null
  log: string
}
const server: ServerState = { proc: null, port: 0, model: null, starting: null, log: '' }

/** The model the built-in server is holding in memory (one at a time), or null. */
export function loadedMlxModel(): MlxLoadedModel | null {
  if (!server.proc || !server.model) return null
  // Hugging Face cache bundles live in .../models--org--name/snapshots/<hash>; show the repo name, not the hash.
  const hub = /models--[^/]+?--([^/]+)\/snapshots\//.exec(server.model)
  return { name: hub ? hub[1] : path.basename(server.model), loading: !!server.starting }
}

/** Stop the server and resolve once the process is gone, so its memory is actually released. */
export async function unloadMlxModel(): Promise<void> {
  const proc = server.proc
  stopMlxServer()
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return
  await new Promise<void>((resolve) => {
    const force = setTimeout(() => proc.kill('SIGKILL'), 5000)
    proc.once('exit', () => { clearTimeout(force); resolve() })
  })
}

/** Servers we asked to stop, to tell an unload apart from a crash. */
const stopped = new WeakSet<ReturnType<typeof spawn>>()

export function stopMlxServer(): void {
  if (server.proc) stopped.add(server.proc)
  if (server.proc) { try { server.proc.kill('SIGTERM') } catch { /* already gone */ } }
  Object.assign(server, { proc: null, port: 0, model: null, starting: null, log: '' })
}

function abortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason
  return reason instanceof Error ? reason : new Error('Cancelled')
}

async function waitReady(
  port: number,
  proc: ReturnType<typeof spawn>,
  deadReason: () => string | null,
  logTail: () => string,
  signal?: AbortSignal,
  timeoutMs = SERVER_START_TIMEOUT_MS
): Promise<void> {
  const t0 = Date.now()
  let failed: string | undefined
  while (Date.now() - t0 < timeoutMs) {
    if (signal?.aborted) throw abortError(signal)
    const dead = deadReason()
    if (dead) throw new Error(dead + (logTail() ? ': ' + logTail().slice(-400) : ''))
    if (stopped.has(proc)) throw new Error('The MLX model was unloaded while it was loading.')
    if (proc.signalCode !== null) throw new Error('MLX server was killed (' + proc.signalCode + '): ' + logTail().slice(-400))
    if (proc.exitCode !== null) throw new Error('MLX server exited: ' + logTail().slice(-400))
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(2000) })
      if (r.ok) return
      // mlx_lm.server stays up when the model fails to load and answers 503 forever; report why instead of waiting.
      failed = r.status === 503 ? /generation thread died: (.+)/.exec(logTail())?.[1] : undefined
    } catch { /* not up yet */ }
    if (failed) throw new Error('MLX could not load this model: ' + failed.trim())
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error('MLX server did not start in time.')
}

/** Ensure the runtime + server for modelPath; returns the OpenAI-compatible base URL. */
export async function ensureMlxServer(modelPath: string, onProgress: (message: string) => void = () => {}, signal?: AbortSignal): Promise<string> {
  await ensureMlxRuntime(onProgress)
  if (server.proc && server.model === modelPath && server.proc.exitCode === null) {
    if (server.starting) await server.starting
    if (server.proc && server.model === modelPath) return 'http://127.0.0.1:' + server.port + '/v1'
  }
  stopMlxServer()
  const port = await freePort()
  onProgress('Loading model…')
  const useBin = fs.existsSync(serverBin())
  const cmd = useBin ? serverBin() : venvPython()
  const baseArgs = ['--model', modelPath, '--host', '127.0.0.1', '--port', String(port), '--max-tokens', String(MLX_RUNTIME_MAX_TOKENS)]
  // Latest mlx-lm deprecates `python -m mlx_lm.server`; prefer the venv's mlx_lm.server entry point and fall back to the subcommand.
  const proc = spawn(cmd, useBin ? baseArgs : ['-m', 'mlx_lm', 'server', ...baseArgs], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ HF_HUB_DISABLE_TELEMETRY: '1' })
  })
  let log = ''
  let spawnError: Error | null = null
  const keep = (d: Buffer | string): void => {
    log = (log + String(d)).slice(-16000)
    if (server.proc === proc) server.log = log
  }
  proc.stdout?.on('data', keep)
  proc.stderr?.on('data', keep)
  proc.on('error', (e) => { spawnError = e; keep(e.message) })
  proc.on('exit', () => {
    if (server.proc === proc) Object.assign(server, { proc: null, port: 0, model: null, starting: null, log: '' })
  })
  Object.assign(server, { proc, port, model: modelPath, log })
  const starting = waitReady(port, proc, () => (spawnError ? 'MLX server failed to start: ' + spawnError.message : null), () => log, signal)
    .finally(() => { if (server.proc === proc) server.starting = null })
  server.starting = starting
  try {
    await starting
  } catch (e) {
    if (server.proc === proc) stopMlxServer()
    throw e
  }
  return 'http://127.0.0.1:' + port + '/v1'
}

process.once('exit', () => { if (server.proc) { try { server.proc.kill('SIGTERM') } catch { /* already gone */ } } })

// ---- provider routing ----

export function isMlxBaseURL(baseURL?: string): boolean {
  return typeof baseURL === 'string' && baseURL.trim().toLowerCase().startsWith('mlx://')
}

export interface MlxResolvedTarget { baseURL: string; model: string }

/**
 * For any mlx:// endpoint: resolve the model id to a local bundle, start the server and return its http base URL.
 * The server must receive the local bundle path as the OpenAI `model` field (it reloads/uses that path per request).
 */
export async function resolveMlxTarget(model: string | undefined, baseURL: string | undefined, signal?: AbortSignal): Promise<MlxResolvedTarget> {
  if (!isMlxBaseURL(baseURL)) return { baseURL: baseURL || '', model: String(model || '') }
  if (!isAppleSilicon()) throw new Error(unsupportedHardwareMessage)
  let id = String(model || '').trim()
  if (!id) {
    const fromUrl = String(baseURL || '').replace(/^mlx:\/\//i, '').trim()
    if (fromUrl && fromUrl !== 'in-process') id = fromUrl
  }
  if (!id) throw new Error('No MLX model selected. Download or pick a model in Settings → Providers → Local MLX.')
  const modelPath = resolveMlxModelPath(id)
  if (!modelPath) throw new Error('MLX model "' + id + '" was not found. Download or scan an MLX model in Settings → Providers → Local MLX.')
  const url = await ensureMlxServer(modelPath, () => {}, signal)
  return { baseURL: url, model: modelPath }
}

// ---- locations / scanning ----

export function mlxCustomFolders(): string[] {
  return [...(mlxCfg.modelsDir ? [mlxCfg.modelsDir] : []), ...(mlxCfg.extraFolders || [])]
}

export function mlxLocations(): MlxLocations {
  const roots = getDefaultScanRoots(mlxCfg.userDataDir).map((r) => r.path)
  return {
    downloadDir: mlxCfg.modelsDir || roots[0],
    customDir: mlxCfg.modelsDir || '',
    extra: [...(mlxCfg.extraFolders || [])],
    roots: [...new Set([...roots, ...mlxCustomFolders()])]
  }
}

export function scanMlxModels(): MlxScanReport {
  return scan(mlxCustomFolders(), mlxCfg.userDataDir)
}

export function resolveMlxModelPath(modelId: string): string | null {
  return resolveScannedModelPath(modelId, mlxCustomFolders(), mlxCfg.userDataDir)
}

// ---- Hugging Face Hub: search + download into the configured MLXModels folder ----

export async function searchMlxHub(query: string): Promise<MlxSearchModel[]> {
  const u = new URL('https://huggingface.co/api/models')
  u.searchParams.set('author', 'mlx-community')
  u.searchParams.set('sort', 'downloads')
  u.searchParams.set('limit', '25')
  const q = String(query || '').trim()
  if (q) u.searchParams.set('search', q)
  const r = await fetch(u, { signal: AbortSignal.timeout(15000) })
  if (!r.ok) throw new Error('Hugging Face returned HTTP ' + r.status)
  const list = (await r.json()) as Array<{ id?: string; downloads?: number }>
  return (Array.isArray(list) ? list : [])
    .filter((m) => m && typeof m.id === 'string')
    .map((m) => ({ repo: String(m.id), downloads: Number(m.downloads) || 0 }))
}

const downloading = new Map<string, Promise<MlxDownloadResult>>()
const HF_REPO_RE = /^[\w.-]+\/[\w.-]+$/

export function downloadMlxModel(repo: string, onProgress: (p: MlxProgress) => void = () => {}): Promise<MlxDownloadResult> {
  const name = String(repo || '').trim()
  if (!HF_REPO_RE.test(name)) return Promise.reject(new Error('Use a Hugging Face repo like mlx-community/Qwen2.5-7B-Instruct-4bit.'))
  const existing = downloading.get(name)
  if (existing) return existing
  const p = (async (): Promise<MlxDownloadResult> => {
    await ensureMlxRuntime()
    const dest = path.join(mlxLocations().downloadDir, name.split('/')[1])
    fs.mkdirSync(dest, { recursive: true })
    const code = 'import sys\nfrom huggingface_hub import snapshot_download\nsnapshot_download(repo_id=sys.argv[1], local_dir=sys.argv[2], token=(sys.argv[3] or None))'
    const token = process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN || ''
    let total = 0
    try {
      const r = await fetch('https://huggingface.co/api/models/' + name + '?blobs=true', {
        signal: AbortSignal.timeout(10000),
        headers: token ? { authorization: 'Bearer ' + token } : {}
      })
      if (r.ok) {
        const j = (await r.json()) as { siblings?: Array<{ size?: number }> }
        total = (j.siblings || []).reduce((n, x) => n + (Number(x.size) || 0), 0)
      }
    } catch { /* total size is optional; progress still reports downloaded bytes */ }
    const dirBytes = (d: string): number => {
      let n = 0
      try {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const fp = path.join(d, e.name)
          if (e.isDirectory()) n += dirBytes(fp)
          else { try { n += fs.statSync(fp).size } catch { /* vanished partial file */ } }
        }
      } catch { /* missing dir */ }
      return n
    }
    const tick = (): void => {
      const done = dirBytes(dest)
      onProgress({ kind: 'download', repo: name, done: total ? Math.min(done, total) : done, total })
    }
    const timer = setInterval(tick, 700)
    tick()
    let r: { ok: boolean; out: string; err: string }
    try {
      r = await run(venvPython(), ['-c', code, name, dest, token], { timeout: 4 * 3600 * 1000 })
    } finally {
      clearInterval(timer)
    }
    if (!r.ok) throw new Error('Download failed: ' + r.err.slice(-300))
    return { ok: true, id: name.split('/')[1], path: dest }
  })().finally(() => { downloading.delete(name) })
  downloading.set(name, p)
  return p
}
