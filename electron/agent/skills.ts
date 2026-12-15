// Skill discovery: <dir>/<skill>/SKILL.md with frontmatter name + description. No electron imports.
import fs from 'fs'
import path from 'path'
import type { SkillInfo } from '../../shared/types'
import type { SkillBundle } from './types'
import { parseFrontmatter } from './frontmatter'

export function discoverSkills(dirs: string[], disabled: string[]): SkillInfo[] {
  const out = new Map<string, SkillInfo>()
  for (const dir of dirs) {
    let entries: string[] = []
    try { entries = fs.readdirSync(dir) } catch { continue }
    for (const e of entries.sort()) {
      const skillFile = path.join(dir, e, 'SKILL.md')
      try {
        if (!fs.statSync(skillFile).isFile()) continue
        const { meta } = parseFrontmatter(fs.readFileSync(skillFile, 'utf8'))
        const name = meta.name || e
        if (out.has(name)) continue
        out.set(name, { id: e, name, description: meta.description || '', path: skillFile, source: 'user', enabled: !disabled.includes(name) && !disabled.includes(e) })
      } catch { /* not a skill folder */ }
    }
  }
  return Array.from(out.values())
}

export function slugifySkillName(name: string): string {
  const s = (name || '').toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-+|-+$/g, '')
  return s || 'skill'
}

function yamlScalar(v: string): string {
  return '"' + String(v || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ') + '"'
}

/** Create <root>/<slug>/SKILL.md (unique suffix on collision). Returns the written SKILL.md path. */
export function createSkillFile(root: string, input: { name: string; description: string; body: string }): string {
  const slug = slugifySkillName(input.name)
  fs.mkdirSync(root, { recursive: true })
  let dir = path.join(root, slug)
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, slug + '-' + i)
  fs.mkdirSync(dir, { recursive: true })
  const body = (input.body || '').trim()
  const content = '---\nname: ' + yamlScalar(input.name.trim() || slug) + '\ndescription: ' + yamlScalar(input.description || '') + '\n---\n\n' + (body ? body + '\n' : '')
  const file = path.join(dir, 'SKILL.md')
  fs.writeFileSync(file, content, 'utf8')
  return file
}

/** Copy a skill folder into root (unique suffix on collision), excluding .DS_Store. Returns dest SKILL.md path. */
export function copySkillFolder(srcDir: string, root: string): string {
  const baseName = slugifySkillName(path.basename(srcDir.replace(/\/+$/, '')))
  fs.mkdirSync(root, { recursive: true })
  let dir = path.join(root, baseName)
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, baseName + '-' + i)
  const copy = (src: string, dst: string): void => {
    const st = fs.statSync(src)
    if (st.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true })
      for (const e of fs.readdirSync(src)) { if (e !== '.DS_Store') copy(path.join(src, e), path.join(dst, e)) }
    } else if (st.isFile()) {
      fs.copyFileSync(src, dst)
    }
  }
  copy(srcDir, dir)
  return path.join(dir, 'SKILL.md')
}

/** True when folder is inside one of the known skills roots. */
export function isInsideSkillsRoot(folder: string, roots: string[]): boolean {
  const abs = path.resolve(folder)
  return roots.some((r) => { const root = path.resolve(r); return abs === root || abs.startsWith(root.endsWith(path.sep) ? root : root + path.sep) })
}

export function readSkill(dirs: string[], disabled: string[], name: string): SkillBundle | null {
  const want = name.toLowerCase()
  const s = discoverSkills(dirs, disabled).find((x) => x.enabled && (x.name.toLowerCase() === want || x.id.toLowerCase() === want))
  if (!s) return null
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
  walk(dir, 0)
  return { name: s.name, description: meta.description || s.description, body, dir, files }
}
