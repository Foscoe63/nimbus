import { useMemo, useRef, useState } from 'react'
import { Archive, Check, ChevronDown, ChevronRight, CircleAlert, Copy, Folder, FolderOpen, GitBranch, GitFork, History, ListFilter, Pencil, Pin, PinOff, Plus, Trash2 } from 'lucide-react'
import { ConfirmDialog, IconButton, Menu, Spinner, useContextMenu, type MenuItem } from '../common'
import { api } from '../../lib/api'
import type { Conversation, Project } from '../../lib/types'
import { useLocalState } from './hooks'
import { basename, copyText, dirname } from './util'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export interface CodeSidebarProps {
  sessions: Conversation[]
  activeId: string | null
  pinnedFolders: string[]
  onSelect(id: string): void
  onNew(): void
  onDelete(id: string): void
  onPin(id: string, pinned: boolean): void
  onRename(id: string, title: string): void
  /** optional additions (Lane B may wire them; hidden when absent) */
  onArchive?(id: string, archived: boolean): void
  onPinFolder?(cwd: string, pinned: boolean): void
  onNewInFolder?(cwd: string): void
  /** saved projects: shown as named folder groups even with no sessions yet */
  projects?: Project[]
  onNewProject?(): void
  onAddProject?(): void
  /** Remove the Nimbus project entry only (files and sessions stay on disk). */
  onRemoveProject?(projectId: string): void
  hiddenFolders?: string[]
  onHideFolder?(cwd: string): void
  onRestoreFolder?(cwd: string): void
}

function StatusGlyph({ s }: { s: Conversation }) {
  const t = useT()
  switch (s.status) {
    case 'running': return <Spinner size={13} className="cd-sb-spin" />
    case 'waiting': return <span className="cd-sb-dot is-wait" title={t('code.sidebar.waitingForYou')} aria-label={t('code.sidebar.waitingForYou')} />
    case 'done': return <Check size={13} className="cd-sb-done" aria-label={t('code.sidebar.done')} />
    case 'blocked': return <CircleAlert size={13} className="cd-sb-blocked" aria-label={t('code.sidebar.needsAttention')} />
    case 'ready': return <span className="cd-sb-dot is-ready" title={t('code.sidebar.ready')} aria-label={t('code.sidebar.ready')} />
    default: return null
  }
}

/** Order a folder's sessions as a tree: linked side sessions nest under the session that started them. */
function orderSessionsForTree(list: Conversation[]): Array<{ s: Conversation; depth: number }> {
  const inList = new Map(list.map((s) => [s.id, s]))
  const children = new Map<string, Conversation[]>()
  const roots: Conversation[] = []
  for (const s of list) {
    if (s.startedBy && s.startedBy !== s.id && inList.has(s.startedBy)) {
      const arr = children.get(s.startedBy) || []
      arr.push(s)
      children.set(s.startedBy, arr)
    } else roots.push(s)
  }
  const out: Array<{ s: Conversation; depth: number }> = []
  const seen = new Set<string>()
  const walk = (s: Conversation, depth: number): void => {
    if (seen.has(s.id)) return
    seen.add(s.id)
    out.push({ s, depth })
    for (const c of (children.get(s.id) || []).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) walk(c, depth + 1)
  }
  for (const r of roots) walk(r, 0)
  for (const s of list) if (!seen.has(s.id)) walk(s, 0)
  return out
}

interface RowProps extends Pick<CodeSidebarProps, 'onSelect' | 'onDelete' | 'onPin' | 'onRename' | 'onArchive'> {
  s: Conversation
  active: boolean
  folderLabel?: string
  depth?: number
  parentTitle?: string
}

function SessionRow({ s, active, onSelect, onDelete, onPin, onRename, onArchive, folderLabel, depth = 0, parentTitle }: RowProps) {
  const t = useT()
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [confirm, setConfirm] = useState(false)
  const cwd = s.worktreePath || s.cwd || ''
  const items: MenuItem[] = [
    { id: 'rename', label: t('code.sidebar.rename'), icon: <Pencil size={15} />, onSelect: () => { setDraft(s.title); setRenaming(true) } },
    { id: 'pin', label: s.pinned ? t('code.sidebar.unpin') : t('code.sidebar.pin'), icon: s.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => onPin(s.id, !s.pinned) },
    ...(onArchive ? [{ id: 'archive', label: s.archived ? t('code.sidebar.unarchive') : t('code.sidebar.archive'), icon: <Archive size={15} />, onSelect: () => onArchive(s.id, !s.archived) }] : []),
    { id: 'delete', label: t('code.sidebar.delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => setConfirm(true) },
    { id: 'sep', type: 'separator' },
    { id: 'reveal', label: t('code.sidebar.revealInFinder'), icon: <FolderOpen size={15} />, disabled: !cwd, onSelect: () => void api.revealPath(cwd) },
    { id: 'copy', label: t('code.sidebar.copySessionId'), icon: <Copy size={15} />, onSelect: () => copyText(s.id) }
  ]
  const ctx = useContextMenu(items)
  const commit = (): void => {
    setRenaming(false)
    const t = draft.trim()
    if (t && t !== s.title) onRename(s.id, t)
  }
  return (
    <div
      className={'cd-sb-session' + (active ? ' is-active' : '') + (s.sideSession || s.startedBy ? ' is-side' : '')}
      style={depth ? { marginLeft: depth * 14 } : undefined}
      role="treeitem"
      aria-selected={active}
      tabIndex={0}
      onClick={() => !renaming && onSelect(s.id)}
      onDoubleClick={() => { setDraft(s.title); setRenaming(true) }}
      onKeyDown={(e) => {
        if (renaming) return
        if (e.key === 'Enter') onSelect(s.id)
        if (e.key === 'F2') { setDraft(s.title); setRenaming(true) }
        if (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) setConfirm(true)
      }}
      onContextMenu={ctx.onContextMenu}
    >
      {renaming ? (
        <input
          className="cd-sb-input"
          autoFocus
          value={draft}
          aria-label={t('code.sidebar.renameAria')}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); if (e.key === 'Escape') setRenaming(false) }}
        />
      ) : (
        <>
          {s.pinned && <Pin size={11} className="cd-sb-pin" aria-label={t('code.sidebar.pinned')} />}
          {(s.sideSession || s.startedBy) && <span className="cd-sb-linked" title={parentTitle ? t('code.sidebar.startedFrom', { title: parentTitle }) : t('code.sidebar.linked')}><GitFork size={11} aria-label={t('code.sidebar.linked')} /></span>}
          <span className="cd-sb-title" title={s.title}>{s.title || t('code.sidebar.untitled')}</span>
          {s.linkedName && (s.sideSession || s.startedBy) && <span className="cd-sb-linkedname">@{s.linkedName}</span>}
          {folderLabel && <span className="cd-sb-folder-tag">{folderLabel}</span>}
          <span className="cd-sb-glyphs">
            <StatusGlyph s={s} />
            {(s.worktree || s.branch) && <GitBranch size={13} className="cd-sb-branch" aria-label={s.branch ? t('code.sidebar.branch', { branch: s.branch }) : t('code.sidebar.worktree')} />}
          </span>
          <span className="cd-sb-more" onClick={(e) => e.stopPropagation()}>
            <Menu items={items} placement="bottom-start" minWidth={200} trigger={(tp) => <IconButton label={t('code.sidebar.sessionActions')} icon={<span className="cd-dots">···</span>} {...tp} />} />
          </span>
        </>
      )}
      {ctx.element}
      <ConfirmDialog
        open={confirm}
        title={t('code.sidebar.deleteTitle')}
        description={t('code.sidebar.deleteDesc', { title: s.title })}
        confirmLabel={t('code.sidebar.delete')}
        danger
        onCancel={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); onDelete(s.id) }}
      />
    </div>
  )
}

export function CodeSidebar(props: CodeSidebarProps) {
  const t = useT()
  const { sessions, activeId, pinnedFolders } = props
  const [collapsed, setCollapsed] = useLocalState<string[]>('nimbus.code.collapsedFolders', [])
  const [sort, setSort] = useLocalState<'recent' | 'name'>('nimbus.code.folderSort', 'recent')
  const [showArchived, setShowArchived] = useLocalState<boolean>('nimbus.code.showArchived', false)
  const [showHidden, setShowHidden] = useLocalState<boolean>('nimbus.code.showHiddenFolders', false)
  const [mode, setMode] = useState<'folders' | 'recents'>('folders')
  const root = useRef<HTMLDivElement>(null)
  const [removeTarget, setRemoveTarget] = useState<{ id: string; name: string } | null>(null)

  const folders = useMemo(() => {
    const map = new Map<string, Conversation[]>()
    for (const s of sessions) {
      if (s.archived && !showArchived) continue
      const k = s.cwd || ''
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(s)
    }
    for (const f of pinnedFolders) if (!map.has(f)) map.set(f, [])
    // Projects are first-class folder groups: path projects group by folder
    // (plus any session carrying their projectId); path-less projects group
    // by projectId alone under a synthetic key.
    for (const pr of props.projects || []) {
      const key = pr.path || 'project:' + pr.id
      if (!map.has(key)) map.set(key, [])
      const mine = sessions.filter((s) => (showArchived || !s.archived) && (pr.path ? (s.cwd === pr.path || s.projectId === pr.id) : s.projectId === pr.id))
      for (const s of mine) {
        for (const [k, l] of map) {
          if (k === key) continue
          const i = l.indexOf(s)
          if (i >= 0) l.splice(i, 1)
        }
        const existing = map.get(key)!
        if (!existing.includes(s)) existing.push(s)
      }
    }
    const arr = [...map.entries()].map(([cwd, list]) => ({ cwd, list: list.sort((a, b) => b.updatedAt - a.updatedAt), t: Math.max(0, ...list.map((x) => x.updatedAt)), pinned: pinnedFolders.includes(cwd) }))
    arr.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (a.pinned && b.pinned) return pinnedFolders.indexOf(a.cwd) - pinnedFolders.indexOf(b.cwd)
      return sort === 'name' ? basename(a.cwd).localeCompare(basename(b.cwd), undefined, { sensitivity: 'base' }) : b.t - a.t
    })
    const counts = new Map<string, number>()
    for (const a of arr) counts.set(basename(a.cwd), (counts.get(basename(a.cwd)) || 0) + 1)
    const mapped = arr.map((a) => {
      const proj = (props.projects || []).find((pr) => (pr.path || 'project:' + pr.id) === a.cwd)
      const hidden = !proj && !!a.cwd && (props.hiddenFolders || []).includes(a.cwd)
      return { ...a, projectId: proj?.id, hidden, name: !a.cwd ? getT()('code.sidebar.noFolder') : proj?.name || ((counts.get(basename(a.cwd)) || 0) > 1 ? basename(a.cwd) + ' · ' + basename(dirname(a.cwd)) : basename(a.cwd)) }
    })
    return showHidden ? mapped : mapped.filter((e) => !e.hidden)
  }, [sessions, pinnedFolders, sort, showArchived, props.projects, props.hiddenFolders, showHidden])

  const recents = useMemo(() => sessions.filter((s) => showArchived || !s.archived).slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 60), [sessions, showArchived])

  const toggle = (cwd: string): void => setCollapsed(collapsed.includes(cwd) ? collapsed.filter((x) => x !== cwd) : [...collapsed, cwd])

  const filterItems: MenuItem[] = [
    { id: 'h1', type: 'header', label: t('code.sidebar.sortFolders') },
    { id: 'recent', label: t('code.sidebar.recentActivity'), checked: sort === 'recent', onSelect: () => setSort('recent') },
    { id: 'name', label: t('code.sidebar.name'), checked: sort === 'name', onSelect: () => setSort('name') },
    { id: 'sep', type: 'separator' },
    { id: 'arch', label: t('code.sidebar.showArchived'), checked: showArchived, onSelect: () => setShowArchived(!showArchived), keepOpen: true },
    { id: 'hidden', label: t('code.sidebar.showHidden'), checked: showHidden, onSelect: () => setShowHidden(!showHidden), keepOpen: true },
    { id: 'collapse', label: t('code.sidebar.collapseAll'), onSelect: () => setCollapsed(folders.map((f) => f.cwd)) },
    { id: 'expand', label: t('code.sidebar.expandAll'), onSelect: () => setCollapsed([]) }
  ]

  const rowProps = { onSelect: props.onSelect, onDelete: props.onDelete, onPin: props.onPin, onRename: props.onRename, onArchive: props.onArchive }

  return (
    <div className="cd-sb" ref={root}>
      <ConfirmDialog
        open={removeTarget !== null}
        title={t('code.sidebar.removeProjectTitle')}
        description={t('code.sidebar.removeProjectDesc', { name: removeTarget?.name || '' })}
        confirmLabel={t('code.sidebar.removeProject')}
        danger
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => { if (removeTarget) props.onRemoveProject?.(removeTarget.id); setRemoveTarget(null) }}
      />
      <div className="cd-sb-head">
        <span className="cd-sb-heading">{mode === 'folders' ? t('code.sidebar.folders') : t('code.sidebar.recents')}</span>
        <Menu items={filterItems} placement="bottom-end" minWidth={220} trigger={(tp) => <IconButton label={t('code.sidebar.filterSort')} icon={<ListFilter size={15} />} {...tp} />} />
      </div>
      {(props.onNewProject || props.onAddProject) && (
        <div className="cd-sb-projbtns">
          {props.onNewProject && <button type="button" className="cd-linkbtn" onClick={props.onNewProject}><Plus size={13} /> {t('code.sidebar.newProject')}</button>}
          {props.onAddProject && <button type="button" className="cd-linkbtn" onClick={props.onAddProject}><FolderOpen size={13} /> {t('code.sidebar.addExisting')}</button>}
        </div>
      )}
      <div className="cd-sb-scroll" role="tree" aria-label={t('code.sidebar.sessionsAria')}>
        {mode === 'folders' && folders.map((f) => {
          const open = !collapsed.includes(f.cwd)
          const realCwd = f.cwd.startsWith('project:') ? '' : f.cwd
          const fitems: MenuItem[] = [
            ...(props.onNewInFolder && realCwd ? [{ id: 'new', label: t('code.sidebar.newSessionHere'), icon: <Plus size={15} />, onSelect: () => props.onNewInFolder!(realCwd) }] : []),
            ...(props.onPinFolder && realCwd ? [{ id: 'pin', label: f.pinned ? t('code.sidebar.unpinFolder') : t('code.sidebar.pinFolder'), icon: f.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => props.onPinFolder!(realCwd, !f.pinned) }] : []),
            ...(props.onRemoveProject && f.projectId ? [{ id: 'remove-project', label: t('code.sidebar.removeProject'), icon: <Trash2 size={15} />, danger: true, onSelect: () => setRemoveTarget({ id: f.projectId as string, name: f.name }) }] : []),
            ...(props.onHideFolder && realCwd && !f.projectId && !f.hidden ? [{ id: 'remove-folder', label: t('code.sidebar.removeFolder'), icon: <Trash2 size={15} />, danger: true, onSelect: () => props.onHideFolder!(realCwd) }] : []),
            ...(props.onRestoreFolder && f.hidden ? [{ id: 'restore-folder', label: t('code.sidebar.restoreFolder'), icon: <FolderOpen size={15} />, disabled: !realCwd, onSelect: () => props.onRestoreFolder!(realCwd) }] : []),
            { id: 'reveal', label: t('code.sidebar.revealInFinder'), icon: <FolderOpen size={15} />, disabled: !realCwd, onSelect: () => void api.revealPath(realCwd) },
            { id: 'copy', label: t('code.sidebar.copyPath'), icon: <Copy size={15} />, disabled: !realCwd, onSelect: () => copyText(realCwd) }
          ]
          return (
            <div key={f.cwd || '__none'} className="cd-sb-folder" role="group">
              <div className={'cd-sb-frow' + (f.hidden ? ' is-hidden' : '')}>
                <button type="button" className="cd-sb-fbtn" onClick={() => toggle(f.cwd)} aria-expanded={open} title={realCwd || f.name}>
                  {open ? <FolderOpen size={16} /> : <Folder size={16} />}
                  <span className="cd-sb-fname">{f.name}</span>
                  {f.pinned && <Pin size={11} className="cd-sb-pin" aria-label={t('code.sidebar.pinnedFolder')} />}
                  {!open && f.list.length > 0 && <span className="cd-sb-count">{f.list.length}</span>}
                  <span className="cd-sb-fchev">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
                </button>
                <span className="cd-sb-fmore">
                  <Menu items={fitems} placement="bottom-start" minWidth={200} trigger={(tp) => <IconButton label={t('code.sidebar.folderActions')} icon={<span className="cd-dots">···</span>} {...tp} />} />
                </span>
              </div>
              {open && orderSessionsForTree(f.list).map(({ s, depth }) => <SessionRow key={s.id} s={s} active={s.id === activeId} depth={depth} parentTitle={s.startedBy ? sessions.find((p) => p.id === s.startedBy)?.title : undefined} {...rowProps} />)}
              {open && f.list.length === 0 && <div className="cd-sb-empty">{t('code.sidebar.noSessions')}</div>}
            </div>
          )
        })}
        {mode === 'recents' && recents.map((s) => <SessionRow key={s.id} s={s} active={s.id === activeId} folderLabel={basename(s.cwd || '')} parentTitle={s.startedBy ? sessions.find((p) => p.id === s.startedBy)?.title : undefined} {...rowProps} />)}
        {sessions.length === 0 && pinnedFolders.length === 0 && !(props.projects && props.projects.length > 0) && (
          <div className="cd-sb-blank">
            <p>{t('code.sidebar.noSessionsDesc')}</p>
            <button type="button" className="cd-linkbtn" onClick={props.onNew}>{t('code.sidebar.startSession')}</button>
          </div>
        )}
      </div>
      <button type="button" className={'cd-sb-recents' + (mode === 'recents' ? ' is-active' : '')} onClick={() => setMode(mode === 'recents' ? 'folders' : 'recents')} aria-pressed={mode === 'recents'}>
        <History size={16} /> {t('code.sidebar.recents')}
      </button>
    </div>
  )
}
