// File-backed auto-memory: <base>/<cwd-slug>/<id>.md with frontmatter + MEMORY.md index. Electron-free.
import fs from 'fs'
import path from 'path'
import type { MemoryItem } from '../../shared/types'
import { parseFrontmatter } from './frontmatter'

export function cwdSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'root'
}

export function memoryDir(baseDir: string, cwd: string): string {
  return path.join(baseDir, cwdSlug(cwd))
}

export function writeMemoryFile(baseDir: string, cwd: string, item: MemoryItem): string {
  const dir = memoryDir(baseDir, cwd)
  fs.mkdirSync(dir, { recursive: true })
  const file = item.id + '.md'
  const name = item.text.split(/\s+/).slice(0, 6).join(' ')
  const description = item.text.replace(/\s+/g, ' ').slice(0, 160)
  const type = cwd ? 'project' : 'user'
  const content = '---\nname: ' + name + '\ndescription: ' + description + '\ntype: ' + type + '\nmetadata:\n  id: ' + item.id + '\n---\n\n' + item.text + '\n'
  fs.writeFileSync(path.join(dir, file), content, 'utf8')
  const indexPath = path.join(dir, 'MEMORY.md')
  const line = '- [' + name + '](' + file + ') — ' + description
  let index = ''
  try { index = fs.readFileSync(indexPath, 'utf8') } catch { /* new */ }
  if (!index.includes(file)) {
    if (!index.trim()) index = '# Memory index\n'
    if (!index.endsWith('\n')) index += '\n'
    index += line + '\n'
    fs.writeFileSync(indexPath, index, 'utf8')
  }
  return path.join(dir, file)
}

export function readMemoryFiles(baseDir: string, cwd: string): MemoryItem[] {
  const dir = memoryDir(baseDir, cwd)
  let files: string[] = []
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md') } catch { return [] }
  const out: MemoryItem[] = []
  for (const f of files.sort()) {
    try {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8')
      const { body } = parseFrontmatter(raw)
      const idm = /^\s*id:\s*(\S+)\s*$/m.exec(raw)
      const id = idm ? idm[1] : f.replace(/\.md$/, '')
      const text = body.trim()
      if (text) out.push({ id, text, createdAt: 0 })
    } catch { /* skip unreadable */ }
  }
  return out
}

export function readMemoryIndex(baseDir: string, cwd: string): string {
  try { return fs.readFileSync(path.join(memoryDir(baseDir, cwd), 'MEMORY.md'), 'utf8').trim() } catch { return '' }
}

/** Parse an index file content into the instruction-file shape used by the project-memory loader. */
export function memoryIndexAsInstruction(baseDir: string, cwd: string): { path: string; content: string } | null {
  const index = readMemoryIndex(baseDir, cwd)
  if (!index) return null
  return { path: path.join(memoryDir(baseDir, cwd), 'MEMORY.md'), content: index }
}
