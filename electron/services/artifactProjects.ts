// File-backed appifact project files under <artifact>/project (slides decks, design canvases).
// Paths are allowlisted by shared/artifactStudio.ts and always resolved inside the artifact folder.
import fs from 'fs'
import path from 'path'
import { isInsideDir } from '../agent/artifacts'
import { normalizeProjectFilePath } from '../../shared/artifactStudio'
import { artifactGet } from './artifacts'

const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 40 * 1024 * 1024
const MAX_FILES = 400

function artifactProjectDir(id: string): { dir: string; projectDir: string } {
  const info = artifactGet(String(id || ''))
  if (!info) throw new Error('Artifact not found: ' + id)
  const dir = path.resolve(info.dir)
  const projectDir = path.join(dir, 'project')
  if (!isInsideDir(projectDir, dir)) throw new Error('Refusing to access project files outside the artifact folder')
  return { dir, projectDir }
}

function walkProjectFiles(root: string, base: string, depth: number, out: string[]): void {
  if (depth > 6 || out.length >= MAX_FILES) return
  let entries: fs.Dirent[] = []
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.isSymbolicLink()) continue
    const abs = path.join(root, e.name)
    const rel = path.relative(base, abs).split(path.sep).join('/')
    if (e.isDirectory()) walkProjectFiles(abs, base, depth + 1, out)
    else if (e.isFile()) out.push(rel)
  }
}

function listProjectFilesIn(dir: string, projectDir: string): string[] {
  const out: string[] = []
  walkProjectFiles(projectDir, dir, 0, out)
  return out.map((rel) => normalizeProjectFilePath(rel)).filter((rel): rel is string => !!rel).sort()
}

function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, file)
}

function pruneEmptyDirs(root: string, keepRoot: boolean): void {
  let entries: fs.Dirent[] = []
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue
    const abs = path.join(root, e.name)
    pruneEmptyDirs(abs, false)
    try { if (fs.readdirSync(abs).length === 0) fs.rmdirSync(abs) } catch { /* ignore */ }
  }
  if (!keepRoot) {
    try { if (fs.readdirSync(root).length === 0) fs.rmdirSync(root) } catch { /* ignore */ }
  }
}

export function projectFilesList(id: string): string[] {
  try {
    const { dir, projectDir } = artifactProjectDir(id)
    if (!fs.existsSync(projectDir)) return []
    return listProjectFilesIn(dir, projectDir)
  } catch { return [] }
}

/** Reads one allowlisted project file, or every project file as a path -> text map when rel is omitted. */
export function projectFilesRead(id: string, rel?: string): string | Record<string, string> | null {
  const { dir, projectDir } = artifactProjectDir(id)
  if (typeof rel === 'string' && rel.trim()) {
    const clean = normalizeProjectFilePath(rel)
    if (!clean) throw new Error('Unsupported project file: ' + rel)
    const file = path.resolve(dir, clean)
    if (!isInsideDir(file, projectDir) || !isInsideDir(file, dir)) throw new Error('Project path escapes the artifact folder')
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null
    if (fs.statSync(file).size > MAX_FILE_BYTES) throw new Error('Project file exceeds 8 MB: ' + clean)
    return fs.readFileSync(file, 'utf8')
  }
  const out: Record<string, string> = {}
  if (!fs.existsSync(projectDir)) return out
  let total = 0
  for (const relPath of listProjectFilesIn(dir, projectDir)) {
    const file = path.resolve(dir, relPath)
    if (!isInsideDir(file, projectDir) || !isInsideDir(file, dir)) continue
    let st: fs.Stats
    try { st = fs.statSync(file) } catch { continue }
    if (!st.isFile() || st.size > MAX_FILE_BYTES) continue
    total += st.size
    if (total > MAX_TOTAL_BYTES) break
    out[relPath] = fs.readFileSync(file, 'utf8')
  }
  return out
}

/** Validates and writes the full project file set for an artifact, replacing stale allowlisted project files. */
export function projectFilesWrite(id: string, files: unknown): { written: number; files: string[]; dir: string } {
  const { dir, projectDir } = artifactProjectDir(id)
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('Project files must be an object mapping paths to text content.')
  const entries = Object.entries(files as Record<string, unknown>)
  if (entries.length > MAX_FILES) throw new Error('A project supports at most ' + MAX_FILES + ' files.')
  const prepare: Array<{ rel: string; file: string; content: string }> = []
  let total = 0
  for (const [rawRel, rawContent] of entries) {
    const rel = normalizeProjectFilePath(rawRel)
    if (!rel) throw new Error('Unsupported project file: ' + rawRel)
    if (typeof rawContent !== 'string') throw new Error('Project file content must be text: ' + rel)
    const bytes = Buffer.byteLength(rawContent, 'utf8')
    if (bytes > MAX_FILE_BYTES) throw new Error('Project file exceeds 8 MB: ' + rel)
    total += bytes
    if (total > MAX_TOTAL_BYTES) throw new Error('Project exceeds the 40 MB total limit.')
    const file = path.resolve(dir, rel)
    if (!isInsideDir(file, projectDir) || !isInsideDir(file, dir)) throw new Error('Project file path escapes the artifact folder: ' + rawRel)
    prepare.push({ rel, file, content: rawContent })
  }
  const keep = new Set(prepare.map((p) => p.rel))
  if (fs.existsSync(projectDir)) {
    for (const rel of listProjectFilesIn(dir, projectDir)) {
      if (keep.has(rel)) continue
      const stale = path.resolve(dir, rel)
      if (!isInsideDir(stale, projectDir) || !isInsideDir(stale, dir)) continue
      try { fs.rmSync(stale, { force: true }) } catch { /* ignore */ }
    }
  }
  for (const item of prepare) atomicWrite(item.file, item.content)
  if (fs.existsSync(projectDir)) pruneEmptyDirs(projectDir, true)
  return { written: prepare.length, files: prepare.map((p) => p.rel).sort(), dir: projectDir }
}
