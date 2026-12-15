// Project instruction files (AGENTS.md / CLAUDE.md hierarchy), collected before each run.
// From the session cwd up to (and including) the git repo root: first match per directory wins in the
// priority AGENTS.md > CLAUDE.md > .nimbus/AGENTS.md > .nimbus/CLAUDE.md > .nimbus/NIMBUS.md.
// Plus user-level ~/.nimbus/AGENTS.md and ~/.nimbus/CLAUDE.md.
// Injected general -> specific. Total capped at ~32k chars: when over budget, the most specific
// (latest) files win and partial files are truncated at the end; dropped general files are noted.
// Nested subdirectory files below cwd are NOT loaded on demand (out of scope): they are picked up
// only when a later run starts in that subdirectory.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { repoRoot } from '../services/git'

export const PROJECT_MEMORY_LIMIT = 32000

export const INSTRUCTION_CANDIDATES = ['AGENTS.md', 'CLAUDE.md', path.join('.nimbus', 'AGENTS.md'), path.join('.nimbus', 'CLAUDE.md'), path.join('.nimbus', 'NIMBUS.md')]
const CANDIDATES = INSTRUCTION_CANDIDATES

/** First instruction file in a directory (priority order), or null. Sync — used for on-demand nested loading. */
export function findInstructionFile(dir: string): ProjectInstructionFile | null {
  for (const rel of CANDIDATES) {
    const p = path.join(dir, rel)
    try { if (fs.statSync(p).isFile()) return { path: p, content: fs.readFileSync(p, 'utf8') } } catch { /* next */ }
  }
  return null
}

export interface ProjectInstructionFile {
  path: string
  content: string
}

export async function collectProjectInstructions(cwd: string, extra?: ProjectInstructionFile | null): Promise<ProjectInstructionFile[]> {
  const root = (await repoRoot(cwd)) || cwd
  const dirs: string[] = []
  let dir = path.resolve(cwd)
  const stop = path.resolve(root)
  for (;;) {
    dirs.push(dir)
    if (dir === stop || dir === path.dirname(dir)) break
    dir = path.dirname(dir)
  }
  // general -> specific: user level, repo root ... cwd
  const ordered: ProjectInstructionFile[] = []
  const userDir = path.join(os.homedir(), '.nimbus')
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const p = path.join(userDir, name)
    try { if (fs.statSync(p).isFile()) ordered.push({ path: p, content: fs.readFileSync(p, 'utf8') }) } catch { /* absent */ }
    if (ordered.length) break
  }
  for (const d of dirs.slice().reverse()) {
    for (const rel of CANDIDATES) {
      const p = path.join(d, rel)
      try {
        if (fs.statSync(p).isFile()) { ordered.push({ path: p, content: fs.readFileSync(p, 'utf8') }); break }
      } catch { /* try next candidate */ }
    }
  }
  if (extra && extra.content.trim()) ordered.push(extra)
  return ordered
}

export function renderProjectInstructions(files: ProjectInstructionFile[], limit = PROJECT_MEMORY_LIMIT): string {
  if (!files.length) return ''
  // Allocate budget most-specific first (latest wins), then re-render general -> specific.
  const budgets = new Map<number, number>()
  let remaining = limit
  let truncatedNote = ''
  for (let i = files.length - 1; i >= 0; i--) {
    const header = '\n### ' + files[i].path + '\n'
    const room = remaining - header.length
    if (room <= 0) { truncatedNote = '\n\n[Some earlier instruction files were omitted to fit the context budget.]'; continue }
    const take = Math.min(files[i].content.length, room)
    budgets.set(i, take)
    remaining -= take + header.length
    if (take < files[i].content.length) truncatedNote = '\n\n[Instruction file truncated to fit the context budget.]'
  }
  const parts: string[] = []
  files.forEach((f, i) => {
    const take = budgets.get(i)
    if (!take) return
    parts.push('### ' + f.path + '\n' + f.content.slice(0, take))
  })
  if (!parts.length) return ''
  return '# Project instructions\nThe following files contain standing instructions for this workspace (most specific last). Follow them unless they conflict with the user\'s message.\n\n' + parts.join('\n\n') + truncatedNote
}
