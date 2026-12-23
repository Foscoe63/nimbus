import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { api, uid } from './lib/api'
import { runPluginCommand } from './lib/pluginCommand'
import { handleSideSessionEvent } from './components/code/useAgentRun'
import { accelFor, type MenuAction } from '../shared/shortcuts'
import type { AppConfig, AppMode, ArtifactInfo, ArtifactKind, ArtifactTemplateInfo, Attachment, Conversation, Effort, PermissionMode, Project, RoutineInfo } from './lib/types'
import { PROVIDERS_INFO, providerEnabled } from './lib/providers'
import { ProviderActionsContext } from './lib/providerActions'
import { applyAppearance, watchSystemAppearance } from './lib/appearance'
import { applyDocumentLocale, setActiveLocale } from './lib/i18n'
import { ConfirmDialog, ToastHost, toast } from './components/common'
import { SettingsModal } from './components/settings'
import { ErrorBoundary } from './components/common/ErrorBoundary'
import { initModsStore, runModCommand, useActiveModPane, useModsInfo } from './components/mods/store'
import { ModsOverlay } from './components/mods/ModsChrome'
import { CodeMode, type PaneTab } from './components/code'
import { ChatHome, ChatView, SideChat, useChatEngine, type ComposerHandle } from './components/chat'
import { basename, conversationToMarkdown, fileNameSafe, isEditableTarget, titleFrom } from './components/chat/util'
import { parseChatSlash, resolveChatSkill, runChatSlashCommand, type ChatSlashHandler, type ChatSlashName } from './components/chat/slash'
import { useSkills } from './components/code/hooks'
import { ARTIFACT_KIND_META, DesignPage, ExplorePage, FindBar, LibraryPage, ManageTemplatesModal, NewProjectModal, QuickEntry, RoutineDialog, Sidebar, TitleBar, clampSidebarWidth, convMenuItems, notifyUser, SearchModal, type RoutineCreateInput, type RoutineTemplate } from './components/shell'
import { ExtensionInstallModal } from './components/shell/ExtensionInstallModal'
import { WatchHud } from './components/shell/WatchHud'
import type { FindSignal, PageId, ProjectDraft } from './components/shell'


const isQuick = new URLSearchParams(window.location.search).get('view') === 'quick'
const isWatchHud = new URLSearchParams(window.location.search).get('view') === 'watch-hud'

interface Loc {
  mode: AppMode
  page: PageId
  chatId: string | null
  codeId: string | null
  artifactId: string | null
}

const sameLoc = (a: Loc, b: Loc): boolean => a.mode === b.mode && a.page === b.page && a.chatId === b.chatId && a.codeId === b.codeId && a.artifactId === b.artifactId

function parseDeepLink(raw: unknown): { path: string; params: URLSearchParams } | null {
  const url = typeof raw === 'string' ? raw : raw && typeof (raw as { url?: unknown }).url === 'string' ? (raw as { url: string }).url : ''
  try {
    const u = new URL(url)
    if (u.protocol !== 'nimbus:') return null
    return { path: (u.hostname + u.pathname).replace(/\/+$/, '').toLowerCase(), params: u.searchParams }
  } catch {
    return null
  }
}

function orderForCycling(list: Conversation[]): Conversation[] {
  return list.slice().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt)
}

export default function App() {
  return isWatchHud ? <WatchHud /> : isQuick ? <QuickEntry /> : <MainWindow />
}

function MainWindow() {
  // ---------------------------------------------------------------- config
  const [config, setConfigState] = useState<AppConfig | null>(null)
  const [searchInitial, setSearchInitial] = useState('')
  const [draftIncognito, setDraftIncognito] = useState(false)
  const configRef = useRef<AppConfig | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chatSkills = useSkills()

  const updateConfig = useCallback((next: AppConfig | ((c: AppConfig) => AppConfig)) => {
    const cur = configRef.current
    if (!cur) return
    const n = typeof next === 'function' ? next(cur) : next
    if (n === cur) return
    configRef.current = n
    setConfigState(n)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      if (configRef.current) void api.saveConfig(configRef.current)
    }, 300)
  }, [])

  // ---------------------------------------------------------------- conversations / projects
  const [conversations, setConversations] = useState<Conversation[]>([])
  const convsRef = useRef<Conversation[]>([])
  const setConvs = useCallback((up: (l: Conversation[]) => Conversation[]) => {
    const n = up(convsRef.current)
    convsRef.current = n
    setConversations(n)
  }, [])
  const [artifacts, setArtifacts] = useState<ArtifactInfo[]>([])
  const [templates, setTemplates] = useState<ArtifactTemplateInfo[]>([])
  const [routines, setRoutines] = useState<RoutineInfo[]>([])
  const artifactsRef = useRef<ArtifactInfo[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const projectsRef = useRef<Project[]>([])
  projectsRef.current = projects
  const persistTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const trash = useRef<Conversation[]>([])
  const closedStack = useRef<string[]>([])

  const persist = useCallback((id: string, delay = 0) => {
    const old = persistTimers.current.get(id)
    if (old) clearTimeout(old)
    const run = (): void => {
      persistTimers.current.delete(id)
      const c = convsRef.current.find((x) => x.id === id)
      if (c) void api.upsertConversation(c)
    }
    if (delay <= 0) run()
    else persistTimers.current.set(id, setTimeout(run, delay))
  }, [])

  const refreshTemplates = useCallback(async (): Promise<ArtifactTemplateInfo[]> => {
    try {
      const list = await api.templatesList()
      const safe = Array.isArray(list) ? list : []
      setTemplates(safe)
      return safe
    } catch {
      return []
    }
  }, [])

  const refreshRoutines = useCallback(async (): Promise<RoutineInfo[]> => {
    try {
      const list = await api.routinesList()
      const safe = Array.isArray(list) ? list : []
      setRoutines(safe)
      return safe
    } catch {
      return []
    }
  }, [])

  const refreshArtifacts = useCallback(async (): Promise<ArtifactInfo[]> => {
    try {
      const list = await api.artifactsList()
      const safe = Array.isArray(list) ? list : []
      artifactsRef.current = safe
      setArtifacts(safe)
      return safe
    } catch {
      return artifactsRef.current
    }
  }, [])

  // ---------------------------------------------------------------- models
  const [models, setModels] = useState<Record<string, string[]>>({})
  const modelsRef = useRef(models)
  modelsRef.current = models
  const [loadingModels, setLoadingModels] = useState(false)

  const loadModels = useCallback(async (providerId: string): Promise<number> => {
    const pc = configRef.current?.providers[providerId]
    const def = PROVIDERS_INFO.find((x) => x.id === providerId)
    if (!pc || !pc.baseURL || (def?.requiresKey && !pc.apiKey)) return 0
    try {
      const list = await api.listModels(providerId, { baseURL: pc.baseURL, apiKey: pc.apiKey })
      setModels((m) => ({ ...m, [providerId]: Array.isArray(list) ? list : [] }))
      return Array.isArray(list) ? list.length : 0
    } catch {
      return 0
    }
  }, [])

  const loadAllModels = useCallback(
    async (userInitiated: boolean) => {
      setLoadingModels(true)
      const counts = await Promise.all(PROVIDERS_INFO.map((x) => loadModels(x.id)))
      setLoadingModels(false)
      if (userInitiated) {
        const n = counts.reduce((a, b) => a + b, 0)
        toast(
          n
            ? { title: 'Loaded ' + n + (n === 1 ? ' model' : ' models'), kind: 'success', duration: 2500 }
            : { title: 'No models found', body: 'Check that your provider is running and its address is right.', kind: 'warning' }
        )
      }
    },
    [loadModels]
  )

  const resolveModel = useCallback((): { providerId: string; model: string } => {
    const cfg = configRef.current!
    const ms = modelsRef.current
    let providerId = cfg.defaults.providerId || cfg.defaultProviderId || 'lmstudio'
    const on = providerEnabled(cfg, providerId)
    let model = on ? cfg.defaults.model || cfg.providers[providerId]?.model || ms[providerId]?.[0] || '' : ''
    if (!model) {
      for (const pr of PROVIDERS_INFO) {
        if (!providerEnabled(cfg, pr.id)) continue
        const first = cfg.providers[pr.id]?.model || ms[pr.id]?.[0]
        if (first) { providerId = pr.id; model = first; break }
      }
    }
    return { providerId, model }
  }, [])

  const providerActions = useMemo(() => ({
    enable: (id: string) => updateConfig((c) => ({ ...c, providers: { ...c.providers, [id]: { ...c.providers[id], enabled: true } } })),
    manage: () => setSettings({ open: true, page: 'providers' })
  }), [updateConfig])

  // ---------------------------------------------------------------- location + history
  const [loc, setLocState] = useState<Loc>({ mode: 'chat', page: null, chatId: null, codeId: null, artifactId: null })
  // Mods: wire renderer events once, and tell the host which conversation is on screen.
  useEffect(() => { initModsStore() }, [])
  useEffect(() => {
    const id = loc.mode === 'code' ? loc.codeId : loc.chatId
    const conv = id ? conversations.find((c) => c.id === id) : undefined
    api.modsSession({ convId: id || '', cwd: conv?.cwd || '' })
  }, [loc.mode, loc.chatId, loc.codeId, conversations])

  const locRef = useRef(loc)
  const hist = useRef<{ stack: Loc[]; idx: number }>({ stack: [], idx: -1 })
  const [, bumpHist] = useState(0)
  const [codeMounted, setCodeMounted] = useState(false)

  const go = useCallback((patch: Partial<Loc>, noHistory = false) => {
    const cur = locRef.current
    const next = { ...cur, ...patch }
    if (!('artifactId' in patch) && ((patch.page !== undefined && patch.page !== 'design') || patch.chatId !== undefined || patch.codeId !== undefined)) next.artifactId = null
    if (sameLoc(cur, next)) return
    locRef.current = next
    setLocState(next)
    if (next.mode === 'code') setCodeMounted(true)
    if (!noHistory) {
      const h = hist.current
      h.stack = h.stack.slice(0, h.idx + 1)
      h.stack.push(next)
      if (h.stack.length > 120) h.stack.shift()
      h.idx = h.stack.length - 1
      bumpHist((n) => n + 1)
    }
  }, [])

  const locValid = (l: Loc): boolean =>
    (!l.chatId || convsRef.current.some((c) => c.id === l.chatId)) &&
    (!l.codeId || convsRef.current.some((c) => c.id === l.codeId)) &&
    (!l.artifactId || artifactsRef.current.some((a) => a.id === l.artifactId))

  const stepHistory = useCallback((dir: 1 | -1) => {
    const h = hist.current
    let i = h.idx + dir
    while (i >= 0 && i < h.stack.length) {
      const l = h.stack[i]
      if (locValid(l)) {
        h.idx = i
        locRef.current = l
        setLocState(l)
        if (l.mode === 'code') setCodeMounted(true)
        bumpHist((n) => n + 1)
        return
      }
      i += dir
    }
  }, [])

  // ---------------------------------------------------------------- misc UI state
  const [settings, setSettings] = useState<{ open: boolean; page?: string }>({ open: false })
  const [searchOpen, setSearchOpen] = useState<null | 'palette' | 'search'>(null)
  const [projectModal, setProjectModal] = useState<{ open: boolean; project?: Project | null; initialPath?: string }>({ open: false })
  const [templatesModal, setTemplatesModal] = useState<{ open: boolean; artifact: ArtifactInfo | null }>({ open: false, artifact: null })
  const [routineDialog, setRoutineDialog] = useState<{ open: boolean; routine: RoutineInfo | null; preset: RoutineTemplate | null }>({ open: false, routine: null, preset: null })
  const [libraryTabIntent, setLibraryTabIntent] = useState<'all' | 'scheduled'>('all')
  const [confirm, setConfirm] = useState<null | { title: string; description: string; confirmLabel: string; onConfirm(): void }>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findSignal, setFindSignal] = useState<FindSignal | null>(null)
  const [sideChat, setSideChat] = useState({ open: false, nonce: 0 })
  const [draftProjectId, setDraftProjectId] = useState<string | null>(null)
  const draftPinnedRef = useRef(false)
  const [seed, setSeed] = useState<{ text: string; nonce: number } | null>(null)
  const [paneRequest, setPaneRequest] = useState<{ tab: PaneTab; nonce: number; path?: string } | null>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const counters = useRef({ seed: 0, pane: 0, find: 0, side: 0 })

  const openSettings = useCallback((page?: string) => setSettings({ open: true, page }), [])
  const warn = useCallback((message: string) => { toast({ title: message, kind: 'warning' }) }, [])
  const needModel = useCallback(() => {
    toast({
      title: 'Choose a model first',
      body: 'Pick one from the model menu, or load models from a provider.',
      kind: 'warning',
      action: { label: 'Open providers', onClick: () => openSettings('providers') }
    })
  }, [openSettings])

  // ---------------------------------------------------------------- chat engine
  const engine = useChatEngine({
    getConfig: () => configRef.current!,
    getConv: (id) => convsRef.current.find((c) => c.id === id),
    getProject: (id) => (id ? projectsRef.current.find((p) => p.id === id) : undefined),
    update: (id, fn, persistNow) => {
      setConvs((l) => l.map((c) => (c.id === id ? fn(c) : c)))
      if (persistNow) persist(id)
    },
    onFinished: (conv, info) => {
      const cfg = configRef.current
      if (cfg && !info.error && !info.stopped) notifyUser(cfg, 'chat-finished', 'Nimbus', 'Your reply is ready in “' + conv.title + '”.')
    },
    onNeedModel: needModel
  })

  // ---------------------------------------------------------------- boot
  useEffect(() => {
    let alive = true
    void (async () => {
      const [cfg, convos, projs] = await Promise.all([api.getConfig(), api.getConversations(), api.getProjects().catch(() => [] as Project[])])
      if (!alive) return
      configRef.current = cfg
      setConfigState(cfg)
      const sorted = convos.slice().sort((a, b) => b.updatedAt - a.updatedAt)
      convsRef.current = sorted
      setConversations(sorted)
      setProjects(projs)
      const chat = sorted.find((c) => c.id === cfg.activeConversationId && c.mode !== 'code')
      const code = sorted.find((c) => c.id === cfg.ui.lastCodeSessionId && c.mode === 'code')
      const popoutId = new URLSearchParams(window.location.search).get('popout')
      const pop = popoutId ? sorted.find((c) => c.id === popoutId) : undefined
      const first: Loc = pop
        ? { mode: pop.mode === 'code' ? 'code' : 'chat', page: null, chatId: pop.mode === 'code' ? null : pop.id, codeId: pop.mode === 'code' ? pop.id : null, artifactId: null }
        : { mode: cfg.ui.mode === 'code' ? 'code' : 'chat', page: null, chatId: chat ? chat.id : null, codeId: code ? code.id : null, artifactId: null }
      locRef.current = first
      setLocState(first)
      hist.current = { stack: [first], idx: 0 }
      if (first.mode === 'code') setCodeMounted(true)
      bumpHist((n) => n + 1)
      void loadAllModels(false)
    })()
    return () => { alive = false }
  }, [loadAllModels])

  // artifacts (Design)
  useEffect(() => {
    void refreshArtifacts()
    void refreshTemplates()
    void refreshRoutines()
  }, [refreshArtifacts, refreshTemplates, refreshRoutines])

  // live config from other windows / settings
  useEffect(() => {
    const off = api.onConfigUpdated((cfg) => {
      if (saveTimer.current) return // a local edit is waiting to be saved: ours is newer
      if (JSON.stringify(cfg) === JSON.stringify(configRef.current)) return
      configRef.current = cfg
      setConfigState(cfg)
    })
    return () => off?.()
  }, [])

  // linked side-session notes/messages from the main process
  useEffect(() => {
    const off = api.onSideSessionEvent((p) => handleSideSessionEvent(p))
    return () => off?.()
  }, [])

  // conversations changed elsewhere (delete all, other window…)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = api.onConversationsChanged(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        void api.getConversations().then((remote) => {
          const local = convsRef.current
          const merged = remote.map((r) => {
            const l = local.find((x) => x.id === r.id)
            return l && l.updatedAt >= r.updatedAt ? l : r
          })
          const now = Date.now()
          for (const l of local) {
            if (remote.some((r) => r.id === l.id)) continue
            if (engine.isStreaming(l.id) || persistTimers.current.has(l.id) || now - l.updatedAt < 4000) merged.push(l)
          }
          setConvs(() => merged.sort((a, b) => b.updatedAt - a.updatedAt))
        })
      }, 120)
    })
    return () => { off?.(); if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // drop locations that no longer exist
  useEffect(() => {
    const l = locRef.current
    const chatGone = l.chatId && !conversations.some((c) => c.id === l.chatId)
    const codeGone = l.codeId && !conversations.some((c) => c.id === l.codeId)
    if (chatGone || codeGone) go({ chatId: chatGone ? null : l.chatId, codeId: codeGone ? null : l.codeId }, true)
  }, [conversations, go])

  // ---------------------------------------------------------------- appearance
  useEffect(() => { setActiveLocale(config?.desktop.locale ?? ''); applyDocumentLocale(config?.desktop.locale ?? '') }, [config?.desktop.locale])
  useEffect(() => {
    const onLang = (): void => { setActiveLocale(configRef.current?.desktop.locale ?? ''); applyDocumentLocale(configRef.current?.desktop.locale ?? '') }
    window.addEventListener('languagechange', onLang)
    return () => window.removeEventListener('languagechange', onLang)
  }, [])
  useEffect(() => { if (config) applyAppearance(config) }, [config])
  useEffect(() => watchSystemAppearance(() => configRef.current), [])

  // models for a provider whose address/key changed
  const providerKey = config ? PROVIDERS_INFO.map((x) => (config.providers[x.id]?.baseURL || '') + '|' + (config.providers[x.id]?.apiKey ? '1' : '0') + '|' + (providerEnabled(config, x.id) ? '1' : '0')).join(';') + '|' + (config.mlx?.modelsDir || '') + '|' + (config.mlx?.extraFolders || []).join(',') : ''
  const firstKey = useRef(true)
  useEffect(() => {
    if (!providerKey) return
    if (firstKey.current) { firstKey.current = false; return }
    const t = setTimeout(() => void loadAllModels(false), 700)
    return () => clearTimeout(t)
  }, [providerKey, loadAllModels])

  // ---------------------------------------------------------------- persist ui state + report to menu
  const sidebarOpen = config ? config.ui.sidebarOpen : true
  const sidePanelOpen = config ? config.ui.sidePanelOpen : false
  const [dragSidebarWidth, setDragSidebarWidth] = useState<number | null>(null)
  const sidebarWidth = dragSidebarWidth ?? clampSidebarWidth((config?.ui.sidebarWidth as number | undefined) ?? 318)
  useEffect(() => {
    if (!configRef.current) return
    const ui = configRef.current.ui
    if (ui.mode === loc.mode && ui.lastCodeSessionId === loc.codeId && configRef.current.activeConversationId === loc.chatId) return
    updateConfig((c) => ({ ...c, activeConversationId: loc.chatId, ui: { ...c.ui, mode: loc.mode, lastCodeSessionId: loc.codeId } }))
  }, [loc, updateConfig])

  useEffect(() => {
    if (!config) return
    if (typeof api.reportUiState === 'function') void api.reportUiState({ sidebarOpen, sidePanelOpen, mode: loc.mode })
  }, [config === null, sidebarOpen, sidePanelOpen, loc.mode]) // eslint-disable-line react-hooks/exhaustive-deps

  const setSidebarOpen = useCallback((open: boolean) => updateConfig((c) => ({ ...c, ui: { ...c.ui, sidebarOpen: open } })), [updateConfig])
  const setSidePanelOpen = useCallback((open: boolean) => updateConfig((c) => ({ ...c, ui: { ...c.ui, sidePanelOpen: open } })), [updateConfig])
  const onSidebarWidthChange = useCallback((w: number) => { setDragSidebarWidth(clampSidebarWidth(w)) }, [])
  const onSidebarWidthCommit = useCallback((w: number) => {
    const width = clampSidebarWidth(w)
    setDragSidebarWidth(null)
    updateConfig((c) => (c.ui.sidebarWidth === width ? c : { ...c, ui: { ...c.ui, sidebarWidth: width } }))
  }, [updateConfig])

  // ---------------------------------------------------------------- derived lists
  const chats = useMemo(() => conversations.filter((c) => c.mode !== 'code' && !c.archived).sort((a, b) => b.updatedAt - a.updatedAt), [conversations])
  const codeSessions = useMemo(() => conversations.filter((c) => c.mode === 'code' && !c.archived), [conversations])
  const activeChat = useMemo(() => chats.find((c) => c.id === loc.chatId) || null, [chats, loc.chatId])
  const activeCode = useMemo(() => codeSessions.find((c) => c.id === loc.codeId) || null, [codeSessions, loc.codeId])

  // ---------------------------------------------------------------- code session notifications
  const prevStatus = useRef<Record<string, string | undefined> | null>(null)
  useEffect(() => {
    const now: Record<string, string | undefined> = {}
    for (const s of codeSessions) now[s.id] = s.status
    const prev = prevStatus.current
    prevStatus.current = now
    const cfg = configRef.current
    if (!prev || !cfg) return
    for (const s of codeSessions) {
      const before = prev[s.id]
      if (before === s.status || before === undefined) continue
      if (s.status === 'waiting' || s.status === 'blocked') {
        const lastAsst = [...s.messages].reverse().find((m) => m.role === 'assistant')
        const asking = (lastAsst?.toolCalls || []).some((t) => t.status === 'awaiting' && t.name === 'AskUserQuestion')
        notifyUser(cfg, asking ? 'question' : 'permission', s.title, asking ? 'Nimbus has a question for you.' : 'Nimbus is waiting for your permission.')
      } else if ((s.status === 'done' || s.status === 'ready' || s.status === 'idle') && before === 'running') {
        notifyUser(cfg, 'code-finished', s.title, 'The session finished.')
      }
    }
  }, [codeSessions])

  // ---------------------------------------------------------------- conversation operations
  const modInfo = useModsInfo()
  const modSlashHit = (text: string): { plugin: string; name: string; args: string } | null => {
    const slash = parseChatSlash(text)
    if (!slash) return null
    const mc = modInfo.commands.find((c) => c.name.toLowerCase() === slash.name)
    return mc ? { plugin: mc.plugin, name: mc.name, args: slash.args } : null
  }
  const runModSlash = (hit: { plugin: string; name: string; args: string }): boolean => {
    void runModCommand(hit.plugin, hit.name, hit.args).then((r) => {
      if (r.text.trim()) toast({ title: '/' + hit.name, body: r.text, kind: 'info', duration: 8000 })
    })
    return true
  }

  const clearChat = useCallback(
    (convId: string | null): boolean => {
      if (!convId) {
        toast({ title: 'Nothing to clear', body: 'Open a chat to clear its context.', kind: 'info', duration: 2500 })
        return true
      }
      const conv = convsRef.current.find((c) => c.id === convId)
      if (!conv) return false
      if (engine.isStreaming(convId)) {
        toast({ title: 'A response is in progress', body: 'Stop it first, then try /clear.', kind: 'warning' })
        return false
      }
      const now = Date.now()
      const messages = [{ role: 'system' as const, content: 'Context cleared', id: 'clear:' + uid(), ts: now }]
      setConvs((l) => l.map((c) => (c.id === convId ? { ...c, messages, updatedAt: now } : c)))
      persist(convId)
      toast({ title: 'Context cleared', kind: 'info', duration: 2000 })
      return true
    },
    [engine, setConvs, persist]
  )
  const chatSlashHandlers: Record<ChatSlashName, ChatSlashHandler> = {
    clear: (_args, ctx) => clearChat(ctx.conversationId),
    plugin: (args) => runPluginCommand(args, openSettings)
  }
  const runChatBuiltin = (text: string, attachments: Attachment[], convId: string | null): boolean | null => {
    return runChatSlashCommand(text, { conversationId: convId, attachments }, chatSlashHandlers)
  }

  const startChat = useCallback(
    (text: string, attachments: Attachment[], projectId: string | null): boolean => {
      const builtin = runChatBuiltin(text, attachments, null)
      if (builtin !== null) return builtin
      const hit = modSlashHit(text)
      if (hit) return runModSlash(hit)
      const cfg = configRef.current
      if (!cfg) return false
      const { providerId, model } = resolveModel()
      if (!model) { needModel(); return false }
      const now = Date.now()
      const skill = resolveChatSkill(text, chatSkills)
      const conv: Conversation = {
        id: uid(),
        title: titleFrom(text || attachments[0]?.name || ''),
        providerId,
        model,
        messages: [{ id: skill ? 'cmd:skill:' + skill.name + ':' + uid() : uid(), role: 'user', content: text, ts: now, attachments: attachments.length ? attachments : undefined }],
        createdAt: now,
        updatedAt: now,
        mode: 'chat',
        projectId: projectId || undefined,
        effort: cfg.defaults.effort,
        permissionMode: cfg.defaults.permissionMode,
        ephemeral: draftIncognito || undefined,
        pinned: draftPinnedRef.current || undefined
      }
      setDraftIncognito(false)
      draftPinnedRef.current = false
      setConvs((l) => [conv, ...l])
      persist(conv.id)
      go({ mode: 'chat', page: null, chatId: conv.id })
      void engine.run(conv.id)
      return true
    },
    [resolveModel, needModel, setConvs, persist, go, engine, modInfo.commands, draftIncognito, clearChat, chatSkills]
  )

  const sendInConv = useCallback(
    (convId: string, text: string, attachments: Attachment[]): boolean => {
      const builtin = runChatBuiltin(text, attachments, convId)
      if (builtin !== null) return builtin
      const hit = modSlashHit(text)
      if (hit) return runModSlash(hit)
      const conv = convsRef.current.find((c) => c.id === convId)
      if (!conv || engine.isStreaming(convId)) return false
      let { providerId, model } = conv
      if (!model) {
        const r = resolveModel()
        providerId = r.providerId
        model = r.model
        if (!model) { needModel(); return false }
      }
      const now = Date.now()
      const skill = resolveChatSkill(text, chatSkills)
      const msg = { id: skill ? 'cmd:skill:' + skill.name + ':' + uid() : uid(), role: 'user' as const, content: text, ts: now, attachments: attachments.length ? attachments : undefined }
      setConvs((l) => l.map((c) => (c.id === convId ? { ...c, providerId, model, messages: [...c.messages, msg], updatedAt: now } : c)))
      persist(convId)
      void engine.run(convId)
      return true
    },
    [engine, resolveModel, needModel, setConvs, persist, modInfo.commands, clearChat, chatSkills]
  )

  const newChat = useCallback(
    (o?: { projectId?: string | null; prompt?: string; send?: boolean; pinned?: boolean; attachments?: Attachment[] }) => {
      draftPinnedRef.current = !!o?.pinned
      const atts = o?.attachments ?? []
      if (o && (o.prompt || atts.length) && o.send && startChat(o.prompt || '', atts, o.projectId ?? null)) return
      go({ mode: 'chat', page: null, chatId: null })
      setDraftProjectId(o?.projectId ?? null)
      if (o?.prompt) setSeed({ text: o.prompt, nonce: ++counters.current.seed })
      requestAnimationFrame(() => composerRef.current?.focus())
    },
    [go, startChat]
  )

  const retry = useCallback(
    (convId: string, index: number) => {
      const conv = convsRef.current.find((c) => c.id === convId)
      if (!conv) return
      engine.stop(convId)
      const msgs = conv.messages.slice(0, index)
      if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return
      setConvs((l) => l.map((c) => (c.id === convId ? { ...c, messages: msgs, updatedAt: Date.now() } : c)))
      persist(convId)
      void engine.run(convId)
    },
    [engine, setConvs, persist]
  )

  const editMessage = useCallback(
    (convId: string, index: number, text: string) => {
      const conv = convsRef.current.find((c) => c.id === convId)
      const target = conv?.messages[index]
      if (!conv || !target) return
      engine.stop(convId)
      const msgs = conv.messages.slice(0, index)
      msgs.push({ ...target, content: text, ts: Date.now() })
      setConvs((l) => l.map((c) => (c.id === convId ? { ...c, messages: msgs, updatedAt: Date.now() } : c)))
      persist(convId)
      void engine.run(convId)
    },
    [engine, setConvs, persist]
  )

  const deleteMessage = useCallback(
    (convId: string, index: number) => {
      setConvs((l) => l.map((c) => (c.id === convId ? { ...c, messages: c.messages.filter((_, i) => i !== index) } : c)))
      persist(convId)
    },
    [setConvs, persist]
  )

  const renameConv = useCallback(
    (id: string, title: string) => {
      setConvs((l) => l.map((c) => (c.id === id ? { ...c, title, autoRenamed: true, updatedAt: Date.now() } : c)))
      persist(id)
    },
    [setConvs, persist]
  )

  const pinConv = useCallback(
    (id: string, pinned: boolean) => {
      setConvs((l) => l.map((c) => (c.id === id ? { ...c, pinned } : c)))
      persist(id)
    },
    [setConvs, persist]
  )

  const moveConv = useCallback(
    (id: string, projectId: string | null) => {
      setConvs((l) => l.map((c) => (c.id === id ? { ...c, projectId: projectId || undefined } : c)))
      persist(id)
    },
    [setConvs, persist]
  )

  const restoreConv = useCallback(
    (c: Conversation) => {
      setConvs((l) => (l.some((x) => x.id === c.id) ? l : [c, ...l]))
      persist(c.id)
      if (c.mode === 'code') go({ mode: 'code', page: null, codeId: c.id })
      else go({ mode: 'chat', page: null, chatId: c.id })
    },
    [setConvs, persist, go]
  )

  const deleteNow = useCallback(
    (id: string) => {
      const conv = convsRef.current.find((c) => c.id === id)
      if (!conv) return
      engine.stop(id)
      trash.current = [conv, ...trash.current].slice(0, 20)
      closedStack.current.push(id)
      setConvs((l) => l.filter((c) => c.id !== id))
      void api.deleteConversation(id)
      toast({
        title: 'Deleted “' + (conv.title.length > 40 ? conv.title.slice(0, 38) + '…' : conv.title) + '”',
        kind: 'info',
        duration: 6000,
        action: { label: 'Undo', onClick: () => { trash.current = trash.current.filter((x) => x.id !== id); restoreConv(conv) } }
      })
    },
    [engine, setConvs, restoreConv]
  )

  const requestDelete = useCallback(
    (id: string) => {
      const conv = convsRef.current.find((c) => c.id === id)
      if (!conv) return
      setConfirm({
        title: 'Delete this ' + (conv.mode === 'code' ? 'session' : 'chat') + '?',
        description: '“' + conv.title + '” will be removed from this Mac. You can undo right after.',
        confirmLabel: 'Delete',
        onConfirm: () => deleteNow(id)
      })
    },
    [deleteNow]
  )

  const exportConv = useCallback(async (c: Conversation) => {
    const saved = await api.saveTextFile(fileNameSafe(c.title) + '.md', conversationToMarkdown(c))
    if (saved) toast({ title: 'Saved', body: basename(saved), kind: 'success', duration: 2500 })
  }, [])

  // ---------------------------------------------------------------- projects
  const saveProject = useCallback(
    (draft: ProjectDraft, existing?: Project | null): Project => {
      const now = Date.now()
      const proj: Project = existing
        ? { ...existing, name: draft.name, instructions: draft.instructions, path: draft.path, updatedAt: now }
        : { id: uid(), name: draft.name, instructions: draft.instructions, path: draft.path, createdAt: now, updatedAt: now }
      setProjects((l) => (existing ? l.map((p) => (p.id === proj.id ? proj : p)) : [proj, ...l]))
      void api.upsertProject(proj).then((list) => setProjects(list))
      return proj
    },
    []
  )

  const deleteProject = useCallback(
    (id: string) => {
      const inProject = convsRef.current.filter((c) => c.projectId === id)
      setConvs((l) => l.map((c) => (c.projectId === id ? { ...c, projectId: undefined } : c)))
      inProject.forEach((c) => persist(c.id))
      setProjects((l) => l.filter((p) => p.id !== id))
      void api.deleteProject(id).then((list) => setProjects(list))
      setDraftProjectId((d) => (d === id ? null : d))
    },
    [setConvs, persist]
  )

  const addFolderProject = useCallback(async () => {
    const dir = await api.pickFolder()
    if (!dir) return
    const existing = projectsRef.current.find((p) => p.path === dir)
    const proj = existing || saveProject({ name: basename(dir) || dir, instructions: '', path: dir })
    const l = locRef.current
    if (l.mode === 'chat' && l.chatId) moveConv(l.chatId, proj.id)
    else setDraftProjectId(proj.id)
    toast({ title: 'Folder added', body: proj.name, kind: 'success', duration: 2500 })
  }, [saveProject, moveConv])

  const addExistingProjectForCode = useCallback(async () => {
    const dir = await api.pickFolder()
    if (!dir) return
    const existing = projectsRef.current.find((p) => p.path === dir)
    const proj = existing || saveProject({ name: basename(dir) || dir, instructions: '', path: dir })
    createSession({ cwd: dir })
    toast({ title: 'Project added', body: proj.name, kind: 'success', duration: 2500 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveProject])

  // ---------------------------------------------------------------- artifacts (Design)
  const createArtifact = useCallback(async (kind: ArtifactKind, templateId?: string): Promise<void> => {
    try {
      const a = await api.artifactCreate(kind, undefined, templateId)
      await api.artifactSetPinned(a.id, true).catch(() => undefined)
      await refreshArtifacts()
      go({ mode: 'chat', page: 'design', artifactId: a.id })
    } catch (e) {
      toast({ title: 'Could not create artifact', body: (e as Error).message || 'Please try again.', kind: 'error' })
    }
  }, [go, refreshArtifacts])

  const openArtifact = useCallback((id: string) => go({ mode: 'chat', page: 'design', artifactId: id }), [go])
  const openDesign = useCallback(() => go({ mode: 'chat', page: 'design', artifactId: null }), [go])

  const renameArtifact = useCallback((id: string, title: string) => {
    void api.artifactRename(id, title).then(() => refreshArtifacts()).catch(() => undefined)
  }, [refreshArtifacts])

  const unpinArtifact = useCallback((id: string) => {
    void api.artifactSetPinned(id, false).then(() => refreshArtifacts()).catch(() => undefined)
  }, [refreshArtifacts])

  const deleteArtifactNow = useCallback((id: string) => {
    void api.artifactDelete(id).then(() => refreshArtifacts()).catch(() => undefined)
    if (locRef.current.artifactId === id) go({ artifactId: null })
  }, [go, refreshArtifacts])

  const requestDeleteArtifact = useCallback((id: string) => {
    const a = artifactsRef.current.find((x) => x.id === id)
    if (!a) return
    setConfirm({
      title: 'Delete this artifact?',
      description: '“' + a.title + '” and its files will be removed from this Mac.',
      confirmLabel: 'Delete',
      onConfirm: () => deleteArtifactNow(id)
    })
  }, [deleteArtifactNow])

  const askAboutArtifact = useCallback((a: ArtifactInfo, comment?: string) => {
    newChat({ prompt: 'Help me with this ' + ARTIFACT_KIND_META[a.kind].label + ' artifact — ' + a.title + ' (' + a.entry + '): ' + (comment || '') })
  }, [newChat])

  // ---------------------------------------------------------------- code mode
  const createSession = useCallback(
    (init: { cwd: string; title?: string; worktree?: boolean; prompt?: string }): Conversation => {
      const cfg = configRef.current!
      const { providerId, model } = resolveModel()
      const now = Date.now()
      const conv: Conversation = {
        id: uid(),
        title: init.title || (init.prompt ? titleFrom(init.prompt) : 'New session'),
        providerId,
        model,
        messages: [],
        createdAt: now,
        updatedAt: now,
        mode: 'code',
        cwd: init.cwd,
        worktree: init.worktree,
        permissionMode: cfg.defaults.permissionMode,
        effort: cfg.defaults.effort,
        status: 'idle'
      }
      setConvs((l) => [conv, ...l])
      persist(conv.id)
      go({ mode: 'code', page: null, codeId: conv.id })
      return conv
    },
    [resolveModel, setConvs, persist, go]
  )

  const onSessionChange = useCallback(
    (next: Conversation) => {
      setConvs((l) => l.map((c) => (c.id === next.id ? next : c)))
      persist(next.id, 250)
    },
    [setConvs, persist]
  )

  const requestPane = useCallback(
    (tab: PaneTab, path?: string) => {
      if (locRef.current.mode !== 'code') return
      setSidePanelOpen(true)
      setPaneRequest({ tab, nonce: ++counters.current.pane, path })
    },
    [setSidePanelOpen]
  )

  // Mod panes dock in the transcript column in Chat; in Code they belong to the
  // resizable side panel — open its Mod tab when a pane appears there.
  const activeModPaneId = useActiveModPane()
  const modPaneOpenedFor = useRef<string | null>(null)
  useEffect(() => {
    if (loc.mode !== 'code' || loc.page) return
    const panes = modInfo.panes || []
    const effective = panes.some((p) => p.id === activeModPaneId) ? activeModPaneId : (panes.length ? panes[panes.length - 1].id : null)
    if (!effective) { modPaneOpenedFor.current = null; return }
    if (modPaneOpenedFor.current !== effective) { modPaneOpenedFor.current = effective; requestPane('mod') }
  }, [loc.mode, loc.page, modInfo.panes, activeModPaneId, requestPane])

  // Artifact pane "Open in Browser": route file:// artifact pages into a Code-mode Browser tab.
  useEffect(() => {
    const h = (e: Event): void => {
      const url = (e as CustomEvent).detail?.url as string | undefined
      if (!url) return
      go({ mode: 'code', page: null })
      setSidePanelOpen(true)
      setPaneRequest({ tab: 'browser', nonce: ++counters.current.pane, path: url })
    }
    window.addEventListener('nimbus:open-browser-url', h)
    return () => window.removeEventListener('nimbus:open-browser-url', h)
  }, [go, setSidePanelOpen])

  // Main-process browser_repl "browser.show()": surface the agent's active tab in the visible Browser pane.
  useEffect(() => {
    const off = api.onBrowserOpenUrl((url) => {
      if (url) window.dispatchEvent(new CustomEvent('nimbus:open-browser-url', { detail: { url } }))
    })
    return () => off?.()
  }, [])

  const gotoSession = useCallback(
    (id: string) => {
      const c = convsRef.current.find((x) => x.id === id)
      if (!c) return
      if (c.mode !== 'code' && locRef.current.mode === 'chat' && !locRef.current.page && locRef.current.chatId === id) {
        window.dispatchEvent(new CustomEvent('nimbus:chat-scroll-bottom'))
        return
      }
      if (c.mode === 'code') go({ mode: 'code', page: null, codeId: id })
      else go({ mode: 'chat', page: null, chatId: id })
    },
    [go]
  )

  const cycleSession = useCallback(
    (dir: 1 | -1) => {
      const code = locRef.current.mode === 'code'
      const list = orderForCycling(convsRef.current.filter((c) => (code ? c.mode === 'code' : c.mode !== 'code') && !c.archived))
      if (!list.length) return
      const cur = list.findIndex((c) => c.id === (code ? locRef.current.codeId : locRef.current.chatId))
      const n = cur < 0 ? (dir === 1 ? 0 : list.length - 1) : (cur + dir + list.length) % list.length
      gotoSession(list[n].id)
    },
    [gotoSession]
  )

  const nextWaiting = useCallback((): boolean => {
    const waiting = orderForCycling(convsRef.current.filter((c) => c.mode === 'code' && !c.archived && c.status === 'waiting'))
    if (!waiting.length) return false
    const cur = waiting.findIndex((c) => c.id === locRef.current.codeId)
    gotoSession(waiting[(cur + 1) % waiting.length].id)
    return true
  }, [gotoSession])

  const closeCurrent = useCallback(() => {
    const l = locRef.current
    if (l.page === 'design' && l.artifactId) { go({ artifactId: null }); return }
    if (l.page) { go({ page: null }); return }
    if (l.mode === 'code') {
      if (configRef.current?.ui.sidePanelOpen) { setSidePanelOpen(false); return }
      if (l.codeId) { closedStack.current.push(l.codeId); go({ codeId: null }) }
    } else if (l.chatId) {
      closedStack.current.push(l.chatId)
      go({ chatId: null })
    }
  }, [go, setSidePanelOpen])

  const reopenClosed = useCallback(() => {
    while (closedStack.current.length) {
      const id = closedStack.current.pop() as string
      if (convsRef.current.some((c) => c.id === id)) { gotoSession(id); return }
      const t = trash.current.find((c) => c.id === id)
      if (t) { trash.current = trash.current.filter((c) => c.id !== id); restoreConv(t); return }
    }
    toast({ title: 'Nothing to reopen', kind: 'info', duration: 2000 })
  }, [gotoSession, restoreConv])

  const sendCodePrompt = useCallback((sessionId: string | null, prompt: string) => {
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('nimbus:code-prompt', { detail: { sessionId, prompt } })), 80)
  }, [])

  // ---------------------------------------------------------------- routines + templates
  const openScheduled = useCallback(() => {
    setLibraryTabIntent('scheduled')
    void refreshRoutines()
    go({ mode: 'chat', page: 'library' })
  }, [go, refreshRoutines])

  const saveRoutine = useCallback(async (input: RoutineCreateInput, existingId?: string): Promise<boolean> => {
    try {
      if (existingId) await api.routineUpdate(existingId, input)
      else await api.routineCreate(input)
      await refreshRoutines()
      toast({ title: existingId ? 'Routine updated' : 'Routine created', body: input.title, kind: 'success', duration: 2500 })
      return true
    } catch (e) {
      toast({ title: 'Could not save routine', body: (e as Error).message || 'Please try again.', kind: 'error' })
      return false
    }
  }, [refreshRoutines])

  const runRoutineNow = useCallback(async (r: RoutineInfo): Promise<void> => {
    try {
      const res = await api.routineRunNow(r.id)
      await refreshRoutines()
      const list = await api.getConversations().catch(() => null)
      if (list) setConvs(() => list.slice().sort((a, b) => b.updatedAt - a.updatedAt))
      if (res?.conversationId) gotoSession(res.conversationId)
    } catch (e) {
      toast({ title: 'Could not run “' + r.title + '”', body: (e as Error).message || 'Please try again.', kind: 'error' })
    }
  }, [gotoSession, refreshRoutines, setConvs])

  const toggleRoutine = useCallback((r: RoutineInfo, enabled: boolean) => {
    setRoutines((l) => l.map((x) => (x.id === r.id ? { ...x, enabled } : x)))
    void api.routineUpdate(r.id, { enabled }).then(() => refreshRoutines()).catch(() => void refreshRoutines())
  }, [refreshRoutines])

  const requestDeleteRoutine = useCallback((id: string) => {
    const r = routines.find((x) => x.id === id)
    if (!r) return
    setConfirm({
      title: 'Delete this routine?',
      description: '“' + r.title + '” will no longer run on schedule.',
      confirmLabel: 'Delete',
      onConfirm: () => { void api.routineDelete(id).then(() => refreshRoutines()).catch(() => undefined) }
    })
  }, [routines, refreshRoutines])

  const saveAsTemplate = useCallback((artifactId: string, name: string) => {
    void api.templateCreateFromArtifact(artifactId, name)
      .then(() => refreshTemplates())
      .then(() => toast({ title: 'Template saved', body: name, kind: 'success', duration: 2500 }))
      .catch((e) => toast({ title: 'Could not save template', body: (e as Error).message || 'Please try again.', kind: 'error' }))
  }, [refreshTemplates])

  const deleteTemplate = useCallback((id: string) => {
    void api.templateDelete(id).then(() => refreshTemplates()).catch(() => undefined)
  }, [refreshTemplates])

  const openManageTemplates = useCallback((artifact: ArtifactInfo | null = null) => {
    void refreshTemplates()
    setTemplatesModal({ open: true, artifact })
  }, [refreshTemplates])

  // ---------------------------------------------------------------- menu / deep links
  const handleDeepLink = useCallback(
    (raw: unknown) => {
      const link = parseDeepLink(raw)
      if (!link) return
      const prompt = link.params.get('prompt') || ''
      if (link.path === 'chat/new') {
        const files = link.params.getAll('file').filter(Boolean)
        const folders = link.params.getAll('folder').filter(Boolean)
        if (files.length) {
          const fallback = [prompt || 'Help me with these files', ...files, ...folders].join('\n')
          void api.attachmentsFromPaths(files).then((atts) => {
            newChat({ prompt: prompt || 'Help me with these files', attachments: atts, send: false })
            if (folders.length) toast({ title: 'Folders', body: folders.join(', '), kind: 'info', duration: 4000 })
          }).catch(() => newChat({ prompt: fallback }))
        } else if (folders.length) {
          newChat({ prompt: prompt || ('Work with these folders:\n' + folders.join('\n')) })
        } else newChat({ prompt: prompt || undefined })
      } else if (link.path === 'code/new') {
        const cwd = link.params.get('cwd')
        if (cwd) {
          const s = createSession({ cwd })
          if (prompt) sendCodePrompt(s.id, prompt)
        } else {
          go({ mode: 'code', page: null, codeId: null })
          if (prompt) sendCodePrompt(null, prompt)
        }
      } else if (link.path === 'code/continue') {
        const list = orderForCycling(convsRef.current.filter((c) => c.mode === 'code' && !c.archived))
        const last = list.find((c) => c.id === configRef.current?.ui.lastCodeSessionId) || list[0]
        if (last) gotoSession(last.id)
        else go({ mode: 'code', page: null, codeId: null })
      } else if (link.path === 'code/needs-input') {
        if (!nextWaiting()) {
          go({ mode: 'code', page: null })
          toast({ title: 'No sessions are waiting for you', kind: 'info', duration: 2500 })
        }
      } else if (link.path === 'chat/open' || link.path === 'code/open') {
        const id = link.params.get('id') || link.params.get('session') || ''
        const conv = id ? convsRef.current.find((c) => c.id === id) : undefined
        if (conv) gotoSession(conv.id)
        else toast({ title: id ? 'That conversation is not on this Mac' : 'Missing conversation id', kind: 'info', duration: 3000 })
      } else if (link.path === 'artifact' || link.path === 'artifact/open') {
        const id = link.params.get('id') || ''
        const title = link.params.get('title') || ''
        if (id && artifactsRef.current.some((a) => a.id === id)) openArtifact(id)
        else {
          const hit = title ? artifactsRef.current.find((a) => a.title.toLowerCase() === title.toLowerCase()) : undefined
          if (hit) openArtifact(hit.id)
          else toast({ title: 'Artifact not found', body: 'No local artifact matches that link.', kind: 'info', duration: 3000 })
        }
      } else if (link.path === 'search') {
        setSearchInitial(link.params.get('q') || link.params.get('query') || '')
        setSearchOpen('search')
      } else if (link.path === 'settings') {
        openSettings(link.params.get('page') || undefined)
      }
    },
    [newChat, createSession, sendCodePrompt, go, gotoSession, nextWaiting, openArtifact, openSettings]
  )

  const handleMenu = (a: MenuAction): void => {
    const l = locRef.current
    const code = l.mode === 'code'
    switch (a.id) {
      case 'settings': openSettings(); break
      case 'open-settings-page': openSettings(typeof a.payload === 'string' ? a.payload : a.payload?.page); break
      case 'keyboard-shortcuts': openSettings('desktop/shortcuts'); break
      case 'palette': setSearchOpen('palette'); break
      case 'search': setSearchOpen('search'); break
      case 'toggle-sidebar': setSidebarOpen(!configRef.current?.ui.sidebarOpen); break
      case 'toggle-side-panel': if (code) setSidePanelOpen(!configRef.current?.ui.sidePanelOpen); break
      case 'new-chat': if (code) go({ mode: 'code', page: null, codeId: null }); else newChat(); break
      case 'new-window': void api.windowAction('new-window'); break
      case 'new-side-chat': setSideChat((s) => ({ open: true, nonce: s.nonce + 1 })); break
      case 'show-side-chat': setSideChat((s) => ({ ...s, open: !s.open })); break
      case 'new-project': setProjectModal({ open: true, project: null }); break
      case 'reopen-closed-session': reopenClosed(); break
      case 'prev-session': cycleSession(-1); break
      case 'next-session': cycleSession(1); break
      case 'next-waiting-session':
        if (!nextWaiting()) toast({ title: 'No sessions are waiting for you', kind: 'info', duration: 2500 })
        break
      case 'stop-response':
        if (code) window.dispatchEvent(new CustomEvent('nimbus:stop-response'))
        else if (l.chatId) engine.stop(l.chatId)
        break
      case 'close-pane': closeCurrent(); break
      case 'go-back': stepHistory(-1); break
      case 'go-forward': stepHistory(1); break
      case 'go-chat': go({ mode: 'chat', page: null }); break
      case 'go-code': go({ mode: 'code', page: null }); break
      case 'show-changes': requestPane('changes'); break
      case 'show-browser': requestPane('browser'); break
      case 'show-files': requestPane('files'); break
      case 'show-terminal': requestPane('terminal'); break
      case 'open-file':
        if (code) {
          void api.pickFiles().then((atts) => {
            const path = atts[0]?.path
            if (path) requestPane('files', path)
          })
        } else {
          if (l.page || (!l.chatId && !composerRef.current)) newChat()
          requestAnimationFrame(() => void composerRef.current?.pickFiles())
        }
        break
      case 'attach-files':
        if (code) window.dispatchEvent(new CustomEvent('nimbus:attach-files'))
        else {
          if (l.page) go({ page: null })
          requestAnimationFrame(() => void composerRef.current?.pickFiles())
        }
        break
      case 'open-folder':
        void api.pickFolder().then((dir) => {
          if (!dir) return
          if (code) createSession({ cwd: dir })
          else {
            const existing = projectsRef.current.find((p) => p.path === dir)
            const proj = existing || saveProject({ name: basename(dir) || dir, instructions: '', path: dir })
            newChat({ projectId: proj.id })
          }
        })
        break
      case 'find':
        setFindOpen(true)
        setFindSignal({ type: 'open', nonce: ++counters.current.find })
        break
      case 'find-next':
      case 'find-prev':
        setFindOpen(true)
        setFindSignal({ type: a.id === 'find-next' ? 'next' : 'prev', nonce: ++counters.current.find })
        break
      case 'find-in-files':
        if (code) requestPane('files')
        else setSearchOpen('search')
        break
      case 'quick-submit': {
        const prompt = typeof a.payload === 'string' ? a.payload : a.payload?.prompt
        const file = typeof a.payload === 'object' && a.payload ? a.payload.file : ''
        const image = typeof a.payload === 'object' && a.payload ? a.payload.image : ''
        const extra: Attachment[] = image ? [{ name: 'Screenshot.png', kind: 'image', mime: 'image/png', data: String(image) }] : []
        if (file) {
          void api.attachmentsFromPaths([file]).catch(() => []).then((atts) => {
            newChat({ prompt: prompt ? String(prompt) : '', send: true, attachments: [...((atts || []) as Attachment[]), ...extra] })
          })
        } else if (prompt || extra.length) newChat({ prompt: prompt ? String(prompt) : '', send: true, attachments: extra })
        break
      }
      case 'open-file': {
        const p = String(a.payload || '')
        if (!p) break
        void api.attachmentsFromPaths([p]).catch(() => []).then((atts) => {
          const list = (atts || []) as Attachment[]
          if (list.length) newChat({ prompt: 'Help me with this file: ' + p.split('/').pop(), send: true, attachments: list })
        })
        break
      }
      case 'deep-link': handleDeepLink(a.payload); break
      default:
        break // zoom-*, about: handled by the main process
    }
  }
  const menuRef = useRef(handleMenu)
  menuRef.current = handleMenu
  useEffect(() => {
    const off = api.onMenuAction((a) => menuRef.current(a))
    return () => off?.()
  }, [])

  // ---------------------------------------------------------------- keyboard: Esc stops, single-key shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return
      const cfg = configRef.current
      if (!cfg) return
      if (e.key === 'Escape') {
        if (document.querySelector('.nb-modal-backdrop, .nb-popover')) return
        const l = locRef.current
        if (l.mode === 'code') window.dispatchEvent(new CustomEvent('nimbus:stop-response'))
        else if (l.chatId && engine.isStreaming(l.chatId)) { e.preventDefault(); engine.stop(l.chatId) }
        return
      }
      if (!cfg.appearance.singleKeyShortcuts || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return
      if (isEditableTarget(e.target) || document.querySelector('.nb-modal-backdrop')) return
      if (e.key === '/') { e.preventDefault(); setSearchOpen('search'); return }
      const l = locRef.current
      if (l.mode === 'chat' && !l.page) composerRef.current?.focus() // the key lands in the composer
    }
    window.addEventListener('keydown', onKey)
    // never let a dropped file navigate the window
    const stop = (e: DragEvent): void => e.preventDefault()
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [engine])

  // ---------------------------------------------------------------- render
  if (!config) return <div className="app-loading" />

  const defaultsModel = resolveModel()
  const effortDefault = config.defaults.effort
  const permDefault = config.defaults.permissionMode
  const accel = (id: string): string => accelFor(id, config.desktop.shortcuts)

  const pickModel = (providerId: string, model: string): void => {
    // A pick inside an open chat is a per-session override: it must stick to
    // that conversation only, not rewrite the global default (which new
    // sessions seed from). Only Home-screen picks (no active chat) seed defaults.
    const id = locRef.current.chatId
    if (id && locRef.current.mode === 'chat') {
      setConvs((l) => l.map((c) => (c.id === id ? { ...c, providerId, model } : c)))
      persist(id)
    } else {
      updateConfig((c) => ({ ...c, defaults: { ...c.defaults, providerId, model } }))
    }
  }
  const pickEffort = (effort: Effort): void => {
    updateConfig((c) => ({ ...c, defaults: { ...c.defaults, effort } }))
    const id = locRef.current.chatId
    if (id && locRef.current.mode === 'chat') {
      setConvs((l) => l.map((c) => (c.id === id ? { ...c, effort } : c)))
      persist(id)
    }
  }
  const pickPermission = (permissionMode: PermissionMode): void => {
    // bypass is a choice for one session, never the default for new ones
    if (permissionMode !== 'bypassPermissions') updateConfig((c) => ({ ...c, defaults: { ...c.defaults, permissionMode } }))
    const id = locRef.current.chatId
    if (id && locRef.current.mode === 'chat') {
      setConvs((l) => l.map((c) => (c.id === id ? { ...c, permissionMode } : c)))
      persist(id)
    }
  }
  const toggleMemory = (on: boolean): void =>
    updateConfig((c) => ({ ...c, yourNimbus: { ...c.yourNimbus, memory: { ...c.yourNimbus.memory, useMemory: on } } }))
  const toggleIncognito = (): void => {
    const turningOn = !draftIncognito
    setDraftIncognito(turningOn)
    toast({ title: turningOn ? 'Incognito chat on' : 'Incognito chat off', body: turningOn ? 'This chat stays out of history, search, Spotlight and memory and is discarded when Nimbus quits.' : 'New chats are saved normally again.', kind: 'info', duration: 3000 })
  }

  const chatProject = activeChat?.projectId ? projects.find((p) => p.id === activeChat.projectId) : undefined
  const chatMenu = activeChat
    ? convMenuItems(activeChat, projects, {
        onPin: (c) => pinConv(c.id, !c.pinned),
        onMove: (c, pid) => moveConv(c.id, pid),
        onDelete: (c) => requestDelete(c.id),
        onExport: (c) => void exportConv(c)
      })
    : []

  const sideContext = loc.mode === 'code' ? activeCode : activeChat
  const sideModel = sideContext && sideContext.model ? { providerId: sideContext.providerId, model: sideContext.model } : defaultsModel

  const mainContent = (() => {
    if (loc.page === 'design') {
      const art = loc.artifactId ? artifacts.find((a) => a.id === loc.artifactId) || null : null
      return (
        <DesignPage
          artifacts={artifacts}
          templates={templates}
          artifact={art}
          onCreate={createArtifact}
          onManageTemplates={() => openManageTemplates(null)}
          onSaveAsTemplate={(a) => openManageTemplates(a)}
          onOpen={openArtifact}
          onCloseArtifact={() => go({ artifactId: null })}
          onRename={renameArtifact}
          onDelete={requestDeleteArtifact}
          onAsk={askAboutArtifact}
        />
      )
    }
    if (loc.page === 'library') {
      return <LibraryPage
        conversations={conversations}
        projects={projects}
        routines={routines}
        initialTab={libraryTabIntent}
        onOpen={gotoSession}
        onPin={pinConv}
        onDelete={requestDelete}
        onNewRoutine={() => setRoutineDialog({ open: true, routine: null, preset: null })}
        onNewRoutineFromTemplate={(t) => setRoutineDialog({ open: true, routine: null, preset: t })}
        onEditRoutine={(r) => setRoutineDialog({ open: true, routine: r, preset: null })}
        onDeleteRoutine={requestDeleteRoutine}
        onToggleRoutine={toggleRoutine}
        onRunRoutineNow={(r) => void runRoutineNow(r)}
      />
    }
    if (loc.page === 'explore') {
      return <ExplorePage onStart={(prompt) => newChat({ prompt, send: !prompt.endsWith('\n\n') })} />
    }
    if (loc.mode === 'chat') {
      if (activeChat) {
        return (
          <ErrorBoundary label="Chat view">
          <ChatView
            key={activeChat.id}
            ref={composerRef}
            config={config}
            conv={activeChat}
            project={chatProject}
            streaming={engine.streaming.has(activeChat.id)}
            interaction={engine.interactions[activeChat.id] || null}
            onInteractionDone={(kind) => engine.clearInteraction(activeChat.id, kind)}
            models={models}
            skills={chatSkills}
            loadingModels={loadingModels}
            menuItems={chatMenu}
            sideChatOpen={sideChat.open}
            onSend={(t, a) => sendInConv(activeChat.id, t, a)}
            onStop={() => engine.stop(activeChat.id)}
            onRetry={retry}
            onEdit={editMessage}
            onDelete={deleteMessage}
            onRename={renameConv}
            onExport={() => void exportConv(activeChat)}
            onToggleSideChat={() => setSideChat((s) => ({ ...s, open: !s.open }))}
            onPickModel={pickModel}
            onEffort={pickEffort}
            onPermission={pickPermission}
            onLoadModels={() => void loadAllModels(true)}
            onManageProviders={() => openSettings('providers')}
            onAddFolder={() => void addFolderProject()}
            onToggleMemory={toggleMemory}
            onWarn={warn}
          />
          </ErrorBoundary>
        )
      }
      return (
        <ChatHome
          ref={composerRef}
          config={config}
          projects={projects}
          models={models}
          skills={chatSkills}
          loadingModels={loadingModels}
          providerId={defaultsModel.providerId}
          model={defaultsModel.model}
          effort={effortDefault}
          permissionMode={permDefault}
          draftProjectId={draftProjectId}
          seed={seed}
          recents={chats}
          onDraftProject={setDraftProjectId}
          incognito={draftIncognito}
          onSend={(t, a) => startChat(t, a, draftProjectId)}
          onPickModel={pickModel}
          onEffort={pickEffort}
          onPermission={pickPermission}
          onLoadModels={() => void loadAllModels(true)}
          onManageProviders={() => openSettings('providers')}
          onNewProject={() => setProjectModal({ open: true, project: null })}
          onAddFolder={() => void addFolderProject()}
          onToggleMemory={toggleMemory}
          onToggleIncognito={toggleIncognito}
          onOpenConversation={gotoSession}
          onShowAll={() => { setLibraryTabIntent('all'); go({ page: 'library' }) }}
          onWarn={warn}
        />
      )
    }
    return null
  })()

  return (
    <ProviderActionsContext.Provider value={providerActions}>
      <div
        className={'app' + (sidebarOpen ? '' : ' no-sidebar') + (dragSidebarWidth !== null ? ' is-resizing' : '')}
        data-mode={loc.mode}
        data-working={loc.mode === 'code' ? activeCode?.status === 'running' : engine.streaming.has(loc.chatId || '')}
        style={{ '--sidebar-w': sidebarWidth + 'px' } as CSSProperties}
      >
        <TitleBar
          sidebarOpen={sidebarOpen}
          mode={loc.mode}
          canBack={hist.current.idx > 0}
          canForward={hist.current.idx < hist.current.stack.length - 1}
          accel={{ sidebar: accel('toggle-sidebar'), back: accel('go-back'), forward: accel('go-forward') }}
          onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
          onBack={() => stepHistory(-1)}
          onForward={() => stepHistory(1)}
          onMode={(m) => go({ mode: m, page: null })}
        />
        <Sidebar
          mode={loc.mode}
          config={config}
          chats={chats}
          codeSessions={codeSessions}
          projects={projects}
          activeId={loc.mode === 'code' ? loc.codeId : loc.chatId}
          page={loc.page}
          streamingIds={engine.streaming}
          artifacts={artifacts}
          activeArtifactId={loc.page === 'design' ? loc.artifactId : null}
          onNew={() => (loc.mode === 'code' ? go({ mode: 'code', page: null, codeId: null }) : newChat())}
          onNewProject={() => setProjectModal({ open: true, project: null })}
          onCodeNewProject={() => setProjectModal({ open: true, project: null })}
          onCodeAddProject={addExistingProjectForCode}
          onCodeNewInFolder={(cwd) => { createSession({ cwd }) }}
          onPinFolder={(cwd, pinned) => updateConfig((c) => ({ ...c, code: { ...c.code, pinnedFolders: pinned ? [...(c.code.pinnedFolders || []), cwd] : (c.code.pinnedFolders || []).filter((f) => f !== cwd) } }))}
          onNewPinnedChat={() => newChat({ pinned: true })}
          onHideFolder={(cwd) => { updateConfig((c) => ({ ...c, code: { ...c.code, hiddenFolders: [...(c.code.hiddenFolders || []), cwd] } })); toast({ title: 'Folder removed from sidebar', body: 'Its sessions are still in Recents. Restore it from the filter menu \u2192 Show hidden folders.', kind: 'success', duration: 4000 }) }}
          onRestoreFolder={(cwd) => updateConfig((c) => ({ ...c, code: { ...c.code, hiddenFolders: (c.code.hiddenFolders || []).filter((f) => f !== cwd) } }))}
          onNewCodeSession={() => go({ mode: 'code', page: null, codeId: null })}
          onNewChatFromCode={() => newChat()}
          onOpenFolder={() => handleMenu({ id: 'open-folder' })}
          onSelect={gotoSession}
          onPin={pinConv}
          onRename={renameConv}
          onDelete={requestDelete}
          onMove={moveConv}
          onProjectNewChat={(id) => newChat({ projectId: id })}
          onProjectEdit={(id) => setProjectModal({ open: true, project: projects.find((p) => p.id === id) || null })}
          onProjectDelete={(id) => deleteProject(id)}
          onLibrary={() => { setLibraryTabIntent('all'); go({ page: 'library' }) }}
          onExplore={() => go({ page: 'explore' })}
          onSearch={() => setSearchOpen('search')}
          onOpenSettings={openSettings}
          onOpenDesign={openDesign}
          onOpenArtifact={openArtifact}
          onRenameArtifact={renameArtifact}
          onDeleteArtifact={requestDeleteArtifact}
          onUnpinArtifact={unpinArtifact}
          templates={templates}
          onCreateArtifact={(kind, templateId) => void createArtifact(kind, templateId)}
          onOpenScheduled={openScheduled}
          onManageTemplates={() => openManageTemplates(null)}
          sidebarWidth={sidebarWidth}
          onSidebarWidthChange={onSidebarWidthChange}
          onSidebarWidthCommit={onSidebarWidthCommit}
          onConfigChange={updateConfig}
        />

        <main className="main">
          {mainContent}
          {codeMounted && (
            <div className={'code-host' + (loc.mode === 'code' && !loc.page ? '' : ' is-hidden')}>
              <ErrorBoundary label="Code view">
              <CodeMode
                config={config}
                session={activeCode}
                sessions={codeSessions}
                models={models}
                sidePanelOpen={sidePanelOpen}
                onSidePanelOpenChange={setSidePanelOpen}
                paneRequest={paneRequest}
                onCreateSession={createSession}
                onSessionChange={onSessionChange}
                onConfigChange={updateConfig}
                onOpenSettings={openSettings}
                onRequestModels={(pid) => void loadModels(pid)}
              />
              </ErrorBoundary>
            </div>
          )}
          {sideChat.open && (
            <SideChat
              config={config}
              context={sideContext}
              providerId={sideModel.providerId}
              model={sideModel.model}
              nonce={sideChat.nonce}
              onClose={() => setSideChat((s) => ({ ...s, open: false }))}
              onNeedModel={needModel}
            />
          )}
        </main>

        <FindBar open={findOpen} signal={findSignal} onClose={() => setFindOpen(false)} />

        <SearchModal
          open={searchOpen !== null}
          variant={searchOpen || 'palette'}
          conversations={conversations}
          projects={projects}
          onClose={() => { setSearchOpen(null); setSearchInitial('') }}
          initialQuery={searchInitial}
          onOpenConversation={gotoSession}
          onOpenProject={(id) => newChat({ projectId: id })}
          onNewChat={(prompt) => newChat({ prompt, send: !!prompt })}
          onNewCodeSession={() => go({ mode: 'code', page: null, codeId: null })}
          onNewProject={() => setProjectModal({ open: true, project: null })}
          onCompose={(q) => newChat({ prompt: q || undefined })}
          onTogglePin={(id) => {
            const c = convsRef.current.find((x) => x.id === id)
            if (c) pinConv(id, !c.pinned)
          }}
        />

        <NewProjectModal
          open={projectModal.open}
          project={projectModal.project}
          initialPath={projectModal.initialPath}
          onClose={() => setProjectModal({ open: false })}
          onSave={(draft) => {
            const proj = saveProject(draft, projectModal.project)
            setProjectModal({ open: false })
            toast({ title: projectModal.project ? 'Project updated' : 'Project created', body: proj.name, kind: 'success', duration: 2500 })
            if (!projectModal.project && locRef.current.mode === 'code' && draft.path) { createSession({ cwd: draft.path }); return }
            if (!projectModal.project && !locRef.current.chatId && locRef.current.mode === 'chat') setDraftProjectId(proj.id)
            if (!projectModal.project && locRef.current.mode === 'chat' && locRef.current.page) newChat({ projectId: proj.id })
          }}
        />

        <ConfirmDialog
          open={confirm !== null}
          title={confirm?.title || ''}
          description={confirm?.description}
          confirmLabel={confirm?.confirmLabel}
          danger
          onConfirm={() => { confirm?.onConfirm(); setConfirm(null) }}
          onCancel={() => setConfirm(null)}
        />

        <RoutineDialog
          open={routineDialog.open}
          routine={routineDialog.routine}
          preset={routineDialog.preset}
          models={models}
          defaultProviderId={config.defaultProviderId}
          onClose={() => setRoutineDialog({ open: false, routine: null, preset: null })}
          onSave={saveRoutine}
        />

        <ManageTemplatesModal
          open={templatesModal.open}
          templates={templates}
          artifact={templatesModal.artifact}
          onClose={() => setTemplatesModal({ open: false, artifact: null })}
          onDelete={deleteTemplate}
          onSaveAsTemplate={saveAsTemplate}
        />

        <SettingsModal
          open={settings.open}
          onClose={() => setSettings({ open: false })}
          config={config}
          onConfigChange={updateConfig}
          initialPage={settings.page}
        />
        <ModsOverlay inCode={loc.mode === 'code' && !loc.page} />
        <ExtensionInstallModal />
        <ToastHost />
      </div>
    </ProviderActionsContext.Provider>
  )
}