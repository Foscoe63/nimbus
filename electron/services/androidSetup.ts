// Android SDK detection, verified bootstrap (repository manifest + checksum + safe unzip) and status.
// Pure Node where possible (Electron only touched lazily for the default userData path) so it can be unit-tested.
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { execFile, spawn } from 'child_process'
import type { AndroidImageInfo } from '../../shared/deviceUi'
import { parseInstalledImages, tailText } from '../../shared/deviceUi'

export const DEFAULT_REPO_URL = 'https://dl.google.com/android/repository/repository2-3.xml'
export const DEFAULT_REPO_BASE = 'https://dl.google.com/android/repository/'

/** Known SDK license hashes (standard `<sdk>/licenses/<name>` acceptance files). */
export const LICENSE_HASHES: Record<string, string[]> = {
  'android-sdk-license': [
    '8933bad161af4178b1185d1a37fbf41ea5269c55',
    'd56f5187479451eabf01fb78af6dfcb131a6481e',
    '24333f8a63b6825ea9c5514f83c2829b004d1fee'
  ],
  'android-sdk-preview-license': ['84831b9409646a918e30573bab4c9c91346d8abd'],
  'android-googletv-license': ['601085b94cd77f0b54ff86406957099ebe79c4d6'],
  'intel-android-extra-license': ['d975f751698a77b662f1254ddbeed3901e976f5a'],
  'mips-android-sysimage-license': ['e9acab5b5fbb560a72cfaecce8946896ff6aab9d']
}

/** Optional pinned adb binary hashes keyed by `<platform>-<arch>`; override with NIMBUS_ADB_SHA256. */
export const KNOWN_ADB_SHA256: Record<string, string> = {}

export type ChecksumAlgorithm = 'sha1' | 'sha256'

export interface AndroidArchiveChecksum { algorithm: ChecksumAlgorithm; value: string }
export interface AndroidArchive {
  url: string
  size?: number
  checksum?: AndroidArchiveChecksum
  hostOs?: string
  hostArch?: string
}

export interface AndroidRemotePackage {
  path: string
  displayName?: string
  revision?: string
  license?: string
  archives: AndroidArchive[]
  apiLevel?: string
  tagId?: string
  abi?: string
}

export interface AndroidRemoteImage {
  id: string
  api?: string
  tag?: string
  abi?: string
  displayName?: string
  archive?: AndroidArchive
}

export interface AndroidInstallProgress {
  stage: 'manifest' | 'download' | 'verify' | 'extract' | 'install' | 'licenses' | 'adb-verify' | 'done' | string
  message: string
  percent?: number
  bytes?: number
  totalBytes?: number
}

export interface AndroidDownloadProgress {
  url: string
  dest: string
  bytes: number
  totalBytes?: number
  percent?: number
}

export interface AndroidSdkTools {
  adb?: string
  emulator?: string
  avdmanager?: string
  sdkmanager?: string
}

export interface AndroidSetupRecord {
  sdkRoot?: string
  adbPath?: string
  adbSha256?: string
  adbExpectedSha256?: string
  adbApprovedAt?: number
  adbVerified?: boolean
  licenseAcceptedAt?: number
  packages?: string[]
  updatedAt?: number
}

export interface AndroidSdkStatus {
  platform: NodeJS.Platform
  arch: string
  sdkRoots: string[]
  sdkRoot: string | null
  sdkRootSource: string
  sdkRootExists: boolean
  tools: AndroidSdkTools
  toolsFound: { adb: boolean; emulator: boolean; avdmanager: boolean; sdkmanager: boolean }
  ready: boolean
  missing: string[]
  adb: { path?: string; sha256?: string; expectedSha256?: string; recorded: boolean; verified: boolean; note?: string }
  installed: { cmdlineTools: boolean; platformTools: boolean; emulator: boolean; systemImages: AndroidImageInfo[] }
  record: AndroidSetupRecord | null
  setupFile: string
  setupFileExists: boolean
  remoteImages?: AndroidRemoteImage[]
  manifestError?: string
}

export interface AndroidSdkInstallOptions {
  licenseAccepted: boolean
  sdkRoot?: string
  packages?: string[]
  systemImage?: string
  repoUrl?: string
  expectedAdbSha256?: string
  fetchImpl?: typeof fetch
  /** test/fixture injection: pre-parsed repository packages (skips manifest fetch) */
  manifestPackages?: AndroidRemotePackage[]
  /** base URL used to resolve relative archive URLs when manifestPackages is injected */
  archiveBaseUrl?: string
  timeoutMs?: number
  maxLicensePromptInput?: number
}

export interface AndroidSdkInstallResult {
  ok: true
  sdkRoot: string
  installed: string[]
  licenses: string[]
  adb?: { path: string; sha256: string; verified: boolean; expectedSha256?: string }
  log: string
}

// ---------------------------------------------------------------- small process helpers
interface RunResult { stdout: string; stderr: string; code: number; timedOut?: boolean }

function runBin(cmd: string, args: string[], timeout = 60000, env?: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer', env: env || process.env }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null
      resolve({
        stdout: String(stdout || ''),
        stderr: String(stderr || (e ? e.message : '')) + (e && e.killed ? ' (timed out)' : ''),
        code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0,
        timedOut: !!(e && e.killed)
      })
    })
  })
}

function runWithInput(cmd: string, args: string[], input: string, timeout = 600000, env?: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (code: number, timedOut = false): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      resolve({ stdout, stderr: stderr + (timedOut ? ' (timed out)' : ''), code, timedOut })
    }
    timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } finish(1, true) }, timeout)
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
    child.on('error', (e) => { stderr += e.message; finish(1) })
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1))
    try { child.stdin.write(input); child.stdin.end() } catch { /* stdin closed */ }
  })
}

function existsFile(p: string): boolean {
  try { return fs.statSync(p).isFile() } catch { return false }
}
function existsDir(p: string): boolean {
  try { return fs.statSync(p).isDirectory() } catch { return false }
}

// ---------------------------------------------------------------- setup record (userData/android-setup.json)
function electronUserData(): string | null {
  try {
    if (typeof require !== 'function') return null
    const el = require('electron') as { app?: { getPath?: (n: string) => string } }
    if (el && el.app && typeof el.app.getPath === 'function') {
      const dir = el.app.getPath('userData')
      if (dir && typeof dir === 'string') return dir
    }
  } catch { /* not running under Electron */ }
  return null
}

export function androidSetupFilePath(): string {
  const override = process.env.NIMBUS_ANDROID_SETUP_FILE
  if (override && override.trim()) return path.resolve(override.trim())
  const ud = electronUserData() || path.join(os.homedir(), 'Library', 'Application Support', 'Nimbus')
  return path.join(ud, 'android-setup.json')
}

export function readAndroidSetupRecord(file?: string): AndroidSetupRecord | null {
  const f = file ? path.resolve(file) : androidSetupFilePath()
  try {
    const raw = fs.readFileSync(f, 'utf8')
    const obj = JSON.parse(raw)
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj as AndroidSetupRecord
  } catch { /* missing or invalid */ }
  return null
}

export function writeAndroidSetupRecord(patch: Partial<AndroidSetupRecord>, file?: string): AndroidSetupRecord {
  const f = file ? path.resolve(file) : androidSetupFilePath()
  const cur = readAndroidSetupRecord(f) || {}
  const next: AndroidSetupRecord = { ...cur, ...patch, updatedAt: Date.now() }
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify(next, null, 2) + '\n', 'utf8')
  return next
}

// ---------------------------------------------------------------- SDK / tool detection
export function sdkRootCandidates(): string[] {
  const out: string[] = []
  if (process.env.ANDROID_HOME && process.env.ANDROID_HOME.trim()) out.push(path.resolve(process.env.ANDROID_HOME.trim()))
  if (process.env.ANDROID_SDK_ROOT && process.env.ANDROID_SDK_ROOT.trim()) out.push(path.resolve(process.env.ANDROID_SDK_ROOT.trim()))
  const rec = readAndroidSetupRecord()
  if (rec && rec.sdkRoot && typeof rec.sdkRoot === 'string') out.push(path.resolve(rec.sdkRoot))
  out.push(path.join(os.homedir(), 'Library', 'Android', 'sdk'))
  out.push(path.join(os.homedir(), 'Android', 'Sdk'))
  out.push('/opt/homebrew/share/android-commandlinetools')
  out.push('/usr/local/share/android-commandlinetools')
  out.push('/opt/homebrew/share/android-sdk')
  out.push('/usr/local/share/android-sdk')
  return out.filter((p, i, a) => !!p && a.indexOf(p) === i)
}

function sdkRootSource(root: string): string {
  if (process.env.ANDROID_HOME && path.resolve(process.env.ANDROID_HOME.trim()) === root) return 'ANDROID_HOME'
  if (process.env.ANDROID_SDK_ROOT && path.resolve(process.env.ANDROID_SDK_ROOT.trim()) === root) return 'ANDROID_SDK_ROOT'
  const rec = readAndroidSetupRecord()
  if (rec && rec.sdkRoot && path.resolve(rec.sdkRoot) === root) return 'setup-record'
  if (root === path.join(os.homedir(), 'Library', 'Android', 'sdk') || root === path.join(os.homedir(), 'Android', 'Sdk')) return 'default'
  if (root === '/opt/homebrew/share/android-commandlinetools' || root === '/usr/local/share/android-commandlinetools') return 'homebrew-cask'
  if (root === '/opt/homebrew/share/android-sdk' || root === '/usr/local/share/android-sdk') return 'homebrew'
  return 'existing'
}

function pathToolDirs(): string[] {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  dirs.push('/opt/homebrew/bin', '/usr/local/bin')
  return dirs.filter((d, i, a) => a.indexOf(d) === i)
}

/** Locate a tool under a specific SDK root (platform-tools, emulator, cmdline-tools/latest, tools). */
export function findAndroidToolInRoot(root: string, name: string): string | null {
  const candidates: string[] = [
    path.join(root, 'platform-tools', name),
    path.join(root, 'emulator', name),
    path.join(root, 'cmdline-tools', 'latest', 'bin', name),
    path.join(root, 'tools', 'bin', name),
    path.join(root, 'tools', name),
    path.join(root, 'cmdline-tools', 'bin', name)
  ]
  try {
    for (const d of fs.readdirSync(path.join(root, 'cmdline-tools'))) candidates.push(path.join(root, 'cmdline-tools', d, 'bin', name))
  } catch { /* no cmdline-tools */ }
  for (const p of candidates) if (existsFile(p)) return p
  return null
}

export function findAndroidTool(name: string, roots: string[] = sdkRootCandidates()): string | null {
  for (const root of roots) {
    const p = findAndroidToolInRoot(root, name)
    if (p) return p
  }
  for (const d of pathToolDirs()) {
    const p = path.join(d, name)
    if (existsFile(p)) return p
  }
  return null
}

export function androidEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const roots = sdkRootCandidates()
  if (!env.ANDROID_HOME) {
    const root = roots.find((r) => existsDir(r))
    if (root) env.ANDROID_HOME = root
  }
  if (!env.ANDROID_SDK_ROOT && env.ANDROID_HOME) env.ANDROID_SDK_ROOT = env.ANDROID_HOME
  return env
}

export function detectAndroidTools(roots: string[] = sdkRootCandidates()): AndroidSdkTools {
  const out: AndroidSdkTools = {}
  for (const name of ['adb', 'emulator', 'avdmanager', 'sdkmanager'] as const) {
    const p = findAndroidTool(name, roots)
    if (p) out[name] = p
  }
  return out
}

export function installedSystemImages(roots: string[] = sdkRootCandidates()): AndroidImageInfo[] {
  const out = new Map<string, AndroidImageInfo>()
  for (const root of roots) {
    const base = path.join(root, 'system-images')
    try {
      for (const api of fs.readdirSync(base)) {
        const apiDir = path.join(base, api)
        try {
          for (const tag of fs.readdirSync(apiDir)) {
            const tagDir = path.join(apiDir, tag)
            try {
              for (const abi of fs.readdirSync(tagDir)) {
                try {
                  if (!fs.statSync(path.join(tagDir, abi)).isDirectory()) continue
                  const id = ['system-images', api, tag, abi].join(';')
                  if (!out.has(id)) out.set(id, { id, api, tag, abi })
                } catch { /* skip */ }
              }
            } catch { /* skip */ }
          }
        } catch { /* skip */ }
      }
    } catch { /* no system-images dir */ }
  }
  return Array.from(out.values()).sort((a, b) => a.id.localeCompare(b.id))
}

// ---------------------------------------------------------------- checksums
export function computeDigest(data: Buffer | Uint8Array | string, algorithm: ChecksumAlgorithm): string {
  return crypto.createHash(algorithm).update(data).digest('hex')
}

export function verifyChecksum(data: Buffer | Uint8Array | string, algorithm: ChecksumAlgorithm, expectedHex: string): boolean {
  const expected = String(expectedHex || '').trim().toLowerCase()
  if (!expected) return false
  return computeDigest(data, algorithm).toLowerCase() === expected
}

export function fileDigest(file: string, algorithm: ChecksumAlgorithm): string {
  return crypto.createHash(algorithm).update(fs.readFileSync(file)).digest('hex')
}

export function sha256File(file: string): string { return fileDigest(file, 'sha256') }

export interface AdbVerification {
  path: string
  sha256: string
  expectedSha256?: string
  verified: boolean
  note?: string
}

/** Verify an adb binary against an expected SHA-256 (or record its hash for consistency checks). */
export function verifyAdbBinary(adbPath: string, expectedSha256?: string): AdbVerification {
  if (!existsFile(adbPath)) throw new Error('adb binary not found: ' + adbPath)
  const sha256 = sha256File(adbPath).toLowerCase()
  const expected = (expectedSha256 || process.env.NIMBUS_ADB_SHA256 || KNOWN_ADB_SHA256[process.platform + '-' + process.arch] || '').trim().toLowerCase()
  if (!expected) return { path: adbPath, sha256, verified: false, note: 'No pinned SHA-256 for this platform/arch; hash recorded (set NIMBUS_ADB_SHA256 to pin).' }
  if (sha256 !== expected) {
    return { path: adbPath, sha256, expectedSha256: expected, verified: false, note: 'adb binary SHA-256 mismatch: expected ' + expected + ', got ' + sha256 }
  }
  return { path: adbPath, sha256, expectedSha256: expected, verified: true }
}

// ---------------------------------------------------------------- repository manifest
function xmlTag(body: string, tag: string): string | undefined {
  const m = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>').exec(body)
  return m ? m[1].trim() : undefined
}

function xmlAttr(attrs: string, name: string): string | undefined {
  const m = new RegExp(name + '\\s*=\\s*"([^"]*)"').exec(attrs)
  return m ? m[1] : undefined
}

function resolveUrl(url: string, baseUrl: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) return url
  try { return new URL(url, baseUrl).toString() } catch { return url }
}

/** Parse the Google SDK repository XML (repository2-3.xml) into remote packages/archives. Pure. */
export function parseRepositoryXml(xml: string, baseUrl = DEFAULT_REPO_BASE): AndroidRemotePackage[] {
  const out: AndroidRemotePackage[] = []
  if (!xml || typeof xml !== 'string') return out
  const src = xml.replace(/<!--[\s\S]*?-->/g, '')
  const re = /<remotePackage\s+([^>]*)>([\s\S]*?)<\/remotePackage>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const pkgPath = xmlAttr(m[1], 'path')
    if (!pkgPath) continue
    const body = m[2]
    const displayName = xmlTag(body, 'display-name')
    let license: string | undefined
    const ulm = /<uses-license\s+([^>]*?)\/?>/.exec(body)
    if (ulm) license = xmlAttr(ulm[1], 'ref') || undefined
    let revision: string | undefined
    const revBody = xmlTag(body, 'revision')
    if (revBody) {
      const major = xmlTag(revBody, 'major')
      const minor = xmlTag(revBody, 'minor')
      const micro = xmlTag(revBody, 'micro')
      const parts = [major, minor, micro].filter((x) => x !== undefined && x !== '')
      if (parts.length) revision = parts.join('.')
    }
    let apiLevel: string | undefined
    let tagId: string | undefined
    let abi: string | undefined
    const td = xmlTag(body, 'type-details')
    if (td) {
      apiLevel = xmlTag(td, 'api-level')
      abi = xmlTag(td, 'abi')
      const tagBody = xmlTag(td, 'tag')
      if (tagBody) tagId = xmlTag(tagBody, 'id') || xmlTag(tagBody, 'display')
    }
    const archives: AndroidArchive[] = []
    const are = /<archive>([\s\S]*?)<\/archive>/g
    let am: RegExpExecArray | null
    while ((am = are.exec(body))) {
      const abody = am[1]
      const complete = xmlTag(abody, 'complete') || abody
      const rawUrl = xmlTag(complete, 'url')
      if (!rawUrl) continue
      const sizeRaw = xmlTag(complete, 'size')
      const size = sizeRaw && /^\d+$/.test(sizeRaw) ? Number(sizeRaw) : undefined
      let checksum: AndroidArchiveChecksum | undefined
      const cm = /<checksum(?:\s+([^>]*))?>([^<]+)<\/checksum>/.exec(complete)
      if (cm) {
        const type = (xmlAttr(cm[1] || '', 'type') || 'sha1').toLowerCase()
        const value = cm[2].trim().toLowerCase()
        if ((type === 'sha1' || type === 'sha256') && /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value)) checksum = { algorithm: type as ChecksumAlgorithm, value }
      }
      const hostOs = xmlTag(abody, 'host-os')
      const hostArch = xmlTag(abody, 'host-arch')
      archives.push({
        url: resolveUrl(rawUrl, baseUrl),
        ...(size !== undefined ? { size } : {}),
        ...(checksum ? { checksum } : {}),
        ...(hostOs ? { hostOs } : {}),
        ...(hostArch ? { hostArch } : {})
      })
    }
    out.push({
      path: pkgPath,
      ...(displayName ? { displayName } : {}),
      ...(revision ? { revision } : {}),
      ...(license ? { license } : {}),
      ...(apiLevel ? { apiLevel } : {}),
      ...(tagId ? { tagId } : {}),
      ...(abi ? { abi } : {}),
      archives
    })
  }
  return out
}

function hostOsTokens(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'darwin') return ['macosx', 'darwin', 'mac']
  if (platform === 'win32') return ['windows', 'win']
  return ['linux']
}

function hostArchTokens(arch: string = process.arch): string[] {
  if (arch === 'arm64') return ['aarch64', 'arm64', 'arm64-v8a']
  if (arch === 'x64') return ['x86_64', 'x64', 'x86-64']
  if (arch === 'ia32') return ['x86', 'i386']
  return [arch]
}

/** Pick the archive for the current host (prefers host-os + host-arch, then host-os only). Pure. */
export function pickArchiveForHost(pkg: AndroidRemotePackage, platform: NodeJS.Platform = process.platform, arch: string = process.arch): AndroidArchive | null {
  const osTokens = hostOsTokens(platform)
  const archTokens = hostArchTokens(arch)
  const archives = pkg?.archives || []
  const osMatch = archives.filter((a) => !a.hostOs || osTokens.includes(String(a.hostOs).toLowerCase()))
  if (!osMatch.length) return null
  const exact = osMatch.find((a) => a.hostArch && archTokens.includes(String(a.hostArch).toLowerCase()))
  if (exact) return exact
  const osOnly = osMatch.find((a) => !a.hostArch)
  if (osOnly) return osOnly
  const generic = osMatch.find((a) => !a.hostOs)
  if (generic && !generic.hostArch) return generic
  return osMatch[0]
}

export function remoteSystemImagesFromManifest(packages: AndroidRemotePackage[]): AndroidRemoteImage[] {
  const out: AndroidRemoteImage[] = []
  for (const p of packages || []) {
    if (!p.path.startsWith('system-images;')) continue
    const parts = p.path.split(';')
    if (parts.length < 4) continue
    const [, api, tag, abi] = parts
    if (!api || !tag || !abi) continue
    out.push({
      id: p.path, api, tag, abi,
      ...(p.displayName ? { displayName: p.displayName } : {}),
      ...(p.archives[0] ? { archive: p.archives[0] } : {})
    })
  }
  return out.sort((a, b) => {
    const av = Number(b.api) || 0
    const bv = Number(a.api) || 0
    return av !== bv ? av - bv : a.id.localeCompare(b.id)
  })
}

export interface FetchManifestOptions { url?: string; baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number }

export async function fetchRepositoryManifest(opts: FetchManifestOptions = {}): Promise<{ xml: string; packages: AndroidRemotePackage[]; url: string; baseUrl: string }> {
  const url = String(opts.url || process.env.NIMBUS_ANDROID_REPO_URL || DEFAULT_REPO_URL).trim()
  const baseUrl = opts.baseUrl || process.env.NIMBUS_ANDROID_REPO_BASE || (() => { try { return new URL('.', url).toString() } catch { return DEFAULT_REPO_BASE } })()
  const fetchFn = opts.fetchImpl || fetch
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), Math.max(2000, Math.min(opts.timeoutMs || 30000, 120000)))
  try {
    const res = await fetchFn(url, { signal: ctrl.signal, headers: { accept: 'application/xml,text/xml,*/*' } })
    if (!res.ok) throw new Error('Could not fetch Android repository manifest: HTTP ' + res.status + ' (' + url + ')')
    const xml = await res.text()
    if (!xml || !/<remotePackage/i.test(xml)) throw new Error('Android repository manifest is empty or malformed (' + url + ')')
    return { xml, packages: parseRepositoryXml(xml, baseUrl), url, baseUrl }
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------- secure download + extraction
export async function downloadToFile(
  url: string,
  dest: string,
  opts: { fetchImpl?: typeof fetch; onProgress?: (p: AndroidDownloadProgress) => void; checksum?: AndroidArchiveChecksum; timeoutMs?: number } = {}
): Promise<{ path: string; bytes: number; digest?: string; algorithm?: ChecksumAlgorithm }> {
  const fetchFn = opts.fetchImpl || fetch
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), Math.max(5000, opts.timeoutMs || 600000))
  try {
    const res = await fetchFn(url, { signal: ctrl.signal })
    if (!res.ok) throw new Error('Download failed: HTTP ' + res.status + ' for ' + url)
    const totalHeader = Number(res.headers.get('content-length'))
    const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : undefined
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const algorithm: ChecksumAlgorithm = opts.checksum?.algorithm || 'sha256'
    const hash = crypto.createHash(algorithm)
    const out = fs.createWriteStream(dest)
    let bytes = 0
    const report = (): void => {
      try {
        opts.onProgress?.({ url, dest, bytes, ...(totalBytes ? { totalBytes, percent: Math.min(100, Math.round((bytes / totalBytes) * 100)) } : {}) })
      } catch { /* ignore listener errors */ }
    }
    const writeChunk = async (buf: Buffer): Promise<void> => {
      hash.update(buf)
      bytes += buf.length
      if (!out.write(buf)) await new Promise<void>((resolve, reject) => { out.once('drain', resolve); out.once('error', reject) })
      report()
    }
    const body = res.body as (ReadableStream<Uint8Array> & { getReader?: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }> } }) | null
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) await writeChunk(Buffer.from(value))
      }
    } else {
      await writeChunk(Buffer.from(await res.arrayBuffer()))
    }
    await new Promise<void>((resolve, reject) => { out.end(() => resolve()); out.once('error', reject) })
    const digest = hash.digest('hex')
    if (opts.checksum) {
      if (digest.toLowerCase() !== opts.checksum.value.toLowerCase()) {
        try { fs.unlinkSync(dest) } catch { /* ignore */ }
        throw new Error('Checksum mismatch for ' + url + ': expected ' + opts.checksum.algorithm + ' ' + opts.checksum.value + ', got ' + digest)
      }
    }
    return { path: dest, bytes, digest, algorithm }
  } finally {
    clearTimeout(timer)
  }
}

/** Reject zip entries that could escape the extraction directory (absolute paths, drive letters, `..`). Pure. */
export function assertSafeZipEntries(entries: string[]): void {
  for (const raw of entries || []) {
    const name = String(raw || '')
    if (!name) continue
    if (path.isAbsolute(name) || /^[A-Za-z]:[\\/]/.test(name) || name.startsWith('/') || name.startsWith('\\')) {
      throw new Error('Unsafe zip entry (absolute path): ' + name)
    }
    const norm = name.replace(/\\/g, '/')
    const segs = norm.split('/')
    if (segs.includes('..')) throw new Error('Unsafe zip entry (path traversal): ' + name)
    if (name.includes('\0')) throw new Error('Unsafe zip entry (NUL byte)')
  }
}

export async function listZipEntries(zipPath: string): Promise<string[]> {
  const r = await runBin('unzip', ['-Z1', zipPath], 60000)
  if (r.code !== 0) throw new Error('Could not list zip archive: ' + tailText(r.stderr || r.stdout, 3, 300))
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
}

export async function safeExtractZip(zipPath: string, destDir: string): Promise<void> {
  const entries = await listZipEntries(zipPath)
  assertSafeZipEntries(entries)
  const absDest = path.resolve(destDir)
  fs.mkdirSync(absDest, { recursive: true })
  let r = await runBin('unzip', ['-q', '-o', zipPath, '-d', absDest], 300000)
  if (r.code !== 0 && process.platform === 'darwin') {
    const d = await runBin('ditto', ['-x', '-k', zipPath, absDest], 300000)
    if (d.code === 0) r = d
  }
  if (r.code !== 0) throw new Error('Could not extract ' + path.basename(zipPath) + ': ' + tailText(r.stderr || r.stdout, 3, 300))
  // Post-extraction guard: every path must stay inside destDir; symlinks may not point outside.
  for (const e of entries) {
    const p = path.resolve(absDest, e)
    const rel = path.relative(absDest, p)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Unsafe zip entry escaped destination: ' + e)
    try {
      const st = fs.lstatSync(p)
      if (st.isSymbolicLink()) {
        const target = fs.realpathSync(p)
        const trel = path.relative(absDest, target)
        if (trel.startsWith('..') || path.isAbsolute(trel)) throw new Error('Unsafe zip symlink points outside destination: ' + e)
      }
    } catch (err) {
      if (err instanceof Error && /Unsafe zip/.test(err.message)) throw err
    }
  }
}

// ---------------------------------------------------------------- license acceptance
export function licenseFileContents(name: string): string | null {
  const hashes = LICENSE_HASHES[name]
  if (!hashes) return null
  return hashes.join('\n') + '\n'
}

export function writeLicenseAcceptance(sdkRoot: string): string[] {
  const dir = path.join(sdkRoot, 'licenses')
  fs.mkdirSync(dir, { recursive: true })
  const written: string[] = []
  for (const name of Object.keys(LICENSE_HASHES)) {
    fs.writeFileSync(path.join(dir, name), licenseFileContents(name) || '', 'utf8')
    written.push(name)
  }
  return written
}

// ---------------------------------------------------------------- status
export function androidSdkStatus(opts: { repoUrl?: string; fetchImpl?: typeof fetch; packages?: AndroidRemotePackage[] } = {}): AndroidSdkStatus {
  const roots = sdkRootCandidates()
  const tools = detectAndroidTools(roots)
  const existingRoot = roots.find((r) => existsDir(r)) || null
  const adbPath = tools.adb
  const record = readAndroidSetupRecord()
  const setupFile = androidSetupFilePath()
  const expected = (process.env.NIMBUS_ADB_SHA256 || KNOWN_ADB_SHA256[process.platform + '-' + process.arch] || (record && record.adbExpectedSha256) || '').trim().toLowerCase() || undefined
  let adb: AndroidSdkStatus['adb'] = { recorded: false, verified: false }
  if (adbPath) {
    let sha256 = ''
    try { sha256 = sha256File(adbPath).toLowerCase() } catch { /* unreadable */ }
    const matchesRecord = Boolean(sha256 && record && record.adbSha256 && record.adbSha256.toLowerCase() === sha256 && (!record.adbPath || path.resolve(record.adbPath) === path.resolve(adbPath)))
    let verified = false
    let note: string | undefined
    if (sha256 && expected) {
      if (sha256 === expected) verified = true
      else note = 'adb SHA-256 does not match expected ' + expected
    } else if (matchesRecord) {
      verified = true
      note = 'adb SHA-256 matches the approved hash recorded in android-setup.json'
    } else if (sha256) {
      note = 'adb SHA-256 not pinned/recorded yet'
    }
    adb = { path: adbPath, ...(sha256 ? { sha256 } : {}), ...(expected ? { expectedSha256: expected } : {}), recorded: matchesRecord, verified, ...(note ? { note } : {}) }
  }
  const toolsFound = {
    adb: Boolean(tools.adb),
    emulator: Boolean(tools.emulator),
    avdmanager: Boolean(tools.avdmanager),
    sdkmanager: Boolean(tools.sdkmanager)
  }
  const missing: string[] = []
  if (!toolsFound.adb) missing.push('adb (platform-tools)')
  if (!toolsFound.emulator) missing.push('emulator')
  if (!toolsFound.avdmanager) missing.push('avdmanager (cmdline-tools)')
  if (!toolsFound.sdkmanager) missing.push('sdkmanager (cmdline-tools)')
  const root = existingRoot || (process.env.ANDROID_HOME && path.resolve(process.env.ANDROID_HOME.trim())) || roots[0] || null
  const out: AndroidSdkStatus = {
    platform: process.platform,
    arch: process.arch,
    sdkRoots: roots,
    sdkRoot: root,
    sdkRootSource: root ? sdkRootSource(root) : 'none',
    sdkRootExists: Boolean(root && existsDir(root)),
    tools,
    toolsFound,
    ready: missing.length === 0,
    missing,
    adb,
    installed: {
      cmdlineTools: Boolean(tools.sdkmanager || tools.avdmanager),
      platformTools: Boolean(tools.adb),
      emulator: Boolean(tools.emulator),
      systemImages: installedSystemImages(roots)
    },
    record,
    setupFile,
    setupFileExists: existsFile(setupFile)
  }
  if (opts.packages) out.remoteImages = remoteSystemImagesFromManifest(opts.packages)
  return out
}

export interface AndroidImageListing {
  installed: AndroidImageInfo[]
  remote: AndroidRemoteImage[]
  manifestError?: string
}

export async function androidAvailableImages(opts: { fetchImpl?: typeof fetch; repoUrl?: string; timeoutMs?: number } = {}): Promise<AndroidImageListing> {
  const installed = installedSystemImages()
  try {
    const m = await fetchRepositoryManifest({ fetchImpl: opts.fetchImpl, url: opts.repoUrl, timeoutMs: opts.timeoutMs || 15000 })
    return { installed, remote: remoteSystemImagesFromManifest(m.packages) }
  } catch (e) {
    return { installed, remote: [], manifestError: e instanceof Error ? e.message : String(e) }
  }
}

/** Fetch the remote manifest for status/tool display (best effort, short timeout). */
export async function androidRemoteImages(opts: { fetchImpl?: typeof fetch; repoUrl?: string; timeoutMs?: number } = {}): Promise<{ remote: AndroidRemoteImage[]; error?: string }> {
  try {
    const m = await fetchRepositoryManifest({ fetchImpl: opts.fetchImpl, url: opts.repoUrl, timeoutMs: opts.timeoutMs || 15000 })
    return { remote: remoteSystemImagesFromManifest(m.packages) }
  } catch (e) {
    return { remote: [], error: e instanceof Error ? e.message : String(e) }
  }
}

// ---------------------------------------------------------------- one-click install
function defaultSystemImage(arch: string): string {
  const abi = arch === 'arm64' ? 'arm64-v8a' : arch === 'x64' ? 'x86_64' : 'x86'
  return 'system-images;android-35;google_apis;' + abi
}

function validateSystemImageId(raw: string): string {
  const id = String(raw || '').trim()
  if (!/^system-images;[A-Za-z0-9._-]+;[A-Za-z0-9._-]+;[A-Za-z0-9._-]+$/.test(id)) throw new Error('Invalid system image id: ' + id)
  return id
}

function validatePackageId(raw: string): string {
  const id = String(raw || '').trim()
  if (!id || id.startsWith('-') || !/^[A-Za-z0-9._;-]{1,140}$/.test(id)) throw new Error('Invalid SDK package id: ' + raw)
  return id
}

export function resolveSdkInstallRoot(raw?: string): string {
  let root = String(raw || '').trim()
  if (!root) {
    const env = (process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '').trim()
    root = env || path.join(os.homedir(), 'Library', 'Android', 'sdk')
  }
  if (root === '~') root = os.homedir()
  else if (/^~[\\/]/.test(root)) root = path.join(os.homedir(), root.slice(1))
  if (!path.isAbsolute(root)) throw new Error('sdkRoot must be an absolute path: ' + raw)
  const abs = path.resolve(root)
  const forbidden = [path.parse(abs).root, path.resolve(os.homedir()), '/usr', '/bin', '/sbin', '/etc', '/System', '/Library', '/Applications']
  if (forbidden.includes(abs) || abs.length < 4) throw new Error('Refusing to install the Android SDK into ' + abs)
  return abs
}

function sdkManagerEnv(sdkRoot: string): NodeJS.ProcessEnv {
  return { ...process.env, ANDROID_HOME: sdkRoot, ANDROID_SDK_ROOT: sdkRoot }
}

function moveDir(src: string, dest: string): void {
  try {
    fs.renameSync(src, dest)
  } catch {
    fs.cpSync(src, dest, { recursive: true })
    fs.rmSync(src, { recursive: true, force: true })
  }
}

export async function androidSdkInstall(opts: AndroidSdkInstallOptions, onProgress?: (p: AndroidInstallProgress) => void): Promise<AndroidSdkInstallResult> {
  const emit = (p: AndroidInstallProgress): void => { try { onProgress?.(p) } catch { /* ignore listener errors */ } }
  if (!opts || opts.licenseAccepted !== true) {
    throw new Error('Android SDK license agreement must be accepted before installing (licenseAccepted: true).')
  }
  const sdkRoot = resolveSdkInstallRoot(opts.sdkRoot)
  fs.mkdirSync(sdkRoot, { recursive: true })
  const platform = process.platform
  const arch = process.arch
  const timeoutMs = Math.max(30000, Math.min(Number(opts.timeoutMs) || 1800000, 3600000))
  const systemImage = opts.systemImage ? validateSystemImageId(opts.systemImage) : defaultSystemImage(arch)
  const extraPackages = (opts.packages || []).map(validatePackageId).filter((p) => p !== 'platform-tools' && p !== 'emulator')
  const basePackages = ['platform-tools', 'emulator']
  if (!extraPackages.includes(systemImage)) basePackages.push(systemImage)
  const wanted = Array.from(new Set([...basePackages, ...extraPackages]))

  emit({ stage: 'manifest', message: 'Fetching Android repository manifest…', percent: 2 })
  const repoUrl = opts.repoUrl || process.env.NIMBUS_ANDROID_REPO_URL || DEFAULT_REPO_URL
  let packages = opts.manifestPackages
  let baseUrl = opts.archiveBaseUrl || process.env.NIMBUS_ANDROID_REPO_BASE || (() => { try { return new URL('.', repoUrl).toString() } catch { return DEFAULT_REPO_BASE } })()
  if (!packages) {
    const m = await fetchRepositoryManifest({ url: repoUrl, fetchImpl: opts.fetchImpl, timeoutMs: 30000 })
    packages = m.packages
    baseUrl = m.baseUrl
  }
  if (!packages || !packages.length) throw new Error('Android repository manifest contains no packages')
  const cmdPkg = packages.find((p) => p.path === 'cmdline-tools;latest') || packages.find((p) => p.path.startsWith('cmdline-tools;'))
  if (!cmdPkg) throw new Error('Android repository manifest has no cmdline-tools package')
  const archive = pickArchiveForHost({ ...cmdPkg, archives: cmdPkg.archives.map((a) => ({ ...a, url: resolveUrl(a.url, baseUrl) })) }, platform, arch)
  if (!archive) throw new Error('No cmdline-tools archive for ' + platform + '/' + arch + ' in the repository manifest')
  if (!archive.checksum) throw new Error('cmdline-tools archive has no SHA-1/SHA-256 checksum in the manifest; refusing to install an unverified download')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-android-sdk-'))
  const zipPath = path.join(tmpDir, 'cmdline-tools.zip')
  const log: string[] = []
  try {
    emit({ stage: 'download', message: 'Downloading ' + path.basename(new URL(archive.url, baseUrl).pathname) + '…', percent: 5, totalBytes: archive.size })
    await downloadToFile(archive.url, zipPath, {
      fetchImpl: opts.fetchImpl,
      checksum: archive.checksum,
      timeoutMs,
      onProgress: (p) => emit({
        stage: 'download',
        message: 'Downloading cmdline-tools… ' + (p.bytes / (1024 * 1024)).toFixed(1) + ' MB' + (p.totalBytes ? ' / ' + (p.totalBytes / (1024 * 1024)).toFixed(1) + ' MB' : ''),
        percent: 5 + Math.round((p.percent ?? 0) * 0.5),
        bytes: p.bytes,
        totalBytes: p.totalBytes
      })
    })
    emit({ stage: 'verify', message: 'Verified ' + archive.checksum.algorithm.toUpperCase() + ' checksum of cmdline-tools archive', percent: 56 })

    emit({ stage: 'extract', message: 'Extracting cmdline-tools…', percent: 58 })
    const extractDir = path.join(tmpDir, 'extract')
    await safeExtractZip(zipPath, extractDir)
    const inner = path.join(extractDir, 'cmdline-tools')
    const srcRoot = existsDir(inner) ? inner : extractDir
    const dest = path.join(sdkRoot, 'cmdline-tools', 'latest')
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true })
    moveDir(srcRoot, dest)
    // Ensure the cmdline-tools bin scripts are executable after extraction.
    try {
      for (const f of fs.readdirSync(path.join(dest, 'bin'))) {
        try { fs.chmodSync(path.join(dest, 'bin', f), 0o755) } catch { /* ignore */ }
      }
    } catch { /* no bin dir */ }

    emit({ stage: 'licenses', message: 'Accepting Android SDK licenses…', percent: 66 })
    const licenses = writeLicenseAcceptance(sdkRoot)
    const sdkmanager = [path.join(dest, 'bin', 'sdkmanager'), path.join(dest, 'bin', 'sdkmanager.bat')].find(existsFile)
    if (!sdkmanager) throw new Error('cmdline-tools were extracted but sdkmanager was not found under ' + path.join(dest, 'bin'))
    const env = sdkManagerEnv(sdkRoot)
    const yes = 'y\n'.repeat(Math.max(10, Math.min(opts.maxLicensePromptInput || 60, 200)))
    const lic = await runWithInput(sdkmanager, ['--sdk_root=' + sdkRoot, '--licenses'], yes, 180000, env)
    log.push(lic.stdout, lic.stderr)
    if (lic.code !== 0 && !existsDir(path.join(sdkRoot, 'licenses'))) {
      throw new Error('sdkmanager --licenses failed: ' + tailText(lic.stderr || lic.stdout, 4, 400) + javaHint(lic.stderr + lic.stdout))
    }

    emit({ stage: 'install', message: 'Installing ' + wanted.join(', ') + ' via sdkmanager…', percent: 74 })
    const inst = await runWithInput(sdkmanager, ['--sdk_root=' + sdkRoot, ...wanted], yes, timeoutMs, env)
    log.push(inst.stdout, inst.stderr)
    if (inst.code !== 0) throw new Error('sdkmanager install failed: ' + tailText(inst.stderr || inst.stdout, 6, 800) + javaHint(inst.stderr + inst.stdout))

    emit({ stage: 'adb-verify', message: 'Verifying adb binary…', percent: 95 })
    const tools = detectAndroidTools([sdkRoot])
    let adbResult: AndroidSdkInstallResult['adb']
    if (tools.adb) {
      const expected = (opts.expectedAdbSha256 || process.env.NIMBUS_ADB_SHA256 || KNOWN_ADB_SHA256[platform + '-' + arch] || '').trim().toLowerCase() || undefined
      const v = verifyAdbBinary(tools.adb, expected)
      if (expected && !v.verified) {
        throw new Error('Refusing to approve adb binary: ' + (v.note || 'SHA-256 mismatch') + ' (' + tools.adb + ')')
      }
      writeAndroidSetupRecord({
        sdkRoot,
        adbPath: tools.adb,
        adbSha256: v.sha256,
        ...(expected ? { adbExpectedSha256: expected } : {}),
        adbApprovedAt: Date.now(),
        adbVerified: v.verified,
        licenseAcceptedAt: Date.now(),
        packages: wanted
      })
      adbResult = { path: tools.adb, sha256: v.sha256, verified: v.verified, ...(expected ? { expectedSha256: expected } : {}) }
      log.push('adb: ' + tools.adb + '\nsha256: ' + v.sha256 + (v.verified ? ' (verified)' : ' (recorded; no pinned hash)'))
    } else {
      log.push('adb was not found under ' + sdkRoot + ' after installing platform-tools')
    }
    emit({ stage: 'done', message: 'Android SDK ready at ' + sdkRoot, percent: 100 })
    return { ok: true, sdkRoot, installed: wanted, licenses, ...(adbResult ? { adb: adbResult } : {}), log: tailText(log.filter(Boolean).join('\n'), 60, 6000) }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function javaHint(output: string): string {
  if (/JAVA_HOME|java.*not found|No Java|requires Java|java\.lang\.UnsupportedClassVersionError/i.test(output)) {
    return '\nHint: sdkmanager needs Java 17+ (install a JDK, e.g. Temurin, and ensure java is on PATH or set JAVA_HOME).'
  }
  return ''
}

/** Used by tests/tools: list system images from manifest packages without network. */
export function parseInstalledImagesFromText(stdout: string): AndroidImageInfo[] {
  return parseInstalledImages(stdout)
}
