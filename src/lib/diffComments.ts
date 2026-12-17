// Review comments attached to diff lines; formatted into a prompt for the agent. Pure (unit-tested).
export interface DiffComment {
  path: string
  /** line number in the new file, or the old file for deleted lines */
  line: number
  side: 'new' | 'old'
  code: string
  text: string
}

export function commentKey(path: string, side: 'new' | 'old', line: number): string {
  return path + ':' + side + ':' + line
}

/** Markdown the agent can act on: grouped by file, ordered by line, each with the quoted code line. */
export function formatComments(comments: DiffComment[]): string {
  if (!comments.length) return ''
  const byFile = new Map<string, DiffComment[]>()
  for (const c of comments) byFile.set(c.path, [...(byFile.get(c.path) || []), c])
  const out: string[] = ['Please address these review comments on my changes:']
  for (const [path, list] of byFile) {
    out.push('', '### ' + path)
    for (const c of [...list].sort((a, b) => a.line - b.line)) {
      out.push('- ' + path + ':' + c.line + (c.side === 'old' ? ' (removed line)' : '') + ' `' + c.code.trim().slice(0, 120).replace(/`/g, "'") + '`', '  ' + c.text.trim().replace(/\n/g, '\n  '))
    }
  }
  return out.join('\n')
}
