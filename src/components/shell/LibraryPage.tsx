import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, CalendarClock, Code2, Ellipsis, FileText, FolderSearch, MessageCircle, Pencil, Pin, PinOff, Play, Plus, Trash2 } from 'lucide-react'
import { Button, EmptyState, IconButton, Menu, SearchInput, Tabs, Toggle, formatRelativeTime } from '../common'
import { api } from '../../lib/api'
import type { Conversation, Project, RoutineInfo, ToolCall } from '../../lib/types'
import { PageHeader } from './PageHeader'
import { fuzzy, convSub } from './search'
import { basename, dirname } from '../chat/util'
import { ROUTINE_TEMPLATES, humanizeSchedule, type RoutineTemplate } from './routineTemplates'
import { useT } from '../../lib/i18n/useT'

type Tab = 'all' | 'chats' | 'code' | 'files' | 'scheduled'

interface CreatedFile {
  path: string
  sessionId: string
  sessionTitle: string
  ts: number
}

const WRITE_TOOLS = new Set(['Write', 'write_file', 'Edit', 'edit_file', 'NotebookEdit', 'MultiEdit'])

/** Files Nimbus wrote or edited across Code sessions (newest first, one row per path). */
export function collectFiles(sessions: Conversation[]): CreatedFile[] {
  const map = new Map<string, CreatedFile>()
  for (const s of sessions) {
    if (s.mode !== 'code') continue
    for (const m of s.messages) {
      const calls: ToolCall[] = m.toolCalls || []
      for (const tc of calls) {
        if (!WRITE_TOOLS.has(tc.name) || tc.status === 'error' || tc.status === 'denied') continue
        const path = (tc.input.file_path || tc.input.path || tc.input.notebook_path) as string | undefined
        if (!path || typeof path !== 'string') continue
        const ts = m.ts || tc.startedAt || s.updatedAt
        const prev = map.get(path)
        if (!prev || prev.ts < ts) map.set(path, { path, sessionId: s.id, sessionTitle: s.title, ts })
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.ts - a.ts)
}

export function LibraryPage(p: {
  conversations: Conversation[]
  projects: Project[]
  routines: RoutineInfo[]
  initialTab: 'all' | 'scheduled'
  onOpen(id: string): void
  onPin(id: string, pinned: boolean): void
  onDelete(id: string): void
  onNewRoutine(): void
  onNewRoutineFromTemplate(t: RoutineTemplate): void
  onEditRoutine(r: RoutineInfo): void
  onDeleteRoutine(id: string): void
  onToggleRoutine(r: RoutineInfo, enabled: boolean): void
  onRunRoutineNow(r: RoutineInfo): void
}) {
  const t = useT()
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  useEffect(() => {
    setTab(p.initialTab === 'scheduled' ? 'scheduled' : 'all')
  }, [p.initialTab])
  const live = useMemo(() => p.conversations.filter((c) => !c.archived), [p.conversations])
  const files = useMemo(() => collectFiles(live), [live])

  const rows = useMemo(() => {
    return live
      .filter((c) => (tab === 'chats' ? c.mode !== 'code' : tab === 'code' ? c.mode === 'code' : true))
      .map((c) => {
        const score = q ? Math.max(fuzzy(q, c.title), c.messages.some((m) => m.content.toLowerCase().includes(q.toLowerCase())) ? 5 : 0) : 1
        return { c, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => (q ? b.score - a.score : 0) || b.c.updatedAt - a.c.updatedAt)
      .map((x) => x.c)
  }, [live, tab, q])

  const fileRows = useMemo(() => files.filter((f) => !q || fuzzy(q, f.path) > 0 || fuzzy(q, f.sessionTitle) > 0), [files, q])

  return (
    <div className="pg">
      <PageHeader left={<h1 className="pg-title">{t('shell.library.title')}</h1>} />
      <div className="pg-scroll">
        <div className="pg-body">
          <div className="pg-toolbar">
            <SearchInput value={q} onChange={setQ} placeholder={t('shell.library.searchPlaceholder')} className="pg-search" />
            <Tabs<Tab>
              size="md"
              value={tab}
              onChange={setTab}
              aria-label={t('shell.library.filterAria')}
              tabs={[
                { id: 'all', label: 'All', count: live.length },
                { id: 'chats', label: 'Chats' },
                { id: 'code', label: 'Code' },
                { id: 'files', label: 'Files', count: files.length },
                { id: 'scheduled', label: 'Scheduled', count: p.routines.length }
              ]}
            />
          </div>

          {tab === 'scheduled' ? (
            <ScheduledSection
              routines={p.routines}
              query={q}
              onNew={p.onNewRoutine}
              onTemplate={p.onNewRoutineFromTemplate}
              onEdit={p.onEditRoutine}
              onDelete={p.onDeleteRoutine}
              onToggle={p.onToggleRoutine}
              onRun={p.onRunRoutineNow}
            />
          ) : tab === 'files' ? (
            fileRows.length === 0 ? (
              <EmptyState icon={<FileText size={26} />} title={t('shell.library.noFilesTitle')} description={t('shell.library.noFilesDescription')} />
            ) : (
              <ul className="pg-list">
                {fileRows.map((f) => (
                  <li key={f.path}>
                    <div className="pg-item" role="button" tabIndex={0} onClick={() => void api.revealPath(f.path)} onKeyDown={(e) => e.key === 'Enter' && void api.revealPath(f.path)}>
                      <span className="pg-item-icon"><FileText size={17} /></span>
                      <span className="pg-item-main">
                        <span className="pg-item-title nb-truncate">{basename(f.path)}</span>
                        <span className="pg-item-meta nb-truncate">{dirname(f.path)} · {f.sessionTitle}</span>
                      </span>
                      <span className="pg-item-time">{formatRelativeTime(f.ts)}</span>
                      <IconButton label={t('shell.library.openSession')} icon={<Code2 size={15} />} onClick={(e) => { e.stopPropagation(); p.onOpen(f.sessionId) }} />
                      <IconButton label={t('shell.library.revealInFinder')} icon={<FolderSearch size={15} />} onClick={(e) => { e.stopPropagation(); void api.revealPath(f.path) }} />
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<MessageCircle size={26} />}
              title={q ? 'Nothing matches' : 'Your library is empty'}
              description={q ? 'Try a different search.' : 'Chats and Code sessions you start will be listed here.'}
            />
          ) : (
            <ul className="pg-list">
              {rows.map((c) => {
                const sub = convSub(c, p.projects)
                return (
                  <li key={c.id}>
                    <div className="pg-item" role="link" tabIndex={0} onClick={() => p.onOpen(c.id)} onKeyDown={(e) => e.key === 'Enter' && p.onOpen(c.id)}>
                      <span className="pg-item-icon">{c.mode === 'code' ? <Code2 size={17} /> : <MessageCircle size={17} />}</span>
                      <span className="pg-item-main">
                        <span className="pg-item-title nb-truncate">{c.title}{c.pinned && <Pin size={12} className="pg-pin" />}</span>
                        <span className="pg-item-meta nb-truncate">
                          {c.mode === 'code' ? 'Code' : 'Chat'}{sub ? ' · ' + sub : ''} · {c.messages.filter((m) => m.role === 'user' || m.role === 'assistant').length} messages
                        </span>
                      </span>
                      <span className="pg-item-time">{formatRelativeTime(c.updatedAt)}</span>
                      <span onClick={(e) => e.stopPropagation()}>
                        <Menu
                          placement="bottom-end"
                          items={[
                            { id: 'pin', label: c.pinned ? 'Unpin' : 'Pin', icon: c.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => p.onPin(c.id, !c.pinned) },
                            { id: 'del', label: t('shell.library.delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => p.onDelete(c.id) }
                          ]}
                          trigger={(t) => <IconButton label="More" icon={<Ellipsis size={16} />} {...(t as object)} />}
                        />
                      </span>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}

function ScheduledSection(p: {
  routines: RoutineInfo[]
  query: string
  onNew(): void
  onTemplate(t: RoutineTemplate): void
  onEdit(r: RoutineInfo): void
  onDelete(id: string): void
  onToggle(r: RoutineInfo, enabled: boolean): void
  onRun(r: RoutineInfo): void
}) {
  const [showTemplates, setShowTemplates] = useState(false)
  const t = useT()
  const q = p.query.trim().toLowerCase()
  const list = p.routines.filter((r) => !q || r.title.toLowerCase().includes(q))
  return (
    <div className="rt">
      <div className="rt-head">
        <div className="rt-head-text">
          <h2>{t('shell.library.routinesTitle')}</h2>
          <p>{t('shell.library.routinesDescription')}</p>
        </div>
        <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={p.onNew}>{t('shell.library.newRoutine')}</Button>
      </div>

      {list.length === 0 ? (
        <EmptyState
          icon={<CalendarClock size={26} />}
          title={t('shell.library.noScheduledTitle')}
          description={t('shell.library.noScheduledDescription')}
          action={<Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={p.onNew}>{t('shell.library.newRoutine')}</Button>}
        />
      ) : (
        <ul className="pg-list">
          {list.map((r) => (
            <li key={r.id}>
              <div className="pg-item rt-row">
                <span className="pg-item-icon"><CalendarClock size={17} /></span>
                <span className="pg-item-main">
                  <span className="pg-item-title nb-truncate">{r.title}</span>
                  <span className="pg-item-meta nb-truncate">
                    {humanizeSchedule(r.schedule)}
                    {r.lastRunAt ? ' · ' + t('shell.library.lastRun') + ' ' + formatRelativeTime(r.lastRunAt) : ''}
                    {r.lastStatus === 'error' ? t('shell.library.lastRunFailed') : ''}
                    {r.lastStatus === 'running' ? t('shell.library.running') : ''}
                    {r.lastStatus === 'interrupted' ? t('shell.library.interrupted') : ''}
                  </span>
                </span>
                <Toggle checked={r.enabled} onChange={(v) => p.onToggle(r, v)} label={t('shell.library.enableRoutine', { title: r.title })} />
                <IconButton label={t('shell.library.runNow')} icon={<Play size={15} />} onClick={() => p.onRun(r)} />
                <Menu
                  placement="bottom-end"
                  items={[
                    { id: 'run', label: t('shell.library.runNow'), icon: <Play size={15} />, onSelect: () => p.onRun(r) },
                    { id: 'edit', label: t('shell.library.edit'), icon: <Pencil size={15} />, onSelect: () => p.onEdit(r) },
                    { id: 'sep', type: 'separator' },
                    { id: 'del', label: t('shell.library.delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => p.onDelete(r.id) }
                  ]}
                  trigger={(tp) => <IconButton label={t('shell.library.routineActions')} icon={<Ellipsis size={16} />} {...(tp as object)} />}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      <button type="button" className="rt-tpl-link" aria-expanded={showTemplates} onClick={() => setShowTemplates(!showTemplates)}>
        {t('shell.library.templates')} {showTemplates ? '↓' : '→'}
      </button>

      {showTemplates && (
        <div className="rt-gallery">
          {(['Chat', 'Code'] as const).map((group) => (
            <section key={group} className="ex-section">
              <h3 className="ex-heading">{group} templates</h3>
              <div className="ex-grid">
                {ROUTINE_TEMPLATES.filter((t) => t.group === group).map((t) => (
                  <button key={t.id} type="button" className="ex-card" onClick={() => p.onTemplate(t)}>
                    <span className="ex-card-title">{t.name}<ArrowUpRight size={14} /></span>
                    <span className="ex-card-text">{t.blurb}</span>
                    <span className="rt-tpl-schedule">{humanizeSchedule(t.schedule)}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
