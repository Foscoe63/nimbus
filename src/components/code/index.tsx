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
import { buildArtifactRegistry, contentHash } from '../../lib/antArtifact'
import { isErrorMessage, splitThinking } from '../chat/util'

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
  const key = session?.id ?? 'new'
  const panels = useRef(new Map<string, PanelState>())
  const [, bump] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [envPref, setEnvPref] = useLocalState<string>('nimbus.code.env', '')
  const [viewState, setViewState] = useState<ViewLevel | null>(viewOverride)
  const [extPrompt, setExtPrompt] = useState<{ text: string; n: number } | null>(null)
  const [splitId, setSplitId] = useState<string | null>(null)
  useEffect(() => {
    const h = (e: Event): void => { const id = (e as CustomEvent).detail as string; if (id) setSplitId((cur) => cur === id ? null : id) }
    window.addEventListener('nimbus:split-session', h)
    return () => window.removeEventListener('nimbus:split-session', h)
  }, [])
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
    if (path && r.tab === 'browser') {
      const ex = cur.tabs.find((t) => t.kind === 'browser' && t.url === path)
      if (ex) panels.current.set(key, { ...cur, active: ex.id })
      else { const t = makeTab('browser', { url: path }); panels.current.set(key, { tabs: [...cur.tabs, t], active: t.id }) }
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
    const cur = getPanel(key)
    const ex = cur.tabs.find((t) => t.kind === 'artifact' && t.path === path)
    if (ex) setPanel({ ...cur, active: ex.id })
    else { const t = makeTab('artifact', { path, title: basename(path) }); setPanel({ tabs: [...cur.tabs, t], active: t.id }) }
    if (!props.sidePanelOpen) props.onSidePanelOpenChange(true)
  }
  openArtifactRef.current = openArtifact

  const sessionMessages = session ? (live.messages.length && live.sessionId === session.id && (live.running || live.pendingPersist) ? live.messages : session.messages) : []

  // Chat artifacts in Code mode: persist finished <antArtifact> versions and
  // open them in the (resizable) side panel's Artifact tab.
  const seenArtifacts = useRef<Set<string>>(new Set())
  const savedArtifacts = useRef<Set<string>>(new Set())
  const artifactSession = useRef<string | null>(null)
  useEffect(() => {
    if (!session || !config.capabilities.artifacts) return
    const registry = buildArtifactRegistry(sessionMessages.flatMap((m, i) =>
      m.role === 'assistant' && !isErrorMessage(m)
        ? [{ msgKey: m.id || String(i), text: splitThinking(m.content).answer }]
        : []))
    const isFirstView = artifactSession.current !== session.id
    if (isFirstView) {
      artifactSession.current = session.id
      seenArtifacts.current = new Set([...registry.values()].flatMap((e) => e.versions.map((_, i) => e.id + '@' + i + ':' + contentHash(e.versions[i].content))))
    }
    for (const entry of registry.values()) {
      entry.versions.forEach((v, i) => {
        if (!v.closed) return
        const key = entry.id + '@' + i + ':' + contentHash(v.content)
        const saveKey = session.id + ':' + key
        if (!savedArtifacts.current.has(saveKey)) {
          savedArtifacts.current.add(saveKey)
          void api.artifactSaveChat({ identifier: entry.id, title: entry.title, type: entry.type, language: entry.language, content: v.content })
            .then((info) => { if (!isFirstView) openArtifact(info.entry) })
            .catch(() => { savedArtifacts.current.delete(saveKey) })
        }
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, sessionMessages, config.capabilities.artifacts])

  const splitSession = splitId ? sessions.find((s) => s.id === splitId && s.id !== session?.id) || null : null
  const sessionProps = {
    config, models: props.models, skills, mcpTools: mcp.tools, view,
    onView: setView, panelOpen: props.sidePanelOpen, onTogglePanel: () => props.onSidePanelOpenChange(!props.sidePanelOpen),
    onShowDetails: () => openTab('details'), onShowChanges: () => openTab('changes'),
    onSessionChange: props.onSessionChange, onCreateSession: props.onCreateSession, onDeleteSession: props.onDeleteSession,
    onOpenArtifact: openArtifact, onOpenSettings: props.onOpenSettings, onRequestModels: props.onRequestModels
  }
  const pane = (s: Conversation, keyPrefix: string) => (
    <div key={keyPrefix + s.id} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', borderLeft: keyPrefix === 'split' ? '1px solid var(--nb-border, rgba(128,128,128,.25))' : undefined }}>
      <SessionView key={s.id} session={s} {...sessionProps} />
    </div>
  )

  return (
    <div className={'cd-root' + (expanded && props.sidePanelOpen ? ' is-panel-expanded' : '')} data-code-root>
      <main className="cd-main" style={splitSession ? { flexDirection: 'row' } : undefined}>
        {session ? (
          splitSession ? (
            <div style={{ display: 'flex', flex: 1, minWidth: 0, minHeight: 0 }}>
              {pane(session, 'main')}
              {pane(splitSession, 'split')}
            </div>
          ) : (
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
          )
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
          messages={sessionMessages}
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
