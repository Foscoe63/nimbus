import { createElement, useEffect, useMemo, useRef, useState } from 'react'
import {
  AppWindow, ArrowLeft, ArrowUpDown, Ellipsis, Eye, FileDown, FolderOpen, LayoutGrid, List, MessageCircle, MessageSquarePlus, MonitorPlay, Palette,
  Globe, LayoutTemplate, Pencil, RotateCw, Search, Share2, Sparkles, Trash2, Upload, X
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
import { CommentsPanel, DesignEditor, SlidesEditor } from './ArtifactStudio'
import {
  designFromProjectFiles, designToProjectFiles, exportProjectBundle, importProjectBundle, normalizeComments, normalizeDesignDoc, normalizeSlidesDoc,
  parseDesignHtml, parseSlidesHtml, renderDesignHtml, renderSlidesHtml, slidesFromProjectFiles, slidesToProjectFiles,
  type ArtifactComment, type CommentAnchor, type DesignDoc, type SlidesDoc
} from '../../../shared/artifactStudio'
import { hasProjectFilesApi, pickProjectBundleFile, projectFilesRead, projectFilesWrite } from '../../lib/projectFilesApi'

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
  onAsk(a: ArtifactInfo, comment?: string): void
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
  onAsk(a: ArtifactInfo, comment?: string): void
  onSaveAsTemplate(a: ArtifactInfo): void
}) {
  const a = p.artifact
  const [draft, setDraft] = useState(a.title)
  const [html, setHtml] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mode, setMode] = useState<'webview' | 'iframe'>('webview')
  const [reloadNonce, setReloadNonce] = useState(0)
  const [studioMode, setStudioMode] = useState<'preview' | 'edit'>('preview')
  const [slidesDoc, setSlidesDoc] = useState<SlidesDoc | null>(null)
  const [designDoc, setDesignDoc] = useState<DesignDoc | null>(null)
  const [comments, setComments] = useState<ArtifactComment[]>([])
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [pendingAnchor, setPendingAnchor] = useState<CommentAnchor | null>(null)
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null)
  const [activeSlide, setActiveSlide] = useState(0)
  const [activeBoard, setActiveBoard] = useState(0)
  const [activeEl, setActiveEl] = useState<string | null>(null)
  const [apps, setApps] = useState<{ artifactId: string; title: string; appPath: string }[]>([])
  const saveTimer = useRef<number | null>(null)
  const installedApp = apps.find((x) => x.artifactId === a.id) || null
  const stageRef = useRef<HTMLDivElement>(null)
  const wvRef = useRef<HTMLElement | null>(null)

  useEffect(() => { setDraft(a.title) }, [a.id, a.title])

  const syncProjectFiles = async (which: 'slides' | 'design', doc: SlidesDoc | DesignDoc, quiet = true): Promise<boolean> => {
    try {
      const files = which === 'slides' ? slidesToProjectFiles(doc as SlidesDoc, a.title) : designToProjectFiles(doc as DesignDoc, a.title)
      const r = await projectFilesWrite(a.id, files)
      if (!r.ok && !quiet) toast({ title: 'Could not save project files', body: r.error || 'Project files are unavailable.', kind: 'warning' })
      return r.ok
    } catch (e) {
      if (!quiet) toast({ title: 'Could not save project files', body: (e as Error).message || 'Please try again.', kind: 'warning' })
      return false
    }
  }

  const loadStudioDoc = (text: string, live: () => boolean): void => {
    if (a.kind === 'slides') {
      Promise.all([api.artifactReadExtra(a.id, 'slides.json'), projectFilesRead(a.id)]).then(([j, proj]) => {
        if (!live()) return
        let raw: unknown = null
        if (j) { try { raw = JSON.parse(j) } catch { raw = null } }
        if (!raw && proj.files['project/deck.json']) {
          try { raw = slidesFromProjectFiles(proj.files, a.title) } catch { raw = null }
        }
        if (!raw) raw = parseSlidesHtml(text)
        const doc = normalizeSlidesDoc(raw, a.title)
        setSlidesDoc(doc)
        if (!Object.keys(proj.files).length) void syncProjectFiles('slides', doc)
      }).catch(() => {
        if (!live()) return
        const doc = normalizeSlidesDoc(parseSlidesHtml(text), a.title)
        setSlidesDoc(doc)
        void syncProjectFiles('slides', doc)
      })
    }
    if (a.kind === 'design') {
      Promise.all([api.artifactReadExtra(a.id, 'design.json'), projectFilesRead(a.id)]).then(([j, proj]) => {
        if (!live()) return
        let raw: unknown = null
        if (j) { try { raw = JSON.parse(j) } catch { raw = null } }
        if (!raw && proj.files['project/canvas.json']) {
          try { raw = designFromProjectFiles(proj.files) } catch { raw = null }
        }
        if (!raw) raw = parseDesignHtml(text)
        const doc = normalizeDesignDoc(raw)
        setDesignDoc(doc)
        if (!Object.keys(proj.files).length) void syncProjectFiles('design', doc)
      }).catch(() => {
        if (!live()) return
        const doc = normalizeDesignDoc(parseDesignHtml(text))
        setDesignDoc(doc)
        void syncProjectFiles('design', doc)
      })
    }
  }

  useEffect(() => {
    let alive = true
    setHtml(null)
    setLoadError(null)
    setStudioMode('preview')
    setPendingAnchor(null)
    setSelectedCommentId(null)
    setSlidesDoc(null)
    setDesignDoc(null)
    setComments([])
    setActiveSlide(0)
    setActiveBoard(0)
    setActiveEl(null)
    const live = (): boolean => alive
    api.readTextFile(a.entry)
      .then((text) => {
        if (!alive) return
        setHtml(text)
        loadStudioDoc(text, live)
      })
      .catch((e) => { if (alive) setLoadError((e as Error).message || 'Could not load this artifact.') })
    api.artifactReadExtra(a.id, 'comments.json').then((j) => {
      if (!alive) return
      let raw: unknown = null
      if (j) { try { raw = JSON.parse(j) } catch { raw = null } }
      setComments(normalizeComments(raw))
    }).catch(() => { /* no comments yet */ })
    api.artifactAppsList().then((l) => { if (alive) setApps(l) }).catch(() => { /* none */ })
    return () => { alive = false }
  }, [a.id, a.entry, reloadNonce, a.kind, a.title])

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  useArtifactBridge(iframeRef, a.id, (d) => {
    if (d.type === 'selection' && typeof d.text === 'string' && d.text.trim()) {
      setPendingAnchor({ text: d.text.trim().slice(0, 300), selector: typeof d.selector === 'string' && d.selector ? d.selector : undefined })
    }
  })
  useEffect(() => { if (commentsOpen) setMode('iframe') }, [commentsOpen])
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

  const saveStudio = (which: 'slides' | 'design', doc: SlidesDoc | DesignDoc): void => {
    if (which === 'slides') setSlidesDoc(doc as SlidesDoc)
    else setDesignDoc(doc as DesignDoc)
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      void (async () => {
        try {
          const nextHtml = which === 'slides' ? renderSlidesHtml(doc as SlidesDoc, a.title) : renderDesignHtml(doc as DesignDoc, a.title)
          await api.artifactWriteExtra(a.id, which === 'slides' ? 'slides.json' : 'design.json', JSON.stringify(doc))
          await api.artifactWriteExtra(a.id, 'index.html', nextHtml)
          setHtml(nextHtml)
          await syncProjectFiles(which, doc)
        } catch (e) { toast({ title: 'Could not save the artifact', body: (e as Error).message || 'Please try again.', kind: 'error' }) }
      })()
    }, 600)
  }
  const exportProject = async (): Promise<void> => {
    try {
      const kind = a.kind === 'slides' ? 'slides' : 'design'
      const doc = kind === 'slides' ? slidesDoc : designDoc
      if (!doc) { toast({ title: 'Nothing to export yet', body: 'Open the artifact and let it finish loading first.', kind: 'warning' }); return }
      const files = kind === 'slides' ? slidesToProjectFiles(doc as SlidesDoc, a.title) : designToProjectFiles(doc as DesignDoc, a.title)
      const written = await projectFilesWrite(a.id, files)
      const bundle = exportProjectBundle(kind, doc, a.title)
      const slug = (a.title || kind).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || kind
      const savedPath = await api.saveTextFile(slug + '.nimbus-project.json', bundle)
      if (savedPath) {
        toast({ title: 'Project exported', body: savedPath + (written.ok ? ' · ' + written.files.length + ' project files saved' : ''), kind: 'success', duration: 4000 })
      } else if (written.ok) {
        toast({ title: 'Project files saved', body: written.files.length + ' files written to the artifact project folder', kind: 'success', duration: 3500 })
      } else if (written.error) {
        toast({ title: 'Could not save project files', body: written.error, kind: 'warning' })
      }
    } catch (e) { toast({ title: 'Could not export project', body: (e as Error).message || 'Please try again.', kind: 'error' }) }
  }
  const importProject = async (): Promise<void> => {
    try {
      let content = ''
      let name = ''
      const picked = await pickProjectBundleFile()
      if (picked) { content = picked.content; name = picked.name }
      else if (!hasProjectFilesApi() || typeof (window as any).nimbus?.artifactProjectFilesPick !== 'function') {
        const r = await api.pickFiles({})
        const f = (r || []).find((x) => x.kind === 'text' && /.json$/i.test(x.name || ''))
        if (f) { content = f.data; name = f.name }
      }
      if (!content) return
      const parsed = importProjectBundle(content)
      if (!parsed) {
        toast({ title: 'Not a Nimbus project bundle', body: 'Choose a .nimbus-project.json exported from Nimbus Slides or Design.', kind: 'error' })
        return
      }
      if (parsed.kind !== a.kind) {
        toast({ title: 'Wrong project type', body: 'This bundle is for ' + parsed.kind + ' but the open artifact is ' + a.kind + '.', kind: 'warning' })
        return
      }
      if (parsed.kind === 'slides') {
        const next = normalizeSlidesDoc(parsed.doc, a.title || parsed.title)
        setSlidesDoc(next)
        setActiveSlide(0)
        saveStudio('slides', next)
      } else {
        const next = normalizeDesignDoc(parsed.doc)
        setDesignDoc(next)
        setActiveBoard(0)
        setActiveEl(null)
        saveStudio('design', next)
      }
      toast({ title: 'Project imported', body: name + ' · ' + Object.keys(parsed.files).length + ' project files', kind: 'success', duration: 3500 })
    } catch (e) { toast({ title: 'Could not import project', body: (e as Error).message || 'Please try again.', kind: 'error' }) }
  }
  const persistComments = (next: ArtifactComment[]): void => {
    setComments(next)
    void api.artifactWriteExtra(a.id, 'comments.json', JSON.stringify(next)).catch((e) => toast({ title: 'Could not save comments', body: (e as Error).message || 'Please try again.', kind: 'error' }))
  }
  const exportArtifact = async (as: 'pdf' | 'pptx'): Promise<void> => {
    try {
      const r = as === 'pdf' ? await api.artifactExportPdf(a.id) : await api.artifactExportPptx(a.id, slidesDoc || undefined)
      if (r.saved) toast({ title: 'Exported', body: r.path || '', kind: 'success', duration: 3500 })
      else if (r.error) toast({ title: 'Export failed', body: r.error, kind: 'error' })
    } catch (e) { toast({ title: 'Export failed', body: (e as Error).message || 'Please try again.', kind: 'error' }) }
  }
  const installApp = async (): Promise<void> => {
    try {
      const rec = await api.artifactAppInstall(a.id)
      setApps(await api.artifactAppsList())
      toast({ title: 'App installed', body: rec.appPath, kind: 'success', duration: 4000 })
    } catch (e) { toast({ title: 'Could not install app', body: (e as Error).message || 'Please try again.', kind: 'error' }) }
  }
  const uninstallApp = async (): Promise<void> => {
    try { await api.artifactAppUninstall(a.id); setApps(await api.artifactAppsList()); toast({ title: 'App removed', kind: 'success', duration: 2500 }) }
    catch (e) { toast({ title: 'Could not remove app', body: (e as Error).message || 'Please try again.', kind: 'error' }) }
  }
  const selectComment = (c: ArtifactComment): void => {
    setSelectedCommentId(c.id)
    const an = c.anchor
    if (!an) return
    if (studioMode === 'edit') {
      if (an.slide !== undefined) setActiveSlide(an.slide)
      if (an.elementId) setActiveEl(an.elementId)
      return
    }
    if (an.selector) {
      if (mode === 'webview') setMode('iframe')
      window.setTimeout(() => { try { iframeRef.current?.contentWindow?.postMessage({ __nimbusArtifact: true, type: 'highlight', selector: an.selector }, '*') } catch { /* frame gone */ } }, 80)
    } else if (an.slide !== undefined) {
      setActiveSlide(an.slide)
      toast({ title: 'Comment is on slide ' + (an.slide + 1), kind: 'info', duration: 2000 })
    }
  }
  const menuItems: MenuItem[] = [
    { id: 'export-pdf', label: 'Export as PDF…', icon: <FileDown size={15} />, onSelect: () => void exportArtifact('pdf') },
    ...(a.kind === 'slides' ? [{ id: 'export-pptx', label: 'Export as PPTX…', icon: <FileDown size={15} />, onSelect: () => void exportArtifact('pptx') }] : []),
    ...(a.kind === 'slides' || a.kind === 'design' ? [
      { id: 'export-project', label: 'Export project (files + bundle)…', icon: <FileDown size={15} />, onSelect: () => void exportProject() },
      { id: 'import-project', label: 'Import project…', icon: <Upload size={15} />, onSelect: () => void importProject() }
    ] : []),
    { id: 'sep1', type: 'separator' as const },
    installedApp
      ? { id: 'uninstall-app', label: 'Uninstall App', icon: <AppWindow size={15} />, onSelect: () => void uninstallApp() }
      : { id: 'install-app', label: 'Install as App', icon: <AppWindow size={15} />, onSelect: () => void installApp() },
    ...(installedApp ? [{ id: 'reveal-app', label: 'Show Installed App in Finder', icon: <FolderOpen size={15} />, onSelect: () => void api.revealPath(installedApp.appPath) }] : []),
    { id: 'reveal', label: 'Reveal in Finder', icon: <FolderOpen size={15} />, onSelect: () => void api.revealPath(a.dir) },
    { id: 'save-template', label: 'Save as template…', icon: <LayoutTemplate size={15} />, onSelect: () => p.onSaveAsTemplate(a) },
    { id: 'sep2', type: 'separator' as const },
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
            {(a.kind === 'slides' || a.kind === 'design') && (
              <Button size="sm" icon={studioMode === 'edit' ? <Eye size={14} /> : <Pencil size={14} />} onClick={() => setStudioMode(studioMode === 'edit' ? 'preview' : 'edit')}>
                {studioMode === 'edit' ? 'Preview' : 'Edit'}
              </Button>
            )}
            {(a.kind === 'slides' || a.kind === 'design') && (
              <>
                <IconButton label="Export project files + bundle" icon={<FileDown size={16} />} onClick={() => void exportProject()} />
                <IconButton label="Import project bundle" icon={<Upload size={16} />} onClick={() => void importProject()} />
              </>
            )}
            <IconButton label={comments.length ? 'Comments (' + comments.length + ')' : 'Comments'} icon={<MessageSquarePlus size={16} />} active={commentsOpen} onClick={() => setCommentsOpen((v) => !v)} />
            <IconButton label="Reload preview" icon={<RotateCw size={16} />} onClick={reload} />
            <IconButton label="Open in Browser" icon={<Globe size={16} />} onClick={() => window.dispatchEvent(new CustomEvent('nimbus:open-browser-url', { detail: { url: 'file://' + a.entry } }))} />
            <IconButton label="Share artifact folder" icon={<Share2 size={16} />} onClick={() => void share()} />
            <Menu placement="bottom-end" items={menuItems}
              trigger={(t) => <IconButton label="Artifact actions" icon={<Ellipsis size={17} />} {...(t as object)} />} />
          </>
        }
      />
      <div className="av-body">
        <div className="av-workspace">
          <div className="av-stage" ref={stageRef}>
            {studioMode === 'edit' && a.kind === 'slides' && slidesDoc ? (
              <SlidesEditor doc={slidesDoc} onChange={(d) => saveStudio('slides', d)} active={activeSlide} onActive={setActiveSlide} />
            ) : studioMode === 'edit' && a.kind === 'design' && designDoc ? (
              <DesignEditor doc={designDoc} onChange={(d) => saveStudio('design', d)} activeBoard={activeBoard} onActiveBoard={setActiveBoard} selectedEl={activeEl} onSelectEl={setActiveEl} />
            ) : loadError ? (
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
            {a.kind === 'slides' && dataUrl && !loadError && studioMode === 'preview' && <div className="av-hint">← → to navigate slides</div>}
          </div>
          {commentsOpen && (
            <CommentsPanel
              comments={comments}
              onChange={persistComments}
              selectedId={selectedCommentId}
              onSelect={selectComment}
              pendingAnchor={pendingAnchor ?? (studioMode === 'edit' && a.kind === 'slides' && slidesDoc ? { slide: activeSlide } : studioMode === 'edit' && a.kind === 'design' && designDoc && activeEl ? { elementId: activeEl } : null)}
              onClearAnchor={() => setPendingAnchor(null)}
              onAsk={(c) => p.onAsk(a, 'Please address this comment' + (c.anchor?.text ? ' on "' + c.anchor.text + '"' : '') + ': ' + c.body)}
            />
          )}
        </div>
        {studioMode === 'preview' && (
          <button type="button" className="av-ask" onClick={() => p.onAsk(a)}>
            <MessageCircle size={16} /> Ask Nimbus
          </button>
        )}
      </div>
    </div>
  )
}

// Referenced to keep the delete confirmation import tree-shake friendly for callers that pass their own.
