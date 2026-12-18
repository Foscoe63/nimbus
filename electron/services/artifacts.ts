// Artifacts service: CRUD over <userData>/artifacts using the pure helpers in agent/artifacts.ts.
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { ArtifactInfo, ArtifactKind } from '../../shared/types'
import { createArtifact, deleteArtifact, isInsideDir, kvDelete, kvGet, kvKeys, kvSet, listArtifacts, listTemplates, readArtifact, readTemplateHtml, templateCreateFromArtifact as createTemplateFromArtifact, templateDelete as deleteTemplate, updateArtifactMeta, writeMeta } from '../agent/artifacts'
import { getConfigSync } from '../store'

export function artifactsDir(): string {
  const folder = getConfigSync().artifacts?.folder
  return folder ? path.resolve(folder) : app.getPath('userData') + '/artifacts'
}

function copyMerge(src: string, dest: string): number {
  let copied = 0
  if (!fs.existsSync(src)) return 0
  const walk = (rel: string): void => {
    const from = path.join(src, rel)
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const r = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) walk(r)
      else if (e.isFile() && !fs.existsSync(path.join(dest, r))) {
        fs.mkdirSync(path.dirname(path.join(dest, r)), { recursive: true })
        fs.copyFileSync(path.join(src, r), path.join(dest, r))
        copied++
      }
    }
  }
  fs.mkdirSync(dest, { recursive: true })
  walk('')
  return copied
}

/** Move the artifacts root ('' = default). Existing artifacts are copied over (merge, never overwrite), then config is saved. */
export async function setArtifactsFolder(folder: string): Promise<ArtifactInfo[]> {
  const { setConfig } = await import('./appConfig')
  const oldRoot = artifactsDir()
  const target = folder?.trim() ? path.resolve(folder) : app.getPath('userData') + '/artifacts'
  let copied = 0
  if (path.resolve(oldRoot) !== path.resolve(target)) copied = copyMerge(oldRoot, target)
  const cfg = getConfigSync()
  await setConfig({ ...cfg, artifacts: { folder: folder?.trim() ? target : '' } })
  void copied
  return artifactsList()
}

function isDark(): boolean {
  const theme = getConfigSync().theme
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return true // system: seed dark to match the sampled reference look; templates are theme-aware by design tokens
}

export function artifactsList(): ArtifactInfo[] {
  return listArtifacts(artifactsDir())
}

export function artifactCreate(kind: ArtifactKind, title?: string, templateId?: string): ArtifactInfo {
  const templateHtml = templateId ? (readTemplateHtml(app.getPath('userData'), templateId) || undefined) : undefined
  return createArtifact(artifactsDir(), kind, { title, dark: isDark(), templateHtml })
}

export function artifactKvGet(id: string, key: string): unknown { return kvGet(artifactsDir(), String(id), String(key)) }
export function artifactKvSet(id: string, key: string, value: unknown): boolean { kvSet(artifactsDir(), String(id), String(key), value); return true }
export function artifactKvDelete(id: string, key: string): boolean { return kvDelete(artifactsDir(), String(id), String(key)) }
export function artifactKvKeys(id: string): string[] { return kvKeys(artifactsDir(), String(id)) }

export function templatesList() {
  return listTemplates(app.getPath('userData'))
}

export function templateCreateFromArtifact(artifactId: string, name: string) {
  return createTemplateFromArtifact(app.getPath('userData'), artifactId, name)
}

export function templateDelete(id: string) {
  return deleteTemplate(app.getPath('userData'), id)
}

export function artifactRename(id: string, title: string): ArtifactInfo[] {
  if (!String(title || '').trim()) throw new Error('A title is required')
  return updateArtifactMeta(artifactsDir(), id, { title: String(title).trim() })
}

export function artifactDelete(id: string): ArtifactInfo[] {
  return deleteArtifact(artifactsDir(), id)
}

export function artifactSetPinned(id: string, pinned: boolean): ArtifactInfo[] {
  return updateArtifactMeta(artifactsDir(), id, { pinned: Boolean(pinned) })
}

// --- chat artifacts (model <antArtifact> blocks) ---
// Persisted as a real folder like every other artifact: artifact.json meta, the
// raw source file, and an index.html preview shim (the Design page previews entry).

export interface ChatArtifactSave { identifier: string; title: string; type: string; language?: string; content: string }

function chatKind(type: string): ArtifactKind {
  switch (type) {
    case 'text/html': return 'website'
    case 'text/markdown':
    case 'application/vnd.ant.recipe':
    case 'text/plain': return 'doc'
    case 'image/svg+xml': return 'design'
    case 'application/vnd.ant.mermaid': return 'data'
    case 'application/vnd.ant.react':
    case 'application/vnd.ant.code': return 'tool'
    default: return 'doc'
  }
}

const CHAT_EXT: Record<string, string> = { typescript: 'ts', tsx: 'tsx', javascript: 'js', jsx: 'jsx', python: 'py', json: 'json', css: 'css', xml: 'xml', bash: 'sh', shell: 'sh', rust: 'rs', go: 'go', sql: 'sql', yaml: 'yml', swift: 'swift' }

function chatExt(type: string, language?: string): string {
  switch (type) {
    case 'text/html': return 'html'
    case 'text/markdown':
    case 'application/vnd.ant.recipe': return 'md'
    case 'image/svg+xml': return 'svg'
    case 'application/vnd.ant.mermaid': return 'mmd'
    case 'application/vnd.ant.react': return 'tsx'
    default: return CHAT_EXT[(language || '').toLowerCase()] || 'txt'
  }
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function previewShim(type: string, content: string): string {
  if (type === 'text/html') return content
  if (type === 'image/svg+xml') {
    return '<!doctype html><meta charset="utf-8"><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fff">' + content + '</body>'
  }
  const dark = isDark()
  const bg = dark ? '#1a1714' : '#f7f5f0'
  const fg = dark ? '#ece7dd' : '#201a15'
  return '<!doctype html><meta charset="utf-8"><title>Artifact</title><body style="margin:0;padding:24px;background:' + bg + ';color:' + fg + ';font-family:-apple-system,BlinkMacSystemFont,sans-serif"><pre style="white-space:pre-wrap;margin:0">' + escHtml(content) + '</pre></body>'
}

export function saveChatArtifact(input: ChatArtifactSave): ArtifactInfo {
  const content = String(input?.content ?? '')
  if (!content.trim()) throw new Error('Artifact content is empty')
  const type = String(input.type || 'text/plain')
  const title = String(input.title || '').trim() || 'Untitled artifact'
  const slug = String(input.identifier || '').replace(/[^a-zA-Z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact'
  const id = 'chat-' + slug
  const root = artifactsDir()
  const dir = path.join(root, id)
  fs.mkdirSync(dir, { recursive: true })
  const ext = chatExt(type, input.language)
  const fileSlug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || slug
  fs.writeFileSync(path.join(dir, fileSlug + '.' + ext), content, 'utf8')
  fs.writeFileSync(path.join(dir, 'index.html'), previewShim(type, content), 'utf8')
  const existing = readArtifact(root, id)
  const now = Date.now()
  return writeMeta(root, {
    id,
    kind: existing?.kind || chatKind(type),
    title,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    owner: existing?.owner || 'you',
    pinned: existing?.pinned || false
  })
}

// --- Artifact Studio sidecars + comments ---
const EXTRA_FILES = ['slides.json', 'design.json', 'comments.json', 'index.html']

export function artifactGet(id: string): ArtifactInfo | null {
  return readArtifact(artifactsDir(), String(id))
}

function extraPath(id: string, name: string): { root: string; info: ArtifactInfo; file: string } {
  if (!EXTRA_FILES.includes(name)) throw new Error('Unsupported artifact file: ' + name)
  const root = artifactsDir()
  const info = readArtifact(root, String(id))
  if (!info) throw new Error('Artifact not found: ' + id)
  const file = path.join(info.dir, name)
  if (!isInsideDir(file, root) || !isInsideDir(file, info.dir)) throw new Error('Refusing to access a file outside the artifact folder')
  return { root, info, file }
}

export function artifactReadExtra(id: string, name: string): string | null {
  try {
    const { file } = extraPath(id, name)
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  } catch { return null }
}

export function artifactWriteExtra(id: string, name: string, content: string): ArtifactInfo {
  const { root, info, file } = extraPath(id, name)
  fs.writeFileSync(file, String(content ?? ''), 'utf8')
  return writeMeta(root, {
    id: info.id,
    kind: info.kind,
    title: info.title,
    createdAt: info.createdAt,
    updatedAt: Date.now(),
    owner: info.owner,
    pinned: info.pinned,
    schemaVersion: 1
  })
}
