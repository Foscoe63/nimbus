// Files a session wrote or edited outside its folder. Git status of that folder never lists them.
import type { Conversation } from '../../lib/types'
import { isEditTool, toolFilePath } from './util'

/** `.` and `..` resolved, so a path cannot look inside the folder when it is not. */
function normalize(p: string): string {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return '/' + out.join('/')
}

export function outsideFiles(messages: Conversation['messages'], cwd: string): string[] {
  if (!cwd || cwd.startsWith('ssh://')) return []
  const root = normalize(cwd)
  const found = new Set<string>()
  for (const m of messages) {
    for (const c of m.toolCalls || []) {
      const file = isEditTool(c.name) && c.status === 'done' ? toolFilePath(c) : ''
      if (!file) continue
      // relative paths are taken from the folder; ~ is left for the file reader to expand
      const abs = file.startsWith('~/') ? file : normalize(file.startsWith('/') ? file : root + '/' + file)
      if (abs !== root && !abs.startsWith(root.replace(/\/$/, '') + '/')) found.add(abs)
    }
  }
  return [...found]
}
