// Live artifact tools: real folders under the artifacts root (user-chosen in
// Settings → Capabilities → Artifacts folder), Claude-style create/update/list/read.
// Later runs (e.g. tomorrow's routine) read an artifact back and update it in place.
import fs from 'fs'
import path from 'path'
import type { Tool } from '../instance'
import { ARTIFACT_KINDS, createArtifact, findExternalResources, isInsideDir, listArtifacts, readArtifact, writeMeta, type ArtifactMeta } from '../artifacts'
import type { ArtifactKind } from '../../../shared/types'
import { errText } from './util'

function rootOf(inst: import('../instance').AgentInstance): string | null {
  return inst.ctx.artifactsDir || null
}

function artifactsEnabled(inst: import('../instance').AgentInstance): boolean {
  try { return inst.ctx.deps.config().artifacts !== false } catch { return true }
}

const available = (inst: import('../instance').AgentInstance): boolean => !!rootOf(inst) && artifactsEnabled(inst)

function slugId(raw: string, fallbackTitle: string): string {
  const base = (raw || fallbackTitle || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return base || 'artifact'
}

function writeAssets(dir: string, root: string, assets: unknown): string[] {
  const written: string[] = []
  if (!assets || typeof assets !== 'object' || Array.isArray(assets)) return written
  for (const [rel, content] of Object.entries(assets as Record<string, unknown>)) {
    if (typeof content !== 'string') continue
    const target = path.resolve(dir, rel)
    if (!isInsideDir(target, dir) || !isInsideDir(target, root)) throw new Error('Asset path escapes the artifact folder: ' + rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf8')
    written.push(rel)
  }
  return written
}

function bumpMeta(root: string, meta: ArtifactMeta, patch: Partial<ArtifactMeta>): ArtifactMeta {
  const next: ArtifactMeta = { ...meta, ...patch, updatedAt: Date.now(), schemaVersion: meta.schemaVersion ?? 1 }
  writeMeta(root, next)
  return next
}

export const CreateArtifact: Tool = {
  name: 'CreateArtifact',
  group: 'files',
  readOnly: false,
  parallel: false,
  available,
  description: () =>
    'Create a live artifact: a self-contained page/report in its own folder under the artifacts root. The user opens it from the artifact library; later runs can ReadArtifact + UpdateArtifact the same id to evolve it in place. Use for substantial standalone output (reports, dashboards, interactive pages, routine digests) instead of dumping everything into chat. Pages persist state via window.ArtifactStore (get/set/remove/keys) and can use window.NimbusArtifacts: db.collection(name) CRUD + query builders (.where(field, op, value) with ==, !=, <, <=, >, >=, in, not-in, array-contains, array-contains-any; .orderBy(field, asc|desc); .limit/.limitToLast/.offset/.search; .get() rows; .onSnapshot(handler) returning unsubscribe; doc(id).get/set/update/delete/onSnapshot; db.batch/transaction with up to 500 ops and per-op results; db.increment(n)/deleteField() sentinels; db.diff({from,to}) and db.restoreCheckpoint({historyId|at})), files under data/ (with user permission), projectFiles.list/read for read-only project/ sources, assets.upload(blob,{type})/list/delete for blobs served from the preview origin (images/audio/video/fonts/pdf/zip/text, 32MB max, SVG 2MB) with URLs usable in img/font CSS/AJAX, messages.send(text) to message you, permissions.request(capability)/state/list (files.read, files.write, notify/notifications, clipboard, camera, microphone, geolocation, midi, speech, screenshare, motion) and sample(promptOrTurns, {images, modelTier, model, effort, onText, signal}) / window.sample for an AI completion from the page, plus download(). All APIs are auto-injected in previews. OFFLINE LIBRARIES AND FONTS ARE PRELOADED in previews — do NOT add CDN/script/link tags (CreateArtifact/UpdateArtifact reject external URLs): use window.Chart (Chart.js 4: new Chart(canvas, {type, data, options})), window.Grid or window.gridjs.Grid (Grid.js 6 + theme CSS: new Grid({columns, data}).render(el)), and window.mermaid (Mermaid 13: mermaid.initialize({startOnLoad:false}) then await mermaid.render(id, code), or <pre class="mermaid">text</pre>). Fonts are available offline via font-family: Inter / "JetBrains Mono" / "Source Serif 4" (@font-face rules are preloaded; no webfont links). Globals are injected before your scripts run; window.NimbusArtifacts.loadLibrary("chart"|"gridjs"|"mermaid") also loads one on demand. Fails if the id already exists — use UpdateArtifact.',
  schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Stable kebab-case id (default: slug of title). Reuse the same id on later runs to update the same artifact.' },
      title: { type: 'string', description: 'Short human title' },
      content: { type: 'string', description: 'Full index.html content (complete HTML document).' },
      kind: { type: 'string', enum: ARTIFACT_KINDS, description: 'Artifact kind for library sorting (default: app)' },
      assets: { type: 'object', description: 'Optional extra files: relative path -> text content (e.g. "style.css"). Paths must stay inside the artifact folder.' }
    },
    required: ['title', 'content']
  },
  async run(inst, input) {
    const root = rootOf(inst)
    if (!root) return { output: 'Artifacts root is not configured.', isError: true }
    const title = String(input.title || '').trim()
    if (!title) return { output: 'title is required.', isError: true }
    const content = String(input.content || '')
    if (!content.trim()) return { output: 'content is required.', isError: true }
    const id = slugId(String(input.id || ''), title)
    const external = findExternalResources(content)
    if (external.length) return { output: 'Artifacts must be fully self-contained (work offline): external resource references found (' + external.slice(0, 3).join('; ') + '). Inline the CSS/JS instead — no CDN scripts, styles, fonts, or remote images. Plain <a href> links are fine.', isError: true }
    if (readArtifact(root, id)) return { output: 'Artifact "' + id + '" already exists. Use UpdateArtifact to change it, or ReadArtifact first.', isError: true }
    if (input.assets && typeof input.assets === 'object' && !Array.isArray(input.assets)) {
      const dir = path.join(root, id)
      for (const rel of Object.keys(input.assets as Record<string, unknown>)) {
        const target = path.resolve(dir, rel)
        if (!isInsideDir(target, dir) || !isInsideDir(target, root)) return { output: 'Asset path escapes the artifact folder: ' + rel, isError: true }
      }
    }
    const kind = (ARTIFACT_KINDS.includes(input.kind as ArtifactKind) ? input.kind : 'app') as ArtifactKind
    try {
      const info = createArtifact(root, kind, { title, id, templateHtml: content })
      const written = writeAssets(info.dir, root, input.assets)
      const meta = readArtifact(root, id)
      if (meta) bumpMeta(root, { id: meta.id, kind: meta.kind, title: meta.title, createdAt: meta.createdAt, updatedAt: meta.updatedAt, owner: meta.owner, pinned: meta.pinned }, { schemaVersion: 1 })
      return { output: 'Created artifact "' + id + '" (' + title + ')\nFolder: ' + info.dir + '\nEntry: ' + info.entry + (written.length ? '\nAssets: ' + written.join(', ') : '') }
    } catch (e) { return { output: 'CreateArtifact failed: ' + errText(e), isError: true } }
  }
}

export const UpdateArtifact: Tool = {
  name: 'UpdateArtifact',
  group: 'files',
  readOnly: false,
  parallel: false,
  available,
  description: () =>
    'Update a live artifact created earlier (often by a previous run). Give either content (replace index.html wholesale) or old_str/new_str (replace one exact snippet; falls back to trimmed match). Optionally retitle. Read it back with ReadArtifact before patching. Keep artifacts self-contained: offline window.Chart, window.Grid and window.mermaid plus the Inter / JetBrains Mono / Source Serif 4 fonts are preloaded in previews (no CDN or external script/style/font links). Pages can use window.NimbusArtifacts query/snapshot DB APIs, doc refs, transactions, asset uploads, capability permissions (camera/microphone/geolocation/midi/screenshare/speech/motion) and sample() AI as described in CreateArtifact.',
  schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Artifact id from CreateArtifact/ListArtifacts' },
      content: { type: 'string', description: 'New full index.html content (replaces everything)' },
      old_str: { type: 'string', description: 'Exact snippet to replace (with new_str)' },
      new_str: { type: 'string', description: 'Replacement snippet' },
      title: { type: 'string', description: 'New title (optional)' }
    },
    required: ['id']
  },
  async run(inst, input) {
    const root = rootOf(inst)
    if (!root) return { output: 'Artifacts root is not configured.', isError: true }
    const id = slugId(String(input.id || ''), '')
    const meta = readArtifact(root, id)
    if (!meta) return { output: 'Artifact not found: ' + id + '. Use ListArtifacts.', isError: true }
    try {
      const entryPath = path.join(meta.dir, 'index.html')
      let note = ''
      if (typeof input.content === 'string' && input.content) {
        const external = findExternalResources(input.content)
        if (external.length) return { output: 'Artifacts must be fully self-contained (work offline): external resource references found (' + external.slice(0, 3).join('; ') + '). Inline the CSS/JS instead.', isError: true }
        fs.writeFileSync(entryPath, input.content, 'utf8')
        note = 'replaced index.html (' + input.content.length + ' chars)'
      } else if (typeof input.old_str === 'string' && input.old_str && typeof input.new_str === 'string') {
        const cur = fs.readFileSync(entryPath, 'utf8')
        let next: string
        if (cur.includes(input.old_str)) next = cur.replace(input.old_str, input.new_str)
        else if (cur.includes(input.old_str.trim())) next = cur.replace(input.old_str.trim(), input.new_str)
        else return { output: 'old_str not found in artifact "' + id + '". ReadArtifact it and retry with an exact snippet, or pass full content.', isError: true }
        fs.writeFileSync(entryPath, next, 'utf8')
        note = 'patched index.html (' + cur.length + ' -> ' + next.length + ' chars)'
      } else if (!String(input.title || '').trim()) {
        return { output: 'Nothing to update: pass content, or old_str + new_str, or a new title.', isError: true }
      }
      const title = String(input.title || '').trim() || meta.title
      bumpMeta(root, { id: meta.id, kind: meta.kind, title: meta.title, createdAt: meta.createdAt, updatedAt: meta.updatedAt, owner: meta.owner, pinned: meta.pinned }, { title })
      return { output: 'Updated artifact "' + id + '"' + (note ? ' — ' + note : '') + '\nEntry: ' + entryPath }
    } catch (e) { return { output: 'UpdateArtifact failed: ' + errText(e), isError: true } }
  }
}

export const ListArtifacts: Tool = {
  name: 'ListArtifacts',
  group: 'files',
  readOnly: true,
  parallel: true,
  available,
  description: () =>
    'List live artifacts in the artifacts root (id, title, kind, last updated, folder). Use before creating/updating so recurring output (routine reports) reuses the same artifact id.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const root = rootOf(inst)
    if (!root) return { output: 'Artifacts root is not configured.', isError: true }
    const list = listArtifacts(root)
    if (!list.length) return { output: 'No artifacts yet in ' + root }
    return { output: list.map((a) => a.id + ' | ' + a.title + ' | ' + a.kind + ' | updated ' + new Date(a.updatedAt).toISOString() + ' | ' + a.dir).join('\n') }
  }
}

export const ReadArtifact: Tool = {
  name: 'ReadArtifact',
  group: 'files',
  readOnly: true,
  parallel: true,
  available,
  description: () =>
    'Read a live artifact back: its metadata JSON plus index.html content. Use before UpdateArtifact (especially old_str patches) and on later runs to continue yesterday\'s artifact.',
  schema: {
    type: 'object',
    properties: { id: { type: 'string', description: 'Artifact id' } },
    required: ['id']
  },
  async run(inst, input) {
    const root = rootOf(inst)
    if (!root) return { output: 'Artifacts root is not configured.', isError: true }
    const id = slugId(String(input.id || ''), '')
    const meta = readArtifact(root, id)
    if (!meta) return { output: 'Artifact not found: ' + id + '. Use ListArtifacts.', isError: true }
    try {
      let html = fs.readFileSync(path.join(meta.dir, 'index.html'), 'utf8')
      const MAX = 200_000
      if (html.length > MAX) html = html.slice(0, MAX) + '\n…[truncated, ' + html.length + ' chars total]'
      let unread = 0
      try {
        const msgs = JSON.parse(fs.readFileSync(path.join(meta.dir, '.artifact-messages.json'), 'utf8'))
        if (Array.isArray(msgs)) unread = msgs.filter((m: any) => m && !m.read).length
      } catch { /* none */ }
      return { output: JSON.stringify({ id: meta.id, kind: meta.kind, title: meta.title, createdAt: meta.createdAt, updatedAt: meta.updatedAt, dir: meta.dir, unreadMessages: unread }) + '\n--- index.html ---\n' + html }
    } catch (e) { return { output: 'ReadArtifact failed: ' + errText(e), isError: true } }
  }
}

export const ReadArtifactMessages: Tool = {
  name: 'ReadArtifactMessages',
  group: 'files',
  readOnly: true,
  parallel: true,
  available,
  description: () => 'Read messages that an interactive artifact sent to you through window.NimbusArtifacts.messages.send(text) (e.g. a button the user clicked or a comment on the page). Unread messages are returned and marked read by default; pass mark_read:false to peek. Use before updating an artifact the user interacted with.',
  schema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Artifact id' },
      mark_read: { type: 'boolean', description: 'Mark returned unread messages as read (default true)' }
    },
    required: ['id']
  },
  async run(inst, input) {
    const root = rootOf(inst)
    if (!root) return { output: 'Artifacts root is not configured.', isError: true }
    const id = slugId(String(input.id || ''), '')
    const meta = readArtifact(root, id)
    if (!meta) return { output: 'Artifact not found: ' + id + '. Use ListArtifacts.', isError: true }
    const file = path.join(meta.dir, '.artifact-messages.json')
    let list: any[] = []
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); list = Array.isArray(j) ? j : [] } catch { return { output: 'No messages from artifact "' + id + '".' } }
    const unread = list.filter((m) => m && !m.read)
    if (!unread.length) return { output: 'No unread messages from artifact "' + id + '".' }
    const mark = input.mark_read !== false
    if (mark) {
      for (const m of unread) m.read = true
      try { fs.writeFileSync(file, JSON.stringify(list, null, 1), 'utf8') } catch { /* best effort */ }
    }
    return { output: JSON.stringify({ artifact: { id: meta.id, title: meta.title }, messages: unread.map((m) => ({ id: m.id, text: m.text, anchor: m.anchor, createdAt: m.createdAt })) }, null, 2) }
  }
}
