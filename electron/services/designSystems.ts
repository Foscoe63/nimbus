// Local design-system library: import a folder of tokens/fonts/components, keep a private copy, set one default.
import { app } from 'electron'
import fs from 'fs'
import path from 'path'

export interface DesignSystemInfo {
  id: string
  name: string
  description: string
  addedAt: number
  files: number
  bytes: number
  tokens: Record<string, unknown> | null
}

interface Registry { defaultId: string; items: DesignSystemInfo[] }

function rootDir(): string { return path.join(app.getPath('userData'), 'design-systems') }
function regFile(): string { return path.join(rootDir(), 'registry.json') }
function readReg(): Registry {
  try {
    const r = JSON.parse(fs.readFileSync(regFile(), 'utf8')) as Registry
    return { defaultId: String(r.defaultId || ''), items: Array.isArray(r.items) ? r.items : [] }
  } catch { return { defaultId: '', items: [] } }
}
function writeReg(r: Registry): void {
  fs.mkdirSync(rootDir(), { recursive: true })
  const tmp = regFile() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2), 'utf8')
  fs.renameSync(tmp, regFile())
}
function slug(s: string): string { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'design-system' }
function safeCopy(src: string, dst: string, budget: { files: number; bytes: number }): void {
  const st = fs.statSync(src)
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true })
    for (const e of fs.readdirSync(src)) {
      if (e.startsWith('.') || e === 'node_modules') continue
      if (budget.files >= 1024 || budget.bytes >= 256 * 1024 * 1024) throw new Error('Design system exceeds 1,024 files or 256 MB.')
      safeCopy(path.join(src, e), path.join(dst, e), budget)
    }
    return
  }
  if (!st.isFile()) return
  if (!/^(.*\.(md|txt|json|css|js|ts|tsx|jsx|html|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp3|ogg|wav|mp4|webm|pdf|wasm)|LICENSE.*|README.*)$/i.test(path.basename(src))) return
  if (st.size > 20 * 1024 * 1024) throw new Error('File exceeds 20 MB: ' + path.basename(src))
  budget.files += 1; budget.bytes += st.size
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.copyFileSync(src, dst)
}
function summarize(dir: string, name: string): { description: string; tokens: Record<string, unknown> | null } {
  let description = ''
  try { description = fs.readFileSync(path.join(dir, 'README.md'), 'utf8').replace(/^#.*\n/, '').replace(/[#*_`]/g, '').trim().slice(0, 500) } catch { /* none */ }
  let tokens: Record<string, unknown> | null = null
  try { tokens = JSON.parse(fs.readFileSync(path.join(dir, 'tokens.json'), 'utf8')) } catch { /* none */ }
  void name
  return { description, tokens }
}
export function listDesignSystems(): DesignSystemInfo[] { return readReg().items }
export function defaultDesignSystem(): DesignSystemInfo | null {
  const r = readReg(); return r.items.find((x) => x.id === r.defaultId) || null
}
export function designSystemPrompt(): string {
  const d = defaultDesignSystem()
  if (!d) return ''
  const dir = path.join(rootDir(), d.id)
  let content = ''
  try { content = fs.readFileSync(path.join(dir, 'tokens.json'), 'utf8').slice(0, 5000) } catch { /* none */ }
  return '# Default design system: ' + d.name + '\nUse this design system for new slides, designs and artifacts. Reuse its colours, typography and components.\n' + (d.description ? d.description + '\n' : '') + (content ? 'tokens.json:\n' + content : '')
}
export function addDesignSystem(folder: string): DesignSystemInfo[] {
  const src = path.resolve(String(folder || ''))
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('Choose a design-system folder.')
  const name = path.basename(src)
  const id = slug(name) + '-' + Math.random().toString(36).slice(2, 7)
  const dest = path.join(rootDir(), id)
  const budget = { files: 0, bytes: 0 }
  safeCopy(src, dest, budget)
  const meta = summarize(dest, name)
  const info: DesignSystemInfo = { id, name, description: meta.description, addedAt: Date.now(), files: budget.files, bytes: budget.bytes, tokens: meta.tokens }
  const r = readReg(); r.items.push(info); if (!r.defaultId) r.defaultId = id; writeReg(r)
  return r.items
}
export function updateDesignSystem(id: string, folder: string): DesignSystemInfo[] {
  const src = path.resolve(String(folder || ''))
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('Choose a design-system folder.')
  const r = readReg(); const old = r.items.find((x) => x.id === id); if (!old) throw new Error('Design system not found')
  const dest = path.join(rootDir(), id)
  fs.rmSync(dest, { recursive: true, force: true })
  const budget = { files: 0, bytes: 0 }; safeCopy(src, dest, budget)
  const meta = summarize(dest, old.name)
  old.description = meta.description; old.tokens = meta.tokens; old.files = budget.files; old.bytes = budget.bytes
  writeReg(r); return r.items
}
export function removeDesignSystem(id: string): DesignSystemInfo[] {
  const r = readReg(); r.items = r.items.filter((x) => x.id !== id)
  if (r.defaultId === id) r.defaultId = r.items[0]?.id || ''
  writeReg(r)
  try { fs.rmSync(path.join(rootDir(), id), { recursive: true, force: true }) } catch { /* ignore */ }
  return r.items
}
export function setDefaultDesignSystem(id: string): DesignSystemInfo[] {
  const r = readReg(); if (id && !r.items.some((x) => x.id === id)) throw new Error('Design system not found')
  r.defaultId = id; writeReg(r); return r.items
}
export function getDefaultDesignSystemId(): string { return readReg().defaultId }
