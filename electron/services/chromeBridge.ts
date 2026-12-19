// Chrome extension bridge: local HTTP queue <-> Chrome native-messaging host <-> extension.
// Opt-in: nothing in Chrome's NativeMessagingHosts directory is created until the user enables it.
import { app, shell } from 'electron'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import crypto from 'crypto'
import { getConfigSync } from '../store'
import type { AppConfig } from '../../shared/types'

interface Cmd { id: string; method: string; params: Record<string, unknown> }
let server: http.Server | null = null
let starting: Promise<void> | null = null
let port = 0
let token = ''
let queue: Cmd[] = []
let compiledHelper: string | null = null
const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

function extDir(): string { return path.join(app.getPath('userData'), 'chrome-extension') }
function bridgeConfigFile(): string { return path.join(os.homedir(), '.nimbus', 'chrome-bridge.json') }
function chromeHostManifestPath(): string { return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts', 'app.nimbus.chrome.json') }

function computeExtensionId(spki: Buffer): string {
  const hex = crypto.createHash('sha256').update(spki).digest('hex').slice(0, 32)
  return [...hex].map((c) => 'abcdefghijklmnop'[parseInt(c, 16)]).join('')
}

/** Create the generated unpacked extension + local native-host script. Does not touch Chrome's own directories. */
function ensureFiles(): { dir: string; id: string; hostWrapper: string } {
  const dir = extDir()
  fs.mkdirSync(dir, { recursive: true })
  const keyFile = path.join(dir, 'extension-key.json')
  let spki: Buffer
  if (fs.existsSync(keyFile)) {
    const j = JSON.parse(fs.readFileSync(keyFile, 'utf8')) as { spki: string }
    spki = Buffer.from(j.spki, 'base64')
  } else {
    const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
    spki = Buffer.from(pair.publicKey.export({ type: 'spki', format: 'der' }))
    fs.writeFileSync(keyFile, JSON.stringify({ spki: spki.toString('base64') }), { mode: 0o600 })
  }
  const id = computeExtensionId(spki)
  const manifest = {
    manifest_version: 3, name: 'Nimbus Browser Bridge', version: '1.1.0',
    description: 'Lets Nimbus control tabs in your real Chrome browser when you explicitly approve a site.',
    key: spki.toString('base64'),
    permissions: ['tabs', 'activeTab', 'scripting', 'debugger', 'nativeMessaging'],
    host_permissions: ['http://*/*', 'https://*/*'],
    background: { service_worker: 'background.js' }
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  const bg = `let port = null
function connect() {
  try { port = chrome.runtime.connectNative('app.nimbus.chrome') } catch (e) { setTimeout(connect, 1500); return }
  port.onMessage.addListener(async (msg) => {
    let result = null, error = null
    try {
      const p = msg.params || {}
      if (msg.method === 'tabs') result = await chrome.tabs.query({})
      else if (msg.method === 'active_tab') result = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] || null
      else if (msg.method === 'navigate') { if (p.tabId) result = await chrome.tabs.update(Number(p.tabId), { url: String(p.url) }); else result = await chrome.tabs.create({ url: String(p.url) }) }
      else if (msg.method === 'screenshot') { const w = p.windowId || (await chrome.windows.getLastFocused()).id; result = await chrome.tabs.captureVisibleTab(w, { format: 'png' }) }
      else if (msg.method === 'eval') {
        const target = { tabId: Number(p.tabId) }; await chrome.debugger.attach(target, '1.3')
        try { const r = await chrome.debugger.sendCommand(target, 'Runtime.evaluate', { expression: String(p.code), awaitPromise: true, returnByValue: true }); result = r && r.result ? r.result.value : null } finally { try { await chrome.debugger.detach(target) } catch (e) {} }
      }
    } catch (e) { error = String(e && e.message || e) }
    port.postMessage({ id: msg.id, result, error })
  })
  port.onDisconnect.addListener(() => { port = null; setTimeout(connect, 1500) })
}
connect()
`
  fs.writeFileSync(path.join(dir, 'background.js'), bg, 'utf8')
  // The compiled helper path is resolved lazily at host registration time so merely opening
  // the extension folder never triggers an on-demand Swift build.
  return { dir, id, hostWrapper: '' }
}

function isExecutable(p: string): boolean {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile() } catch { return false }
}

/** Compiled Swift native-messaging host. Prefers bundled Resources/helpers, then build/helpers, then compiles on demand. */
function resolveChromeHostHelper(): string {
  if (compiledHelper && isExecutable(compiledHelper)) return compiledHelper
  const res = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  let appPath = ''
  try { appPath = app.getAppPath() } catch { /* not ready */ }
  const candidates: string[] = []
  if (res) candidates.push(path.join(res, 'helpers', 'nimbus-chrome-host'))
  if (appPath) candidates.push(path.join(appPath, 'build', 'helpers', 'nimbus-chrome-host'))
  candidates.push(path.join(process.cwd(), 'build', 'helpers', 'nimbus-chrome-host'))
  candidates.push(path.join(__dirname, '..', '..', 'build', 'helpers', 'nimbus-chrome-host'))
  for (const c of candidates) if (isExecutable(c)) { compiledHelper = c; return c }
  // On-demand compile fallback (dev without npm run build:helpers): compile once into the extension dir.
  const bin = path.join(extDir(), 'nimbus-chrome-host')
  if (isExecutable(bin)) { compiledHelper = bin; return bin }
  const sources: string[] = []
  if (appPath) sources.push(path.join(appPath, 'electron', 'helpers', 'nimbus-chrome-host.swift'))
  sources.push(path.join(process.cwd(), 'electron', 'helpers', 'nimbus-chrome-host.swift'))
  sources.push(path.join(__dirname, '..', '..', 'electron', 'helpers', 'nimbus-chrome-host.swift'))
  const source = sources.find((s) => fs.existsSync(s))
  if (!source) throw new Error('Chrome bridge helper (nimbus-chrome-host) is missing from Resources/helpers and the Swift source was not found.')
  fs.mkdirSync(path.dirname(bin), { recursive: true })
  const compiled = spawnSync('swiftc', ['-O', '-o', bin, source], { encoding: 'utf8', timeout: 240000 })
  if (compiled.status !== 0) {
    const detail = String(compiled.stderr || compiled.stdout || (compiled.error && compiled.error.message) || '').trim().slice(0, 500)
    throw new Error('Failed to compile the Chrome bridge helper (install Xcode Command Line Tools or run npm run build:helpers): ' + detail)
  }
  fs.chmodSync(bin, 0o755)
  try { spawnSync('codesign', ['--force', '--sign', '-', bin], { stdio: 'ignore' }) } catch { /* ad-hoc */ }
  compiledHelper = bin
  return bin
}

function registerHost(files: { id: string; hostWrapper: string }): void {
  const helperPath = files.hostWrapper || resolveChromeHostHelper()
  const hostManifest = {
    name: 'app.nimbus.chrome', description: 'Nimbus browser bridge host', path: helperPath, type: 'stdio',
    allowed_origins: ['chrome-extension://' + files.id + '/']
  }
  const nmFile = chromeHostManifestPath()
  fs.mkdirSync(path.dirname(nmFile), { recursive: true })
  fs.writeFileSync(nmFile, JSON.stringify(hostManifest, null, 2), { encoding: 'utf8', mode: 0o600 })
}

function unregisterHost(): void {
  try { fs.rmSync(chromeHostManifestPath(), { force: true }) } catch { /* best effort */ }
  try { fs.rmSync(bridgeConfigFile(), { force: true }) } catch { /* best effort */ }
}

export function chromeExtensionDir(): string { return extDir() }
/** Explicit user action: generate files, register the native host and open the extension folder. */
export function openChromeExtensionFolder(): void { const { dir } = ensureFiles(); void shell.openPath(dir) }

async function start(): Promise<void> {
  if (server) return
  if (starting) return starting
  starting = (async () => {
    token = crypto.randomBytes(24).toString('hex')
    const files = ensureFiles()
    registerHost(files)
    server = http.createServer((req, res) => {
      if (req.headers['x-nimbus-token'] !== token) { res.writeHead(403); res.end(); return }
      let raw = ''
      req.on('data', (d) => { raw += d })
      req.on('end', () => {
        if (req.url === '/poll') { const cmd = queue.shift() || null; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(cmd || {})); return }
        if (req.url === '/result') {
          try {
            const j = JSON.parse(raw || '{}') as { id?: string; result?: unknown; error?: string }
            const p = j.id ? pending.get(j.id) : undefined
            if (p) { clearTimeout(p.timer); pending.delete(j.id!); if (j.error) p.reject(new Error(j.error)); else p.resolve(j.result) }
          } catch { /* ignore */ }
          res.writeHead(200); res.end('ok'); return
        }
        res.writeHead(404); res.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject)
      server!.listen(0, '127.0.0.1', () => {
        const a = server!.address() as { port: number }
        port = a.port
        fs.mkdirSync(path.dirname(bridgeConfigFile()), { recursive: true })
        fs.writeFileSync(bridgeConfigFile(), JSON.stringify({ port, token }), { mode: 0o600 })
        resolve()
      })
    })
  })().finally(() => { starting = null })
  return starting
}

export async function initChromeBridge(): Promise<void> {
  await start()
}

/** Called from applySideEffects: start only while enabled, and remove the host registration when turned off. */
export function syncChromeBridge(cfg: AppConfig): void {
  if (cfg.capabilities?.chromeBridge) { void start().catch(() => undefined); return }
  stopChromeBridge()
}

export function stopChromeBridge(): void {
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Chrome bridge was turned off.')) }
  pending.clear()
  queue = []
  try { server?.close() } catch { /* ignore */ }
  server = null
  port = 0
  token = ''
  unregisterHost()
}

/** Explicit enable from Settings: ensure files/host registration and return status. */
export async function enableChromeBridge(): Promise<{ running: boolean; port: number; extensionDir: string }> {
  const files = ensureFiles()
  registerHost(files)
  await start()
  return chromeBridgeStatus()
}

export function chromeBridgeStatus(): { running: boolean; port: number; extensionDir: string } {
  return { running: Boolean(server), port, extensionDir: extDir() }
}

function bridgeEnabled(): boolean {
  try { return getConfigSync().capabilities?.chromeBridge === true } catch { return false }
}

export async function chromeExec(method: string, params: Record<string, unknown> = {}, timeoutMs = 20000): Promise<unknown> {
  if (!bridgeEnabled()) {
    throw new Error('Chrome bridge is off. Enable it in Settings → Capabilities → Chrome browser bridge first.')
  }
  await initChromeBridge()
  const id = crypto.randomUUID()
  const cmd: Cmd = { id, method, params }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); const i = queue.findIndex((c) => c.id === id); if (i >= 0) queue.splice(i, 1); reject(new Error('Chrome bridge timed out. Load the unpacked extension from ' + chromeExtensionDir() + ' and enable it in Chrome (extension needs the native host, re-open Chrome after first install).')) }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    queue.push(cmd)
  })
}
