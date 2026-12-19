import { ChevronDown, Columns2, Move, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { IconButton, Menu, type MenuItem } from '../common'
import type { PaneNode, SplitDirection } from '../../../shared/windowLayout'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export interface LayoutPaneSession {
  id: string
  title: string
  cwd?: string
}

export interface LayoutPaneProps {
  pane: PaneNode
  focused: boolean
  onlyPane: boolean
  sidebarCollapsed: boolean
  sessions: LayoutPaneSession[]
  otherPanes: Array<{ id: string; title: string }>
  onFocus(): void
  onSplit(direction: SplitDirection): void
  onClose(): void
  onMoveTo(targetPaneId: string, direction: SplitDirection): void
  onSelectSession(sessionId: string | null): void
  onToggleSidebar(): void
  children: ReactNode
}

const SPLIT_ITEMS: Array<{ direction: SplitDirection; labelKey: string }> = [
  { direction: 'right', labelKey: 'code.layout.splitRight' },
  { direction: 'left', labelKey: 'code.layout.splitLeft' },
  { direction: 'bottom', labelKey: 'code.layout.splitDown' },
  { direction: 'top', labelKey: 'code.layout.splitUp' }
]

const MOVE_KEYS: Record<SplitDirection, string> = {
  left: 'code.layout.moveLeft',
  right: 'code.layout.moveRight',
  top: 'code.layout.moveTop',
  bottom: 'code.layout.moveBottom'
}

export function paneTitleOf(pane: PaneNode, sessions: LayoutPaneSession[]): string {
  if (!pane.sessionId) return getT()('code.layout.newSession')
  const s = sessions.find((x) => x.id === pane.sessionId)
  return (s && s.title) || getT()('code.layout.session')
}

export function LayoutPane(p: LayoutPaneProps) {
  const t = useT()
  const current = p.pane.sessionId ? p.sessions.find((s) => s.id === p.pane.sessionId) : null
  const title = p.pane.sessionId ? paneTitleOf(p.pane, p.sessions) : t('code.layout.newSession')

  const pickerItems: MenuItem[] = [
    { id: 'new-session', label: t('code.layout.newSession'), checked: !p.pane.sessionId, onSelect: () => p.onSelectSession(null) },
    ...(p.sessions.length ? [{ id: 'sep-sessions', type: 'separator' as const }] : []),
    ...p.sessions.map((s): MenuItem => ({
      id: s.id,
      label: s.title || t('code.layout.untitledSession'),
      checked: s.id === p.pane.sessionId,
      onSelect: () => p.onSelectSession(s.id)
    }))
  ]

  const splitItems: MenuItem[] = SPLIT_ITEMS.map((it): MenuItem => ({
    id: 'split-' + it.direction,
    label: t(it.labelKey),
    onSelect: () => p.onSplit(it.direction)
  }))

  const moveItems: MenuItem[] = p.otherPanes.length === 0
    ? [{ id: 'no-other-pane', label: t('code.layout.noOtherPane'), disabled: true }]
    : p.otherPanes.map((other): MenuItem => ({
        id: 'move-' + other.id,
        label: other.title,
        submenu: SPLIT_ITEMS.map((it): MenuItem => ({
          id: it.direction,
          label: t(MOVE_KEYS[it.direction]),
          onSelect: () => p.onMoveTo(other.id, it.direction)
        }))
      }))

  return (
    <section
      className={'cd-pane' + (p.focused ? ' is-focused' : '')}
      data-pane-id={p.pane.id}
      data-focused={p.focused ? 'true' : undefined}
      aria-label={t('code.layout.paneAria', { title })}
      onPointerDownCapture={() => { if (!p.focused) p.onFocus() }}
    >
      <div className="cd-pane-bar">
        <IconButton
          label={p.sidebarCollapsed ? t('code.layout.showSidebar') : t('code.layout.collapseSidebar')}
          icon={p.sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
          onClick={(e) => { e.stopPropagation(); p.onToggleSidebar() }}
        />
        <Menu
          items={pickerItems}
          placement="bottom-start"
          minWidth={250}
          searchable={p.sessions.length > 8}
          searchPlaceholder={t('code.layout.switchSessionPlaceholder')}
          trigger={(tp) => (
            <button type="button" className="cd-pane-title" title={t('code.layout.switchSessionTitle')} {...tp}>
              {current?.cwd && <span className="cd-pane-cwd" title={current.cwd}>{current.cwd.split('/').filter(Boolean).pop() || current.cwd}</span>}
              <span className="nb-truncate">{title}</span>
              <ChevronDown size={12} className="cd-pane-chev" aria-hidden />
            </button>
          )}
        />
        <div className="cd-pane-spacer" />
        <Menu
          items={splitItems}
          placement="bottom-end"
          minWidth={170}
          trigger={(tp) => <IconButton label={t('code.layout.splitPane')} icon={<Columns2 size={14} />} {...tp} />}
        />
        <Menu
          items={moveItems}
          placement="bottom-end"
          minWidth={190}
          disabled={p.otherPanes.length === 0}
          trigger={(tp) => <IconButton label={t('code.layout.movePane')} icon={<Move size={14} />} {...tp} />}
        />
        <IconButton
          label={p.onlyPane ? t('code.layout.closePaneLast') : t('code.layout.closePane')}
          icon={<X size={14} />}
          disabled={p.onlyPane}
          onClick={(e) => { e.stopPropagation(); if (!p.onlyPane) p.onClose() }}
        />
      </div>
      <div className="cd-pane-body">{p.children}</div>
    </section>
  )
}
