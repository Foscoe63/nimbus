// Opening extension bundles from Finder: .skill, .mcpb / .dxt (MCP Desktop Extensions) and .nimbus bundles.
// Registered file associations come from electron-builder.yml; runtime hooks live in main.ts (open-file /
// second-instance / argv). Extraction uses the hardened zip reader from mods/archive.ts (no symlinks,
// no '..', size caps). Desktop extensions are NOT installed until the user reviews a consent sheet.
import { app } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { copyTree, extractToTemp, root } from '../mods/archive'
import { importSkillFromFolder, mcpManager, skillDirs } from './agentHost'
import { updateConfig } from './appConfig'
import { broadcast } from './windows'
import { getConfigSync } from '../store'
import { notify } from './notify'
import { log } from './log'
import type { ExtensionInstallRequest, ExtensionUserConfigField, McpServerConfig } from '../../shared/types'

const IMPORT_EXTS = ['.skill', '.mcpb', '.dxt', '.nimbus']

let ready = false
const pendingFiles: string[] = []

type McpDraft = { name: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; transport?: 'stdio' | 'http' | 'sse'; entryPoint?: string; serverType?: string }
interface PendingInstall {
  request: ExtensionInstallRequest
  tmp: string
  bundleRoot: string
  isNimbus: boolean
  manifest: Record<string, unknown>
  drafts: McpDraft[]
}
const pendingInstalls = new Map<string, PendingInstall>()

export function isImportableFile(p: string): boolean {
  if (!p || p.startsWith('-')) return false
  return IMPORT_EXTS.includes(path.extname(p).toLowerCase())
}

export function enqueueOpenFile(filePath: string): void {
  if (!isImportableFile(filePath)) return
  if (!ready) { pendingFiles.push(filePath); return }
  void handleOpenFile(filePath)
}

export function flushOpenFiles(): void {
  ready = true
  for (const p of pendingFiles.splice(0)) void handleOpenFile(p)
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'extension'
}

function readJson(file: string): Record<string, unknown> | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> } catch { return null }
}

function inside(base: string, rel: string): string {
  const target = path.resolve(base, rel)
  const b = path.resolve(base)
  if (target !== b && !target.startsWith(b + path.sep)) throw new Error('Bundle path escapes its folder: ' + rel)
  return target
}

function subst(v: unknown, dir: string, values: Record<string, string>): string {
  return String(v ?? '')
    .replace(/\$\{__dirname\}/g, dir)
    .replace(/\$\{HOME\}/g, os.homedir())
    .replace(/\$\{user_config\.([^}]+)\}/g, (_m, k) => values[String(k)] ?? '')
}

function sha256File(file: string): string {
  const h = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(1024 * 1024)
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null)
      if (!n) break
      h.update(buf.subarray(0, n))
    }
  } finally { fs.closeSync(fd) }
  return h.digest('hex')
}

function parseUserConfig(manifest: Record<string, unknown>): ExtensionUserConfigField[] {
  const raw = manifest.user_config
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const out: ExtensionUserConfigField[] = []
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_.-]{1,80}$/.test(key) || !v || typeof v !== 'object') continue
    const f = v as Record<string, unknown>
    const dflt = f.default
    out.push({
      key,
      title: typeof f.title === 'string' ? f.title.slice(0, 120) : key,
      description: typeof f.description === 'string' ? f.description.slice(0, 400) : undefined,
      required: f.required === true,
      sensitive: f.sensitive === true,
      default: typeof dflt === 'string' || typeof dflt === 'number' || typeof dflt === 'boolean' ? String(dflt) : undefined,
      type: typeof f.type === 'string' ? f.type.slice(0, 40) : undefined
    })
  }
  return out
}

function serverDrafts(manifest: Record<string, unknown>, isNimbus: boolean): McpDraft[] {
  if (isNimbus) {
    const arr = Array.isArray(manifest.mcpServers) ? (manifest.mcpServers as Record<string, unknown>[]) : []
    return arr.map((s) => ({
      name: String(s.name || ''),
      command: s.command ? String(s.command) : '',
      args: Array.isArray(s.args) ? (s.args as unknown[]).map(String) : [],
      env: (s.env && typeof s.env === 'object' ? s.env as Record<string, string> : {}),
      url: s.url ? String(s.url) : undefined,
      headers: (s.headers && typeof s.headers === 'object' ? s.headers as Record<string, string> : {}),
      transport: (s.transport as McpDraft['transport']) || (s.url ? 'http' : 'stdio')
    })).filter((s) => s.name)
  }
  const server = (manifest.server && typeof manifest.server === 'object' ? manifest.server : {}) as Record<string, unknown>
  const cfg = (server.mcp_config && typeof server.mcp_config === 'object' ? server.mcp_config : {}) as Record<string, unknown>
  const type = String(server.type || 'node')
  const entry = String(server.entry_point || '')
  const command = cfg.command ? String(cfg.command) : ''
  const args = Array.isArray(cfg.args) ? (cfg.args as unknown[]).map(String) : []
  const env = { ...((cfg.env && typeof cfg.env === 'object' ? cfg.env : {}) as Record<string, string>) }
  return [{ name: String(manifest.display_name || manifest.name || 'Extension'), command, args, env, entryPoint: entry, serverType: type }]
}

function buildServerConfigs(drafts: McpDraft[], installDir: string, values: Record<string, string>): McpServerConfig[] {
  const out: McpServerConfig[] = []
  for (const d of drafts) {
    if (!d || !d.name) continue
    const isHttp = !!d.url
    let command = subst(d.command || '', installDir, values)
    let args = (d.args || []).map((a) => subst(a, installDir, values))
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(d.env || {})) env[k] = subst(v, installDir, values)
    if (!isHttp && !command) {
      const type = d.serverType || 'node'
      if (type === 'python') { command = 'python3'; if (d.entryPoint) args = [...args, inside(installDir, d.entryPoint)] }
      else if (type === 'binary') { command = d.entryPoint ? inside(installDir, d.entryPoint) : '' }
      // Node servers run through utilityProcess (electron/services/nodeRunner.ts); command === process.execPath is the marker.
      else { command = process.execPath; if (d.entryPoint) args = [...args, inside(installDir, d.entryPoint)] }
    }
    if (!isHttp && !command) throw new Error('The extension manifest does not define a command or URL for "' + d.name + '".')
    if (isHttp && !/^https?:\/\//i.test(subst(d.url!, installDir, values))) throw new Error('The extension manifest has an invalid server URL for "' + d.name + '".')
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(d.headers || {})) headers[k] = subst(v, installDir, values)
    out.push({
      id: 'ext-' + slug(d.name),
      name: d.name,
      command: isHttp ? '' : command,
      args: isHttp ? [] : args,
      env,
      enabled: true,
      ...(isHttp ? { url: subst(d.url!, installDir, values), headers, transport: d.transport && d.transport !== 'stdio' ? d.transport : 'http' } : { transport: (d.transport || 'stdio') as McpServerConfig['transport'] })
    })
  }
  return out
}

async function addMcpServers(configs: McpServerConfig[]): Promise<number> {
  if (!configs.length) return 0
  const ids = new Set(configs.map((c) => c.id))
  await updateConfig((c) => {
    c.capabilities.mcpServers = [...c.capabilities.mcpServers.filter((s) => !ids.has(s.id)), ...configs]
  })
  await mcpManager.apply(getConfigSync().capabilities.mcpServers).catch((e) => log.warn('openImport: mcp apply failed', e))
  return configs.length
}

function installBundle(tmp: string, bundleRoot: string, name: string): string {
  const extRoot = path.join(app.getPath('userData'), 'extensions')
  fs.mkdirSync(extRoot, { recursive: true })
  const dest = path.join(extRoot, slug(name))
  // Copy into a staging dir first so a failed copy never destroys a working previous install.
  const stage = dest + '.staging-' + process.pid
  fs.rmSync(stage, { recursive: true, force: true })
  try {
    copyTree(bundleRoot === tmp ? tmp : path.join(tmp, path.relative(tmp, bundleRoot)), stage)
    fs.rmSync(dest, { recursive: true, force: true })
    fs.renameSync(stage, dest)
  } catch (e) {
    try { fs.rmSync(stage, { recursive: true, force: true }) } catch { /* ignore */ }
    throw e
  }
  return dest
}

function importSkillZip(file: string): string[] {
  const tmp = extractToTemp(file, { prefix: 'nimbus-skill-' })
  try {
    const dir = root(tmp, ['SKILL.md'])
    if (!fs.existsSync(path.join(dir, 'SKILL.md'))) throw new Error('No SKILL.md in that skill bundle')
    const before = new Set(fs.readdirSync(skillDirs()[0], { withFileTypes: true }).map((e) => e.name))
    importSkillFromFolder(dir)
    return fs.readdirSync(skillDirs()[0], { withFileTypes: true }).map((e) => e.name).filter((n) => !before.has(n))
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
}

function prepareInstall(filePath: string, isNimbus: boolean): PendingInstall {
  const ext = path.extname(filePath).toLowerCase()
  const kind: ExtensionInstallRequest['kind'] = isNimbus ? 'nimbus' : ext === '.mcpb' ? 'mcpb' : 'dxt'
  const tmp = extractToTemp(filePath, { prefix: 'nimbus-ext-' })
  try {
    const manifestNames = isNimbus ? ['nimbus-extension.json', 'manifest.json'] : ['manifest.json']
    const dir = root(tmp, manifestNames)
    const mf = manifestNames.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f))
    if (!mf) throw new Error('No bundle manifest found (' + manifestNames.join(' / ') + ')')
    const manifest = readJson(mf)
    if (!manifest) throw new Error('The bundle manifest is not valid JSON')
    const name = String(manifest.display_name || manifest.name || path.basename(filePath, ext)).slice(0, 120)
    const drafts = serverDrafts(manifest, isNimbus)
    const request: ExtensionInstallRequest = {
      id: 'ext-' + crypto.randomUUID(),
      filePath,
      name,
      version: typeof manifest.version === 'string' ? manifest.version.slice(0, 60) : undefined,
      author: typeof (manifest.author as { name?: unknown } | undefined)?.name === 'string'
        ? String((manifest.author as { name?: string }).name).slice(0, 120)
        : typeof manifest.author === 'string' ? manifest.author.slice(0, 120) : undefined,
      description: typeof manifest.description === 'string' ? manifest.description.slice(0, 600) : undefined,
      sha256: sha256File(filePath),
      kind,
      userConfig: parseUserConfig(manifest),
      serverNames: drafts.map((d) => d.name).filter(Boolean)
    }
    return { request, tmp, bundleRoot: dir, isNimbus, manifest, drafts }
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
    throw e
  }
}

export function getPendingExtensionInstall(): ExtensionInstallRequest | null {
  const first = pendingInstalls.values().next().value as PendingInstall | undefined
  return first ? first.request : null
}

export function cancelExtensionInstall(id: string): void {
  const p = pendingInstalls.get(String(id || ''))
  if (!p) return
  pendingInstalls.delete(p.request.id)
  try { fs.rmSync(p.tmp, { recursive: true, force: true }) } catch { /* ignore */ }
}

export async function confirmExtensionInstall(id: string, rawValues: Record<string, string>): Promise<{ installed: boolean; name: string; servers: number }> {
  const p = pendingInstalls.get(String(id || ''))
  if (!p) throw new Error('This install request is no longer pending. Open the extension file again.')
  const values: Record<string, string> = {}
  for (const f of p.request.userConfig) {
    const raw = rawValues && typeof rawValues[f.key] === 'string' ? rawValues[f.key] : ''
    const v = f.sensitive ? raw : raw.trim()
    if (f.required && !v.trim()) throw new Error((f.title || f.key) + ' is required.')
    if (v.length > 8192) throw new Error((f.title || f.key) + ' is too long.')
    values[f.key] = v
  }
  // Validate buildable server configs against a representative directory before touching the user's config.
  const checkDir = path.join(p.tmp, path.relative(p.tmp, p.bundleRoot) || '.')
  const validated = buildServerConfigs(p.drafts, checkDir, values)
  if (!validated.length && !p.isNimbus) throw new Error('The extension does not define an MCP server.')

  const installDir = installBundle(p.tmp, p.bundleRoot, p.request.name)
  try {
    const configs = buildServerConfigs(p.drafts, installDir, values)
    const servers = await addMcpServers(configs)
    if (p.isNimbus) {
      for (const rel of (Array.isArray(p.manifest.skills) ? p.manifest.skills : []) as string[]) {
        const skDir = inside(installDir, String(rel))
        if (fs.existsSync(path.join(skDir, 'SKILL.md'))) importSkillFromFolder(skDir)
      }
      const agents = (Array.isArray(p.manifest.agents) ? p.manifest.agents : []) as string[]
      if (agents.length) {
        const agentsRoot = path.join(os.homedir(), '.nimbus', 'agents')
        fs.mkdirSync(agentsRoot, { recursive: true })
        for (const rel of agents) {
          const src = inside(installDir, String(rel))
          if (fs.existsSync(src) && src.toLowerCase().endsWith('.md')) fs.copyFileSync(src, path.join(agentsRoot, path.basename(src)))
        }
      }
    }
    pendingInstalls.delete(p.request.id)
    try { fs.rmSync(p.tmp, { recursive: true, force: true }) } catch { /* ignore */ }
    return { installed: true, name: p.request.name, servers }
  } catch (e) {
    try { fs.rmSync(installDir, { recursive: true, force: true }) } catch { /* ignore */ }
    throw e
  }
}

function requestInstall(filePath: string, isNimbus: boolean): void {
  // Replace an older pending request for the same file instead of stacking dialogs.
  for (const p of [...pendingInstalls.values()]) if (path.resolve(p.request.filePath) === path.resolve(filePath)) cancelExtensionInstall(p.request.id)
  const p = prepareInstall(filePath, isNimbus)
  pendingInstalls.set(p.request.id, p)
  broadcast('extension:install-request', p.request)
}

export async function handleOpenFile(filePath: string): Promise<void> {
  const ext = path.extname(filePath).toLowerCase()
  try {
    if (!fs.existsSync(filePath)) return
    if (ext === '.skill') {
      const added = importSkillZip(filePath)
      notify('Skill imported', (added[0] || 'Skill') + ' added to Nimbus')
    } else if (ext === '.nimbus' || ext === '.mcpb' || ext === '.dxt') {
      requestInstall(filePath, ext === '.nimbus')
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    log.warn('openImport failed', filePath, msg)
    notify('Could not open extension', msg)
  }
}
