import { useEffect, useRef, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import type { LayoutNode, PaneNode, SplitDirection, SplitNode, WindowLayout } from '../../../shared/windowLayout'
import { panes } from '../../../shared/windowLayout'
import { LayoutPane, paneTitleOf, type LayoutPaneSession } from './LayoutPane'
import { useT } from '../../lib/i18n/useT'

export interface LayoutWorkspaceProps {
  layout: WindowLayout
  sessions: LayoutPaneSession[]
  sidebarCollapsed: boolean
  onFocusPane(paneId: string): void
  onSplitPane(paneId: string, direction: SplitDirection): void
  onClosePane(paneId: string): void
  onMovePane(paneId: string, targetPaneId: string, direction: SplitDirection): void
  onSetPaneSession(paneId: string, sessionId: string | null): void
  onMoveFocus(direction: SplitDirection): void
  onResizeSplit(splitId: string, ratio: number): void
  onToggleSidebar(): void
  renderPaneContent(pane: PaneNode): ReactNode
}

interface SharedProps {
  sessions: LayoutPaneSession[]
  focusedPaneId: string
  onlyPane: boolean
  sidebarCollapsed: boolean
  paneNodes: PaneNode[]
  onFocusPane(paneId: string): void
  onSplitPane(paneId: string, direction: SplitDirection): void
  onClosePane(paneId: string): void
  onMovePane(paneId: string, targetPaneId: string, direction: SplitDirection): void
  onSetPaneSession(paneId: string, sessionId: string | null): void
  onResizeSplit(splitId: string, ratio: number): void
  onToggleSidebar(): void
  renderPaneContent(pane: PaneNode): ReactNode
}

function PaneView({ pane, shared }: { pane: PaneNode; shared: SharedProps }) {
  const otherPanes = shared.paneNodes
    .filter((n) => n.id !== pane.id)
    .map((n) => ({ id: n.id, title: paneTitleOf(n, shared.sessions) }))
  return (
    <LayoutPane
      pane={pane}
      focused={pane.id === shared.focusedPaneId}
      onlyPane={shared.onlyPane}
      sidebarCollapsed={shared.sidebarCollapsed}
      sessions={shared.sessions}
      otherPanes={otherPanes}
      onFocus={() => shared.onFocusPane(pane.id)}
      onSplit={(direction) => shared.onSplitPane(pane.id, direction)}
      onClose={() => shared.onClosePane(pane.id)}
      onMoveTo={(targetPaneId, direction) => shared.onMovePane(pane.id, targetPaneId, direction)}
      onSelectSession={(sessionId) => shared.onSetPaneSession(pane.id, sessionId)}
      onToggleSidebar={shared.onToggleSidebar}
    >
      {shared.renderPaneContent(pane)}
    </LayoutPane>
  )
}

function SplitView({ split, shared }: { split: SplitNode; shared: SharedProps }) {
  const t = useT()
  const containerRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointerId: number; rect: DOMRect } | null>(null)

  const ratioFrom = (e: { clientX: number; clientY: number }): number => {
    const d = drag.current
    if (!d) return split.ratio
    return split.orientation === 'row'
      ? (e.clientX - d.rect.left) / Math.max(1, d.rect.width)
      : (e.clientY - d.rect.top) / Math.max(1, d.rect.height)
  }
  const onDown = (e: RPointerEvent<HTMLDivElement>): void => {
    const el = containerRef.current
    if (!el) return
    e.preventDefault()
    e.stopPropagation()
    drag.current = { pointerId: e.pointerId, rect: el.getBoundingClientRect() }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
  }
  const onMove = (e: RPointerEvent<HTMLDivElement>): void => {
    if (!drag.current || drag.current.pointerId !== e.pointerId) return
    shared.onResizeSplit(split.id, ratioFrom(e))
  }
  const onUp = (e: RPointerEvent<HTMLDivElement>): void => {
    if (!drag.current || drag.current.pointerId !== e.pointerId) return
    drag.current = null
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* ignore */ }
  }
  const onKey = (e: RKeyboardEvent<HTMLDivElement>): void => {
    let delta = 0
    if (split.orientation === 'row') {
      if (e.key === 'ArrowLeft') delta = -0.04
      else if (e.key === 'ArrowRight') delta = 0.04
    } else {
      if (e.key === 'ArrowUp') delta = -0.04
      else if (e.key === 'ArrowDown') delta = 0.04
    }
    if (!delta) return
    e.preventDefault()
    e.stopPropagation()
    shared.onResizeSplit(split.id, split.ratio + delta)
  }

  return (
    <div className={'cd-layout-split is-' + split.orientation} ref={containerRef} data-split-id={split.id}>
      <div className="cd-layout-cell" style={{ flexGrow: split.ratio, flexBasis: 0 }}>
        <NodeView node={split.first} shared={shared} />
      </div>
      <div
        className={'cd-divider is-' + split.orientation}
        role="separator"
        aria-orientation={split.orientation === 'row' ? 'vertical' : 'horizontal'}
        aria-label={t('code.layout.resizePanes')}
        tabIndex={0}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
        onDoubleClick={() => shared.onResizeSplit(split.id, 0.5)}
      />
      <div className="cd-layout-cell" style={{ flexGrow: 1 - split.ratio, flexBasis: 0 }}>
        <NodeView node={split.second} shared={shared} />
      </div>
    </div>
  )
}

function NodeView({ node, shared }: { node: LayoutNode; shared: SharedProps }) {
  if (node.type === 'pane') return <PaneView pane={node} shared={shared} />
  return <SplitView split={node} shared={shared} />
}

const ARROW_DIRECTIONS: Record<string, SplitDirection> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'top',
  ArrowDown: 'bottom'
}

export function LayoutWorkspace(p: LayoutWorkspaceProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const latest = useRef(p)
  latest.current = p

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return
      const root = rootRef.current
      if (!root) return
      if (root.closest('.code-host.is-hidden')) return
      if (document.querySelector('.nb-modal-backdrop, .nb-popover')) return
      if (!(e.metaKey || e.ctrlKey) || !e.altKey) return
      const cur = latest.current
      const dir = ARROW_DIRECTIONS[e.key]
      if (dir) {
        e.preventDefault()
        e.stopPropagation()
        cur.onMoveFocus(dir)
        return
      }
      if (e.code === 'Backslash') {
        e.preventDefault()
        e.stopPropagation()
        cur.onSplitPane(cur.layout.focusedPaneId, e.shiftKey ? 'bottom' : 'right')
        return
      }
      // ⌘⌥X closes the focused pane (⌘W closes the window and ⌘⌥W closes all windows in the app menu)
      if (e.code === 'KeyX') {
        e.preventDefault()
        e.stopPropagation()
        cur.onClosePane(cur.layout.focusedPaneId)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const list = panes(p.layout)
  const shared: SharedProps = {
    sessions: p.sessions,
    focusedPaneId: p.layout.focusedPaneId,
    onlyPane: list.length <= 1,
    sidebarCollapsed: p.sidebarCollapsed,
    paneNodes: list,
    onFocusPane: p.onFocusPane,
    onSplitPane: p.onSplitPane,
    onClosePane: p.onClosePane,
    onMovePane: p.onMovePane,
    onSetPaneSession: p.onSetPaneSession,
    onResizeSplit: p.onResizeSplit,
    onToggleSidebar: p.onToggleSidebar,
    renderPaneContent: p.renderPaneContent
  }

  return (
    <div className="cd-layout" ref={rootRef} data-layout-panes={list.length}>
      <NodeView node={p.layout.root} shared={shared} />
    </div>
  )
}
