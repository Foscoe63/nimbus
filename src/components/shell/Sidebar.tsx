import { useEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import {
  ChevronDown, ChevronRight, Code2, Compass, Ellipsis, ExternalLink, Folder, HelpCircle, KeyRound, LibraryBig,
  Loader2, MessageCircle, Pencil, Plus, Search, Settings, SquarePen, Trash2, BarChart3, Keyboard, FileClock, Palette, PinOff,
  Clock, FolderGit2, Settings2, MessageSquare, Sparkles, LifeBuoy, LogOut, LayoutGrid, FolderOpen
} from 'lucide-react'
import { ConfirmDialog, IconButton, Menu, Modal, toast, useContextMenu, type MenuItem } from '../common'
import { accelFor } from '../../../shared/shortcuts'
import { api } from '../../lib/api'
import type { AppConfig, AppMode, ArtifactInfo, ArtifactKind, ArtifactTemplateInfo, Conversation, Project } from '../../lib/types'
import { CodeSidebar } from '../code'
import { convMenuItems } from './convMenu'
import { LINKS } from './links'
import { ARTIFACT_KIND_META, artifactCreateMenuItem } from './artifactMeta'
import { ArtifactRenameModal } from './DesignPage'

export type PageId = 'library' | 'explore' | 'design' | null

export interface SidebarProps {
  mode: AppMode
  config: AppConfig
  chats: Conversation[]
  codeSessions: Conversation[]
  projects: Project[]
  activeId: string | null
  page: PageId
  streamingIds: ReadonlySet<string>
  artifacts: ArtifactInfo[]
  activeArtifactId: string | null
  onNew(): void
  onNewProject(): void
  onNewCodeSession(): void
  onNewChatFromCode(): void
  onOpenFolder(): void
  onSelect(id: string): void
  onPin(id: string, pinned: boolean): void
  onRename(id: string, title: string): void
  onDelete(id: string): void
  onMove(id: string, projectId: string | null): void
  onProjectNewChat(projectId: string): void
  onProjectEdit(projectId: string): void
  onProjectDelete(projectId: string): void
  onLibrary(): void
  onExplore(): void
  onSearch(): void
  onOpenSettings(page?: string): void
  onOpenDesign(): void
  onOpenArtifact(id: string): void
  onRenameArtifact(id: string, title: string): void
  onDeleteArtifact(id: string): void
  onUnpinArtifact(id: string): void
  sidebarWidth: number
  onSidebarWidthChange(w: number): void
  onSidebarWidthCommit(w: number): void
  templates: ArtifactTemplateInfo[]
  onCreateArtifact(kind: ArtifactKind, templateId?: string): void
  onOpenScheduled(): void
  onManageTemplates(): void
  onConfigChange?(next: AppConfig | ((c: AppConfig) => AppConfig)): void
}

const RECENTS_LIMIT = 10

export const SIDEBAR_MIN_W = 220
export const SIDEBAR_MAX_W = 520
export const SIDEBAR_DEFAULT_W = 318

export function clampSidebarWidth(w: number): number {
  if (!Number.isFinite(w)) return SIDEBAR_DEFAULT_W
  return Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, Math.round(w)))
}

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  if (n < 1000000) return (Math.round(n / 100) / 10).toString().replace(/\.0$/, '') + 'k'
  return (Math.round(n / 100000) / 10).toString().replace(/\.0$/, '') + 'M'
}

/** Live token total (reported usage when present, chars/4 estimate otherwise) for the last 7 days. */
function usageLast7Days(convs: Conversation[]): number {
  const DAY = 86400000
  const since = Date.now() - 7 * DAY
  let total = 0
  for (const c of convs) {
    const reported = c.usage && (c.usage.inputTokens + c.usage.outputTokens) > 0 ? c.usage.inputTokens + c.usage.outputTokens : 0
    if (reported) {
      if (c.updatedAt >= since) total += reported
      continue
    }
    for (const m of c.messages ?? []) {
      if (m.role === 'system') continue
      const ts = m.ts ?? c.updatedAt
      if (ts < since) continue
      const chars = (m.content?.length ?? 0) + (m.thinking?.length ?? 0)
      total += Math.ceil(chars / 4)
    }
  }
  return total
}

function Row(p: { icon: ReactNode; label: string; active?: boolean; onClick(): void; trailing?: ReactNode; className?: string }) {
  return (
    <button type="button" className={'sb-row' + (p.active ? ' is-active' : '') + (p.className ? ' ' + p.className : '')} onClick={p.onClick}>
      <span className="sb-icon">{p.icon}</span>
      <span className="sb-label nb-truncate">{p.label}</span>
      {p.trailing}
    </button>
  )
}

function ConvRow(p: {
  conv: Conversation
  active: boolean
  streaming: boolean
  projects: Project[]
  indent?: boolean
  onSelect(id: string): void
  onPin(id: string, pinned: boolean): void
  onRename(id: string, title: string): void
  onDelete(id: string): void
  onMove(id: string, projectId: string | null): void
}) {
  const c = p.conv
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(c.title)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (editing) { input.current?.focus(); input.current?.select() }
  }, [editing])

  const items = convMenuItems(c, p.projects, {
    onRename: () => { setDraft(c.title); setEditing(true) },
    onPin: () => p.onPin(c.id, !c.pinned),
    onMove: (_c, pid) => p.onMove(c.id, pid),
    onDelete: () => p.onDelete(c.id)
  })
  const ctx = useContextMenu(items)

  const commit = (): void => {
    setEditing(false)
    const t = draft.trim()
    if (t && t !== c.title) p.onRename(c.id, t)
  }

  const code = c.mode === 'code'
  return (
    <div
      className={'sb-row sb-conv' + (p.active ? ' is-active' : '') + (p.indent ? ' is-indent' : '')}
      role="link"
      tabIndex={0}
      aria-current={p.active ? 'page' : undefined}
      title={c.title}
      onClick={() => !editing && p.onSelect(c.id)}
      onKeyDown={(e) => {
        if (editing) return
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.onSelect(c.id) }
        else if (e.key === 'F2') { setDraft(c.title); setEditing(true) }
      }}
      onContextMenu={ctx.onContextMenu}
    >
      <span className="sb-icon">
        {p.streaming ? <Loader2 size={17} className="sb-spin" /> : code ? <Code2 size={17} /> : <MessageCircle size={17} />}
      </span>
      {editing ? (
        <input
          ref={input}
          className="sb-rename"
          value={draft}
          aria-label="Rename conversation"
          onChange={(e) => setDraft(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') commit()
            if (e.key === 'Escape') setEditing(false)
          }}
        />
      ) : (
        <span className="sb-label nb-truncate">{c.title}</span>
      )}
      {!editing && (
        <span className="sb-more" onClick={(e) => e.stopPropagation()}>
          <Menu
            placement="bottom-start"
            items={items}
            trigger={(t) => <IconButton label="More" icon={<Ellipsis size={16} />} tooltip={false} {...(t as object)} />}
          />
        </span>
      )}
      {ctx.element}
    </div>
  )
}

function ArtifactRow(p: {
  artifact: ArtifactInfo
  active: boolean
  onOpen(id: string): void
  onRename(a: ArtifactInfo): void
  onDelete(id: string): void
  onUnpin(id: string): void
}) {
  const a = p.artifact
  const meta = ARTIFACT_KIND_META[a.kind]
  const Icon = meta.icon
  const items: MenuItem[] = [
    { id: 'rename', label: 'Rename', icon: <Pencil size={15} />, onSelect: () => p.onRename(a) },
    { id: 'unpin', label: 'Unpin', icon: <PinOff size={15} />, onSelect: () => p.onUnpin(a.id) },
    { id: 'sep', type: 'separator' },
    { id: 'delete', label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => p.onDelete(a.id) }
  ]
  const ctx = useContextMenu(items)
  return (
    <div
      className={'sb-row sb-conv' + (p.active ? ' is-active' : '')}
      role="link"
      tabIndex={0}
      aria-current={p.active ? 'page' : undefined}
      title={a.title}
      onClick={() => p.onOpen(a.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.onOpen(a.id) } }}
      onContextMenu={ctx.onContextMenu}
    >
      <span className="sb-icon" style={{ color: meta.tint }}><Icon size={17} /></span>
      <span className="sb-label nb-truncate">{a.title}</span>
      <span className="sb-more" onClick={(e) => e.stopPropagation()}>
        <Menu placement="bottom-start" items={items}
          trigger={(t) => <IconButton label="More" icon={<Ellipsis size={16} />} tooltip={false} {...(t as object)} />} />
      </span>
      {ctx.element}
    </div>
  )
}

function ProjectGroup(p: SidebarProps & { project: Project }) {
  const [open, setOpen] = useState(false)
  const chats = p.chats.filter((c) => c.projectId === p.project.id)
  const activeInside = chats.some((c) => c.id === p.activeId)
  const expanded = open || activeInside
  const items: MenuItem[] = [
    { id: 'new', label: 'New chat in project', icon: <SquarePen size={15} />, onSelect: () => p.onProjectNewChat(p.project.id) },
    { id: 'edit', label: 'Edit project', icon: <Pencil size={15} />, onSelect: () => p.onProjectEdit(p.project.id) },
    { id: 'sep', type: 'separator' },
    { id: 'del', label: 'Delete project', icon: <Trash2 size={15} />, danger: true, onSelect: () => p.onProjectDelete(p.project.id) }
  ]
  const ctx = useContextMenu(items)
  return (
    <div className="sb-group">
      <div
        className="sb-row sb-project"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setOpen(!expanded)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!expanded) } }}
        onContextMenu={ctx.onContextMenu}
        title={p.project.path || p.project.name}
      >
        <span className="sb-icon"><Folder size={17} /></span>
        <span className="sb-label nb-truncate">{p.project.name}</span>
        <span className="sb-count">{chats.length || ''}</span>
        <span className="sb-chev">{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
        <span className="sb-more" onClick={(e) => e.stopPropagation()}>
          <Menu
            placement="bottom-start"
            items={items}
            trigger={(t) => <IconButton label="Project actions" icon={<Ellipsis size={16} />} tooltip={false} {...(t as object)} />}
          />
        </span>
        {ctx.element}
      </div>
      {expanded && (
        <div className="sb-nested">
          {chats.length === 0 && <div className="sb-empty is-nested">No chats yet</div>}
          {chats.map((c) => (
            <ConvRow
              key={c.id}
              conv={c}
              indent
              active={c.id === p.activeId && !p.page}
              streaming={p.streamingIds.has(c.id)}
              projects={p.projects}
              onSelect={p.onSelect}
              onPin={p.onPin}
              onRename={p.onRename}
              onDelete={p.onDelete}
              onMove={p.onMove}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function Sidebar(p: SidebarProps) {
  const [renameArtifactTarget, setRenameArtifactTarget] = useState<ArtifactInfo | null>(null)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [feedbackText, setFeedbackText] = useState('')
  const [changelogOpen, setChangelogOpen] = useState(false)
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [appVersion, setAppVersion] = useState('0.1.0')
  const [logsPath, setLogsPath] = useState('')
  useEffect(() => {
    let alive = true
    void api.getAppInfo().then((info) => {
      if (!alive) return
      if (info.version) setAppVersion(info.version)
      setLogsPath(info.logsPath || info.userData + '/logs')
    }).catch(() => { /* keep defaults */ })
    return () => { alive = false }
  }, [])
  const [resizing, setResizing] = useState(false)
  const dragRef = useRef<{ x: number; w: number; cur?: number; active: boolean }>({ x: 0, w: SIDEBAR_DEFAULT_W, active: false })

  const onResizeDown = (e: RPointerEvent<HTMLDivElement>): void => {
    dragRef.current = { x: e.clientX, w: clampSidebarWidth(p.sidebarWidth), active: true }
    setResizing(true)
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* noop */ }
    e.currentTarget.focus({ preventScroll: true })
    e.preventDefault()
  }
  const onResizeMove = (e: RPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    if (!d.active) return
    const w = clampSidebarWidth(d.w + (e.clientX - d.x))
    d.cur = w
    p.onSidebarWidthChange(w)
  }
  const endResize = (e: RPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    if (!d.active) return
    d.active = false
    setResizing(false)
    p.onSidebarWidthCommit(d.cur ?? d.w)
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* noop */ }
  }
  const onResizeKey = (e: RKeyboardEvent<HTMLDivElement>): void => {
    const cur = clampSidebarWidth(p.sidebarWidth)
    let next: number | null = null
    if (e.key === 'ArrowLeft') next = cur - 8
    else if (e.key === 'ArrowRight') next = cur + 8
    else if (e.key === 'Home') next = SIDEBAR_MIN_W
    else if (e.key === 'End') next = SIDEBAR_MAX_W
    if (next === null) return
    e.preventDefault()
    const w = clampSidebarWidth(next)
    p.onSidebarWidthChange(w)
    p.onSidebarWidthCommit(w)
  }
  const onResizeDoubleClick = (): void => {
    p.onSidebarWidthChange(SIDEBAR_DEFAULT_W)
    p.onSidebarWidthCommit(SIDEBAR_DEFAULT_W)
  }
  const code = p.mode === 'code'
  const name = p.config.profile.name.trim() || 'You'
  const shortcuts = p.config.desktop.shortcuts
  const list = code ? p.codeSessions : p.chats
  const pinned = list.filter((c) => c.pinned).sort((a, b) => b.updatedAt - a.updatedAt)
  const pinnedArtifacts = code ? [] : p.artifacts.filter((a) => a.pinned).sort((x, y) => y.updatedAt - x.updatedAt)
  const unpinned = list.filter((c) => !c.pinned)
  const recents = unpinned.filter((c) => !c.projectId).sort((a, b) => b.updatedAt - a.updatedAt)

  const createArtifact = (kind: ArtifactKind, templateId?: string): void => p.onCreateArtifact(kind, templateId)
  const create: MenuItem[] = [
    artifactCreateMenuItem('app', p.templates, createArtifact),
    artifactCreateMenuItem('website', p.templates, createArtifact),
    artifactCreateMenuItem('tool', p.templates, createArtifact),
    { id: 'routine', label: 'Routine', icon: <Clock size={16} />, onSelect: p.onOpenScheduled },
    { id: 'design', label: 'Design', icon: <Palette size={16} />, onSelect: p.onOpenDesign },
    { id: 'project', label: 'Project', icon: <FolderGit2 size={16} />, onSelect: p.onNewProject },
    { id: 'sep-more', type: 'separator' },
    {
      id: 'more',
      label: 'More',
      icon: <Ellipsis size={16} />,
      submenu: [
        artifactCreateMenuItem('doc', p.templates, createArtifact),
        artifactCreateMenuItem('slides', p.templates, createArtifact),
        artifactCreateMenuItem('sheet', p.templates, createArtifact),
        artifactCreateMenuItem('data', p.templates, createArtifact),
        artifactCreateMenuItem('whiteboard', p.templates, createArtifact),
        { id: 'sep-tpl', type: 'separator' },
        { id: 'manage-templates', label: 'Manage templates', icon: <Settings2 size={16} />, onSelect: p.onManageTemplates }
      ]
    }
  ]

  const newLook = p.config.ui?.newLook !== false
  const usage7d = usageLast7Days([...p.chats, ...p.codeSessions])
  const patchConfig = (fn: (c: AppConfig) => AppConfig): void => {
    if (p.onConfigChange) { p.onConfigChange(fn); return }
    void api.getConfig().then((cfg) => api.saveConfig(fn(cfg))).catch(() => { /* ignore */ })
  }
  const setNewLook = (on: boolean): void =>
    patchConfig((c) => ({ ...c, ui: { ...c.ui, newLook: on } }))
  const showLogs = (): void => {
    void (async () => {
      try {
        const info = await api.getAppInfo()
        await api.revealPath(info.logsPath || info.userData + '/logs')
      } catch {
        if (logsPath) await api.revealPath(logsPath).catch(() => undefined)
      }
    })()
  }
  const doLogout = (): void => {
    patchConfig((c) => ({
      ...c,
      profile: { ...c.profile, name: '' },
      providers: Object.fromEntries(Object.entries(c.providers).map(([id, pc]) => [id, { ...pc, apiKey: '' }]))
    }))
    setLogoutOpen(false)
    toast({ title: 'Logged out', body: 'Your profile name and provider API keys were cleared from this Mac.', kind: 'success' })
  }
  const sendFeedback = (): void => {
    const text = feedbackText.trim()
    if (!text) return
    void api.saveTextFile(
      'nimbus-feedback.txt',
      'Nimbus feedback (v' + appVersion + ')\n\n' + text + '\n'
    ).then((where) => {
      if (where) {
        toast({ title: 'Feedback saved', body: where, kind: 'success' })
        setFeedbackText('')
        setFeedbackOpen(false)
      }
    }).catch(() => toast({ title: 'Could not save feedback', kind: 'error' }))
  }

  const account: MenuItem[] = [
    { id: 'settings', label: 'Settings', icon: <Settings size={16} />, shortcut: accelFor('settings', shortcuts), onSelect: () => p.onOpenSettings() },
    {
      id: 'usage', label: 'Usage', icon: <BarChart3 size={16} />,
      badge: <span className="nb-muted">{formatTokens(usage7d)} tokens · 7d</span>,
      onSelect: () => p.onOpenSettings('usage')
    },
    {
      id: 'help',
      label: 'Help',
      icon: <HelpCircle size={16} />,
      submenu: [
        { id: 'kbd', label: 'Keyboard Shortcuts', icon: <Keyboard size={15} />, shortcut: accelFor('keyboard-shortcuts', shortcuts), onSelect: () => p.onOpenSettings('desktop/shortcuts') },
        { id: 'changelog', label: 'View Changelog', icon: <FileClock size={15} />, onSelect: () => setChangelogOpen(true) },
        { id: 'logs', label: 'Show Logs in Finder', icon: <FolderOpen size={15} />, onSelect: showLogs },
        { id: 'support', label: 'Get Support', icon: <LifeBuoy size={15} />, badge: <ExternalLink size={13} className="nb-muted" />, onSelect: () => void api.openExternal(LINKS.support) }
      ]
    },
    { id: 'feedback', label: 'Send feedback', icon: <MessageSquare size={16} />, onSelect: () => setFeedbackOpen(true) },
    {
      id: 'newlook', label: 'New look', icon: <Sparkles size={16} />,
      badge: <span className="nb-muted">Beta</span>,
      checked: newLook, keepOpen: true,
      onSelect: () => setNewLook(!newLook)
    },
    { id: 'oldlook', label: 'Back to the old look', icon: <Clock size={16} />, disabled: !newLook, onSelect: () => setNewLook(false) },
    { id: 'sep1', type: 'separator' },
    { id: 'upgrade', label: 'Upgrade plan', icon: <Sparkles size={16} />, onSelect: () => p.onOpenSettings('providers') },
    { id: 'apps', label: 'Get apps and extensions', icon: <LayoutGrid size={16} />, onSelect: () => p.onOpenSettings('plugins') },
    { id: 'keys', label: 'Get API keys', icon: <KeyRound size={16} />, badge: <ExternalLink size={13} className="nb-muted" />, onSelect: () => p.onOpenSettings('providers') },
    { id: 'sep2', type: 'separator' },
    { id: 'logout', label: 'Log out', icon: <LogOut size={16} />, danger: true, onSelect: () => setLogoutOpen(true) }
  ]

  const rowProps = {
    projects: p.projects,
    onSelect: p.onSelect,
    onPin: p.onPin,
    onRename: p.onRename,
    onDelete: p.onDelete,
    onMove: p.onMove
  }

  return (
    <aside className="sb" aria-label="Sidebar">
      <div className="sb-inner">
        <div className="sb-top">
          <Row icon={<SquarePen size={17} />} label={code ? 'New session' : 'New chat'} active={!p.page && p.activeId === null} onClick={p.onNew} />
          <Menu
            placement="right-start"
            minWidth={220}
            items={create}
            trigger={(t) => (
              <button type="button" className="sb-row" {...t}>
                <span className="sb-icon"><Plus size={17} /></span>
                <span className="sb-label">Create</span>
                <span className="sb-chev is-end"><ChevronRight size={15} /></span>
              </button>
            )}
          />
        </div>

        <nav className="sb-scroll" aria-label={code ? 'Sessions' : 'Conversations'}>
          {!code ? (
            <section>
              <h3 className="sb-heading">Pinned</h3>
              <Row
                icon={<Palette size={17} style={{ color: '#b18cff' }} />}
                label="Design"
                active={p.page === 'design' && !p.activeArtifactId}
                onClick={p.onOpenDesign}
              />
              {pinnedArtifacts.map((a) => (
                <ArtifactRow
                  key={a.id}
                  artifact={a}
                  active={p.page === 'design' && p.activeArtifactId === a.id}
                  onOpen={p.onOpenArtifact}
                  onRename={setRenameArtifactTarget}
                  onDelete={p.onDeleteArtifact}
                  onUnpin={p.onUnpinArtifact}
                />
              ))}
              {pinned.map((c) => (
                <ConvRow key={c.id} conv={c} active={c.id === p.activeId && !p.page} streaming={p.streamingIds.has(c.id)} {...rowProps} />
              ))}
            </section>
          ) : pinned.length > 0 ? (
            <section>
              <h3 className="sb-heading">Pinned</h3>
              {pinned.map((c) => (
                <ConvRow key={c.id} conv={c} active={c.id === p.activeId && !p.page} streaming={p.streamingIds.has(c.id)} {...rowProps} />
              ))}
            </section>
          ) : null}

          {code ? (
            <CodeSidebar
              sessions={unpinned}
              activeId={p.page ? null : p.activeId}
              pinnedFolders={p.config.code.pinnedFolders}
              onSelect={p.onSelect}
              onNew={p.onNew}
              onDelete={p.onDelete}
              onPin={p.onPin}
              onRename={p.onRename}
            />
          ) : (
            <>
              {p.projects.length > 0 && (
                <section>
                  <h3 className="sb-heading">Projects</h3>
                  {p.projects.map((pr) => (
                    <ProjectGroup key={pr.id} {...p} project={pr} />
                  ))}
                </section>
              )}
              <section>
                <h3 className="sb-heading">Recents</h3>
                {recents.length === 0 && <div className="sb-empty">No chats yet</div>}
                {recents.slice(0, RECENTS_LIMIT).map((c) => (
                  <ConvRow key={c.id} conv={c} active={c.id === p.activeId && !p.page} streaming={p.streamingIds.has(c.id)} {...rowProps} />
                ))}
                {recents.length > 0 && (
                  <button type="button" className="sb-showall" onClick={p.onLibrary}>
                    Show all
                  </button>
                )}
              </section>
            </>
          )}
        </nav>

        <div className="sb-bottom">
          <Row icon={<LibraryBig size={17} />} label="Your library" active={p.page === 'library'} onClick={p.onLibrary} />
          <Row icon={<Compass size={17} />} label="Explore" active={p.page === 'explore'} onClick={p.onExplore} />
          <Row icon={<Search size={17} />} label="Search" onClick={p.onSearch} />
          <Menu
            placement="top-start"
            width={300}
            title={name}
            items={account}
            trigger={(t) => (
              <button type="button" className="sb-row sb-account" {...t}>
                <span className="sb-avatar" aria-hidden="true" data-sensitive>{name[0].toUpperCase()}</span>
                <span className="sb-label nb-truncate">
                  <span data-sensitive>{name}</span>
                  <span className="sb-sub"> · Local</span>
                </span>
                <ChevronDown size={13} className="sb-sub" />
              </button>
            )}
          />
        </div>
      </div>
      {p.config.ui.sidebarOpen && (
        <div
          className={'sb-resize' + (resizing ? ' is-active' : '')}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={SIDEBAR_MIN_W}
          aria-valuemax={SIDEBAR_MAX_W}
          aria-valuenow={clampSidebarWidth(p.sidebarWidth)}
          tabIndex={0}
          onPointerDown={onResizeDown}
          onPointerMove={onResizeMove}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={onResizeDoubleClick}
          onKeyDown={onResizeKey}
        />
      )}
      <Modal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} title="Send feedback" width={520}>
        <div className="np">
          <label className="np-folder-label" htmlFor="nimbus-feedback-text">What should we know? This saves a feedback file you can send to support.</label>
          <textarea
            id="nimbus-feedback-text"
            className="nb-input"
            style={{ minHeight: 140, width: '100%', resize: 'vertical' }}
            placeholder="Tell us what worked, what didn't, or what you'd like changed…"
            value={feedbackText}
            onChange={(e) => setFeedbackText(e.target.value)}
            data-autofocus
          />
          <div className="np-actions">
            <button type="button" className="nb-btn nb-btn-md nb-btn-default" onClick={() => setFeedbackOpen(false)}>Cancel</button>
            <button type="button" className="nb-btn nb-btn-md nb-btn-primary" disabled={!feedbackText.trim()} onClick={sendFeedback}>Save feedback</button>
          </div>
        </div>
      </Modal>
      <Modal open={changelogOpen} onClose={() => setChangelogOpen(false)} title={"What's new in Nimbus " + appVersion} width={560}>
        <div style={{ maxHeight: 460, overflowY: 'auto', lineHeight: 1.55, fontSize: 'var(--fs-base)' }}>
          <p style={{ marginTop: 0 }}><strong>{appVersion}</strong></p>
          <ul style={{ margin: '0 0 12px', paddingLeft: 20 }}>
            <li>Model picker provider sections are now collapsible in Chat and Code — click a heading to fold it away; your choice is remembered.</li>
            <li>Account menu rebuilt: Settings, live 7-day Usage, Help (shortcuts, changelog, logs, support), feedback, the New look (Beta) toggle, and log out.</li>
            <li>Google connectors: sign in with Google (Gmail, Calendar, Sheets, Docs and Drive) from Settings → Plugins → Google connectors.</li>
            <li>Providers: LM Studio, Ollama, oMLX, OpenCode, OpenRouter, Custom, and Anthropic — with prompt caching where supported.</li>
            <li>Plugins page: colored tiles and icons for Local plugins, Connectors, Skills, and Agents.</li>
          </ul>
          <p className="nb-muted" style={{ marginBottom: 0 }}>Earlier builds added Chat + Code modes, agents/subagents, MCP servers, routines, themes including the coffee set, resizable sidebars, and the iOS Simulator pane.</p>
        </div>
      </Modal>
      <ConfirmDialog
        open={logoutOpen}
        title="Log out of Nimbus?"
        description="This clears your profile name and every provider API key stored on this Mac. Conversations, settings, and model choices stay put — you'll just need to paste keys back in Settings → Providers to use cloud models again."
        confirmLabel="Log out"
        danger
        onConfirm={doLogout}
        onCancel={() => setLogoutOpen(false)}
      />
      <ArtifactRenameModal artifact={renameArtifactTarget} onClose={() => setRenameArtifactTarget(null)} onRename={p.onRenameArtifact} />
    </aside>
  )
}
