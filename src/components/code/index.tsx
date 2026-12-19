import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppConfig, Conversation } from '../../lib/types'
import '../../styles/code.css'
import { NewSession } from './NewSession'
import { SessionView } from './SessionView'
import { SidePanel, applyPaneRequest, makeTab, newPanelState, type PanelState } from './SidePanel'
import type { ViewLevel } from './ToolLine'
import { useLive, setHost, addNote, sendMessage } from './useAgentRun'
import { useMcp, useSkills, useLocalState } from './hooks'
import { api } from '../../lib/api'
import { toast } from '../common'
import { knownEnvironments } from './NewSession'
import { basename, transcriptToMarkdown } from './util'
import { buildArtifactRegistry, contentHash } from '../../lib/antArtifact'
import { isErrorMessage, splitThinking } from '../chat/util'
import { LayoutWorkspace } from './LayoutWorkspace'
import { initialLayoutFor, saveStoredLayout, windowLayoutKey } from './layoutState'
import { getT } from '../../lib/i18n'
import { onMainLayoutRequest, pushLayoutToMain } from '../../lib/layoutApi'
import {
  applyLayoutCommand, closePane, findPane, findPaneBySession, focusPane, moveFocus, movePane, panes, pruneSessions, resizeSplit,
  setPaneSession, setSidebarCollapsed, splitPane,
  type LayoutCommand, type LayoutResult, type PaneNode, type SplitDirection, type WindowLayout
} from '../../../shared/windowLayout'

export type PaneTab = 'details' | 'changes' | 'browser' | 'files' | 'terminal' | 'artifact' | 'simulator' | 'mod'

export interface CodeModeProps {
  config: AppConfig
  session: Conversation | null // null → "New session" screen
  sessions: Conversation[] // all code sessions (folder list / env picker)
  models: Record<string, string[]> // providerId → model ids (loaded by shell)
  sidePanelOpen: boolean
  onSidePanelOpenChange(open: boolean): void
  paneRequest: { tab: PaneTab; nonce: number } | null // menu/shortcut asks to focus a tab
  onCreateSession(init: { cwd: string; title?: string; worktree?: boolean; prompt?: string }): Conversation
  onSessionChange(next: Conversation): void // shell persists
  onConfigChange(next: AppConfig): void
  onOpenSettings(page?: string): void
  onRequestModels(providerId: string): void
  /** optional: lets the session header menu delete the session */
  onDeleteSession?(id: string): void
}

let lastNonce = -1
let extNonce = 0
// transcript view survives session switches; the first value comes from Settings > Code
let viewOverride: ViewLevel | null = null

export function CodeMode(props: CodeModeProps) {
  const { config, session, sessions } = props
  // keep the run engine pointed at the latest callbacks/config (runs outlive this component)
  const openArtifactRef = useRef<(path: string) => void>(() => undefined)
  setHost({ onSessionChange: props.onSessionChange, config, sessions, onAutoOpenFile: (p) => openArtifactRef.current(p) })

  const skills = useSkills()
  const mcp = useMcp()

  const sessionsRef = useRef<Conversation[]>(sessions)
  const configRef = useRef<AppConfig>(config)
  const propsRef = useRef(props)
  sessionsRef.current = sessions
  configRef.current = config
  propsRef.current = props

  const isValidSession = useCallback((id: string): boolean => sessionsRef.current.some((c) => c.id === id), [])

  // ---- multipane layout state (persisted per window key) ----
  const windowKeyRef = useRef<string>('')
  if (!windowKeyRef.current) windowKeyRef.current = windowLayoutKey()
  const windowKey = windowKeyRef.current
  const [layout, setLayout] = useState<WindowLayout>(() =>
    initialLayoutFor(windowKey, {
      sessionId: session?.id ?? null,
      sidebarCollapsed: !config.ui.sidebarOpen,
      isValidSession: sessionsRef.current.length ? isValidSession : undefined
    })
  )
  const layoutRef = useRef(layout)
  layoutRef.current = layout

  const panels = useRef(new Map<string, PanelState>())
  const [, bump] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [envPref, setEnvPref] = useLocalState<string>('nimbus.code.env', '')
  const [viewState, setViewState] = useState<ViewLevel | null>(viewOverride)
  const [extPrompt, setExtPrompt] = useState<{ text: string; n: number } | null>(null)
  const view: ViewLevel = viewState ?? config.code.defaultTranscriptView
  const setView = (v: ViewLevel): void => { viewOverride = v; setViewState(v) }

  // ---- layout operations ----
  const syncSidebarToConfig = useCallback((next: WindowLayout): void => {
    const cfg = configRef.current
    const wantOpen = !next.sidebarCollapsed
    if (cfg.ui.sidebarOpen !== wantOpen) {
      propsRef.current.onConfigChange({ ...cfg, ui: { ...cfg.ui, sidebarOpen: wantOpen } })
    }
  }, [])

  const applyLayoutOp = useCallback((fn: (cur: WindowLayout) => LayoutResult): LayoutResult => {
    const cur = layoutRef.current
    const res = fn(cur)
    if (res.ok && res.state !== cur) {
      layoutRef.current = res.state
      setLayout(res.state)
      if (res.state.sidebarCollapsed !== cur.sidebarCollapsed) syncSidebarToConfig(res.state)
    }
    return res
  }, [syncSidebarToConfig])

  const runLayoutCommand = useCallback((cmd: LayoutCommand): LayoutResult =>
    applyLayoutOp((cur) => applyLayoutCommand(cur, cmd, { isValidSession })), [applyLayoutOp, isValidSession])
  const runLayoutCommandRef = useRef(runLayoutCommand)
  runLayoutCommandRef.current = runLayoutCommand

  // persist locally + push snapshots to main
  useEffect(() => {
    saveStoredLayout(windowKey, layout)
    pushLayoutToMain(layout)
  }, [windowKey, layout])

  // state/command requests from the main process (agent layout tools)
  useEffect(() => {
    return onMainLayoutRequest((req) => {
      const cur = layoutRef.current
      if (req.kind === 'state') return { ok: true, state: cur }
      if (!req.command) return { ok: false, error: 'invalid_command', state: cur }
      const res = runLayoutCommandRef.current(req.command)
      return { ok: res.ok, state: res.state, error: res.error }
    })
  }, [])

  // drop session references for sessions that disappeared (or repeat)
  const sessionsLoadedRef = useRef(sessions.length > 0)
  useEffect(() => {
    if (sessions.length > 0) sessionsLoadedRef.current = true
    if (!sessionsLoadedRef.current) return
    const cur = layoutRef.current
    const next = pruneSessions(cur, (id) => sessions.some((s) => s.id === id))
    if (next !== cur) {
      layoutRef.current = next
      setLayout(next)
    }
  }, [sessions])

  // keep the model's sidebar flag aligned with the shell sidebar config
  useEffect(() => {
    const cur = layoutRef.current
    const wantCollapsed = !config.ui.sidebarOpen
    if (cur.sidebarCollapsed === wantCollapsed) return
    const next = setSidebarCollapsed(cur, wantCollapsed).state
    if (next !== cur) {
      layoutRef.current = next
      setLayout(next)
    }
  }, [config.ui.sidebarOpen])

  // shell session selection mirrors into the focused pane (or focuses an already-open pane)
  const lastSessionProp = useRef<string | null>(session?.id ?? null)
  useEffect(() => {
    const nextId = session?.id ?? null
    if (lastSessionProp.current === nextId) return
    const prevId = lastSessionProp.current
    lastSessionProp.current = nextId
    const cur = layoutRef.current
    if (nextId) {
      const existing = findPaneBySession(cur, nextId)
      if (existing) {
        if (cur.focusedPaneId !== existing.id) applyLayoutOp((c) => focusPane(c, existing.id))
        return
      }
      const focused = findPane(cur, cur.focusedPaneId)
      if (focused?.sessionId === nextId) return
      applyLayoutOp((c) => setPaneSession(c, c.focusedPaneId, nextId, { isValidSession }))
      return
    }
    if (prevId !== null) {
      const focused = findPane(cur, cur.focusedPaneId)
      if (focused && focused.sessionId !== null) applyLayoutOp((c) => setPaneSession(c, c.focusedPaneId, null))
    }
  }, [session?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // legacy "Open in split view" event: opens the session in a right split (or focuses its pane)
  useEffect(() => {
    const h = (e: Event): void => {
      const id = (e as CustomEvent).detail as string
      if (!id || !isValidSession(id)) return
      const cur = layoutRef.current
      const existing = findPaneBySession(cur, id)
      if (existing) {
        if (cur.focusedPaneId !== existing.id) applyLayoutOp((c) => focusPane(c, existing.id))
        return
      }
      const res = applyLayoutOp((c) => splitPane(c, { paneId: c.focusedPaneId, direction: 'right', sessionId: id, isValidSession }))
      if (!res.ok) toast({ title: getT()('code.canvas.cannotOpenSplit'), body: res.error || getT()('code.canvas.splitRefused'), kind: 'warning' })
    }
    window.addEventListener('nimbus:split-session', h)
    return () => window.removeEventListener('nimbus:split-session', h)
  }, [applyLayoutOp, isValidSession])

  // ---- focused pane + side panel plumbing ----
  const allPanes = panes(layout)
  const focusedPane = findPane(layout, layout.focusedPaneId) || allPanes[0]
  const focusedPaneId = focusedPane?.id ?? layout.focusedPaneId
  const focusedSession = focusedPane?.sessionId ? sessions.find((s) => s.id === focusedPane.sessionId) ?? null : null
  const live = useLive(focusedSession?.id)

  const panelKeyFor = (paneId: string): { key: string; hasSession: boolean } => {
    const p = findPane(layoutRef.current, paneId)
    const hasSession = !!p?.sessionId && sessionsRef.current.some((s) => s.id === p.sessionId)
    return { key: paneId + ':' + (hasSession ? p?.sessionId : 'new'), hasSession }
  }
  const getPanelFor = (paneId: string): PanelState => {
    const { key, hasSession } = panelKeyFor(paneId)
    let s = panels.current.get(key)
    if (!s) { s = newPanelState(hasSession); panels.current.set(key, s) }
    return s
  }
  const setPanelFor = (paneId: string, next: PanelState): void => {
    const { key } = panelKeyFor(paneId)
    panels.current.set(key, next)
    bump((n) => n + 1)
  }

  // environment for the new-session screen
  const envs = knownEnvironments(sessions, config.code.pinnedFolders, envPref)
  const defaultEnv = envPref || envs[0]?.cwd || ''

  // pane requests from menu / shortcuts (active/focused pane)
  const reqNonce = props.paneRequest?.nonce
  useEffect(() => {
    const r = props.paneRequest
    if (!r || r.nonce === lastNonce) return
    lastNonce = r.nonce
    const paneId = layoutRef.current.focusedPaneId
    const { key, hasSession } = panelKeyFor(paneId)
    const cur = getPanelFor(paneId)
    const path = (r as { path?: string }).path
    if (path && r.tab === 'files') {
      const t = makeTab('file', { path, title: basename(path) })
      panels.current.set(key, { tabs: [...cur.tabs, t], active: t.id })
      bump((n) => n + 1)
      if (!propsRef.current.sidePanelOpen) propsRef.current.onSidePanelOpenChange(true)
      return
    }
    if (path && r.tab === 'browser') {
      const ex = cur.tabs.find((t) => t.kind === 'browser' && t.url === path)
      if (ex) panels.current.set(key, { ...cur, active: ex.id })
      else { const t = makeTab('browser', { url: path }); panels.current.set(key, { tabs: [...cur.tabs, t], active: t.id }) }
      bump((n) => n + 1)
      if (!propsRef.current.sidePanelOpen) propsRef.current.onSidePanelOpenChange(true)
      return
    }
    const next = applyPaneRequest(cur, r.tab, propsRef.current.sidePanelOpen, hasSession)
    if (next === null) propsRef.current.onSidePanelOpenChange(false)
    else {
      panels.current.set(key, next)
      bump((n) => n + 1)
      if (!propsRef.current.sidePanelOpen) propsRef.current.onSidePanelOpenChange(true)
    }
  }, [reqNonce]) // eslint-disable-line react-hooks/exhaustive-deps

  const cwd = focusedSession ? focusedSession.worktreePath || focusedSession.cwd || '' : defaultEnv

  // deep-link / ⌘N-with-prompt: Lane B dispatches the prompt on this event
  useEffect(() => {
    const h = (e: Event): void => {
      const d = (e as CustomEvent).detail as { sessionId?: string | null; prompt?: string } | undefined
      const prompt = d?.prompt || ''
      if (!prompt) return
      if (d?.sessionId) {
        const target = sessionsRef.current.find((s) => s.id === d.sessionId)
        if (target) sendMessage(target, prompt)
      } else {
        const pane = findPane(layoutRef.current, layoutRef.current.focusedPaneId)
        if (!pane?.sessionId) setExtPrompt({ text: prompt, n: ++extNonce })
      }
    }
    window.addEventListener('nimbus:code-prompt', h)
    return () => window.removeEventListener('nimbus:code-prompt', h)
  }, [])

  const focusPaneAndOpenTab = (paneId: string, kind: 'details' | 'changes'): void => {
    if (layoutRef.current.focusedPaneId !== paneId) applyLayoutOp((c) => focusPane(c, paneId))
    const cur = getPanelFor(paneId)
    if (kind === 'details') setPanelFor(paneId, { ...cur, active: 'details' })
    else {
      const ex = cur.tabs.find((t) => t.kind === 'changes')
      if (ex) setPanelFor(paneId, { ...cur, active: ex.id })
      else { const t = makeTab('changes'); setPanelFor(paneId, { tabs: [...cur.tabs, t], active: t.id }) }
    }
    if (!propsRef.current.sidePanelOpen) propsRef.current.onSidePanelOpenChange(true)
  }

  const openArtifactInPane = (paneId: string, path: string): void => {
    if (layoutRef.current.focusedPaneId !== paneId) applyLayoutOp((c) => focusPane(c, paneId))
    const cur = getPanelFor(paneId)
    const ex = cur.tabs.find((t) => t.kind === 'artifact' && t.path === path)
    if (ex) setPanelFor(paneId, { ...cur, active: ex.id })
    else { const t = makeTab('artifact', { path, title: basename(path) }); setPanelFor(paneId, { tabs: [...cur.tabs, t], active: t.id }) }
    if (!propsRef.current.sidePanelOpen) propsRef.current.onSidePanelOpenChange(true)
  }
  openArtifactRef.current = (path) => openArtifactInPane(layoutRef.current.focusedPaneId, path)

  // ---- pane action handlers ----
  const handleFocusPane = useCallback((paneId: string): void => {
    if (layoutRef.current.focusedPaneId === paneId) return
    applyLayoutOp((c) => focusPane(c, paneId))
  }, [applyLayoutOp])

  const handleSplitPane = useCallback((paneId: string, direction: SplitDirection): void => {
    const res = applyLayoutOp((c) => splitPane(c, { paneId, direction, sessionId: null }))
    if (!res.ok) toast({ title: getT()('code.canvas.cannotSplit'), body: res.error || getT()('code.canvas.splitRefused'), kind: 'warning' })
  }, [applyLayoutOp])

  const handleClosePane = useCallback((paneId: string): void => {
    const res = applyLayoutOp((c) => closePane(c, paneId))
    if (!res.ok) {
      toast({
        title: getT()('code.canvas.cannotClose'),
        body: res.error === 'cannot_close_last_pane' ? getT()('code.canvas.lastPane') : (res.error || getT()('code.canvas.closeRefused')),
        kind: 'warning'
      })
    }
  }, [applyLayoutOp])

  const handleMovePane = useCallback((paneId: string, targetPaneId: string, direction: SplitDirection): void => {
    const res = applyLayoutOp((c) => movePane(c, { paneId, targetPaneId, direction }))
    if (!res.ok) toast({ title: getT()('code.canvas.cannotMove'), body: res.error || getT()('code.canvas.moveRefused'), kind: 'warning' })
  }, [applyLayoutOp])

  const handleMoveFocus = useCallback((direction: SplitDirection): void => {
    applyLayoutOp((c) => moveFocus(c, direction))
  }, [applyLayoutOp])

  const handleResizeSplit = useCallback((splitId: string, ratio: number): void => {
    applyLayoutOp((c) => resizeSplit(c, splitId, ratio))
  }, [applyLayoutOp])

  const handleSetPaneSession = useCallback((paneId: string, sessionId: string | null): void => {
    const cur = layoutRef.current
    if (sessionId) {
      const existing = findPaneBySession(cur, sessionId)
      if (existing) {
        if (existing.id !== paneId && cur.focusedPaneId !== existing.id) applyLayoutOp((c) => focusPane(c, existing.id))
        return
      }
    }
    const res = applyLayoutOp((c) => setPaneSession(c, paneId, sessionId, { isValidSession }))
    if (!res.ok) toast({ title: getT()('code.canvas.cannotSwitch'), body: res.error || getT()('code.canvas.switchRefused'), kind: 'warning' })
  }, [applyLayoutOp, isValidSession])

  const handleToggleSidebar = useCallback((): void => {
    applyLayoutOp((c) => setSidebarCollapsed(c, !c.sidebarCollapsed))
  }, [applyLayoutOp])

  const handleCreateFromPane = useCallback((paneId: string, init: { cwd: string; title?: string; worktree?: boolean; prompt?: string }): Conversation => {
    const created = propsRef.current.onCreateSession(init)
    if (created?.id) {
      const newId = created.id
      const res = applyLayoutOp((c) => {
        let r = setPaneSession(c, paneId, newId, { isValidSession: (id) => id === newId || isValidSession(id) })
        if (!r.ok) return r
        if (r.state.focusedPaneId !== paneId) {
          const f = focusPane(r.state, paneId)
          if (f.ok) r = f
        }
        return r
      })
      if (!res.ok) toast({ title: getT()('code.canvas.createdNotShown'), body: res.error || getT()('code.canvas.layoutRefused'), kind: 'warning' })
    }
    return created
  }, [applyLayoutOp, isValidSession])

  const toggleFocus = (): void => setView(view === 'focus' ? (config.code.defaultTranscriptView === 'focus' ? 'normal' : config.code.defaultTranscriptView) : 'focus')

  const focusedSessionMessages = focusedSession
    ? (live.messages.length && live.sessionId === focusedSession.id && (live.running || live.pendingPersist) ? live.messages : focusedSession.messages)
    : []

  const exportTranscript = async (): Promise<void> => {
    if (!focusedSession) return
    const msgs = live.messages.length && live.sessionId === focusedSession.id ? live.messages : focusedSession.messages
    const f = await api.saveTextFile((focusedSession.title || 'session').replace(/[\\/:*?"<>|]+/g, '-') + '.md', transcriptToMarkdown({ ...focusedSession, messages: msgs }))
    if (f) toast({ title: getT()('code.canvas.transcriptExported'), body: f, kind: 'success' })
  }

  // Chat artifacts in Code mode: persist finished <antArtifact> versions and
  // open them in the (resizable) side panel's Artifact tab.
  const seenArtifacts = useRef<Set<string>>(new Set())
  const savedArtifacts = useRef<Set<string>>(new Set())
  const artifactSession = useRef<string | null>(null)
  useEffect(() => {
    if (!focusedSession || !config.capabilities.artifacts) return
    const registry = buildArtifactRegistry(focusedSessionMessages.flatMap((m, i) =>
      m.role === 'assistant' && !isErrorMessage(m)
        ? [{ msgKey: m.id || String(i), text: splitThinking(m.content).answer }]
        : []))
    const isFirstView = artifactSession.current !== focusedSession.id
    if (isFirstView) {
      artifactSession.current = focusedSession.id
      seenArtifacts.current = new Set([...registry.values()].flatMap((e) => e.versions.map((_, i) => e.id + '@' + i + ':' + contentHash(e.versions[i].content))))
    }
    for (const entry of registry.values()) {
      entry.versions.forEach((v, i) => {
        if (!v.closed) return
        const key = entry.id + '@' + i + ':' + contentHash(v.content)
        const saveKey = focusedSession.id + ':' + key
        if (!savedArtifacts.current.has(saveKey)) {
          savedArtifacts.current.add(saveKey)
          void api.artifactSaveChat({ identifier: entry.id, title: entry.title, type: entry.type, language: entry.language, content: v.content })
            .then((info) => { if (!isFirstView) openArtifactInPane(layoutRef.current.focusedPaneId, info.entry) })
            .catch(() => { savedArtifacts.current.delete(saveKey) })
        }
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedSession?.id, focusedSessionMessages, config.capabilities.artifacts])

  const layoutSessions = useMemo(() => sessions.map((s) => ({ id: s.id, title: s.title, cwd: s.worktreePath || s.cwd || '' })), [sessions])

  const renderPaneContent = (pane: PaneNode) => {
    const conv = pane.sessionId ? sessions.find((s) => s.id === pane.sessionId) ?? null : null
    if (conv) {
      return (
        <SessionView
          key={conv.id}
          session={conv}
          config={config}
          models={props.models}
          skills={skills}
          mcpTools={mcp.tools}
          view={view}
          onView={setView}
          panelOpen={props.sidePanelOpen}
          onTogglePanel={() => props.onSidePanelOpenChange(!props.sidePanelOpen)}
          onShowDetails={() => focusPaneAndOpenTab(pane.id, 'details')}
          onShowChanges={() => focusPaneAndOpenTab(pane.id, 'changes')}
          onSessionChange={props.onSessionChange}
          onCreateSession={(init) => handleCreateFromPane(pane.id, init)}
          onDeleteSession={props.onDeleteSession}
          onOpenArtifact={(path) => openArtifactInPane(pane.id, path)}
          onOpenSettings={props.onOpenSettings}
          onRequestModels={props.onRequestModels}
        />
      )
    }
    return (
      <NewSession
        key="new"
        config={config}
        sessions={sessions}
        models={props.models}
        env={defaultEnv}
        onEnv={setEnvPref}
        panelOpen={props.sidePanelOpen}
        onTogglePanel={() => props.onSidePanelOpenChange(!props.sidePanelOpen)}
        onCreateSession={(init) => handleCreateFromPane(pane.id, init)}
        onSessionChange={props.onSessionChange}
        onConfigChange={props.onConfigChange}
        onOpenSettings={props.onOpenSettings}
        onRequestModels={props.onRequestModels}
        skills={skills}
        onToggleFocus={toggleFocus}
        initialPrompt={pane.id === focusedPaneId ? extPrompt : null}
      />
    )
  }

  const focusedPanel = getPanelFor(focusedPaneId)

  return (
    <div className={'cd-root' + (expanded && props.sidePanelOpen ? ' is-panel-expanded' : '')} data-code-root>
      <main className="cd-main">
        <LayoutWorkspace
          layout={layout}
          sessions={layoutSessions}
          sidebarCollapsed={layout.sidebarCollapsed}
          onFocusPane={handleFocusPane}
          onSplitPane={handleSplitPane}
          onClosePane={handleClosePane}
          onMovePane={handleMovePane}
          onSetPaneSession={handleSetPaneSession}
          onMoveFocus={handleMoveFocus}
          onResizeSplit={handleResizeSplit}
          onToggleSidebar={handleToggleSidebar}
          renderPaneContent={renderPaneContent}
        />
      </main>
      {props.sidePanelOpen && focusedPane && (
        <SidePanel
          state={focusedPanel}
          onState={(next) => setPanelFor(focusedPaneId, next)}
          session={focusedSession}
          sessionKey={focusedSession?.id ?? 'new'}
          config={config}
          live={live}
          messages={focusedSessionMessages}
          cwd={cwd}
          expanded={expanded}
          onExpand={setExpanded}
          onClose={() => props.onSidePanelOpenChange(false)}
          onExport={focusedSession ? () => void exportTranscript() : undefined}
          onOpenSettings={props.onOpenSettings}
          onPrCreated={(url) => focusedSession && addNote({ ...focusedSession }, url, 'pr:')}
          onConfigChange={props.onConfigChange}
        />
      )}
    </div>
  )
}

export { CodeSidebar } from './CodeSidebar'
export type { CodeSidebarProps } from './CodeSidebar'
