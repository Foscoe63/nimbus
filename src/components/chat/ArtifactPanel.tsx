import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Atom, BarChart3, Check, ChevronLeft, ChevronRight, Code2, Copy, Download, FileText, Globe, Image as ImageIcon, Loader2, Maximize2, X, type LucideIcon } from 'lucide-react'
import { Button, IconButton, Modal, Select, Tabs } from '../common'
import type { ArtifactInfo } from '../../lib/types'
import { api } from '../../lib/api'
import { Markdown } from '../../lib/markdown'
import { extensionForArtifact, previewKind, slugifyTitle, type ArtifactEntry } from '../../lib/antArtifact'
import { injectArtifactBridge, kvIdForEntry, useArtifactBridge } from '../../lib/artifactBridge'
import { copyText } from './util'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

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
    case 'application/vnd.ant.mermaid': return getT()('chat.artifact.typeDiagram')
    case 'application/vnd.ant.react': return 'React'
    case 'application/vnd.ant.code': return getT()('chat.artifact.typeCode')
    case 'application/vnd.ant.recipe': return getT()('chat.artifact.typeRecipe')
    default: return getT()('chat.artifact.typeText')
  }
}

export function ArtifactChip({ entry, versionIdx, creating, onOpen }: {
  entry: ArtifactEntry
  versionIdx: number
  creating: boolean
  onOpen(): void
}) {
  const t = useT()
  const Icon = artifactTypeIcon(entry.type)
  return (
    <button type="button" className="ch-artifact-chip" onClick={onOpen} title={t('chat.artifact.open', { title: entry.title })}>
      <span className="ch-artifact-chip-icon"><Icon size={16} /></span>
      <span className="ch-artifact-chip-main">
        <span className="ch-artifact-chip-title nb-truncate">{entry.title}</span>
        <span className="ch-artifact-chip-meta">
          {creating ? t('chat.artifact.creatingEllipsis') : artifactTypeLabel(entry.type) + (entry.versions.length > 1 ? ' · v' + (versionIdx + 1) : '')}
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

function ArtifactBody({ entry, content, mode, kvId }: { entry: ArtifactEntry; content: string; mode: 'preview' | 'code'; kvId?: string }) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  useArtifactBridge(iframeRef, kvId)
  if (mode === 'preview') {
    const kind = previewKind(entry.type)
    if (kind === 'html') {
      return <iframe ref={iframeRef} className="ch-artifact-frame" title={entry.title} sandbox="allow-scripts allow-modals allow-downloads" srcDoc={injectArtifactBridge(content)} />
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
  const t = useT()
  const kvId = kvIdForEntry(entryPath) || 'chat-' + entry.id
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
  const versionOptions = entry.versions.map((_, i) => ({ value: String(i), label: t('chat.artifact.version', { n: i + 1 }) }))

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
        <Tabs size="sm" value={tab} onChange={setTab} tabs={[{ id: 'preview', label: t('chat.artifact.tabPreview') }, { id: 'code', label: t('chat.artifact.tabCode') }]} aria-label={t('chat.artifact.viewAria')} />
      )}
      <IconButton label={copied ? t('chat.artifact.copied') : t('chat.artifact.copy')} icon={copied ? <Check size={15} /> : <Copy size={15} />} onClick={() => void doCopy()} />
      {entryPath && (
        <IconButton
          label={t('chat.artifact.openInBrowser')}
          icon={<Globe size={15} />}
          onClick={() => window.dispatchEvent(new CustomEvent('nimbus:open-browser-url', { detail: { url: 'file://' + entryPath } }))}
        />
      )}
      {canDownload && <IconButton label={t('chat.artifact.downloadFile')} icon={<Download size={15} />} onClick={() => void doDownload()} />}
      <IconButton label={t('chat.artifact.presentFullScreen')} icon={<Maximize2 size={15} />} onClick={() => setPresent(true)} />
    </>
  )

  const body: ReactNode = <ArtifactBody entry={entry} content={content} mode={tab} kvId={kvId} />

  return (
    <aside className="ch-artifact-pane" aria-label={t('chat.artifact.paneAria', { title: entry.title })}>
      <div className="ch-artifact-head">
        <span className="ch-artifact-head-icon"><Icon size={16} /></span>
        <span className="ch-artifact-head-title nb-truncate" title={entry.title}>{entry.title}</span>
        {version && !version.closed && <span className="ch-artifact-live"><Loader2 size={12} className="nb-spin" /> {t('chat.artifact.creating')}</span>}
        {entry.versions.length > 1 && (
          <span className="ch-artifact-versions">
            <IconButton label={t('chat.artifact.previousVersion')} icon={<ChevronLeft size={14} />} disabled={idx === 0} onClick={() => onVersion(idx - 1)} />
            <Select size="sm" width={106} value={String(idx)} aria-label={t('chat.artifact.versionAria')} options={versionOptions} onChange={(v) => onVersion(Number(v))} />
            <IconButton label={t('chat.artifact.nextVersion')} icon={<ChevronRight size={14} />} disabled={idx >= entry.versions.length - 1} onClick={() => onVersion(idx + 1)} />
          </span>
        )}
        <span className="nb-spacer" />
        {headerActions}
        <IconButton label={t('chat.artifact.close')} icon={<X size={16} />} onClick={onClose} />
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
export function EmptyChatArtifact({ convTitle, hasAssistant }: { convTitle: string; hasAssistant: boolean }) {
  const artCtx = useContext(ChatArtifactsContext)
  const [match, setMatch] = useState<ArtifactInfo | null>(null)
  const [src, setSrc] = useState<string | null>(null)
  const t = useT()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  useArtifactBridge(iframeRef, match ? kvIdForEntry(match.entry) : undefined)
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
          .then((t) => { if (live) setSrc('data:text/html;base64,' + utf8ToBase64(injectArtifactBridge(t))) })
          .catch(() => { /* leave spinner-less empty preview */ })
      }
    }).catch(() => { /* no library match */ })
    return () => { live = false }
  }, [convTitle])

  if (!match) return hasAssistant ? null : <div className="ch-empty-artifact">{t('chat.artifact.noMessages')}</div>
  // Already shown as an inline chip in this thread? Don't duplicate it.
  const libIds = [match.id, match.id.replace(/^chat-/, '')]
  if (artCtx && libIds.some((id) => artCtx.registry.has(id))) return null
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
          {t('chat.artifact.openInBrowser')}
        </Button>
      </div>
      {src
        ? <iframe ref={iframeRef} className="ch-empty-artifact-frame" title={match.title} sandbox="allow-scripts allow-modals allow-downloads" src={src} />
        : <div className="ch-empty-chat">{t('chat.artifact.loadingPreview')}</div>}
    </div>
  )
}