import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CornerDownLeft, Code2, Folder, MessageCircle, MessageCirclePlus, Plus, Search, SquarePen, X } from 'lucide-react'
import { Kbd, Modal, Tabs, formatRelativeTime, useDebouncedValue } from '../common'
import type { Conversation, Project } from '../../lib/types'
import { searchAll, type Hit, type SearchTab } from './search'
import { api } from '../../lib/api'
import { useT } from '../../lib/i18n/useT'

export interface SearchModalProps {
  open: boolean
  variant: 'palette' | 'search'
  conversations: Conversation[]
  projects: Project[]
  onClose(): void
  onOpenConversation(id: string): void
  onOpenProject(id: string): void
  /** `prompt` → start a new chat with this text (sent). */
  onNewChat(prompt?: string): void
  onNewCodeSession(): void
  onNewProject(): void
  /** Tab: compose a new chat from the query (text goes into the composer, not sent). */
  onCompose(query: string): void
  onTogglePin(id: string): void
  /** Prefilled query when opened from a deep link (e.g. nimbus://search?q=…). */
  initialQuery?: string
}

type Row =
  | { key: string; type: 'hit'; hit: Hit }
  | { key: string; type: 'action'; id: 'ask' | 'new-chat' | 'new-code' | 'new-project'; label: string; icon: ReactNode }

const TABS: { id: SearchTab; label: string; labelKey: string }[] = [
  { id: 'all', label: 'All', labelKey: 'search.tab.all' },
  { id: 'chats', label: 'Chats', labelKey: 'search.tab.chats' },
  { id: 'code', label: 'Code', labelKey: 'search.tab.code' },
  { id: 'projects', label: 'Projects', labelKey: 'search.tab.projects' }
]

function HitIcon({ kind }: { kind: Hit['kind'] }) {
  if (kind === 'code') return <Code2 size={16} />
  if (kind === 'project') return <Folder size={16} />
  return <MessageCircle size={16} />
}

function Preview({ hit, conv, project, pos }: { hit: Hit; conv?: Conversation; project?: Project; pos: { left: number; top: number } }) {
  const t = useT()
  const lines: { role: string; text: string }[] = []
  if (conv) {
    const u = conv.messages.find((m) => m.role === 'user' && m.content.trim())
    const a = [...conv.messages].reverse().find((m) => m.role === 'assistant' && m.content.trim())
    if (u) lines.push({ role: t('search.preview.you'), text: u.content })
    if (a && a !== u) lines.push({ role: 'Nimbus', text: a.content.replace(/<think>[\s\S]*?<\/think>/g, '').trim() })
  }
  return createPortal(
    <div className="sm-preview" style={{ left: pos.left, top: pos.top }} aria-hidden="true">
      <div className="sm-preview-body">
        <div className="sm-preview-title">{hit.title}</div>
        {project && (
          <div className="sm-preview-text">{project.instructions.trim() || t('search.preview.noInstructions')}</div>
        )}
        {project?.path && <div className="sm-preview-meta">{project.path}</div>}
        {lines.map((l, i) => (
          <div key={i} className="sm-preview-msg">
            <span>{l.role}</span>
            <p>{l.text.slice(0, 280)}</p>
          </div>
        ))}
        {conv && !lines.length && <div className="sm-preview-text">{t('search.preview.noMessages')}</div>}
      </div>
      <div className="sm-preview-foot">
        <span>{hit.kind === 'code' ? t('search.tab.code') : hit.kind === 'project' ? t('search.preview.project') : t('search.preview.chat')}{hit.sub ? ' · ' + hit.sub : ''}</span>
        <span>{formatRelativeTime(hit.ts)}</span>
      </div>
    </div>,
    document.body
  )
}

/** ⌘K "Search or start a session" / ⇧⌘K "Search". */
export function SearchModal(p: SearchModalProps) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<SearchTab>('all')
  const [idx, setIdx] = useState(0)
  const [fts, setFts] = useState<Hit[]>([])
  const q = useDebouncedValue(query, 90)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    if (p.open) { setQuery(p.initialQuery || ''); setTab('all'); setIdx(0) }
  }, [p.open, p.variant, p.initialQuery])
  useEffect(() => { setIdx(0) }, [q, tab])

  useEffect(() => {
    let live = true
    if (!p.open || !q.trim()) { setFts([]); return }
    const timer = setTimeout(() => {
      void api.searchChats(q, 20).then((rows) => {
        if (!live) return
        const mapped: Hit[] = rows.map((r) => {
          const c = p.conversations.find((x) => x.id === r.id)
          const kind: Hit['kind'] = c?.mode === 'code' ? 'code' : 'chat'
          return { id: r.id, kind, title: c?.title || r.title || t('search.preview.chat'), sub: '', ts: c?.updatedAt || 0, score: 9, snippet: r.snippet || undefined }
        }).filter((h) => h.title)
        setFts(mapped)
      }).catch(() => { if (live) setFts([]) })
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [p.open, q, p.conversations])
  const hits = useMemo(() => {
    const base = p.open ? searchAll(q, p.conversations, p.projects, tab, q ? 40 : 8) : []
    if (!p.open || !q.trim() || tab === 'projects') return base
    const seen = new Set(base.map((h) => h.kind + h.id))
    const extra = fts.filter((h) => (tab === 'all' || (tab === 'chats' && h.kind === 'chat') || (tab === 'code' && h.kind === 'code')) && !seen.has(h.kind + h.id))
    return [...base, ...extra].slice(0, 40)
  }, [p.open, q, tab, p.conversations, p.projects, fts])

  const rows: Row[] = useMemo(() => {
    const out: Row[] = hits.map((h) => ({ key: h.kind + h.id, type: 'hit', hit: h }))
    const actions: Row[] = []
    const typed = query.trim()
    if (typed && p.variant === 'palette') actions.push({ key: 'a-ask', type: 'action', id: 'ask', label: t('search.action.ask', { query: typed.length > 46 ? typed.slice(0, 44) + '…' : typed }), icon: <MessageCirclePlus size={16} /> })
    if (tab === 'all' || tab === 'chats') actions.push({ key: 'a-chat', type: 'action', id: 'new-chat', label: t('search.action.newChat'), icon: <SquarePen size={16} /> })
    if (tab === 'all' || tab === 'code') actions.push({ key: 'a-code', type: 'action', id: 'new-code', label: t('search.action.newCode'), icon: <Code2 size={16} /> })
    if (tab === 'projects') actions.push({ key: 'a-proj', type: 'action', id: 'new-project', label: t('search.action.newProject'), icon: <Plus size={16} /> })
    return [...out, ...actions]
  }, [hits, tab, query, p.variant, t])

  const active = rows[Math.min(idx, rows.length - 1)]

  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [idx, rows])

  // Place the preview card to the right of the modal when there is room.
  useLayoutEffect(() => {
    if (!p.open) return
    const place = (): void => {
      const m = root.current?.closest('.nb-modal') as HTMLElement | null
      if (!m) return
      const r = m.getBoundingClientRect()
      setPos(r.right + 12 + 292 < window.innerWidth ? { left: r.right + 12, top: r.top + 124 } : null)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [p.open])

  const run = (row: Row | undefined): void => {
    if (!row) return
    if (row.type === 'hit') {
      p.onClose()
      if (row.hit.kind === 'project') p.onOpenProject(row.hit.id)
      else p.onOpenConversation(row.hit.id)
      return
    }
    p.onClose()
    if (row.id === 'ask') p.onNewChat(query.trim())
    else if (row.id === 'new-chat') p.onNewChat()
    else if (row.id === 'new-code') p.onNewCodeSession()
    else p.onNewProject()
  }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const input = e.target as HTMLInputElement
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => (rows.length ? (i + 1) % rows.length : 0)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0)) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (e.altKey && active?.type === 'hit' && active.hit.kind !== 'project') p.onTogglePin(active.hit.id)
      else run(active)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      p.onClose()
      p.onCompose(query.trim())
    } else if ((e.key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === 0) || (e.key === 'ArrowRight' && input.selectionStart === input.value.length)) {
      const i = TABS.findIndex((t) => t.id === tab)
      const n = TABS[(i + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length]
      e.preventDefault()
      setTab(n.id)
    }
  }

  const hitSection = hits.length > 0
  const activeHit = active?.type === 'hit' ? active.hit : null
  const previewConv = activeHit && activeHit.kind !== 'project' ? p.conversations.find((c) => c.id === activeHit.id) : undefined
  const previewProject = activeHit && activeHit.kind === 'project' ? p.projects.find((x) => x.id === activeHit.id) : undefined

  const hitRows = rows.filter((r) => r.type === 'hit')
  const actionRows = rows.filter((r) => r.type === 'action')
  const renderRow = (r: Row): ReactNode => {
    const isActive = active?.key === r.key
    const n = rows.indexOf(r)
    return (
      <div
        key={r.key}
        role="option"
        aria-selected={isActive}
        data-active={isActive}
        className={'sm-row' + (isActive ? ' is-active' : '')}
        onMouseMove={() => idx !== n && setIdx(n)}
        onClick={() => run(r)}
      >
        <span className="sm-row-icon">{r.type === 'hit' ? <HitIcon kind={r.hit.kind} /> : r.icon}</span>
        {r.type === 'hit' ? (
          <>
            <span className="sm-row-title nb-truncate">{r.hit.title}</span>
            {r.hit.sub && <span className="sm-row-sub nb-truncate">· {r.hit.sub}</span>}
            {r.hit.snippet && <span className="sm-row-snippet nb-truncate">{r.hit.snippet}</span>}
            <span className="nb-spacer" />
            {isActive ? <span className="sm-enter"><CornerDownLeft size={13} /></span> : <span className="sm-row-time">{formatRelativeTime(r.hit.ts)}</span>}
          </>
        ) : (
          <>
            <span className="sm-row-title nb-truncate">{r.label}</span>
            <span className="nb-spacer" />
            {isActive && <span className="sm-enter"><CornerDownLeft size={13} /></span>}
          </>
        )}
      </div>
    )
  }

  return (
    <Modal open={p.open} onClose={p.onClose} placement="top" hideHeader width={672} ariaLabel={p.variant === 'palette' ? t('search.paletteTitle') : t('search.title')}>
      <div className="sm" ref={root} onKeyDown={onKeyDown}>
        <div className="sm-top">
          <Search size={17} className="sm-top-icon" />
          <input
            data-autofocus
            className="sm-input"
            value={query}
            spellCheck={false}
            placeholder={p.variant === 'palette' ? t('search.paletteTitle') : t('search.title')}
            aria-label={t('search.inputAria')}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="nb-modal-close" aria-label={t('search.close')} onClick={p.onClose}><X size={18} /></button>
        </div>
        <div className="sm-tabs">
          <Tabs<SearchTab> tabs={TABS.map((x) => ({ id: x.id, label: t(x.labelKey) }))} value={tab} onChange={setTab} aria-label={t('search.typeAria')} />
        </div>
        <div className="sm-list" ref={list} role="listbox">
          {hitSection && <div className="sm-section">{query.trim() ? t('search.results') : t('search.recents')}</div>}
          {hitRows.map(renderRow)}
          {!hitSection && query.trim() && <div className="sm-empty">{t('search.noResults', { query: query.trim() })}</div>}
          {!hitSection && !query.trim() && <div className="sm-empty">{t('search.empty')}</div>}
          <div className="sm-section">{t('search.actions')}</div>
          {actionRows.map(renderRow)}
        </div>
        <div className="sm-foot">
          <span>{t('search.footer.close')} <Kbd>Esc</Kbd></span>
          <span>{t('search.footer.changeType')} <Kbd>←</Kbd><Kbd>→</Kbd></span>
          <span>{t('search.footer.open')} <Kbd>↵</Kbd></span>
          <span>{t('search.footer.pin')} <Kbd>⌥</Kbd><Kbd>↵</Kbd></span>
          <span className="nb-spacer" />
          <span>{t('search.footer.compose')} <Kbd>Tab</Kbd></span>
        </div>
      </div>
      {pos && activeHit && <Preview hit={activeHit} conv={previewConv} project={previewProject} pos={pos} />}
    </Modal>
  )
}
