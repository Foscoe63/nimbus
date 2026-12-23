// Install plugins from Claude-format marketplaces (electron-free). Downloads with git; nothing from a plugin runs here.
import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { childEnv } from './env'
import { collectPluginMcpEntries, countPluginAgents, countPluginSkills, discoverPluginDirs, isRegistrableMcpEntry, readPluginHooks, slugifyPluginName, type PluginDir } from './plugins'

export const DEFAULT_MARKETPLACE = { name: 'claude-plugins-official', url: 'https://github.com/anthropics/claude-plugins-official.git' }
export const PLUGIN_ACTIONS = ['list', 'search', 'install', 'update', 'remove', 'enable', 'disable', 'marketplaces', 'add_marketplace', 'remove_marketplace'] as const
export type PluginAction = (typeof PLUGIN_ACTIONS)[number]
export interface PluginCommand { action: PluginAction; name?: string; marketplace?: string }
export const readsOnly = (a: unknown): boolean => a === 'list' || a === 'search' || a === 'marketplaces'

export const PLUGIN_USAGE = 'Use /plugin install <name>[@marketplace], list, search <words>, update <name>, remove <name>, enable <name>, disable <name>, or marketplace add|remove|list <owner/repo>.'

/** Parse what follows /plugin. */
export function parsePluginCommand(text: string): PluginCommand | { error: string } {
  const [verb = '', ...rest] = text.trim().split(/\s+/)
  const v = verb.toLowerCase()
  if (v === 'marketplace' || v === 'marketplaces') {
    const [sub = 'list', name] = rest
    if (sub === 'list') return { action: 'marketplaces' }
    if (sub === 'add' && name) return { action: 'add_marketplace', name }
    if ((sub === 'remove' || sub === 'rm') && name) return { action: 'remove_marketplace', name }
    return { error: PLUGIN_USAGE }
  }
  const action = ({ i: 'install', add: 'install', uninstall: 'remove', rm: 'remove', ls: 'list' } as Record<string, string>)[v] || v
  if (action === 'list') return { action }
  if (action === 'search') return { action, name: rest.join(' ') }
  if (['install', 'update', 'remove', 'enable', 'disable'].includes(action) && rest.length === 1) return splitName({ action: action as PluginAction, name: rest[0] })
  return { error: PLUGIN_USAGE }
}

/** Accept name@marketplace in the name. */
export function splitName(c: PluginCommand): PluginCommand {
  const at = (c.name || '').indexOf('@')
  return at > 0 && !c.marketplace ? { ...c, name: c.name!.slice(0, at), marketplace: c.name!.slice(at + 1) } : c
}

interface Marketplace { name: string; url: string }
interface Source { url: string; path: string; ref?: string }

export interface PluginManagerOptions {
  /** <userData>/plugins: installed plugins go in its "installed" folder */
  pluginsDir: string
  /** scratch folder on the same volume, outside plugin discovery */
  stagingDir: string
  /** JSON list of added marketplaces */
  marketplacesFile: string
  /** all discovered plugins with their state */
  list(): Array<{ id: string; name: string; path: string; enabled: boolean; skills: number; agents: number; mcpServers: number; unsupportedHooks?: string[] }>
  setEnabled(id: string, on: boolean): Promise<void>
  /** move a folder to the Trash */
  trash(dir: string): Promise<void>
  /** tests only: accept other URLs than https */
  allowUrl?(url: string): boolean
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never', '-c', 'submodule.recurse=false', ...args], {
      cwd, env: childEnv({ GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' }), timeout: 120000, maxBuffer: 32 * 1024 * 1024
    }, (err, stdout, stderr) => err ? reject(new Error(String(stderr || err.message).trim().split('\n').slice(-2).join(' ').slice(0, 300))) : resolve(stdout))
  })
}

const hookNote = (l?: string[]): string => l?.length ? ' Hooks not supported, or only partly: ' + l.join(', ') + '.' : ''

const SAFE_PATH = /^[\w@+. -]+(\/[\w@+. -]+)*$/
function relPath(p: string): string {
  const s = p.replace(/^\.\//, '').replace(/\/+$/, '')
  if (s === '' || s === '.') return ''
  if (!SAFE_PATH.test(s) || s.split('/').includes('..') || s.split('/').includes('.git')) throw new Error('The marketplace gives an unsafe path: ' + p)
  return s
}

export function createPluginManager(o: PluginManagerOptions) {
  const installedDir = path.join(o.pluginsDir, 'installed')
  const toUrl = (s: string): string => {
    const url = /^[\w.-]+\/[\w.-]+$/.test(s) ? 'https://github.com/' + s.replace(/\.git$/, '') + '.git' : s
    if (o.allowUrl?.(url)) return url
    let u: URL
    try { u = new URL(url) } catch { throw new Error('Not a marketplace or repository: ' + s + '. Use owner/repo or an https URL.') }
    if (u.protocol !== 'https:' || u.username || u.password) throw new Error('Only plain https repositories are supported: ' + u.host)
    return url
  }
  const readMarkets = (): Marketplace[] => {
    let saved: Marketplace[] = []
    try { const v = JSON.parse(fs.readFileSync(o.marketplacesFile, 'utf8')); if (Array.isArray(v)) saved = v.filter((m) => m && typeof m.name === 'string' && typeof m.url === 'string' && m.name !== DEFAULT_MARKETPLACE.name) } catch { /* none added */ }
    return [DEFAULT_MARKETPLACE, ...saved]
  }
  const saveMarkets = (l: Marketplace[]): void => {
    fs.mkdirSync(path.dirname(o.marketplacesFile), { recursive: true })
    fs.writeFileSync(o.marketplacesFile + '.tmp', JSON.stringify(l.filter((m) => m.name !== DEFAULT_MARKETPLACE.name), null, 2))
    fs.renameSync(o.marketplacesFile + '.tmp', o.marketplacesFile)
  }
  async function withStaging<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = path.join(o.stagingDir, randomUUID())
    fs.mkdirSync(dir, { recursive: true })
    try { return await fn(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }
  async function fetchRepo(dir: string, url: string, ref = 'HEAD'): Promise<void> {
    if (!/^[\w][\w./-]*$/.test(ref)) throw new Error('The marketplace gives an unsafe version: ' + ref)
    fs.mkdirSync(dir, { recursive: true })
    await git(dir, ['init', '-q'])
    await git(dir, ['remote', 'add', 'origin', url])
    await git(dir, ['fetch', '-q', '--depth', '1', '--no-tags', '--filter=blob:none', 'origin', ref])
  }
  async function readMarketplace(url: string): Promise<{ name: string; plugins: any[]; pluginRoot: string }> {
    return withStaging(async (dir) => {
      await fetchRepo(dir, url)
      let m: any
      try { m = JSON.parse(await git(dir, ['show', 'FETCH_HEAD:.claude-plugin/marketplace.json'])) } catch { throw new Error('No valid .claude-plugin/marketplace.json in ' + url) }
      if (!m || typeof m.name !== 'string' || !Array.isArray(m.plugins)) throw new Error('The marketplace file in ' + url + ' is not valid')
      return { name: m.name, plugins: m.plugins.filter((p: any) => p && typeof p.name === 'string'), pluginRoot: typeof m.metadata?.pluginRoot === 'string' ? m.metadata.pluginRoot : '' }
    })
  }
  function sourceOf(entry: any, marketUrl: string, pluginRoot: string): Source {
    const s = entry.source
    if (typeof s === 'string') return { url: marketUrl, path: relPath(s.startsWith('./') || !pluginRoot ? s : pluginRoot + '/' + s) }
    const ref = s?.sha || s?.ref || undefined
    if (s?.source === 'github' && s.repo) return { url: toUrl(String(s.repo)), path: '', ref }
    if ((s?.source === 'url' || s?.source === 'git') && s.url) return { url: toUrl(String(s.url)), path: '', ref }
    if (s?.source === 'git-subdir' && s.url && s.path) return { url: toUrl(String(s.url)), path: relPath(String(s.path)), ref }
    throw new Error(entry.name + ' uses a source Nimbus cannot install (' + String(s?.source || 'unknown') + ')')
  }
  /** Remove git data and any link that leaves the plugin. */
  function clean(root: string): void {
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true })
    const real = fs.realpathSync(root)
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isSymbolicLink()) {
          let ok = false
          try { ok = !path.isAbsolute(fs.readlinkSync(p)) && fs.realpathSync(p).startsWith(real + path.sep) } catch { /* broken link */ }
          if (!ok) fs.unlinkSync(p)
        } else if (e.isDirectory()) walk(p)
      }
    }
    walk(root)
  }
  const record = (dir: string): { plugin?: string; marketplace?: string } => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.nimbus-install.json'), 'utf8')) } catch { return {} } }
  const find = (name: string): ReturnType<PluginManagerOptions['list']>[number] => {
    const k = name.toLowerCase()
    const all = o.list()
    const hits = all.filter((p) => p.id.toLowerCase() === k)
    const found = hits.length ? hits : all.filter((p) => p.name.toLowerCase() === k || record(p.path).plugin?.toLowerCase() === k)
    if (found.length !== 1) throw new Error(found.length ? 'Several plugins are called ' + name + ': ' + found.map((p) => p.id).join(', ') : 'No installed plugin is called ' + name)
    return found[0]
  }

  async function install(name: string, marketplace?: string): Promise<string> {
    if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) throw new Error('Not a plugin name: ' + name)
    const known = readMarkets()
    let markets = known
    if (marketplace) {
      const m = known.find((x) => x.name.toLowerCase() === marketplace.toLowerCase())
      if (!m && !marketplace.includes('/')) throw new Error('Unknown marketplace ' + marketplace + '. Known: ' + known.map((x) => x.name).join(', ') + '. Add one with its owner/repo.')
      markets = [m || { name: marketplace, url: toUrl(marketplace) }]
    }
    const loaded = await Promise.allSettled(markets.map((m) => readMarketplace(m.url)))
    const hits: Array<{ market: Marketplace; entry: any; root: string }> = []
    const near = new Set<string>()
    loaded.forEach((r, i) => {
      if (r.status !== 'fulfilled') return
      const entry = r.value.plugins.find((p) => p.name.toLowerCase() === name.toLowerCase())
      if (entry) hits.push({ market: markets[i], entry, root: r.value.pluginRoot })
      for (const p of r.value.plugins) if (p.name.toLowerCase().includes(name.toLowerCase())) near.add(p.name)
    })
    if (!hits.length) {
      const failed = loaded.find((r): r is PromiseRejectedResult => r.status === 'rejected')
      if (failed) throw failed.reason
      throw new Error('No plugin called ' + name + ' in ' + markets.map((m) => m.name).join(', ') + (near.size ? '. Similar: ' + [...near].slice(0, 8).join(', ') : ''))
    }
    // the official marketplace wins; otherwise the user has to choose
    const hit = hits.find((h) => h.market.name === DEFAULT_MARKETPLACE.name) || hits[0]
    if (hits.length > 1 && hit.market.name !== DEFAULT_MARKETPLACE.name) throw new Error(name + ' is in several marketplaces: ' + hits.map((h) => name + '@' + h.market.name).join(', '))
    const { entry, market } = hit
    const src = sourceOf(entry, market.url, hit.root)
    return withStaging(async (dir) => {
      const repo = path.join(dir, 'repo')
      await fetchRepo(repo, src.url, src.ref)
      if (src.path) await git(repo, ['sparse-checkout', 'set', '--no-cone', '/' + src.path + '/'])
      await git(repo, ['checkout', '-q', 'FETCH_HEAD'])
      const commit = (await git(repo, ['rev-parse', 'HEAD'])).trim()
      const from = path.join(repo, src.path)
      if (!fs.existsSync(from) || !fs.lstatSync(from).isDirectory() || !(fs.realpathSync(from) + path.sep).startsWith(fs.realpathSync(repo) + path.sep)) throw new Error('The plugin folder is missing from its repository')
      clean(from)
      const manifest = path.join(from, '.claude-plugin', 'plugin.json')
      if (!fs.existsSync(manifest)) {
        fs.mkdirSync(path.dirname(manifest), { recursive: true })
        const { source: _s, strict: _t, ...rest } = entry
        fs.writeFileSync(manifest, JSON.stringify(rest, null, 2))
      }
      fs.writeFileSync(path.join(from, '.nimbus-install.json'), JSON.stringify({ plugin: entry.name, marketplace: market.name.includes('/') ? market.url : market.name, url: src.url, commit, installedAt: new Date().toISOString() }, null, 2))
      const target = path.join(installedDir, slugifyPluginName(entry.name))
      fs.mkdirSync(installedDir, { recursive: true })
      const old = path.join(dir, 'old')
      const replaced = fs.existsSync(target)
      if (replaced) fs.renameSync(target, old)
      try { fs.renameSync(from, target) } catch (e) { if (replaced) fs.renameSync(old, target); throw e }
      const p: PluginDir | undefined = discoverPluginDirs([target])[0]
      if (!p) throw new Error('Installed, but its plugin.json could not be read')
      const id = o.list().find((x) => x.path === target)?.id
      if (id) await o.setEnabled(id, true)
      const servers = collectPluginMcpEntries(p).filter((e) => isRegistrableMcpEntry(e.entry)).length
      const { hooks, unsupported } = readPluginHooks(p)
      const has = [[countPluginSkills(target), 'skill'], [countPluginAgents(target), 'agent'], [servers, 'MCP server'], [hooks.length, 'hook']] as Array<[number, string]>
      const parts = has.filter(([n]) => n).map(([n, w]) => n + ' ' + w + (n === 1 ? '' : 's'))
      let commands = 0
      try { commands = fs.readdirSync(path.join(target, 'commands')).filter((f) => f.endsWith('.md')).length } catch { /* none */ }
      return (replaced ? 'Updated ' : 'Installed ') + entry.name + ' from ' + market.name + ' (commit ' + commit.slice(0, 7) + '): ' + (parts.join(', ') || 'nothing Nimbus can use') + '. Active from the next message.' +
        (commands ? ' Its ' + commands + ' slash command(s) are not supported by Nimbus.' : '') + hookNote(unsupported)
    })
  }

  async function run(cmd: PluginCommand): Promise<string> {
    const { action, name = '', marketplace } = splitName(cmd)
    if (!PLUGIN_ACTIONS.includes(action)) throw new Error('Unknown action. Use one of: ' + PLUGIN_ACTIONS.join(', '))
    if (action === 'list') {
      const all = o.list()
      return all.length ? all.map((p) => p.id + ' (' + (p.enabled ? 'on' : 'off') + '): ' + p.skills + ' skills, ' + p.agents + ' agents, ' + p.mcpServers + ' MCP servers.' + hookNote(p.unsupportedHooks)).join('\n') : 'No plugins installed.'
    }
    if (action === 'marketplaces') return readMarkets().map((m) => m.name + ' — ' + m.url).join('\n')
    if (action === 'search') {
      const words = name.toLowerCase().split(/\s+/).filter(Boolean)
      const lines: string[] = []
      for (const m of readMarkets()) {
        try {
          for (const p of (await readMarketplace(m.url)).plugins) {
            const text = (p.name + ' ' + (p.description || '')).toLowerCase()
            if (words.every((w) => text.includes(w))) lines.push(p.name + '@' + m.name + ' — ' + String(p.description || '').slice(0, 140))
          }
        } catch (e) { lines.push('(' + m.name + ' could not be read: ' + (e as Error).message + ')') }
      }
      return lines.length ? lines.slice(0, 40).join('\n') + (lines.length > 40 ? '\n…and ' + (lines.length - 40) + ' more; narrow the search.' : '') : 'No plugin matches.'
    }
    if (!name.trim()) throw new Error('Which one? ' + action + ' needs a name.')
    if (action === 'install') return install(name, marketplace)
    if (action === 'add_marketplace') {
      const url = toUrl(name)
      const m = await readMarketplace(url)
      if (!/^[A-Za-z0-9][\w.-]*$/.test(m.name) || (m.name === DEFAULT_MARKETPLACE.name && url !== DEFAULT_MARKETPLACE.url)) throw new Error('That marketplace uses a reserved or invalid name: ' + m.name)
      if (url !== DEFAULT_MARKETPLACE.url) saveMarkets([...readMarkets().filter((x) => x.name !== m.name), { name: m.name, url }])
      return 'Added marketplace ' + m.name + ' with ' + m.plugins.length + ' plugins.'
    }
    if (action === 'remove_marketplace') {
      const l = readMarkets()
      if (name === DEFAULT_MARKETPLACE.name || !l.some((m) => m.name === name)) throw new Error('No added marketplace is called ' + name)
      saveMarkets(l.filter((m) => m.name !== name))
      return 'Removed marketplace ' + name + '. Its installed plugins stay.'
    }
    const p = find(name)
    if (action === 'enable' || action === 'disable') {
      await o.setEnabled(p.id, action === 'enable')
      return p.name + ' is ' + (action === 'enable' ? 'on' : 'off') + ' from the next message.'
    }
    if (path.dirname(p.path) !== installedDir) throw new Error(p.name + ' was not installed by Nimbus, so it can only be turned on or off.')
    const rec = record(p.path)
    if (action === 'update') return install(rec.plugin || p.name, marketplace || rec.marketplace)
    await o.trash(p.path)
    await o.setEnabled(p.id, true) // forget its on/off state and reload what it provided
    return 'Removed ' + p.name + ' (moved to the Trash).'
  }

  // one change at a time
  let chain: Promise<unknown> = Promise.resolve()
  return {
    run(cmd: PluginCommand): Promise<string> {
      if (readsOnly(cmd.action)) return run(cmd)
      const next = chain.then(() => run(cmd))
      chain = next.catch(() => undefined)
      return next
    }
  }
}
