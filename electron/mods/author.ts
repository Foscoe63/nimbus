// Making, installing, exporting, publishing, porting and removing mods. Everything Nimbus creates or installs lives in
// its own mods folder (~/.nimbus/mods); nothing here ever writes to Claude Code's or GrizzyCode's folders, or to a
// marketplace, unless the person picks that marketplace folder for a publish.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import * as arc from './archive'
import type { ModOpResult } from '../../shared/types'

export const NATIVE_DIR = path.join(os.homedir(), '.nimbus', 'mods')
// Mod names become folder names and part of tool names (mcp__<mod>__<tool>), so keep them plain.
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const validName = (n: unknown): n is string => typeof n === 'string' && n.length >= 2 && n.length <= 40 && NAME_RE.test(n)
const SAFE_DIR = /^[A-Za-z0-9][\w.-]{0,63}$/
const SKIP = new Set(['.DS_Store', 'node_modules', '.git'])

export const slugify = (s: unknown): string => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')

function template(name: string, description: string): string {
  return `import type { Register } from 'claude-code'

// ${name}: ${description}
// A mod is a function that hooks into events: on('<event>', [matcher], async ($, event, next) => result).
// \`$\` is the app: $.ui (toast, status, ask, open), $.session, $.model, $.fs, $.process, $.store, $.clock, $.command, $.tool.
// \`await next(event)\` lets the rest of the chain run; return a value to answer instead.

export const register: Register = (on) => {
  // Make /${name} show up in the slash menu.
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: '${name}', description: ${JSON.stringify(description)} })
    return next(e)
  })

  // Run it.
  on('command.run', { command: '${name}' }, async ($, e) => {
    const turns = await $.session.turns()
    $.ui.toast('${name} ran')
    return { text: \`${name} is working. This chat has \${turns} turn(s). You typed: \${e.args || '(nothing)'}\` }
  })
}
`
}

export interface ModSpec { name: string; version?: string; description?: string; root: string; entry: string; source: string }

// Scaffolds a new mod in the Nimbus mods folder. `taken` = names already in use (any source), so a new mod can never
// shadow or overwrite one that came from Claude Code or a marketplace.
export function create(spec: { name?: string; description?: string }, opts: { taken?: string[]; dir?: string } = {}): ModOpResult {
  const dir = opts.dir || NATIVE_DIR
  const taken = opts.taken || []
  let name = String(spec.name || '').trim()
  if (!name) return { error: 'Give the mod a name.' }
  if (!validName(name)) return { error: 'Use lowercase letters, digits and single dashes, 2–40 characters (for example “my-mod”).' }
  if (taken.includes(name)) return { error: `A mod called “${name}” already exists. Pick another name.` }
  const root = path.join(dir, name)
  if (fs.existsSync(root)) return { error: `The folder ${root} already exists.` }
  const description = String(spec.description || '').trim().replace(/\s+/g, ' ').slice(0, 300) || `The ${name} mod`
  fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true }); fs.mkdirSync(path.join(root, 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '0.1.0', description, author: { name: os.userInfo().username } }, null, 2) + '\n')
  fs.writeFileSync(path.join(root, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.tsx'] }, null, 2) + '\n')
  fs.writeFileSync(path.join(root, 'hooks', 'register.tsx'), template(name, description))
  fs.writeFileSync(path.join(root, 'README.md'), `# ${name}\n\n${description}\n\nEdit \`hooks/register.tsx\`, then choose Reload on the mod in Nimbus → Settings → Mods.\n`)
  return { ok: true, name, root }
}

// Copy a mod folder into dest, skipping junk and links.
export function copyMod(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true })
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.isSymbolicLink()) continue
    const a = path.join(from, e.name), b = path.join(to, e.name)
    if (e.isDirectory()) copyMod(a, b); else fs.copyFileSync(a, b)
  }
}

const inside = (child: string, parent: string): boolean => { const r = path.relative(path.resolve(parent), path.resolve(child)); return !!r && !r.startsWith('..') && !path.isAbsolute(r) }
const sameDir = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b)

// Install a mod from a folder or .zip/.plugin. `inspect(root)` validates a folder (host.inspectRoot). Returns dest info.
export function install(src: string, inspect: (root: string) => ModSpec | null, opts: { dir?: string } = {}): ModOpResult {
  const dir = opts.dir || NATIVE_DIR
  let tmp: string | null = null, root = src
  try {
    if (!fs.statSync(src).isDirectory()) { tmp = arc.extractToTemp(src, { prefix: 'nimbus-mod-' }); root = arc.root(tmp, ['.claude-plugin/plugin.json']) }
    const m = inspect(root)
    if (!m) return { error: 'That isn’t a mod: it needs .claude-plugin/plugin.json and hooks/hooks.json with a module.' }
    const folder = m.name.replace(/[^\w.-]/g, '-')
    if (!SAFE_DIR.test(folder) || /^\.+$/.test(folder)) return { error: `“${m.name}” can’t be used as a mod name.` }
    const dest = path.join(dir, folder)
    if (path.dirname(dest) !== path.resolve(dir)) return { error: `“${m.name}” can’t be used as a mod name.` }
    if (sameDir(root, dest)) return { ok: true, name: m.name, root: dest, replaced: false, unchanged: true } // already installed there
    if (inside(dir, root)) return { error: 'Pick the mod’s own folder, not a folder that contains your mods.' }
    const replaced = fs.existsSync(dest)
    const stage = dest + '.new-' + process.pid; fs.rmSync(stage, { recursive: true, force: true })
    try { copyMod(root, stage); fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(stage, dest) }
    finally { fs.rmSync(stage, { recursive: true, force: true }) }
    return { ok: true, name: m.name, root: dest, replaced }
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) } }
  finally { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }) }
}

// Port a mod built elsewhere (Claude Code, a marketplace, GrizzyCode) into Nimbus's own mods folder, so it can be
// edited, deleted and kept in step here without touching the original install. Code is copied as-is: the host maps
// the ~/.claude paths such mods compute back to Nimbus's folders at runtime (see host.mapPath), so a Claude mod runs
// unmodified. `m` is the discovered mod record.
export function portToNimbus(m: ModSpec, opts: { dir?: string } = {}): ModOpResult {
  const dir = opts.dir || NATIVE_DIR
  const root = path.resolve(m.root)
  if (path.dirname(root) === path.resolve(dir)) return { ok: true, name: m.name, root, unchanged: true }
  const folder = m.name.replace(/[^\w.-]/g, '-')
  if (!SAFE_DIR.test(folder) || /^\.+$/.test(folder)) return { error: `“${m.name}” can’t be used as a mod name.` }
  const dest = path.join(dir, folder)
  if (path.dirname(dest) !== path.resolve(dir)) return { error: `“${m.name}” can’t be used as a mod name.` }
  if (fs.existsSync(dest)) return { error: `Nimbus already has a mod folder for “${m.name}” (${dest}). Delete or rename it first.` }
  const stage = dest + '.new-' + process.pid; fs.rmSync(stage, { recursive: true, force: true })
  try { copyMod(root, stage); fs.renameSync(stage, dest) }
  catch (e) { return { error: 'Could not copy the mod: ' + (e instanceof Error ? e.message : String(e)) } }
  finally { fs.rmSync(stage, { recursive: true, force: true }) }
  return { ok: true, name: m.name, root: dest }
}

// Zip a mod (any source) so it can be shared: Nimbus's “Install from folder or .zip” and Claude Code's plugin
// loader both accept the layout. The mod's files sit at the top level of the zip.
export function exportZip(m: ModSpec, destFile?: string): ModOpResult {
  if (!destFile) return { error: 'No file chosen.' }
  fs.rmSync(destFile, { force: true })
  try { execFileSync('zip', ['-q', '-r', '-X', path.resolve(destFile), '.', '-x', '*.DS_Store', '-x', 'node_modules/*', '-x', '.git/*'], { cwd: m.root, maxBuffer: 16 * 1024 * 1024 }) }
  catch (e) { return { error: 'Could not create the zip: ' + (e instanceof Error ? e.message : String(e)) } }
  return { ok: true, file: destFile }
}

const marketFile = (dir: string): string => path.join(dir, '.claude-plugin', 'marketplace.json')
// What a publish would touch, for the confirmation dialog. Nothing is written.
export function planPublish(m: ModSpec, marketDir: string): { error?: string; marketName?: string; isNew?: boolean; replaces?: boolean; folder?: string } {
  const mf = marketFile(marketDir); let market: any = null
  try { market = JSON.parse(fs.readFileSync(mf, 'utf8')) } catch { /* absent */ }
  if (fs.existsSync(mf) && (!market || !Array.isArray(market.plugins))) return { error: 'That folder’s marketplace.json is not valid, so nothing was changed.' }
  const folder = path.join(marketDir, 'plugins', m.name)
  return { marketName: market?.name || slugify(path.basename(marketDir)) || 'my-mods', isNew: !market, replaces: !!market?.plugins.some((p: any) => p.name === m.name) || fs.existsSync(folder), folder }
}
// Publish = put the mod into a marketplace folder (plugins/<name> + an entry in marketplace.json), the layout
// `/plugin marketplace add <folder>` reads in Claude Code. Returns the install lines to share.
export function publish(m: ModSpec, marketDirIn: string): ModOpResult {
  const marketDir = path.resolve(marketDirIn)
  if (!fs.existsSync(marketDir) || !fs.statSync(marketDir).isDirectory()) return { error: 'That marketplace folder doesn’t exist.' }
  const p = planPublish(m, marketDir); if (p.error) return { error: p.error }
  if (!SAFE_DIR.test(m.name)) return { error: `“${m.name}” can’t be published under that name.` }
  const root = path.resolve(m.root)
  const folder = p.folder as string
  if (root === folder) return { error: 'This mod already lives in that marketplace.' }
  if (inside(marketDir, root) || inside(root, folder)) return { error: 'Pick a marketplace folder that is separate from the mod’s own folder.' }
  let market: any = { name: p.marketName, owner: { name: os.userInfo().username }, description: '', plugins: [] }
  if (!p.isNew) market = JSON.parse(fs.readFileSync(marketFile(marketDir), 'utf8'))
  const stage = folder + '.new-' + process.pid; fs.rmSync(stage, { recursive: true, force: true })
  try { fs.mkdirSync(path.join(marketDir, 'plugins'), { recursive: true }); copyMod(root, stage); fs.rmSync(folder, { recursive: true, force: true }); fs.renameSync(stage, folder) }
  catch (e) { return { error: 'Could not copy the mod: ' + (e instanceof Error ? e.message : String(e)) } }
  finally { fs.rmSync(stage, { recursive: true, force: true }) }
  const entry = { name: m.name, source: `./plugins/${m.name}`, description: m.description, version: m.version || '0.1.0' }
  market.plugins = [...market.plugins.filter((x: any) => x.name !== m.name), entry].sort((a: any, b: any) => a.name.localeCompare(b.name))
  fs.mkdirSync(path.dirname(marketFile(marketDir)), { recursive: true })
  fs.writeFileSync(marketFile(marketDir), JSON.stringify(market, null, 2) + '\n')
  return { ok: true, marketName: market.name, folder, replaced: p.replaces, created: p.isNew, install: [`/plugin marketplace add ${marketDir}`, `/plugin install ${m.name}@${market.name}`] }
}

// Only mods in Nimbus's own folder can be removed here; Claude Code's and GrizzyCode's installs are managed there.
export function removeNative(m: ModSpec, opts: { dir?: string } = {}): ModOpResult {
  const dir = opts.dir || NATIVE_DIR
  const root = path.resolve(m.root)
  if (path.dirname(root) !== path.resolve(dir)) return { error: 'Only mods in Nimbus’s mods folder can be removed here. Use “Port to Nimbus” first if you want your own copy, or remove the original in its own app.' }
  fs.rmSync(root, { recursive: true, force: true })
  return { ok: true }
}