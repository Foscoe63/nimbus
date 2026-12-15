import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import hljs from 'highlight.js/lib/common'
import { ChevronDown, ChevronRight, Copy, Eye, EyeOff, File as FileIcon, Folder, FolderOpen, ListCollapse, MoreHorizontal, RefreshCw } from 'lucide-react'
import { Button, EmptyState, IconButton, Menu, MenuSurface, SearchInput, Spinner, pointRect } from '../common'
import { api } from '../../lib/api'
import type { FsEntry } from '../../lib/types'
import { basename, copyText, fmtTokens, isHtmlPath, langFor } from './util'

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
      {isOpen && kids === 'error' && <div className="cd-tree-msg" style={{ paddingLeft: 36 + depth * 14 }}>Can’t read this folder</div>}
      {isOpen && Array.isArray(kids) && (
        <>
          {kids.filter((k) => showHidden || !k.name.startsWith('.')).map((k) => (
            <Node key={k.path} entry={k} depth={depth + 1} cache={cache} open={open} toggle={toggle} onOpenFile={onOpenFile} showHidden={showHidden} rev={rev} onMenu={onMenu} />
          ))}
          {kids.length === 0 && <div className="cd-tree-msg" style={{ paddingLeft: 36 + depth * 14 }}>Empty</div>}
        </>
      )}
    </>
  )
})

export function FilesPane({ cwd, onOpenFile, active, onPreview }: { cwd: string; onOpenFile(path: string): void; active: boolean; onPreview?(path: string): void }) {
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
        <IconButton label="Collapse all" icon={<ListCollapse size={15} />} onClick={() => setOpen(new Set())} />
        <IconButton label={showHidden ? 'Hide hidden files' : 'Show hidden files'} active={showHidden} icon={showHidden ? <Eye size={15} /> : <EyeOff size={15} />} onClick={() => setShowHidden(!showHidden)} />
        <Menu
          placement="bottom-end"
          items={[
            { id: 'reveal', label: 'Reveal in Finder', onSelect: () => void api.revealPath(cwd) },
            { id: 'copy', label: 'Copy path', icon: <Copy size={14} />, onSelect: () => copyText(cwd) },
            { id: 'refresh', label: 'Refresh', icon: <RefreshCw size={14} />, onSelect: () => { cache.current.clear(); void load(cwd, true); open.forEach((d) => void load(d, true)) } }
          ]}
          trigger={(t) => <IconButton label="More" icon={<MoreHorizontal size={15} />} {...t} />}
        />
      </div>
      <div className="cd-files-search">
        <SearchInput variant="outlined" inputRef={input} value={filter} onChange={setFilter} placeholder="Filter files by name" aria-label="Filter files" />
      </div>
      <div className="cd-pane-scroll" role="tree" aria-label="Files">
        {!cwd && <EmptyState compact title="No folder" description="Choose an environment to browse its files." />}
        {cwd && filter.trim() ? (
          <>
            {crawling && !found && <div className="cd-pane-loading"><Spinner /></div>}
            {found && found.length === 0 && <EmptyState compact title="No matches" description={'Nothing named “' + filter.trim() + '”.'} />}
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
              {root === 'error' && <EmptyState compact title="Can’t read this folder" description={cwd} />}
              {rootList.map((e) => (
                <Node key={e.path} entry={e} depth={0} cache={cache.current} open={open} toggle={toggle} onOpenFile={onOpenFile} showHidden={showHidden} rev={rev} onMenu={(en, x, y) => setCtx({ e: en, x, y })} />
              ))}
              {Array.isArray(root) && rootList.length === 0 && <EmptyState compact title="Empty folder" />}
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
  return (
    <MenuSurface
      open
      anchorRect={pointRect(x, y)}
      onClose={onClose}
      gap={2}
      items={[
        { id: 'open', label: entry.isDir ? 'Expand / collapse' : 'Open', onSelect: onOpen },
        ...(onPreview && !entry.isDir && isHtmlPath(entry.path) ? [{ id: 'preview', label: 'Preview', onSelect: onPreview }] : []),
        { id: 'reveal', label: 'Reveal in Finder', onSelect: () => void api.revealPath(entry.path) },
        { id: 'copy', label: 'Copy path', onSelect: () => copyText(entry.path) }
      ]}
    />
  )
}

// ---------- read-only viewer ----------
export function FileViewer({ path, onPreview }: { path: string; onPreview?(path: string): void }) {
  const [text, setText] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let dead = false
    setText(null); setErr(null)
    api.readTextFile(path, 800_000).then((t) => { if (!dead) setText(t) }).catch((e) => { if (!dead) setErr(String(e?.message || e)) })
    return () => { dead = true }
  }, [path])
  const html = useMemo(() => {
    if (text == null) return ''
    const lang = langFor(path)
    try {
      return lang && hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value : escapeHtml(text)
    } catch { return escapeHtml(text) }
  }, [text, path])
  const lines = text == null ? 0 : text.split('\n').length
  return (
    <div className="cd-pane-body cd-viewer">
      <div className="cd-pane-tools">
        <div className="cd-pane-summary" title={path}><FileIcon size={13} /><span className="nb-truncate">{basename(path)}</span><span className="cd-muted">{lines ? lines + ' lines' : ''}</span></div>
        {onPreview && isHtmlPath(path) && <Button size="sm" onClick={() => onPreview(path)} title="Render this HTML as an artifact preview">Preview</Button>}
        <IconButton label="Copy path" icon={<Copy size={14} />} onClick={() => copyText(path)} />
        <IconButton label="Reveal in Finder" icon={<Folder size={14} />} onClick={() => void api.revealPath(path)} />
      </div>
      <div className="cd-pane-scroll is-code">
        {text == null && !err && <div className="cd-pane-loading"><Spinner /></div>}
        {err && <EmptyState compact title="Can’t open this file" description={err} />}
        {text != null && (
          <div className="cd-code">
            <pre className="cd-code-gutter" aria-hidden>{Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</pre>
            <pre className="cd-code-text hljs"><code dangerouslySetInnerHTML={{ __html: html || ' ' }} /></pre>
          </div>
        )}
      </div>
    </div>
  )
}
function escapeHtml(s: string): string { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }

export { fmtTokens }
