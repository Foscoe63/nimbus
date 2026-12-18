import type { Conversation, Project } from '../../lib/types'
import { basename } from '../chat/util'

export type HitKind = 'chat' | 'code' | 'project'
export interface Hit {
  id: string
  kind: HitKind
  title: string
  sub: string
  ts: number
  score: number
  snippet?: string
}
export type SearchTab = 'all' | 'chats' | 'code' | 'projects'

/** 0 = no match. Substring beats prefix-of-word beats scattered subsequence. */
export function fuzzy(query: string, text: string): number {
  const q = query.toLowerCase().trim()
  if (!q) return 1
  const t = text.toLowerCase()
  const i = t.indexOf(q)
  if (i >= 0) {
    let s = 200 - Math.min(i, 80)
    if (i === 0) s += 60
    else if (/[\s\-_/.]/.test(t[i - 1])) s += 30
    return s
  }
  // every word present (any order)
  const words = q.split(/\s+/).filter(Boolean)
  if (words.length > 1 && words.every((w) => t.includes(w))) return 120
  // subsequence
  let ti = 0
  let gaps = 0
  let last = -1
  for (const ch of q) {
    const f = t.indexOf(ch, ti)
    if (f < 0) return 0
    if (last >= 0 && f !== last + 1) gaps++
    last = f
    ti = f + 1
  }
  return Math.max(10, 70 - gaps * 6 - (t.length - q.length) * 0.2)
}

function snippetFor(q: string, c: Conversation): string | undefined {
  const needle = q.toLowerCase().trim()
  if (!needle) return undefined
  for (const m of c.messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue
    const i = m.content.toLowerCase().indexOf(needle)
    if (i < 0) continue
    const a = Math.max(0, i - 36)
    const b = Math.min(m.content.length, i + needle.length + 60)
    return (a > 0 ? '…' : '') + m.content.slice(a, b).replace(/\s+/g, ' ').trim() + (b < m.content.length ? '…' : '')
  }
  return undefined
}

export function convSub(c: Conversation, projects: Project[]): string {
  if (c.mode === 'code') return c.cwd ? basename(c.cwd) : ''
  const p = c.projectId ? projects.find((x) => x.id === c.projectId) : undefined
  return p ? p.name : ''
}

/** Fuzzy search across chat titles + message text, code sessions and projects. Empty query = recents. */
export function searchAll(query: string, convs: Conversation[], projects: Project[], tab: SearchTab, limit = 40): Hit[] {
  const q = query.trim()
  const hits: Hit[] = []
  for (const c of convs) {
    if (c.archived || c.ephemeral) continue
    const code = c.mode === 'code'
    if (tab === 'chats' && code) continue
    if (tab === 'code' && !code) continue
    if (tab === 'projects') continue
    const sub = convSub(c, projects)
    let score = q ? fuzzy(q, c.title) : 1
    let snippet: string | undefined
    if (q && score === 0) {
      snippet = snippetFor(q, c)
      if (snippet) score = 8
      else if (sub && fuzzy(q, sub)) score = 5
    }
    if (!score) continue
    hits.push({ id: c.id, kind: code ? 'code' : 'chat', title: c.title, sub, ts: c.updatedAt, score, snippet })
  }
  if (tab === 'all' || tab === 'projects') {
    for (const p of projects) {
      const score = q ? Math.max(fuzzy(q, p.name), fuzzy(q, p.instructions) ? 6 : 0) : 1
      if (!score) continue
      hits.push({ id: p.id, kind: 'project', title: p.name, sub: p.path ? basename(p.path) : 'Project', ts: p.updatedAt, score })
    }
  }
  hits.sort((a, b) => (q ? b.score - a.score || b.ts - a.ts : b.ts - a.ts))
  return hits.slice(0, limit)
}