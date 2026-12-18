// Opening extension bundles from Finder: .skill, .mcpb / .dxt (MCP Desktop Extensions) and .nimbus bundles.
// Registered file associations come from electron-builder.yml; runtime hooks live in main.ts (open-file /
// second-instance / argv). Extraction uses the hardened zip reader from mods/archive.ts (no symlinks,
// no '..', size caps) before anything is copied into a user folder.
import { app } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { copyTree, extractToTemp, root } from '../mods/archive'
import { importSkillFromFolder, mcpManager, skillDirs } from './agentHost'
import { updateConfig } from './appConfig'
import { getConfigSync } from '../store'
import { notify } from './notify'
import { log } from './log'
import type { McpServerConfig } from '../../shared/types'

const IMPORT_EXTS = ['.skill', '.mcpb', '.dxt', '.nimbus']

let ready = false
const pending: string[] = []

export function isImportableFile(p: string): boolean {
  if (!p || p.startsWith('-')) return false
  return IMPORT_EXTS.includes(path.extname(p).toLowerCase())
}

export function enqueueOpenFile(filePath: string): void {
  if (!isImportableFile(filePath)) return
  if (!ready) { pending.push(filePath); return }
  void handleOpenFile(filePath)
}

export function flushOpenFiles(): void {
  ready = true
  for (const p of pending.splice(0)) void handleOpenFile(p)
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

function subst(v: string, dir: string): string {
  const home = os.homedir()
  return v.replace(/\$\{__dirname\}/g, dir).replace(/\$\{HOME\}/g, home).replace(/\$\{user_config\.[^}]+\}/g, '')
}

type McpDraft = { name: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; transport?: 'stdio' | 'http' | 'sse' }

async function addMcpServers(drafts: McpDraft[], installDir: string): Promise<number> {
  const added: McpServerConfig[] = []
  for (const d of drafts) {
    if (!d || !d.name) continue
    const isHttp = !!d.url
    const cmd = isHttp ? '' : subst(d.command || '', installDir)
    if (!isHttp && !cmd) continue
    const cfg: McpServerConfig = {
      id: 'ext-' + slug(d.name) + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: d.name,
      command: cmd,
      args: (d.args || []).map((a) => subst(String(a), installDir)),
      env: Object.fromEntries(Object.entries(d.env || {}).map(([k, v]) => [k, subst(String(v), installDir)])),
      enabled: true,
      ...(isHttp ? { url: subst(d.url!, installDir), headers: d.headers || {}, transport: d.transport || 'http' } : { transport: (d.transport || 'stdio') as McpServerConfig['transport'] })
    }
    added.push(cfg)
  }
  if (!added.length) return 0
  await updateConfig((c) => { c.capabilities.mcpServers = [...c.capabilities.mcpServers, ...added] })
  await mcpManager.apply(getConfigSync().capabilities.mcpServers).catch((e) => log.warn('openImport: mcp apply failed', e))
  return added.length
}

function installBundle(tmp: string, bundleRoot: string, name: string): string {
  const extRoot = path.join(app.getPath('userData'), 'extensions')
  fs.mkdirSync(extRoot, { recursive: true })
  const dest = path.join(extRoot, slug(name))
  fs.rmSync(dest, { recursive: true, force: true })
  copyTree(bundleRoot === tmp ? tmp : path.join(tmp, path.relative(tmp, bundleRoot)), dest)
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

async function importDxt(file: string, isNimbus: boolean): Promise<string> {
  const tmp = extractToTemp(file, { prefix: 'nimbus-ext-' })
  try {
    const manifestName = isNimbus ? ['nimbus-extension.json', 'manifest.json'] : ['manifest.json']
    const dir = root(tmp, manifestName)
    const mf = manifestName.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f))
    if (!mf) throw new Error('No bundle manifest found (' + manifestName.join(' / ') + ')')
    const m = readJson(mf)
    if (!m) throw new Error('The bundle manifest is not valid JSON')
    const name = String((m.display_name as string) || (m.name as string) || path.basename(file, path.extname(file)))
    const installDir = installBundle(tmp, dir, name)
    const parts: string[] = []
    let mcpCount = 0

    if (isNimbus) {
      // .nimbus bundle: { name, version?, skills?: string[] (folders inside the bundle), agents?: string[], mcpServers?: [...] }
      for (const rel of (Array.isArray(m.skills) ? m.skills : []) as string[]) {
        const skDir = inside(installDir, String(rel))
        if (fs.existsSync(path.join(skDir, 'SKILL.md'))) { importSkillFromFolder(skDir); parts.push('1 skill') }
      }
      const agents = (Array.isArray(m.agents) ? m.agents : []) as string[]
      if (agents.length) {
        const agentsRoot = path.join(os.homedir(), '.nimbus', 'agents')
        fs.mkdirSync(agentsRoot, { recursive: true })
        for (const rel of agents) {
          const src = inside(installDir, String(rel))
          if (fs.existsSync(src) && src.toLowerCase().endsWith('.md')) {
            fs.copyFileSync(src, path.join(agentsRoot, path.basename(src)))
            parts.push('1 agent')
          }
        }
      }
      const servers = Array.isArray(m.mcpServers) ? (m.mcpServers as Record<string, unknown>[]) : []
      mcpCount = await addMcpServers(servers.map((s) => ({
        name: String(s.name || ''), command: s.command ? String(s.command) : '', args: (s.args as string[]) || [], env: (s.env as Record<string, string>) || {},
        url: s.url ? String(s.url) : undefined, headers: (s.headers as Record<string, string>) || {}, transport: s.transport as McpDraft['transport']
      })), installDir)
    } else {
      // MCPB / DXT: manifest.server = { type, entry_point, mcp_config: { command, args, env } }
      const server = (m.server && typeof m.server === 'object' ? m.server : {}) as Record<string, unknown>
      const cfg = (server.mcp_config && typeof server.mcp_config === 'object' ? server.mcp_config : {}) as Record<string, unknown>
      const type = String(server.type || 'node')
      const entry = String(server.entry_point || '')
      let command = cfg.command ? String(cfg.command) : ''
      let args = Array.isArray(cfg.args) ? (cfg.args as string[]).map(String) : []
      const env: Record<string, string> = { ...((cfg.env as Record<string, string>) || {}) }
      if (!command) {
        if (type === 'python') { command = 'python3'; if (entry) args = [...args, inside(installDir, entry)] }
        else if (type === 'binary') { command = entry ? inside(installDir, entry) : '' }
        else { command = process.execPath; env.ELECTRON_RUN_AS_NODE = '1'; if (entry) args = [...args, inside(installDir, entry)] }
      }
      mcpCount = await addMcpServers([{ name, command, args, env }], installDir)
    }
    if (mcpCount) parts.push(mcpCount + ' MCP server' + (mcpCount === 1 ? '' : 's'))
    return parts.length ? parts.join(', ') : 'nothing to install'
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
}

export async function handleOpenFile(filePath: string): Promise<void> {
  const ext = path.extname(filePath).toLowerCase()
  try {
    if (!fs.existsSync(filePath)) return
    if (ext === '.skill') {
      const added = importSkillZip(filePath)
      notify('Skill imported', (added[0] || 'Skill') + ' added to Nimbus')
    } else if (ext === '.nimbus' || ext === '.mcpb' || ext === '.dxt') {
      const summary = await importDxt(filePath, ext === '.nimbus')
      notify((ext === '.nimbus' ? 'Nimbus extension' : 'MCP extension') + ' installed', path.basename(filePath) + ' — ' + summary)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    log.warn('openImport failed', filePath, msg)
    notify('Could not import ' + path.basename(filePath), msg)
  }
}
