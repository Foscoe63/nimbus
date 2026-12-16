import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowUpDown, Ellipsis, FolderOpen, LayoutGrid, List, MessageCircle, MonitorPlay, Palette,
  Globe, LayoutTemplate, Pencil, RotateCw, Search, Share2, Sparkles, Trash2, X
} from 'lucide-react'
import {
  Badge, Button, IconButton, Menu, Modal, SearchInput, Segmented, Tabs, TextField,
  formatRelativeTime, toast, type MenuItem
} from '../common'
import { api } from '../../lib/api'
import type { ArtifactInfo, ArtifactKind, ArtifactTemplateInfo } from '../../lib/types'
import { PageHeader } from './PageHeader'
import { ARTIFACT_CREATE_ORDER, ARTIFACT_KIND_META, customTemplatesForKind, templatePickerItems } from './artifactMeta'
import { copyText } from '../chat/util'
import { injectArtifactBridge, useArtifactBridge } from '../../lib/artifactBridge'

export interface DesignPageProps {
  artifacts: ArtifactInfo[]
  templates: ArtifactTemplateInfo[]
  /** When set, the artifact viewer is shown instead of the list. */
  artifact: ArtifactInfo | null
  onCreate(kind: ArtifactKind, templateId?: string): Promise<void>
  onManageTemplates(): void
  onSaveAsTemplate(a: ArtifactInfo): void
  onOpen(id: string): void
  onCloseArtifact(): void
  onRename(id: string, title: string): void
  onDelete(id: string): void
  onAsk(a: ArtifactInfo): void
}

type DesignTab = 'all' | 'yours' | 'shared'
type SortMode = 'new' | 'old' | 'title'
type LayoutMode = 'grid' | 'list'

const BANNER_KEY = 'nimbus:design-banner-dismissed'

function bannerDismissed(): boolean {
  try { return localStorage.getItem(BANNER_KEY) === '1' } catch { return false }
}

/** Rename dialog shared by the sidebar rows and the Design list. */
export function ArtifactRenameModal(p: { artifact: ArtifactInfo | null; onClose(): void; onRename(id: string, title: string): void }) {
  const [draft, setDraft] = useState('')
  useEffect(() => { setDraft(p.artifact?.title || '') }, [p.artifact])
  const a = p.artifact
  const ok = draft.trim().length > 0 && draft.trim() !== a?.title
  return (
    <Modal
      open={a !== null}
      onClose={p.onClose}
      title="Rename artifact"
      width={420}
      headerActions={undefined}
    >
      <form
        className="np"
        onSubmit={(e) => {
          e.preventDefault()
          if (a && ok) { p.onRename(a.id, draft.trim()); p.onClose() }
        }}
      >
        <TextField label="Title" data-autofocus value={draft} onValueChange={setDraft} maxLength={120} />
        <div className="np-actions">
          <Button type="button" variant="ghost" onClick={p.onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!ok}>Rename</Button>
        </div>
      </form>
    </Modal>
  )
}

function artifactMenu(a: ArtifactInfo, onRename: (a: ArtifactInfo) => void, onDelete: (id: string) => void): MenuItem[] {
  return [
    { id: 'rename', label: 'Rename', icon: <Pencil size={15} />, onSelect: () => onRename(a) },
    { id: 'sep', type: 'separator' },
    { id: 'delete', label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => onDelete(a.id) }
  ]
}

function KindTile({ kind, size = 40 }: { kind: ArtifactKind; size?: number }) {
  const meta = ARTIFACT_KIND_META[kind]
  const Icon = meta.icon
  return (
    <span className="ds-tile" style={{ background: meta.gradient, width: size, height: size }} aria-hidden="true">
      <Icon size={Math.round(size * 0.52)} color="#fff" strokeWidth={1.9} />
    </span>
  )
}

export function DesignPage(p: DesignPageProps) {
  if (p.artifact) {
    return (
      <ArtifactViewer
        artifact={p.artifact}
        onBack={p.onCloseArtifact}
        onRename={p.onRename}
        onDelete={p.onDelete}
        onAsk={p.onAsk}
        onSaveAsTemplate={p.onSaveAsTemplate}
      />
    )
  }
  return <DesignList {...p} />
}

function DesignList(p: DesignPageProps) {
  const [tab, setTab] = useState<DesignTab>('all')
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [sort, setSort] = useState<SortMode>('new')
  const [layout, setLayout] = useState<LayoutMode>('grid')
  const [dismissed, setDismissed] = useState<boolean>(bannerDismissed)
  const [renameTarget, setRenameTarget] = useState<ArtifactInfo | null>(null)
  const [creating, setCreating] = useState<ArtifactKind | null>(null)

  const filtered = useMemo(() => {
    let list = p.artifacts.filter((a) => (tab === 'all' ? true : tab === 'yours' ? a.owner === 'you' : a.owner === 'shared'))
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((a) => a.title.toLowerCase().includes(q))
    const sorted = list.slice()
    if (sort === 'new') sorted.sort((x, y) => y.updatedAt - x.updatedAt)
    else if (sort === 'old') sorted.sort((x, y) => x.updatedAt - y.updatedAt)
    else sorted.sort((x, y) => x.title.localeCompare(y.title))
    return sorted
  }, [p.artifacts, tab, query, sort])

  const dismissBanner = (): void => {
    setDismissed(true)
    try { localStorage.setItem(BANNER_KEY, '1') } catch { /* private mode */ }
  }

  const create = async (kind: ArtifactKind, templateId?: string): Promise<void> => {
    if (creating) return
    setCreating(kind)
    try { await p.onCreate(kind, templateId) } finally { setCreating(null) }
  }

  const sortItems: MenuItem[] = [
    { id: 'new', label: 'Newest first', checked: sort === 'new', onSelect: () => setSort('new') },
    { id: 'old', label: 'Oldest first', checked: sort === 'old', onSelect: () => setSort('old') },
    { id: 'title', label: 'Title A–Z', checked: sort === 'title', onSelect: () => setSort('title') }
  ]

  const emptyText = query.trim()
    ? 'No artifacts match your search.'
    : tab === 'shared' && p.artifacts.length > 0
      ? 'Nothing has been shared with you yet.'
      : 'Your artifacts will be listed here once you create one.'

  return (
    <div className="pg ds">
      <PageHeader
        left={<h1 className="pg-title">Design</h1>}
        right={
          <>
            <IconButton label="Manage templates" icon={<LayoutTemplate size={16} />} onClick={p.onManageTemplates} />
            <IconButton
              label="Search artifacts"
              icon={<Search size={16} />}
              active={searchOpen}
              onClick={() => { setSearchOpen(!searchOpen); if (searchOpen) setQuery('') }}
            />
            <Menu
              placement="bottom-end"
              minWidth={190}
              items={sortItems}
              trigger={(t) => <IconButton label="Sort artifacts" icon={<ArrowUpDown size={16} />} active={sort !== 'new'} {...(t as object)} />}
            />
            <Segmented<LayoutMode>
              size="sm"
              aria-label="Artifact layout"
              value={layout}
              onChange={setLayout}
              options={[
                { value: 'list', icon: <List size={15} />, title: 'List view' },
                { value: 'grid', icon: <LayoutGrid size={15} />, title: 'Grid view' }
              ]}
            />
          </>
        }
      />
      <div className="pg-scroll">
        <div className="pg-body ds-body">
          <div className="ds-toolbar">
            <Tabs<DesignTab>
              size="md"
              value={tab}
              onChange={setTab}
              aria-label="Artifact owner"
              tabs={[
                { id: 'all', label: 'All' },
                { id: 'yours', label: 'Yours' },
                { id: 'shared', label: 'Shared with you' }
              ]}
            />
            {searchOpen && (
              <SearchInput value={query} onChange={setQuery} placeholder="Search artifacts" className="ds-search" autoFocus />
            )}
          </div>

          {!dismissed && (
            <div className="ds-banner" role="note">
              <Sparkles size={18} className="ds-banner-icon" />
              <div className="ds-banner-text">
                <strong>Design lives here now</strong>
                <span>New Slides and Design projects are created as artifacts.</span>
              </div>
              <IconButton label="Dismiss" icon={<X size={16} />} onClick={dismissBanner} />
            </div>
          )}

          <div className="ds-section-label">Make something new</div>
          <div className="ds-create-grid">
            {ARTIFACT_CREATE_ORDER.map((kind) => {
              const meta = ARTIFACT_KIND_META[kind]
              const Icon = meta.icon
              const cardBody = (
                <>
                  <span className="ds-card-top">
                    <Icon size={22} color="#fff" strokeWidth={1.9} />
                    {meta.beta && <Badge variant="neutral" className="ds-beta">Beta</Badge>}
                  </span>
                  <span className="ds-card-label">{creating === kind ? 'Creating…' : meta.label}</span>
                </>
              )
              if (customTemplatesForKind(kind, p.templates).length) {
                return (
                  <Menu
                    key={kind}
                    placement="bottom-start"
                    minWidth={210}
                    items={templatePickerItems(kind, p.templates, (k, templateId) => void create(k, templateId))}
                    trigger={(t) => (
                      <button type="button" className="ds-card" style={{ background: meta.gradient }} disabled={creating !== null} {...t}>
                        {cardBody}
                      </button>
                    )}
                  />
                )
              }
              return (
                <button
                  key={kind}
                  type="button"
                  className="ds-card"
                  style={{ background: meta.gradient }}
                  disabled={creating !== null}
                  onClick={() => void create(kind)}
                >
                  {cardBody}
                </button>
              )
            })}
          </div>

          {filtered.length === 0 ? (
            <div className="ds-empty">
              <Palette size={26} className="nb-muted" />
              <p>{emptyText}</p>
            </div>
          ) : layout === 'grid' ? (
            <div className="ds-grid">
              {filtered.map((a) => (
                <div key={a.id} className="ds-art-card" role="link" tabIndex={0} onClick={() => p.onOpen(a.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter') p.onOpen(a.id) }}>
                  <KindTile kind={a.kind} />
                  <span className="ds-art-main">
                    <span className="ds-art-title nb-truncate">{a.title}</span>
                    <span className="ds-art-meta">{ARTIFACT_KIND_META[a.kind].label} · {formatRelativeTime(a.updatedAt)}</span>
                  </span>
                  <span className="ds-art-more" onClick={(e) => e.stopPropagation()}>
                    <Menu placement="bottom-end" items={artifactMenu(a, setRenameTarget, p.onDelete)}
                      trigger={(t) => <IconButton label="Artifact actions" icon={<Ellipsis size={16} />} tooltip={false} {...(t as object)} />} />
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <ul className="pg-list">
              {filtered.map((a) => (
                <li key={a.id}>
                  <div className="pg-item" role="link" tabIndex={0} onClick={() => p.onOpen(a.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter') p.onOpen(a.id) }}>
                    <span className="pg-item-icon"><KindTile kind={a.kind} size={28} /></span>
                    <span className="pg-item-main">
                      <span className="pg-item-title nb-truncate">{a.title}</span>
                      <span className="pg-item-meta nb-truncate">{ARTIFACT_KIND_META[a.kind].label}{a.owner === 'shared' ? ' · Shared with you' : ''}</span>
                    </span>
                    <span className="pg-item-time">{formatRelativeTime(a.updatedAt)}</span>
                    <span onClick={(e) => e.stopPropagation()}>
                      <Menu placement="bottom-end" items={artifactMenu(a, setRenameTarget, p.onDelete)}
                        trigger={(t) => <IconButton label="Artifact actions" icon={<Ellipsis size={16} />} {...(t as object)} />} />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <ArtifactRenameModal artifact={renameTarget} onClose={() => setRenameTarget(null)} onRename={p.onRename} />
    </div>
  )
}

function toDataUrl(html: string): string {
  const bytes = new TextEncoder().encode(html)
  let bin = ''
  const CH = 8192
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode(...bytes.subarray(i, i + CH))
  return 'data:text/html;base64,' + btoa(bin)
}

function ArtifactViewer(p: {
  artifact: ArtifactInfo
  onBack(): void
  onRename(id: string, title: string): void
  onDelete(id: string): void
  onAsk(a: ArtifactInfo): void
  onSaveAsTemplate(a: ArtifactInfo): void
}) {
  const a = p.artifact
  const [draft, setDraft] = useState(a.title)
  const [html, setHtml] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mode, setMode] = useState<'webview' | 'iframe'>('webview')
  const [reloadNonce, setReloadNonce] = useState(0)
  const stageRef = useRef<HTMLDivElement>(null)
  const wvRef = useRef<HTMLElement | null>(null)

  useEffect(() => { setDraft(a.title) }, [a.id, a.title])

  useEffect(() => {
    let alive = true
    setHtml(null)
    setLoadError(null)
    api.readTextFile(a.entry)
      .then((text) => { if (alive) setHtml(text) })
      .catch((e) => { if (alive) setLoadError((e as Error).message || 'Could not load this artifact.') })
    return () => { alive = false }
  }, [a.id, a.entry, reloadNonce])

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  useArtifactBridge(iframeRef, a.id)
  const dataUrl = useMemo(() => (html === null ? null : toDataUrl(injectArtifactBridge(html))), [html])

  // Webviews are only available when the window enables them; fall back to an iframe if loading fails or stalls.
  useEffect(() => {
    const el = wvRef.current as (HTMLElement & { addEventListener?(t: string, f: () => void): void; removeEventListener?(t: string, f: () => void): void }) | null
    if (!el || mode !== 'webview' || !dataUrl) return
    let loaded = false
    const fin = (): void => { loaded = true }
    const fail = (): void => setMode('iframe')
    el.addEventListener?.('did-finish-load', fin)
    el.addEventListener?.('did-fail-load', fail)
    const t = setTimeout(() => { if (!loaded) setMode('iframe') }, 2500)
    return () => {
      clearTimeout(t)
      el.removeEventListener?.('did-finish-load', fin)
      el.removeEventListener?.('did-fail-load', fail)
    }
  }, [mode, dataUrl, reloadNonce, a.id])

  const commitTitle = (): void => {
    const t = draft.trim()
    if (t && t !== a.title) p.onRename(a.id, t)
    else setDraft(a.title)
  }

  const reload = (): void => {
    setReloadNonce((n) => n + 1)
    const el = wvRef.current as (HTMLElement & { reload?(): void }) | null
    try { el?.reload?.() } catch { /* iframe path reloads via key change */ }
  }

  const present = (): void => {
    const el = stageRef.current
    if (!el) return
    const r = el.requestFullscreen()
    if (r && typeof (r as Promise<void>).catch === 'function') {
      ;(r as Promise<void>).catch(() => toast({ title: 'Could not present fullscreen', kind: 'warning' }))
    }
  }

  const share = async (): Promise<void> => {
    if (await copyText(a.dir)) toast({ title: 'Artifact folder path copied', body: a.dir, kind: 'success', duration: 3000 })
    else toast({ title: 'Could not copy the folder path', body: a.dir, kind: 'warning' })
  }

  const menuItems: MenuItem[] = [
    { id: 'reveal', label: 'Reveal in Finder', icon: <FolderOpen size={15} />, onSelect: () => void api.revealPath(a.dir) },
    { id: 'save-template', label: 'Save as template…', icon: <LayoutTemplate size={15} />, onSelect: () => p.onSaveAsTemplate(a) },
    { id: 'sep', type: 'separator' },
    { id: 'delete', label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => p.onDelete(a.id) }
  ]

  return (
    <div className="av">
      <PageHeader
        left={
          <>
            <IconButton label="Back to Design" icon={<ArrowLeft size={17} />} onClick={p.onBack} />
            <input
              className="av-title-input"
              value={draft}
              aria-label="Artifact title"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                if (e.key === 'Escape') { e.stopPropagation(); setDraft(a.title); (e.target as HTMLInputElement).blur() }
              }}
            />
            <span className="av-kind-tag">{ARTIFACT_KIND_META[a.kind].label}</span>
          </>
        }
        right={
          <>
            {a.kind === 'slides' && (
              <Button size="sm" variant="primary" icon={<MonitorPlay size={14} />} onClick={present}>Present</Button>
            )}
            <IconButton label="Reload preview" icon={<RotateCw size={16} />} onClick={reload} />
            <IconButton label="Open in Browser" icon={<Globe size={16} />} onClick={() => window.dispatchEvent(new CustomEvent('nimbus:open-browser-url', { detail: { url: 'file://' + a.entry } }))} />
            <IconButton label="Share artifact folder" icon={<Share2 size={16} />} onClick={() => void share()} />
            <Menu placement="bottom-end" items={menuItems}
              trigger={(t) => <IconButton label="Artifact actions" icon={<Ellipsis size={17} />} {...(t as object)} />} />
          </>
        }
      />
      <div className="av-body">
        <div className="av-stage" ref={stageRef}>
          {loadError ? (
            <div className="av-error">
              <p>Could not load this artifact.</p>
              <span>{loadError}</span>
              <Button size="sm" icon={<RotateCw size={13} />} onClick={reload}>Try again</Button>
            </div>
          ) : !dataUrl ? (
            <div className="av-loading">Loading preview…</div>
          ) : mode === 'webview' ? (
            createElement('webview' as never, {
              key: a.id + ':' + reloadNonce,
              ref: (el: HTMLElement | null) => { wvRef.current = el },
              src: dataUrl,
              className: 'av-frame'
            })
          ) : (
            <iframe ref={iframeRef} key={a.id + ':' + reloadNonce} className="av-frame" title={a.title} src={dataUrl} sandbox="allow-scripts allow-modals" />
          )}
          {a.kind === 'slides' && dataUrl && !loadError && <div className="av-hint">← → to navigate slides</div>}
        </div>
        <button type="button" className="av-ask" onClick={() => p.onAsk(a)}>
          <MessageCircle size={16} /> Ask Nimbus
        </button>
      </div>
    </div>
  )
}

// Referenced to keep the delete confirmation import tree-shake friendly for callers that pass their own.
