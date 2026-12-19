import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import hljs from 'highlight.js/lib/common'
import { BookOpen, ChevronDown, ChevronRight, Copy, Eye, EyeOff, File as FileIcon, FileSpreadsheet, FileText, Folder, FolderOpen, Image as ImageIcon, ListCollapse, MoreHorizontal, Presentation, RefreshCw } from 'lucide-react'
import { Button, EmptyState, IconButton, Menu, MenuSurface, SearchInput, Spinner, pointRect } from '../common'
import { api } from '../../lib/api'
import type { FsEntry } from '../../lib/types'
import { basename, copyText, fmtTokens, isHtmlPath, langFor } from './util'
import { useT } from '../../lib/i18n/useT'
import './filePreview.css'

const SKIP_CRAWL = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next', '.cache', 'target', '__pycache__', '.venv', 'venv'])

function sortEntries(es: FsEntry[]): FsEntry[] {
  return es.slice().sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.isDir ? -1 : 1))
}

interface NodeProps {
  entry: FsEntry
  depth: number
  cache: Map<string, FsEntry[] | 'loading' | 'error'>
  open: Set<string>
  toggle(p: string): void
  onOpenFile(p: string): void
  showHidden: boolean
  rev: number
  onMenu(e: FsEntry, x: number, y: number): void
}

const Node = memo(function Node({ entry, depth, cache, open, toggle, onOpenFile, showHidden, rev, onMenu }: NodeProps) {
  const t = useT()
  const isOpen = entry.isDir && open.has(entry.path)
  const kids = isOpen ? cache.get(entry.path) : undefined
  return (
    <>
      <div
        className="cd-tree-row"
        style={{ paddingLeft: 8 + depth * 14 }}
        role="treeitem"
        aria-expanded={entry.isDir ? isOpen : undefined}
        tabIndex={0}
        onClick={() => (entry.isDir ? toggle(entry.path) : onOpenFile(entry.path))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); entry.isDir ? toggle(entry.path) : onOpenFile(entry.path) }
          if (e.key === 'ArrowRight' && entry.isDir && !isOpen) toggle(entry.path)
          if (e.key === 'ArrowLeft' && entry.isDir && isOpen) toggle(entry.path)
        }}
        onContextMenu={(e) => { e.preventDefault(); onMenu(entry, e.clientX, e.clientY) }}
        title={entry.path}
      >
        {entry.isDir ? (isOpen ? <ChevronDown size={14} className="cd-tree-chev" /> : <ChevronRight size={14} className="cd-tree-chev" />) : <span className="cd-tree-chev" />}
        {entry.isDir ? (isOpen ? <FolderOpen size={14} className="cd-tree-ico" /> : <Folder size={14} className="cd-tree-ico" />) : <FileIcon size={14} className="cd-tree-ico" />}
        <span className="cd-tree-name">{entry.name}</span>
      </div>
      {isOpen && kids === 'loading' && <div className="cd-tree-msg" style={{ paddingLeft: 36 + depth * 14 }}><Spinner size={12} /></div>}
      {isOpen && kids === 'error' && <div className="cd-tree-msg" style={{ paddingLeft: 36 + depth * 14 }}>{t('code.files.cantReadFolder')}</div>}
      {isOpen && Array.isArray(kids) && (
        <>
          {kids.filter((k) => showHidden || !k.name.startsWith('.')).map((k) => (
            <Node key={k.path} entry={k} depth={depth + 1} cache={cache} open={open} toggle={toggle} onOpenFile={onOpenFile} showHidden={showHidden} rev={rev} onMenu={onMenu} />
          ))}
          {kids.length === 0 && <div className="cd-tree-msg" style={{ paddingLeft: 36 + depth * 14 }}>{t('code.files.empty')}</div>}
        </>
      )}
    </>
  )
})

export function FilesPane({ cwd, onOpenFile, active, onPreview }: { cwd: string; onOpenFile(path: string): void; active: boolean; onPreview?(path: string): void }) {
  const t = useT()
  const cache = useRef(new Map<string, FsEntry[] | 'loading' | 'error'>())
  const [rev, setRev] = useState(0)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [found, setFound] = useState<FsEntry[] | null>(null)
  const [crawling, setCrawling] = useState(false)
  const [ctx, setCtx] = useState<{ e: FsEntry; x: number; y: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const bump = (): void => setRev((n) => n + 1)

  const load = useCallback(async (dir: string, force = false): Promise<void> => {
    if (!force && Array.isArray(cache.current.get(dir))) return
    cache.current.set(dir, 'loading'); bump()
    try { cache.current.set(dir, sortEntries(await api.listDir(dir))) } catch { cache.current.set(dir, 'error') }
    bump()
  }, [])
  useEffect(() => { cache.current.clear(); setOpen(new Set()); setFilter(''); setFound(null); if (cwd) void load(cwd, true) }, [cwd, load])

  const toggle = useCallback((p: string) => {
    setOpen((s) => {
      const n = new Set(s)
      if (n.has(p)) n.delete(p); else { n.add(p); void load(p) }
      return n
    })
  }, [load])

  // filter / crawl
  useEffect(() => {
    const q = filter.trim().toLowerCase()
    if (!q) { setFound(null); return }
    let dead = false
    setCrawling(true)
    const t = setTimeout(async () => {
      const out: FsEntry[] = []
      const queue: Array<{ dir: string; depth: number }> = [{ dir: cwd, depth: 0 }]
      let visited = 0
      while (queue.length && out.length < 200 && visited < 400 && !dead) {
        const { dir, depth } = queue.shift()!
        visited++
        let list = cache.current.get(dir)
        if (!Array.isArray(list)) {
          try { list = sortEntries(await api.listDir(dir)); cache.current.set(dir, list) } catch { continue }
        }
        for (const e of list as FsEntry[]) {
          if (!showHidden && e.name.startsWith('.')) continue
          if (e.name.toLowerCase().includes(q)) out.push(e)
          if (e.isDir && depth < 6 && !SKIP_CRAWL.has(e.name)) queue.push({ dir: e.path, depth: depth + 1 })
        }
      }
      if (!dead) { setFound(out); setCrawling(false) }
    }, 180)
    return () => { dead = true; clearTimeout(t) }
  }, [filter, cwd, showHidden])

  useEffect(() => {
    if (!active) return
    const on = (e: KeyboardEvent): void => {
      if (e.key === '/' && !(e.target as HTMLElement)?.closest('input,textarea,[contenteditable]') && document.activeElement?.closest('.cd-files')) { e.preventDefault(); input.current?.focus() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [active])

  const root = cache.current.get(cwd)
  const rootList = Array.isArray(root) ? root.filter((k) => showHidden || !k.name.startsWith('.')) : []

  return (
    <div className="cd-pane-body cd-files">
      <div className="cd-pane-tools is-right">
        <IconButton label={t('code.files.collapseAll')} icon={<ListCollapse size={15} />} onClick={() => setOpen(new Set())} />
        <IconButton label={showHidden ? t('code.files.hideHidden') : t('code.files.showHidden')} active={showHidden} icon={showHidden ? <Eye size={15} /> : <EyeOff size={15} />} onClick={() => setShowHidden(!showHidden)} />
        <Menu
          placement="bottom-end"
          items={[
            { id: 'reveal', label: t('code.files.revealInFinder'), onSelect: () => void api.revealPath(cwd) },
            { id: 'copy', label: t('code.files.copyPath'), icon: <Copy size={14} />, onSelect: () => copyText(cwd) },
            { id: 'refresh', label: t('code.files.refresh'), icon: <RefreshCw size={14} />, onSelect: () => { cache.current.clear(); void load(cwd, true); open.forEach((d) => void load(d, true)) } }
          ]}
          trigger={(tp) => <IconButton label={t('code.files.more')} icon={<MoreHorizontal size={15} />} {...tp} />}
        />
      </div>
      <div className="cd-files-search">
        <SearchInput variant="outlined" inputRef={input} value={filter} onChange={setFilter} placeholder={t('code.files.filterPlaceholder')} aria-label={t('code.files.filterAria')} />
      </div>
      <div className="cd-pane-scroll" role="tree" aria-label={t('code.files.filesAria')}>
        {!cwd && <EmptyState compact title={t('code.files.noFolder')} description={t('code.files.noFolderDesc')} />}
        {cwd && filter.trim() ? (
          <>
            {crawling && !found && <div className="cd-pane-loading"><Spinner /></div>}
            {found && found.length === 0 && <EmptyState compact title={t('code.files.noMatches')} description={t('code.files.nothingNamed', { name: filter.trim() })} />}
            {found?.map((e) => (
              <div key={e.path} className="cd-tree-row" tabIndex={0} role="treeitem" onClick={() => (e.isDir ? (setFilter(''), toggle(e.path)) : onOpenFile(e.path))} onKeyDown={(k) => { if (k.key === 'Enter') (e.isDir ? (setFilter(''), toggle(e.path)) : onOpenFile(e.path)) }} title={e.path} style={{ paddingLeft: 8 }}>
                {e.isDir ? <Folder size={14} className="cd-tree-ico" /> : <FileIcon size={14} className="cd-tree-ico" />}
                <span className="cd-tree-name">{e.name}</span>
                <span className="cd-tree-rel">{e.path.replace(cwd, '').replace(/^\//, '').replace(/[^/]+$/, '')}</span>
              </div>
            ))}
          </>
        ) : (
          cwd && (
            <>
              {root === 'loading' || root === undefined ? <div className="cd-pane-loading"><Spinner /></div> : null}
              {root === 'error' && <EmptyState compact title={t('code.files.cantReadFolder')} description={cwd} />}
              {rootList.map((e) => (
                <Node key={e.path} entry={e} depth={0} cache={cache.current} open={open} toggle={toggle} onOpenFile={onOpenFile} showHidden={showHidden} rev={rev} onMenu={(en, x, y) => setCtx({ e: en, x, y })} />
              ))}
              {Array.isArray(root) && rootList.length === 0 && <EmptyState compact title={t('code.files.emptyFolder')} />}
            </>
          )
        )}
      </div>
      {ctx && (
        <FileCtx entry={ctx.e} x={ctx.x} y={ctx.y} onClose={() => setCtx(null)} onOpen={() => (ctx.e.isDir ? toggle(ctx.e.path) : onOpenFile(ctx.e.path))} onPreview={onPreview ? () => onPreview(ctx.e.path) : undefined} />
      )}
    </div>
  )
}

function FileCtx({ entry, x, y, onClose, onOpen, onPreview }: { entry: FsEntry; x: number; y: number; onClose(): void; onOpen(): void; onPreview?: () => void }) {
  const t = useT()
  return (
    <MenuSurface
      open
      anchorRect={pointRect(x, y)}
      onClose={onClose}
      gap={2}
      items={[
        { id: 'open', label: entry.isDir ? t('code.files.expandCollapse') : t('code.files.open'), onSelect: onOpen },
        ...(onPreview && !entry.isDir && isHtmlPath(entry.path) ? [{ id: 'preview', label: t('code.files.preview'), onSelect: onPreview }] : []),
        { id: 'reveal', label: t('code.files.revealInFinder'), onSelect: () => void api.revealPath(entry.path) },
        { id: 'copy', label: t('code.files.copyPath'), onSelect: () => copyText(entry.path) }
      ]}
    />
  )
}

// ---------- read-only viewer ----------
type PreviewKind = 'text' | 'image' | 'pdf' | 'office'

const PREVIEW_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])
const PREVIEW_OFFICE: Record<string, { labelKey: string; detailKey: string; Icon: typeof FileText }> = {
  '.docx': { labelKey: 'code.files.officeWord', detailKey: 'code.files.officeWordDetail', Icon: FileText },
  '.pptx': { labelKey: 'code.files.officePptx', detailKey: 'code.files.officePptxDetail', Icon: Presentation },
  '.xlsx': { labelKey: 'code.files.officeXlsx', detailKey: 'code.files.officeXlsxDetail', Icon: FileSpreadsheet },
  '.epub': { labelKey: 'code.files.officeEpub', detailKey: 'code.files.officeEpubDetail', Icon: BookOpen }
}

function extOf(p: string): string {
  const name = basename(p)
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i).toLowerCase() : ''
}

function previewKindFor(p: string): PreviewKind {
  const ext = extOf(p)
  if (PREVIEW_IMAGE_EXT.has(ext)) return 'image'
  if (ext === '.pdf') return 'pdf'
  if (PREVIEW_OFFICE[ext]) return 'office'
  return 'text'
}

/** Encode a local path as a file:// URL, escaping each segment (spaces, #, ?, %, non-ASCII) and keeping slashes / drive letters. */
export function fileUrlForPath(p: string): string {
  const norm = String(p || '').replace(/\\/g, '/')
  const hasDrive = /^[A-Za-z]:\//.test(norm)
  const encoded = norm.split('/').map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg))).join('/')
  if (hasDrive) return 'file:///' + encoded
  return 'file://' + (encoded.startsWith('/') ? encoded : '/' + encoded)
}

export function FileViewer({ path, onPreview }: { path: string; onPreview?(path: string): void }) {
  const t = useT()
  const kind = useMemo(() => previewKindFor(path), [path])
  const ext = useMemo(() => extOf(path), [path])
  const fileName = basename(path)
  const fileUrl = useMemo(() => (kind === 'image' || kind === 'pdf' ? fileUrlForPath(path) : ''), [path, kind])
  const office = kind === 'office' ? PREVIEW_OFFICE[ext] : null
  const [text, setText] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [mediaState, setMediaState] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    setMediaState('loading')
    if (kind !== 'text') { setText(null); setErr(null); return }
    let dead = false
    setText(null); setErr(null)
    api.readTextFile(path, 800_000).then((t) => { if (!dead) setText(t) }).catch((e) => { if (!dead) setErr(String(e?.message || e)) })
    return () => { dead = true }
  }, [path, kind])

  // Don't leave the PDF spinner up forever if the embedded viewer never fires onLoad (for example when blocked).
  useEffect(() => {
    if (kind !== 'pdf') return
    const t = setTimeout(() => setMediaState((s) => (s === 'loading' ? 'ready' : s)), 4000)
    return () => clearTimeout(t)
  }, [kind, path])

  const html = useMemo(() => {
    if (kind !== 'text' || text == null) return ''
    const lang = langFor(path)
    try {
      return lang && hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value : escapeHtml(text)
    } catch { return escapeHtml(text) }
  }, [text, path, kind])
  const lines = kind === 'text' && text != null ? text.split('\n').length : 0
  const summary = kind === 'image' ? t('code.files.summaryImage') : kind === 'pdf' ? t('code.files.summaryPdf') : office ? t(office.labelKey) : (lines ? t('code.files.linesCount', { count: lines }) : '')
  const OfficeIcon = office ? office.Icon : null

  return (
    <div className="cd-pane-body cd-viewer">
      <div className="cd-pane-tools">
        <div className="cd-pane-summary" title={path}><FileIcon size={13} /><span className="nb-truncate">{fileName}</span><span className="cd-muted">{summary}</span></div>
        {onPreview && isHtmlPath(path) && <Button size="sm" onClick={() => onPreview(path)} title={t('code.files.previewHtmlTitle')}>{t('code.files.preview')}</Button>}
        <IconButton label={t('code.files.copyPath')} icon={<Copy size={14} />} onClick={() => copyText(path)} />
        <IconButton label={t('code.files.revealInFinder')} icon={<Folder size={14} />} onClick={() => void api.revealPath(path)} />
      </div>
      {kind === 'text' && (
        <div className="cd-pane-scroll is-code">
          {text == null && !err && <div className="cd-pane-loading"><Spinner /></div>}
          {err && <EmptyState compact title={t('code.files.cantOpenFile')} description={err} />}
          {text != null && (
            <div className="cd-code">
              <pre className="cd-code-gutter" aria-hidden>{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
              <pre className="cd-code-text hljs"><code dangerouslySetInnerHTML={{ __html: html || ' ' }} /></pre>
            </div>
          )}
        </div>
      )}
      {kind === 'image' && (
        <div className="cd-pane-scroll cd-fp-scroll" aria-busy={mediaState === 'loading'}>
          {mediaState === 'error' ? (
            <EmptyState
              compact
              icon={<ImageIcon size={24} />}
              title={t('code.files.cantPreviewImage')}
              description={t('code.files.cantPreviewImageDesc', { name: fileName })}
              action={<Button size="sm" icon={<Folder size={14} />} onClick={() => void api.revealPath(path)}>{t('code.files.revealInFinder')}</Button>}
            />
          ) : (
            <figure className={'cd-fp-image-wrap' + (mediaState === 'loading' ? ' is-loading' : '')}>
              {mediaState === 'loading' && <div className="cd-fp-spinner"><Spinner /></div>}
              <img
                key={fileUrl}
                className="cd-fp-image"
                src={fileUrl}
                alt={t('code.files.imagePreviewAlt', { name: fileName })}
                onLoad={() => setMediaState('ready')}
                onError={() => setMediaState('error')}
              />
              <figcaption className="cd-fp-caption nb-truncate" title={path}>{path}</figcaption>
            </figure>
          )}
        </div>
      )}
      {kind === 'pdf' && (
        <div className="cd-pane-scroll cd-fp-pdf" aria-busy={mediaState === 'loading'}>
          {mediaState === 'error' ? (
            <EmptyState
              compact
              icon={<FileText size={24} />}
              title={t('code.files.cantPreviewPdf')}
              description={t('code.files.cantPreviewPdfDesc')}
              action={<Button size="sm" icon={<Folder size={14} />} onClick={() => void api.revealPath(path)}>{t('code.files.revealInFinder')}</Button>}
            />
          ) : (
            <>
              {mediaState === 'loading' && <div className="cd-fp-spinner is-overlay"><Spinner /></div>}
              <iframe
                key={fileUrl}
                className="cd-fp-pdf-frame"
                src={fileUrl}
                title={t('code.files.pdfPreviewTitle', { name: fileName })}
                onLoad={() => setMediaState('ready')}
                onError={() => setMediaState('error')}
              />
              <p className="cd-fp-note">{t('code.files.pdfNote')}</p>
            </>
          )}
        </div>
      )}
      {office && OfficeIcon && (
        <div className="cd-pane-scroll cd-fp-scroll">
          <div className="cd-fp-card" role="group" aria-label={t('code.files.officeAria', { label: t(office.labelKey), name: fileName })}>
            <div className="cd-fp-card-icon" aria-hidden><OfficeIcon size={24} /></div>
            <div className="cd-fp-card-body">
              <div className="cd-fp-card-title nb-truncate" title={fileName}>{fileName}</div>
              <div className="cd-fp-card-kind">{t(office.labelKey)}</div>
              <p className="cd-fp-card-text">{t('code.files.officeCantPreview', { detail: t(office.detailKey) })}</p>
              <div className="cd-fp-card-actions">
                <Button size="sm" variant="primary" icon={<Folder size={14} />} onClick={() => void api.revealPath(path)}>{t('code.files.revealInFinder')}</Button>
                <Button size="sm" variant="ghost" icon={<Copy size={14} />} onClick={() => copyText(path)}>{t('code.files.copyPath')}</Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
function escapeHtml(s: string): string { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }

export { fmtTokens }
