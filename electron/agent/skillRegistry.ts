import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import type { SkillInfo } from '../../shared/types'
import type { McpHost, SkillBundle } from './types'
import { parseFrontmatter } from './frontmatter'
import { pluginSkillFiles, type PluginDir } from './plugins'
import { byRevision, directoryEntries } from './skillRevision'

type Mode = 'model' | 'manual'
type Prompt = ReturnType<McpHost['listPrompts']>[number]
type PromptHost = Pick<McpHost, 'listPrompts' | 'getPrompt'>
interface Entry {
  info: SkillInfo
  aliases: string[]
  prompt?: Prompt
  bundled?: boolean
}

const metadata = byRevision((file) => {
  if (!fs.statSync(file).isFile()) throw new Error('Not a skill file')
  return parseFrontmatter(fs.readFileSync(file, 'utf8')).meta
})

const key = (s: string): string => s.trim().toLowerCase()
const sanitize = (s: string): string => s.replace(/[^A-Za-z0-9_-]+/g, '_')
const token = (s: string): string => sanitize(s).replace(/^_+|_+$/g, '') || '_'
const suffix = (id: string): string => createHash('sha256').update(id).digest('hex').slice(0, 10)

export function promptAliases(p: Prompt): string[] {
  return [token, sanitize, (x: string) => x].map((f) => 'mcp__' + f(p.server) + '__' + f(p.name))
}

export function eligible(s: Pick<SkillInfo, 'enabled' | 'userInvocable' | 'disableModelInvocation'>, mode: Mode): boolean {
  return s.enabled !== false && (mode === 'manual' ? s.userInvocable !== false : !s.disableModelInvocation)
}

export function skillRegistry(dirs: string[], plugins: PluginDir[], disabled: string[], mcp?: PromptHost) {
  const entries: Entry[] = []
  const seen = new Set<string>()
  const addFile = (file: string, origin: string, fallback: string, bundled = true, plugin = ''): void => {
    try {
      const real = fs.realpathSync(file)
      if (seen.has(real)) return
      const meta = metadata(real)
      const raw = meta.name?.trim() || fallback
      const name = raw.replace(/[^\p{L}\p{N}_.-]+/gu, '-') || 'skill'
      const info: SkillInfo = {
        id: 'file:' + suffix(real), origin, name, description: meta.description || '', path: file, source: 'user', enabled: true,
        disableModelInvocation: /^(true|yes|on|1)(?:\s+#.*)?$/i.test(meta['disable-model-invocation'] || ''),
        userInvocable: !/^(false|no|off|0)(?:\s+#.*)?$/i.test(meta['user-invocable'] || '')
      }
      entries.push({ info, bundled, aliases: [raw, fallback, name, ...(plugin ? [plugin + ':' + fallback, plugin + ':' + raw] : [])] })
      seen.add(real)
    } catch { /* absent, unreadable or not a skill */ }
  }
  for (const dir of dirs) {
    let children: fs.Dirent[]
    try { children = directoryEntries(dir) } catch { continue }
    for (const e of children) {
      if (e.isDirectory() || e.isSymbolicLink()) addFile(path.join(dir, e.name, 'SKILL.md'), dir, e.name)
    }
  }
  for (const plugin of plugins) {
    for (const file of pluginSkillFiles(plugin.path)) {
      const fallback = path.basename(file) === 'SKILL.md' ? path.basename(path.dirname(file)) : path.parse(file).name
      const bundled = path.basename(file) === 'SKILL.md' && path.dirname(file) !== plugin.path
      addFile(file, 'plugin:' + plugin.id, fallback, bundled, plugin.id)
    }
  }
  for (const prompt of mcp?.listPrompts() || []) {
    const origin = 'mcp:' + (prompt.serverId || prompt.server)
    const id = 'mcp:' + suffix(JSON.stringify([origin, prompt.name]))
    if (seen.has(id)) continue
    seen.add(id)
    const aliases = promptAliases(prompt)
    entries.push({ prompt, aliases, info: {
      id, origin, name: aliases[0], description: prompt.description || 'MCP prompt from ' + prompt.server,
      path: '', source: 'mcp', enabled: true
    } })
  }

  // Reserve the MCP namespace even when MCP is off. Resolve collisions before eligibility:
  // disabling one source must never silently redirect its command to a different source.
  const counts = new Map<string, number>()
  for (const { info } of entries) {
    if (info.source !== 'mcp' && /^mcp__/i.test(info.name)) info.name = 'local__' + info.name
    const k = key(info.name)
    counts.set(k, (counts.get(k) || 0) + 1)
  }
  const blocked = new Map<string, string[]>()
  for (const id of disabled) {
    const k = key(id)
    if (!blocked.has(k)) blocked.set(k, [])
    blocked.get(k)!.push(id)
  }
  const taken = new Set(counts.keys())
  for (const { info, aliases } of entries) {
    if (counts.get(key(info.name))! > 1) {
      do { info.name += '__' + suffix(info.id) } while (taken.has(key(info.name)))
      taken.add(key(info.name))
    }
    const matches = [info.name, ...aliases].flatMap((x) => blocked.get(key(x)) || [])
    if (blocked.get(key(info.id))?.includes(info.id)) matches.push(info.id)
    const disabledBy = [...new Set(matches)].sort((a, b) => disabled.indexOf(a) - disabled.indexOf(b))
    if (disabledBy.length) {
      info.enabled = false
      info.disabledBy = disabledBy
    }
  }
  entries.sort((a, b) => key(a.info.name) < key(b.info.name) ? -1 : 1)

  function resolve(name: string, mode: Mode): Entry | undefined {
    const want = key(name)
    const exact = entries.find((e) => key(e.info.name) === want || e.info.id === name)
    const matches = exact ? [exact] : entries.filter((e) =>
      !!e.prompt === want.startsWith('mcp__') && e.aliases.some((a) => key(a) === want))
    return matches.length === 1 && eligible(matches[0].info, mode) ? matches[0] : undefined
  }
  return {
    list(mode?: Mode): SkillInfo[] {
      return entries.filter((e) => !mode || eligible(e.info, mode)).map((e) => ({ ...e.info }))
    },
    read(name: string): SkillBundle | null {
      const entry = resolve(name, 'model')
      return entry && !entry.prompt ? readBundle(entry.info, entry.bundled) : null
    },
    async load(name: string, args: string, mode: Mode = 'model'): Promise<SkillBundle | null> {
      const entry = resolve(name, mode)
      if (!entry) return null
      if (!entry.prompt) return readBundle(entry.info, entry.bundled)
      if (!mcp) return null
      const body = await fetchPrompt(mcp, entry.prompt, args)
      return { name: entry.info.name, description: entry.info.description, body, files: [], dir: '' }
    }
  }
}

export function discoverSkills(dirs: string[], disabled: string[]): SkillInfo[] {
  return skillRegistry(dirs, [], disabled).list()
}

export function readSkill(dirs: string[], disabled: string[], name: string): SkillBundle | null {
  return skillRegistry(dirs, [], disabled).read(name)
}

export function fetchPrompt(mcp: PromptHost, p: Prompt, args: string): Promise<string> {
  return mcp.getPrompt(p.server, p.name, parsePromptArgs(args, (p.arguments || []).map((a) => a.name)), p.serverId)
}

export function parsePromptArgs(text: string | undefined, names: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const t = (text || '').trim()
  if (!t) return out
  if (t.includes('=')) {
    for (const part of t.split(',').map((s) => s.trim()).filter(Boolean)) {
      const eq = part.indexOf('=')
      if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim()
    }
    return out
  }
  t.split(',').map((s) => s.trim()).forEach((v, i) => { if (names[i]) out[names[i]] = v })
  return out
}

function readBundle(s: SkillInfo, bundled = false): SkillBundle {
  const { meta, body } = parseFrontmatter(fs.readFileSync(s.path, 'utf8'))
  const dir = path.dirname(s.path)
  const files: string[] = []
  const walk = (d: string, depth: number): void => {
    if (depth > 3 || files.length > 60) return
    let es: fs.Dirent[] = []
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (e.name.startsWith('.')) continue
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs, depth + 1)
      else if (abs !== s.path) files.push(path.relative(dir, abs))
    }
  }
  if (bundled) walk(dir, 0)
  return { name: s.name, description: meta.description || s.description, body, dir, files }
}
