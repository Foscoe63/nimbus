import { createContext, useEffect, useState, type ReactNode } from 'react'
import { Atom, BarChart3, Check, ChevronLeft, ChevronRight, Code2, Copy, Download, FileText, Globe, Image as ImageIcon, Loader2, Maximize2, X, type LucideIcon } from 'lucide-react'
import { Button, IconButton, Modal, Select, Tabs } from '../common'
import type { ArtifactInfo } from '../../lib/types'
import { api } from '../../lib/api'
import { Markdown } from '../../lib/markdown'
import { extensionForArtifact, previewKind, slugifyTitle, type ArtifactEntry } from '../../lib/antArtifact'
import { copyText } from './util'

/** Shared chat-artifact state: ChatView owns the registry + open pane; messages render chips. */
export interface ChatArtifactsCtx {
  enabled: boolean
  registry: Map<string, ArtifactEntry>
  open(id: string, versionIdx: number): void
  /** On-disk entry (index.html) once the artifact has been persisted. */
  entryPath(id: string): string | undefined
}
export const ChatArtifactsContext = createContext<ChatArtifactsCtx | null>(null)

export function artifactTypeIcon(type: string): LucideIcon {
  switch (type) {
    case 'text/html': return Globe
    case 'image/svg+xml': return ImageIcon
    case 'application/vnd.ant.mermaid': return BarChart3
    case 'application/vnd.ant.react': return Atom
    case 'application/vnd.ant.code': return Code2
    default: return FileText
  }
}

export function artifactTypeLabel(type: string): string {
  switch (type) {
    case 'text/html': return 'HTML'
    case 'text/markdown': return 'Markdown'
    case 'image/svg+xml': return 'SVG'
    case 'application/vnd.ant.mermaid': return 'Diagram'
    case 'application/vnd.ant.react': return 'React'
    case 'application/vnd.ant.code': return 'Code'
    case 'application/vnd.ant.recipe': return 'Recipe'
    default: return 'Text'
  }
}

export function ArtifactChip({ entry, versionIdx, creating, onOpen }: {
  entry: ArtifactEntry
  versionIdx: number
  creating: boolean
  onOpen(): void
}) {
  const Icon = artifactTypeIcon(entry.type)
  return (
    <button type="button" className="ch-artifact-chip" onClick={onOpen} title={'Open ' + entry.title}>
      <span className="ch-artifact-chip-icon"><Icon size={16} /></span>
      <span className="ch-artifact-chip-main">
        <span className="ch-artifact-chip-title nb-truncate">{entry.title}</span>
        <span className="ch-artifact-chip-meta">
          {creating ? 'Creating…' : artifactTypeLabel(entry.type) + (entry.versions.length > 1 ? ' · v' + (versionIdx + 1) : '')}
        </span>
      </span>
      {creating ? <Loader2 size={15} className="nb-spin" /> : <ChevronRight size={15} className="ch-artifact-chip-go" />}
    </button>
  )
}

function utf8ToBase64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  const CH = 0x8000
  let bin = ''
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CH)))
  return btoa(bin)
}

function ArtifactBody({ entry, content, mode }: { entry: ArtifactEntry; content: string; mode: 'preview' | 'code' }) {
  if (mode === 'preview') {
    const kind = previewKind(entry.type)
    if (kind === 'html') {
      return <iframe className="ch-artifact-frame" title={entry.title} sandbox="allow-scripts allow-modals" srcDoc={content} />
    }
    if (kind === 'markdown') {
      return <div className="ch-artifact-md ch-prose"><Markdown content={content} /></div>
    }
    if (kind === 'svg') {
      return (
        <div className="ch-artifact-svgwrap">
          <img className="ch-artifact-svg" src={'data:image/svg+xml;base64,' + utf8ToBase64(content)} alt={entry.title} />
        </div>
      )
    }
  }
  return <pre className="ch-artifact-code">{content}</pre>
}

export function ArtifactPanel({ entry, versionIdx, onVersion, onClose, canDownload, entryPath }: {
  entry: ArtifactEntry
  versionIdx: number
  onVersion(v: number): void
  onClose(): void
  canDownload: boolean
  entryPath?: string
}) {
  const version = entry.versions[Math.min(versionIdx, entry.versions.length - 1)]
  const idx = Math.min(versionIdx, entry.versions.length - 1)
  const content = version?.content ?? ''
  const previewable = previewKind(entry.type) !== 'code'
  const [tab, setTab] = useState<'preview' | 'code'>(previewable ? 'preview' : 'code')
  const [present, setPresent] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => { setTab(previewable ? 'preview' : 'code') }, [entry.id, previewable])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(t)
  }, [copied])

  const Icon = artifactTypeIcon(entry.type)
  const versionOptions = entry.versions.map((_, i) => ({ value: String(i), label: 'Version ' + (i + 1) }))

  const doCopy = async (): Promise<void> => {
    if (await copyText(content)) setCopied(true)
  }
  const doDownload = async (): Promise<void> => {
    const name = slugifyTitle(entry.title) + '.' + extensionForArtifact(entry.type, entry.language)
    await api.saveTextFile(name, content)
  }

  const headerActions = (
    <>
      {previewable && (
        <Tabs size="sm" value={tab} onChange={setTab} tabs={[{ id: 'preview', label: 'Preview' }, { id: 'code', label: 'Code' }]} aria-label="Artifact view" />
      )}
      <IconButton label={copied ? 'Copied' : 'Copy'} icon={copied ? <Check size={15} /> : <Copy size={15} />} onClick={() => void doCopy()} />
      {entryPath && (
        <IconButton
          label="Open in Browser"
          icon={<Globe size={15} />}
          onClick={() => window.dispatchEvent(new CustomEvent('nimbus:open-browser-url', { detail: { url: 'file://' + entryPath } }))}
        />
      )}
      {canDownload && <IconButton label="Download file" icon={<Download size={15} />} onClick={() => void doDownload()} />}
      <IconButton label="Present full screen" icon={<Maximize2 size={15} />} onClick={() => setPresent(true)} />
    </>
  )

  const body: ReactNode = <ArtifactBody entry={entry} content={content} mode={tab} />

  return (
    <aside className="ch-artifact-pane" aria-label={'Artifact: ' + entry.title}>
      <div className="ch-artifact-head">
        <span className="ch-artifact-head-icon"><Icon size={16} /></span>
        <span className="ch-artifact-head-title nb-truncate" title={entry.title}>{entry.title}</span>
        {version && !version.closed && <span className="ch-artifact-live"><Loader2 size={12} className="nb-spin" /> Creating</span>}
        {entry.versions.length > 1 && (
          <span className="ch-artifact-versions">
            <IconButton label="Previous version" icon={<ChevronLeft size={14} />} disabled={idx === 0} onClick={() => onVersion(idx - 1)} />
            <Select size="sm" width={106} value={String(idx)} aria-label="Artifact version" options={versionOptions} onChange={(v) => onVersion(Number(v))} />
            <IconButton label="Next version" icon={<ChevronRight size={14} />} disabled={idx >= entry.versions.length - 1} onClick={() => onVersion(idx + 1)} />
          </span>
        )}
        <span className="nb-spacer" />
        {headerActions}
        <IconButton label="Close artifact" icon={<X size={16} />} onClick={onClose} />
      </div>
      <div className="ch-artifact-body">{body}</div>
      <Modal open={present} onClose={() => setPresent(false)} title={entry.title} width={1180} height={780} headerActions={headerActions}>
        <div className="ch-artifact-present">{body}</div>
      </Modal>
    </aside>
  )
}
/** Shown in a chat with no messages: if the library has an artifact matching this
 *  chat's name, preview it right here (clicking the sidebar chat opens the artifact). */
export function EmptyChatArtifact({ convTitle }: { convTitle: string }) {
  const [match, setMatch] = useState<ArtifactInfo | null>(null)
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    api.artifactsList().then((list) => {
      if (!live) return
      const slug = slugifyTitle(convTitle)
      const base = slug.replace(/-artifact$/, '')
      const hit = list.find((a) =>
        a.id === slug || a.id === base || slug.startsWith(a.id + '-') ||
        slugifyTitle(a.title) === base || slugifyTitle(a.title).startsWith(base)) || null
      setMatch(hit)
      if (hit) {
        api.readTextFile(hit.entry)
          .then((t) => { if (live) setSrc('data:text/html;base64,' + utf8ToBase64(t)) })
          .catch(() => { /* leave spinner-less empty preview */ })
      }
    }).catch(() => { /* no library match */ })
    return () => { live = false }
  }, [convTitle])

  if (!match) return <div className="ch-empty-chat">No messages yet — say hello below.</div>
  const Icon = artifactTypeIcon(match.kind === 'website' || match.kind === 'app' ? 'text/html' : 'text/plain')
  return (
    <div className="ch-empty-artifact">
      <div className="ch-empty-artifact-head">
        <span className="ch-artifact-head-icon"><Icon size={16} /></span>
        <span className="ch-artifact-head-title nb-truncate">{match.title}</span>
        <span className="nb-spacer" />
        <Button
          size="sm"
          icon={<Globe size={14} />}
          onClick={() => window.dispatchEvent(new CustomEvent('nimbus:open-browser-url', { detail: { url: 'file://' + match.entry } }))}
        >
          Open in Browser
        </Button>
      </div>
      {src
        ? <iframe className="ch-empty-artifact-frame" title={match.title} sandbox="allow-scripts allow-modals" src={src} />
        : <div className="ch-empty-chat">Loading preview…</div>}
    </div>
  )
}