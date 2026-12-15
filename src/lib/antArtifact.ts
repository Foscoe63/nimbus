// Claude-compatible inline artifacts: `<antArtifact>` blocks in assistant text.
//
// Mirrors the shipped Claude parser (ion-dist shared chunk): a sticky scan for
// `<antArtifact`, attributes parsed from the opening tag (identifier/type/title/
// language), body up to `</antArtifact>` or end-of-message while streaming
// (closed=false), and matches inside fenced code blocks are ignored so models
// can *discuss* the syntax without triggering a panel.
export interface ParsedArtifact {
  id: string
  type: string
  title: string
  language?: string
  content: string
  closed: boolean
}

export type ArtifactSegment =
  | { kind: 'text'; text: string }
  | { kind: 'artifact'; artifact: ParsedArtifact }

export interface ArtifactVersion { content: string; closed: boolean }
export interface ArtifactEntry {
  id: string
  type: string
  title: string
  language?: string
  versions: ArtifactVersion[]
}

const OPEN = '<antArtifact'
const CLOSE = '</antArtifact>'

export const ARTIFACT_TYPES = {
  text: 'text/plain',
  markdown: 'text/markdown',
  html: 'text/html',
  code: 'application/vnd.ant.code',
  svg: 'image/svg+xml',
  mermaid: 'application/vnd.ant.mermaid',
  react: 'application/vnd.ant.react',
  recipe: 'application/vnd.ant.recipe'
} as const

function fenceRanges(text: string): [number, number][] {
  const ranges: [number, number][] = []
  const re = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(?:\n\2|\z)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    ranges.push([m.index, re.lastIndex])
    if (m[0].length === 0) re.lastIndex++
  }
  // An unclosed fence swallows the rest of the message (streaming).
  const open = /(^|\n)(```|~~~)[^\n]*\n[\s\S]*$/.exec(text)
  if (open && !ranges.some(([a, b]) => a <= open.index && open.index < b)) ranges.push([open.index, text.length])
  return ranges
}

function inRanges(ranges: [number, number][], idx: number): boolean {
  return ranges.some(([a, b]) => idx >= a && idx < b)
}

function parseAttrs(tagInner: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([\w-]+)\s*=\s*"([^"]*)"|([\w-]+)\s*=\s*'([^']*)'/g
  let m: RegExpExecArray | null
  while ((m = re.exec(tagInner))) out[(m[1] || m[3]).toLowerCase()] = m[2] ?? m[4] ?? ''
  return out
}

export function slugifyTitle(s: string): string {
  const slug = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return slug || 'artifact'
}

export function parseAntArtifacts(text: string): ArtifactSegment[] {
  if (!text.includes(OPEN)) return text ? [{ kind: 'text', text }] : []
  const fences = fenceRanges(text)
  const segments: ArtifactSegment[] = []
  let cursor = 0
  let searchFrom = 0
  let counter = 0
  for (;;) {
    const start = text.indexOf(OPEN, searchFrom)
    if (start === -1) break
    if (inRanges(fences, start)) { searchFrom = start + OPEN.length; continue }
    const after = start + OPEN.length
    // `<antArtifact` must be followed by space, '>', or end (streaming partial tag).
    const nextCh = text[after]
    if (nextCh !== undefined && nextCh !== '>' && !/\s/.test(nextCh)) { searchFrom = after; continue }
    const gt = text.indexOf('>', after)
    if (gt === -1) { searchFrom = after; continue } // partial opening tag; trailing text handled below
    const attrs = parseAttrs(text.slice(after, gt))
    const closeIdx = text.indexOf(CLOSE, gt + 1)
    const bodyEnd = closeIdx === -1 ? text.length : closeIdx
    const body = text.slice(gt + 1, bodyEnd)
    const content = body.startsWith('\n') ? body.slice(1) : body
    if (start > cursor) segments.push({ kind: 'text', text: text.slice(cursor, start) })
    const title = (attrs.title || '').trim()
    const id = (attrs.identifier || attrs.id || '').trim() || slugifyTitle(title || 'artifact-' + counter)
    counter++
    segments.push({
      kind: 'artifact',
      artifact: {
        id,
        type: (attrs.type || ARTIFACT_TYPES.text).trim() || ARTIFACT_TYPES.text,
        title: title || 'Untitled artifact',
        language: (attrs.language || '').trim() || undefined,
        content,
        closed: closeIdx !== -1
      }
    })
    cursor = closeIdx === -1 ? text.length : closeIdx + CLOSE.length
    searchFrom = cursor
    if (closeIdx === -1) break
  }
  // Any tail holds plain text, apart from a still-streaming partial opening tag.
  if (cursor < text.length) {
    let tail = text.slice(cursor)
    const partial = tail.indexOf(OPEN)
    if (partial !== -1 && tail.indexOf('>', partial) === -1) tail = tail.slice(0, partial)
    if (tail) segments.push({ kind: 'text', text: tail })
  }
  return segments
}

/** Build the per-conversation registry: same identifier re-emitted = new version;
 *  a still-streaming (unclosed) version updates in place as tokens arrive. */
export function buildArtifactRegistry(answers: { msgKey: string; text: string }[]): Map<string, ArtifactEntry> {
  const map = new Map<string, ArtifactEntry>()
  for (const { msgKey, text } of answers) {
    for (const seg of parseAntArtifacts(text)) {
      if (seg.kind !== 'artifact') continue
      const a = seg.artifact
      let entry = map.get(a.id)
      if (!entry) { entry = { id: a.id, type: a.type, title: a.title, language: a.language, versions: [] }; map.set(a.id, entry) }
      entry.type = a.type
      entry.title = a.title || entry.title
      if (a.language) entry.language = a.language
      const last = entry.versions[entry.versions.length - 1] as (ArtifactVersion & { msgKey?: string }) | undefined
      if (last && last.msgKey === msgKey && !last.closed) {
        last.content = a.content
        last.closed = a.closed
      } else if (!last || last.content !== a.content || last.msgKey !== msgKey) {
        entry.versions.push({ content: a.content, closed: a.closed, msgKey } as ArtifactVersion & { msgKey?: string })
      }
    }
  }
  return map
}

export type ArtifactPreviewKind = 'html' | 'markdown' | 'svg' | 'code'

export function previewKind(type: string): ArtifactPreviewKind {
  switch (type) {
    case ARTIFACT_TYPES.html: return 'html'
    case ARTIFACT_TYPES.markdown:
    case ARTIFACT_TYPES.recipe: return 'markdown'
    case ARTIFACT_TYPES.svg: return 'svg'
    default: return 'code'
  }
}

const LANG_EXT: Record<string, string> = {
  typescript: 'ts', tsx: 'tsx', javascript: 'js', jsx: 'jsx', python: 'py', py: 'py',
  json: 'json', css: 'css', html: 'html', xml: 'xml', bash: 'sh', shell: 'sh', sh: 'sh',
  rust: 'rs', go: 'go', java: 'java', c: 'c', 'c++': 'cpp', cpp: 'cpp', ruby: 'rb',
  sql: 'sql', yaml: 'yml', toml: 'toml', markdown: 'md', mermaid: 'mmd', swift: 'swift'
}

export function extensionForArtifact(type: string, language?: string): string {
  switch (type) {
    case ARTIFACT_TYPES.html: return 'html'
    case ARTIFACT_TYPES.markdown:
    case ARTIFACT_TYPES.recipe: return 'md'
    case ARTIFACT_TYPES.svg: return 'svg'
    case ARTIFACT_TYPES.mermaid: return 'mmd'
    case ARTIFACT_TYPES.react: return 'tsx'
    case ARTIFACT_TYPES.code: return LANG_EXT[(language || '').toLowerCase()] || 'txt'
    default: return LANG_EXT[(language || '').toLowerCase()] || 'txt'
  }
}

export function contentHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return h.toString(36) + ':' + s.length
}