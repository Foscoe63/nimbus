import { useCallback, useEffect, useRef, useState } from 'react'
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

export type PaneTab = 'details' | 'changes' | 'browser' | 'files' | 'terminal' | 'artifact' | 'simulator'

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
  setHost({ onSessionChange: props.onSessionChange, config, sessions })

  const skills = useSkills()
  const mcp = useMcp()
  const key = session?.id ?? 'new'
  const panels = useRef(new Map<string, PanelState>())
  const [, bump] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [envPref, setEnvPref] = useLocalState<string>('nimbus.code.env', '')
  const [viewState, setViewState] = useState<ViewLevel | null>(viewOverride)
  const [extPrompt, setExtPrompt] = useState<{ text: string; n: number } | null>(null)
  const view: ViewLevel = viewState ?? config.code.defaultTranscriptView
  const setView = (v: ViewLevel): void => { viewOverride = v; setViewState(v) }

  // environment for the new-session screen
  const envs = knownEnvironments(sessions, config.code.pinnedFolders, envPref)
  const defaultEnv = envPref || envs[0]?.cwd || ''
  const live = useLive(session?.id)

  const getPanel = (k: string): PanelState => {
    let s = panels.current.get(k)
    if (!s) { s = newPanelState(k !== 'new'); panels.current.set(k, s) }
    return s
  }
  const state = getPanel(key)
  const setPanel = useCallback((next: PanelState) => { panels.current.set(key, next); bump((n) => n + 1) }, [key])

  // pane requests from menu / shortcuts
  const reqNonce = props.paneRequest?.nonce
  useEffect(() => {
    const r = props.paneRequest
    if (!r || r.nonce === lastNonce) return
    lastNonce = r.nonce
    const cur = getPanel(key)
    const path = (r as { path?: string }).path
    if (path && r.tab === 'files') {
      const t = makeTab('file', { path, title: basename(path) })
      panels.current.set(key, { tabs: [...cur.tabs, t], active: t.id })
      bump((n) => n + 1)
      if (!props.sidePanelOpen) props.onSidePanelOpenChange(true)
      return
    }
    const next = applyPaneRequest(cur, r.tab, props.sidePanelOpen, !!session)
    if (next === null) props.onSidePanelOpenChange(false)
    else {
      panels.current.set(key, next)
      bump((n) => n + 1)
      if (!props.sidePanelOpen) props.onSidePanelOpenChange(true)
    }
  }, [reqNonce]) // eslint-disable-line react-hooks/exhaustive-deps

  const cwd = session ? session.worktreePath || session.cwd || '' : defaultEnv

  // deep-link / ⌘N-with-prompt: Lane B dispatches the prompt on this event
  useEffect(() => {
    const h = (e: Event): void => {
      const d = (e as CustomEvent).detail as { sessionId?: string | null; prompt?: string } | undefined
      const prompt = d?.prompt || ''
      if (!prompt) return
      if (d?.sessionId) {
        const target = sessions.find((s) => s.id === d.sessionId)
        if (target) sendMessage(target, prompt)
      } else if (!session) setExtPrompt({ text: prompt, n: ++extNonce })
    }
    window.addEventListener('nimbus:code-prompt', h)
    return () => window.removeEventListener('nimbus:code-prompt', h)
  }, [session, sessions]) // eslint-disable-line react-hooks/exhaustive-deps
  const openTab = (kind: 'details' | 'changes'): void => {
    if (kind === 'details') setPanel({ ...state, active: 'details' })
    else {
      const ex = state.tabs.find((t) => t.kind === 'changes')
      if (ex) setPanel({ ...state, active: ex.id })
      else { const t = makeTab('changes'); setPanel({ tabs: [...state.tabs, t], active: t.id }) }
    }
    if (!props.sidePanelOpen) props.onSidePanelOpenChange(true)
  }

  const exportTranscript = async (): Promise<void> => {
    if (!session) return
    const f = await api.saveTextFile((session.title || 'session').replace(/[\\/:*?"<>|]+/g, '-') + '.md', transcriptToMarkdown({ ...session, messages: live.messages.length && live.sessionId === session.id ? live.messages : session.messages }))
    if (f) toast({ title: 'Transcript exported', body: f, kind: 'success' })
  }

  const toggleFocus = (): void => setView(view === 'focus' ? (config.code.defaultTranscriptView === 'focus' ? 'normal' : config.code.defaultTranscriptView) : 'focus')

  const openArtifact = (path: string): void => {
    const t = makeTab('artifact', { path, title: basename(path) })
    setPanel({ tabs: [...state.tabs, t], active: t.id })
    if (!props.sidePanelOpen) props.onSidePanelOpenChange(true)
  }

  return (
    <div className={'cd-root' + (expanded && props.sidePanelOpen ? ' is-panel-expanded' : '')} data-code-root>
      <main className="cd-main">
        {session ? (
          <SessionView
            key={session.id}
            session={session}
            config={config}
            models={props.models}
            skills={skills}
            mcpTools={mcp.tools}
            view={view}
            onView={setView}
            panelOpen={props.sidePanelOpen}
            onTogglePanel={() => props.onSidePanelOpenChange(!props.sidePanelOpen)}
            onShowDetails={() => openTab('details')}
            onShowChanges={() => openTab('changes')}
            onSessionChange={props.onSessionChange}
            onCreateSession={props.onCreateSession}
            onDeleteSession={props.onDeleteSession}
            onOpenArtifact={openArtifact}
            onOpenSettings={props.onOpenSettings}
            onRequestModels={props.onRequestModels}
          />
        ) : (
          <NewSession
            config={config}
            sessions={sessions}
            models={props.models}
            env={defaultEnv}
            onEnv={setEnvPref}
            panelOpen={props.sidePanelOpen}
            onTogglePanel={() => props.onSidePanelOpenChange(!props.sidePanelOpen)}
            onCreateSession={props.onCreateSession}
            onSessionChange={props.onSessionChange}
            onConfigChange={props.onConfigChange}
            onOpenSettings={props.onOpenSettings}
            onRequestModels={props.onRequestModels}
            skills={skills}
            onToggleFocus={toggleFocus}
            initialPrompt={extPrompt}
          />
        )}
      </main>
      {props.sidePanelOpen && (
        <SidePanel
          state={state}
          onState={setPanel}
          session={session}
          sessionKey={key}
          config={config}
          live={live}
          messages={session ? (live.messages.length && live.sessionId === session.id && (live.running || live.pendingPersist) ? live.messages : session.messages) : []}
          cwd={cwd}
          expanded={expanded}
          onExpand={setExpanded}
          onClose={() => props.onSidePanelOpenChange(false)}
          onExport={session ? () => void exportTranscript() : undefined}
          onOpenSettings={props.onOpenSettings}
          onPrCreated={(url) => session && addNote({ ...session }, url, 'pr:')}
          onConfigChange={props.onConfigChange}
        />
      )}
    </div>
  )
}

export { CodeSidebar } from './CodeSidebar'
export type { CodeSidebarProps } from './CodeSidebar'
