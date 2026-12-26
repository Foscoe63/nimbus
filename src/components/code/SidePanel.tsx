import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent } from 'react'
import { AppWindow, ChevronDown, FileText, Folder, Globe, LayoutPanelLeft, Maximize2, Minimize2, PanelRight, Plus, Share, Smartphone, SquarePlus, Terminal as TerminalIcon, X, FileDiff } from 'lucide-react'
import { IconButton, Kbd, Menu, type MenuItem } from '../common'
import type { AppConfig, Conversation } from '../../lib/types'
import { ArtifactPane } from './ArtifactPane'
import { SimulatorPane } from './SimulatorPane'
import { BrowserPane } from './BrowserPane'
import { ChangesPane } from './ChangesPane'
import { DetailsPane } from './DetailsPane'
import { FileViewer, FilesPane } from './FilesPane'
import { TerminalPane, disposeTerminal } from './TerminalPane'
import type { LiveState } from './useAgentRun'
import { basename } from './util'
import { accelFor } from '../../../shared/shortcuts'
import { ModPaneView } from '../mods/ModsChrome'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export type PaneKind = 'changes' | 'browser' | 'files' | 'terminal' | 'file' | 'artifact' | 'simulator' | 'mod'
export interface PanelTab { id: string; kind: PaneKind; title: string; url?: string; path?: string }
export interface PanelState { tabs: PanelTab[]; active: string } // active: 'details' | 'launcher' | tab id

export const newPanelState = (hasSession: boolean): PanelState => ({ tabs: [], active: hasSession ? 'details' : 'launcher' })

let seq = 0
export function makeTab(kind: PaneKind, extra: Partial<PanelTab> = {}): PanelTab {
  const t = getT()
  const titles: Record<PaneKind, string> = { changes: t('code.tab.changes'), browser: t('code.tab.newTab'), files: t('code.tab.files'), terminal: t('code.tab.terminal'), file: t('code.tab.file'), artifact: t('code.tab.artifactPreview'), simulator: t('code.tab.iosSimulator'), mod: t('code.tab.modPane') }
  return { id: kind + '-' + Date.now().toString(36) + (seq++).toString(36), kind, title: titles[kind], ...extra }
}

const ICONS: Record<PaneKind, React.ReactNode> = {
  changes: <FileDiff size={15} />, browser: <Globe size={15} />, files: <Folder size={15} />, terminal: <TerminalIcon size={15} />, file: <FileText size={15} />, artifact: <AppWindow size={15} />, simulator: <Smartphone size={15} />, mod: <LayoutPanelLeft size={15} />
}
const LAUNCH: Array<{ kind: Exclude<PaneKind, 'file'>; labelKey: string; shortcutId: string }> = [
  { kind: 'changes', labelKey: 'code.tab.changes', shortcutId: 'show-changes' },
  { kind: 'browser', labelKey: 'code.tab.browser', shortcutId: 'show-browser' },
  { kind: 'files', labelKey: 'code.tab.files', shortcutId: 'show-files' },
  { kind: 'terminal', labelKey: 'code.tab.terminal', shortcutId: 'show-terminal' }
]

export interface SidePanelProps {
  state: PanelState
  onState(next: PanelState): void
  session: Conversation | null
  sessionKey: string
  config: AppConfig
  live: LiveState
  messages: Conversation['messages']
  cwd: string
  expanded: boolean
  onExpand(v: boolean): void
  onClose(): void
  onExport?(): void
  onOpenSettings(page?: string): void
  onPrCreated(url: string): void
  /** persists ui.sidePanelWidth when the user drags the resize handle */
  onConfigChange?(next: AppConfig): void
}

export const PANEL_MIN_W = 260
export const PANEL_MAX_W = 720
export const PANEL_DEFAULT_W = 327
export function clampPanelWidth(w: number | undefined | null): number {
  const n = Math.round(w || PANEL_DEFAULT_W)
  return Math.max(PANEL_MIN_W, Math.min(PANEL_MAX_W, isFinite(n) ? n : PANEL_DEFAULT_W))
}

export function SidePanel(p: SidePanelProps) {
  const t = useT()
  const { state, onState } = p
  const hasSession = !!p.session
  const active = state.active

  // ---- drag-to-resize (persisted to config.ui.sidePanelWidth) ----
  const configRef = useRef(p.config)
  configRef.current = p.config
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ x: number; w: number; id: number } | null>(null)
  const configWidth = clampPanelWidth(p.config.ui.sidePanelWidth)
  const width = dragWidth ?? configWidth
  // once the shell has applied the persisted width, hand control back to the config value
  useEffect(() => { if (dragWidth !== null && configWidth === dragWidth) setDragWidth(null) }, [configWidth, dragWidth])
  const persistWidth = (w: number): void => {
    const c = configRef.current
    const next = clampPanelWidth(w)
    if (c.ui.sidePanelWidth !== next) p.onConfigChange?.({ ...c, ui: { ...c.ui, sidePanelWidth: next } })
  }
  const resetWidth = (): void => { setDragWidth(PANEL_DEFAULT_W); persistWidth(PANEL_DEFAULT_W) }
  const onHandleDown = (e: RPointerEvent<HTMLDivElement>): void => {
    if (p.expanded) return
    e.preventDefault()
    dragRef.current = { x: e.clientX, w: width, id: e.pointerId }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
    setDragging(true)
  }
  const onHandleMove = (e: RPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.id) return
    setDragWidth(clampPanelWidth(d.w - (e.clientX - d.x)))
  }
  const endDrag = (e: RPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.id) return
    const final = clampPanelWidth(d.w - (e.clientX - d.x))
    dragRef.current = null
    setDragging(false)
    setDragWidth(final)
    persistWidth(final)
  }
  const onHandleKey = (e: RKeyboardEvent<HTMLDivElement>): void => {
    if (p.expanded) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const next = clampPanelWidth(width + (e.key === 'ArrowLeft' ? 8 : -8))
      setDragWidth(next)
      persistWidth(next)
    } else if (e.key === 'Home') { e.preventDefault(); setDragWidth(PANEL_MIN_W); persistWidth(PANEL_MIN_W) }
    else if (e.key === 'End') { e.preventDefault(); setDragWidth(PANEL_MAX_W); persistWidth(PANEL_MAX_W) }
  }
  const partition = useMemo(() => {
    const k = p.config.capabilities.keepCookies
    return k === 'forever' ? 'persist:nimbus-browser' : k === 'per-session' ? 'nimbus-browser-' + p.sessionKey : 'nimbus-browser'
  }, [p.config.capabilities.keepCookies, p.sessionKey])

  const open = (kind: PaneKind, extra?: Partial<PanelTab>): void => {
    const tab = makeTab(kind, extra)
    onState({ tabs: [...state.tabs, tab], active: tab.id })
  }
  const close = (id: string): void => {
    const t = state.tabs.find((x) => x.id === id)
    if (t?.kind === 'terminal') disposeTerminal(id)
    const tabs = state.tabs.filter((x) => x.id !== id)
    let next = state.active
    if (state.active === id) {
      const i = state.tabs.findIndex((x) => x.id === id)
      next = tabs[Math.min(i, tabs.length - 1)]?.id ?? (hasSession ? 'details' : 'launcher')
    }
    onState({ tabs, active: next })
  }
  const patch = (id: string, m: Partial<PanelTab>): void => onState({ ...state, tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...m } : t)) })

  const plus: MenuItem[] = [
    ...LAUNCH.map((l) => ({ id: l.kind, label: t(l.labelKey), icon: ICONS[l.kind], shortcut: accelFor(l.shortcutId, p.config.desktop.shortcuts) || undefined, onSelect: () => open(l.kind) })),
    { id: 'artifact', label: t('code.tab.artifactPreview'), icon: <AppWindow size={15} />, onSelect: () => open('artifact') },
    { id: 'simulator', label: t('code.tab.iosSimulator'), icon: <Smartphone size={15} />, onSelect: () => open('simulator') },
    ...(hasSession ? [{ id: 'sep', type: 'separator' as const }, { id: 'details', label: t('code.tab.details'), icon: <LayoutPanelLeft size={15} />, onSelect: () => onState({ ...state, active: 'details' }) }] : [])
  ]
  const overflow: MenuItem[] = state.tabs.map((t) => ({ id: t.id, label: t.title, icon: ICONS[t.kind], checked: t.id === active, onSelect: () => onState({ ...state, active: t.id }) }))
  const showLauncher = active === 'launcher' || (active !== 'details' && state.tabs.length === 0)

  return (
    <aside className={'cd-panel' + (p.expanded ? ' is-expanded' : '')} aria-label={t('code.panel.sidePanelAria')} style={p.expanded ? undefined : { width }}>
      {!p.expanded && (
        <div
          className={'cd-resize-handle' + (dragging ? ' is-dragging' : '')}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('code.panel.resizeAria')}
          aria-valuemin={PANEL_MIN_W}
          aria-valuemax={PANEL_MAX_W}
          aria-valuenow={width}
          aria-valuetext={t('code.panel.widthPixels', { width })}
          tabIndex={0}
          title={t('code.panel.resizeTitle')}
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={resetWidth}
          onKeyDown={onHandleKey}
        />
      )}
      <div className="cd-panel-head">
        <div className="cd-tabstrip" role="tablist">
          {state.tabs.map((tab) => (
            <div key={tab.id} role="tab" aria-selected={tab.id === active} className={'cd-tab' + (tab.id === active ? ' is-active' : '')}>
              <button type="button" className="cd-tab-main" onClick={() => onState({ ...state, active: tab.id })} title={tab.title}>
                {ICONS[tab.kind]}<span className="cd-tab-title">{tab.title}</span>
              </button>
              <button type="button" className="cd-tab-x" aria-label={t('code.panel.closeTab', { title: tab.title })} onClick={() => close(tab.id)}><X size={13} /></button>
            </div>
          ))}
          {state.tabs.length > 1 && (
            <Menu items={overflow} placement="bottom-start" trigger={(tp) => <IconButton label={t('code.panel.allTabs')} icon={<ChevronDown size={14} />} {...tp} />} />
          )}
          <Menu items={plus} placement="bottom-start" minWidth={220} trigger={(tp) => <IconButton label={t('code.panel.newTab')} icon={<Plus size={17} />} {...tp} />} />
        </div>
        <div className="cd-panel-actions">
          {hasSession && <IconButton label={t('code.tab.details')} icon={<LayoutPanelLeft size={16} />} active={active === 'details'} onClick={() => onState({ ...state, active: 'details' })} />}
          {hasSession && p.onExport && <IconButton label={t('code.panel.exportTranscript')} icon={<Share size={16} />} onClick={p.onExport} />}
          {state.tabs.length > 0 && <IconButton label={p.expanded ? t('code.panel.shrink') : t('code.panel.expand')} icon={p.expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />} onClick={() => p.onExpand(!p.expanded)} />}
          <IconButton label={t('code.panel.hide')} shortcut={accelFor('toggle-side-panel', p.config.desktop.shortcuts)} icon={<PanelRight size={16} />} onClick={p.onClose} />
        </div>
      </div>

      <div className="cd-panel-content">
        {hasSession && (
          <div className="cd-tabbody cd-scroll" hidden={active !== 'details'}>
            <DetailsPane
              session={p.session!} config={p.config} live={p.live} messages={p.messages} cwd={p.cwd} tick={p.live.fileTick}
              onOpenSettings={p.onOpenSettings}
              onOpenChanges={() => {
                const ex = state.tabs.find((t) => t.kind === 'changes')
                if (ex) onState({ ...state, active: ex.id }); else open('changes')
              }}
              onPrCreated={p.onPrCreated}
            />
          </div>
        )}
        {showLauncher && (
          <div className="cd-launcher">
            {LAUNCH.map((l) => {
              const acc = accelFor(l.shortcutId, p.config.desktop.shortcuts)
              return (
                <button key={l.kind} type="button" className="cd-launch-row" onClick={() => open(l.kind)}>
                  {ICONS[l.kind]}<span>{t(l.labelKey)}</span>{acc && <Kbd accelerator={acc} />}
                </button>
              )
            })}
            <button type="button" className="cd-launch-row" onClick={() => open('simulator')}>
              <Smartphone size={15} /><span>{t('code.tab.iosSimulator')}</span>
            </button>
            {!p.cwd && <div className="cd-hint cd-launch-hint"><SquarePlus size={13} /> {t('code.panel.pickEnvFirst')}</div>}
          </div>
        )}
        {state.tabs.map((t) => (
          <Fragment key={t.id}>
            <div className="cd-tabbody" hidden={t.id !== active}>
              {t.kind === 'changes' && <ChangesPane cwd={p.cwd} tick={p.live.fileTick} messages={p.messages} onOpenFile={(path) => open('file', { path, title: basename(path) })} />}
              {t.kind === 'files' && <FilesPane cwd={p.cwd} active={t.id === active} onOpenFile={(path) => open('file', { path, title: basename(path) })} onPreview={(path) => open('artifact', { path, title: basename(path) })} />}
              {t.kind === 'file' && t.path && <FileViewer path={t.path} onPreview={(path) => open('artifact', { path, title: basename(path) })} />}
              {t.kind === 'browser' && <BrowserPane tabId={t.id} initialUrl={t.url} partition={partition} active={t.id === active} onMeta={(m) => patch(t.id, { ...(m.url ? { url: m.url } : {}), ...(m.title ? { title: m.title.slice(0, 40) } : {}) })} />}
              {t.kind === 'terminal' && <TerminalPane tabId={t.id} cwd={p.cwd} active={t.id === active} config={p.config} />}
              {t.kind === 'artifact' && <ArtifactPane path={t.path || ''} active={t.id === active} />}
              {t.kind === 'simulator' && <SimulatorPane active={t.id === active} enabled={p.config.capabilities.iosSimulator} androidEnabled={p.config.capabilities.androidEmulator !== false} onOpenSettings={p.onOpenSettings} />}
              {t.kind === 'mod' && <ModPaneView bare />}
            </div>
          </Fragment>
        ))}
      </div>
    </aside>
  )
}

/** Apply a menu/shortcut request. Returns the new state, or null to close the panel (toggle semantics). */
export function applyPaneRequest(state: PanelState, tab: 'details' | Exclude<PaneKind, 'file'>, panelOpen: boolean, hasSession: boolean): PanelState | null {
  if (tab === 'details') {
    if (!hasSession) return panelOpen ? null : state
    if (panelOpen && state.active === 'details') return null
    return { ...state, active: 'details' }
  }
  const cur = state.tabs.find((t) => t.id === state.active)
  if (panelOpen && cur && cur.kind === tab) return null
  const ex = state.tabs.find((t) => t.kind === tab)
  if (ex) return { ...state, active: ex.id }
  const t = makeTab(tab)
  return { tabs: [...state.tabs, t], active: t.id }
}
