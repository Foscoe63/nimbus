import type {
  AgentDef,
  AgentEvent,
  AgentRunRequest,
  AppConfig,
  Attachment,
  ChatChunk,
  ChatMessage,
  Conversation,
  FsEntry,
  GitStatus,
  McpServerConfig,
  McpServerState,
  ArtifactInfo,
  ArtifactKind,
  ArtifactTemplateInfo,
  PermissionRequest,
  PluginCheck,
  PluginInfo,
  PluginMigration,
  Project,
  RoutineInfo,
  SimDevice,
  SkillInfo,
  ModInfo,
  ModNode,
  ModOpResult,
  ModsUiInfo,
  ExtensionInstallRequest,
  SideSessionEventPayload,
  MlxStatusInfo,
  MlxInstallResult,
  MlxLoadedModel,
  MlxLocations,
  MlxScanReport,
  MlxProgress,
  MlxSearchResult,
  MlxDownloadResult
} from '../../shared/types'
import type { MenuAction } from '../../shared/shortcuts'

export interface VoiceStatusInfo {
  engine: 'whisper-cli' | 'mlx-whisper' | 'openai-whisper' | 'macos-speech' | 'none'
  enginePath: string | null
  ggmlModel: string | null
  say: boolean
  mic: string
}

export interface UpdaterStatus {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error'
  version?: string
  percent?: number
  message?: string
}

export interface AppInfo {
  name: string
  version: string
  electron: string
  platform: string
  userData: string
  dataDir: string
  logsPath: string
  isPackaged: boolean
}

export interface NimbusApi {
  // ---- config / data ----
  getConfig(): Promise<AppConfig>
  saveConfig(cfg: AppConfig): Promise<AppConfig>
  getConversations(): Promise<Conversation[]>
  upsertConversation(conv: Conversation): Promise<Conversation[]>
  deleteConversation(id: string): Promise<Conversation[]>
  clearConversations(): Promise<Conversation[]>
  getProjects(): Promise<Project[]>
  upsertProject(p: Project): Promise<Project[]>
  deleteProject(id: string): Promise<Project[]>
  onConfigUpdated(cb: (cfg: AppConfig) => void): () => void
  onConversationsChanged(cb: () => void): () => void
  /** linked side-session lifecycle notes (finished/message/started/stopped) */
  onSideSessionEvent(cb: (p: SideSessionEventPayload) => void): () => void

  // ---- providers / chat (Chat mode, no tools) ----
  listModels(id: string, cfg: { baseURL?: string; apiKey?: string }): Promise<string[]>
  checkProvider(id: string, cfg: { baseURL?: string; apiKey?: string }): Promise<{ ok: boolean; model?: string; error?: string }>
  // ---- built-in Local MLX provider (Apple Silicon) ----
  mlxStatus(): Promise<MlxStatusInfo>
  mlxLocations(patch?: { dir?: string; extra?: string[] }): Promise<{ locations: MlxLocations; models: MlxScanReport }>
  mlxSearch(query: string): Promise<MlxSearchResult>
  mlxDownload(repo: string): Promise<MlxDownloadResult>
  mlxInstall(): Promise<MlxInstallResult>
  mlxLoaded(): Promise<MlxLoadedModel | null>
  mlxUnload(): Promise<void>
  onMlxProgress(cb: (p: MlxProgress) => void): () => void
  sendChat(
    req: { providerId: string; model: string; messages: ChatMessage[]; apiKey?: string; baseURL?: string },
    onChunk: (c: ChatChunk) => void
  ): () => void // returns cancel (aborts the upstream request)

  // ---- agent (Code mode, with tools) ----
  agentRun(req: AgentRunRequest, onEvent: (e: AgentEvent) => void): () => void // returns cancel
  /** abort a live run by runId (e.g. a linked side session run shown in the sidebar) */
  abortAgent(runId: string): Promise<void>
  respondPermission(permissionId: string, decision: 'allow' | 'allow-always' | 'deny'): Promise<void>
  /** answer an AskUserQuestion card; answers[question text] = chosen label (or labels joined by ', ' when multiSelect, or free text for "Other"); null = dismissed */
  respondQuestion(questionId: string, answers: Record<string, string> | null): Promise<void>
  /** approve/reject a plan produced in plan mode */
  respondPlan(planId: string, decision: 'approve' | 'approve-auto' | 'reject', feedback?: string): Promise<void>
  /** toggle plan mode on a running or next run */
  setPlanMode(runId: string, on: boolean): Promise<void>
  /** stop a single background subagent / background shell without aborting the whole run */
  stopTask(runId: string, taskId: string): Promise<void>
  /** deliver a user message to a running named subagent (same as the SendMessage tool) */
  sendToAgent(runId: string, to: string, message: string): Promise<void>
  /** built-in + user (~/.nimbus/agents) + project (<cwd>/.nimbus/agents) agent definitions */
  agentsList(cwd?: string): Promise<AgentDef[]>

  // ---- OS integration / dialogs / files ----
  pickFolder(): Promise<string | null>
  pickFiles(opts?: { images?: boolean }): Promise<Attachment[]>
  revealPath(p: string): Promise<void>
  openExternal(url: string): Promise<void>
  onBrowserOpenUrl(cb: (url: string) => void): () => void
  listDir(dir: string): Promise<FsEntry[]>
  readTextFile(p: string, maxBytes?: number): Promise<string>
  saveTextFile(defaultName: string, content: string): Promise<string | null> // save dialog; null if cancelled
  revealDataFolder(): Promise<void>
  getAppInfo(): Promise<AppInfo>
  storageUsage(): Promise<{ bytes: number; path: string }>
  exportData(kind: 'conversations' | 'memory'): Promise<string | null>
  resetAppData(): Promise<void> // deletes config + chats, then relaunches
  relaunch(): Promise<void>
  notify(title: string, body: string, opts?: { silent?: boolean; bounce?: boolean }): Promise<void>
  checkpointPending(conv: string, keys: string[]): Promise<string[]>
  checkpointRestore(conv: string, keys: string[]): Promise<{ restored: string[]; deleted: string[]; skipped: string[]; failed: string[] }>
  windowAction(a: 'new-window' | 'close' | 'minimize' | 'zoom' | 'fullscreen' | 'reload' | 'devtools'): Promise<void>
  windowPopoutSession(id: string): Promise<void>
  quickSubmit(prompt: string, file?: string, image?: string): Promise<void> // from the Quick Entry window
  quickScreenshot(): Promise<string | null>
  chromeStatus(): Promise<{ running: boolean; port: number; extensionDir: string }>
  chromeOpenExtension(): Promise<void>
  computerAllowedApps(): Promise<{ bundleId: string; name: string }[]>
  computerAllowFrontApp(): Promise<{ bundleId: string; name: string }[]>
  computerRemoveAllowedApp(id: string): Promise<{ bundleId: string; name: string }[]>
  watchStart(): Promise<{ recording: boolean; frames: number; startedAt: number }>
  watchStop(): Promise<{ skill?: string; file?: string; frames: number; error?: string }>
  watchStatus(): Promise<{ recording: boolean; frames: number; startedAt: number }>
  outputStylesList(): Promise<{ id: string; name: string; description: string; custom: boolean }[]>
  cleanupPreview(): Promise<{ bytes: number; entries: { path: string; label: string; bytes: number; ageDays?: number }[] }>
  cleanupRun(): Promise<{ bytes: number; entries: any[] }>
  dictationToggle(): Promise<void>
  dictationClose(): Promise<void>
  dictationInsert(text: string): Promise<void>
  designSystemsList(): Promise<{ id: string; name: string; description: string; addedAt: number; files: number; bytes: number; tokens: Record<string, unknown> | null }[]>
  designSystemsAdd(folder: string): Promise<any[]>
  designSystemsUpdate(id: string, folder: string): Promise<any[]>
  designSystemsRemove(id: string): Promise<any[]>
  designSystemsSetDefault(id: string): Promise<any[]>
  backupExport(): Promise<{ saved: boolean; path?: string; error?: string }>
  backupImport(mode: 'own' | 'sessions' | 'merge'): Promise<{ imported: number; skipped: number; error?: string }>
  importCliSessions(): Promise<{ imported: number; skipped: number }>
  quickClose(): Promise<void>
  quickFrontFile(): Promise<string | null> // file open in the previously frontmost app
  searchChats(query: string, limit?: number): Promise<{ id: string; title: string; snippet: string }[]>
  searchFiles(root: string, query: string, limit?: number): Promise<{ path: string; line: number; text: string }[]>
  attachmentsFromPaths(paths: string[]): Promise<Attachment[]>
  quickActionStatus(): Promise<{ installed: boolean; path: string; services?: string[] }>
  quickActionInstall(): Promise<{ installed: boolean; path: string; error?: string }>
  spotlightSync(): Promise<{ enabled: boolean; indexed: number; lastSync: number; error?: string }>

  // ---- menu / deep links ----
  onMenuAction(cb: (a: MenuAction) => void): () => void
  /** renderer reports UI state so the native menu can show Hide/Show Sidebar etc. */
  reportUiState(s: { sidebarOpen: boolean; sidePanelOpen: boolean; mode: 'chat' | 'code' }): Promise<void>

  // ---- git ----
  gitStatus(cwd: string): Promise<GitStatus>
  gitDiff(cwd: string, file?: string, staged?: boolean): Promise<string>
  gitCreateWorktree(cwd: string, branch: string, location: 'inside' | 'home'): Promise<{ path: string; branch: string } | { error: string }>
  createPullRequest(cwd: string, title: string, body: string, draft: boolean): Promise<{ url?: string; error?: string }>

  // ---- terminal (pty) ----
  termOpen(opts: { cwd?: string; cols: number; rows: number }): Promise<string>
  termWrite(id: string, data: string): Promise<void>
  termResize(id: string, cols: number, rows: number): Promise<void>
  termClose(id: string): Promise<void>
  onTermData(cb: (id: string, data: string) => void): () => void
  onTermExit(cb: (id: string, code: number | null) => void): () => void

  // ---- MCP / skills ----
  mcpList(): Promise<McpServerState[]>
  mcpApply(servers: McpServerConfig[]): Promise<McpServerState[]> // persist + (re)start enabled, stop removed
  skillsList(): Promise<SkillInfo[]>
  openSkillsFolder(): Promise<void>
  deleteSkill(path: string): Promise<SkillInfo[]>
  createSkill(input: { name: string; description: string; body: string }): Promise<SkillInfo[]>
  importSkill(): Promise<SkillInfo[]>
  pluginsList(): Promise<PluginInfo[]>
  /** run "/plugin <text>" */
  pluginCommand(text: string): Promise<{ ok: boolean; text: string }>
  /** what a plugin (name or folder) made for Claude or OpenCode can do here; changes nothing */
  pluginCheck(target: string): Promise<PluginCheck>
  /** install a converted copy, turned off */
  pluginMigrate(target: string): Promise<PluginMigration>
  // ---- mods ----
  modsList(): Promise<ModInfo[]>
  modsInfo(): Promise<ModsUiInfo>
  modsSetEnabled(name: string, on: boolean): Promise<ModOpResult>
  modsSession(s: { convId?: string; cwd?: string }): void
  modsRender(component: string, requestId: string, props?: any): Promise<ModNode | null>
  modsPress(a: { plugin: string; handle: number; element?: any; component?: string; requestId?: string; text?: string; value?: any }): Promise<any>
  modsClosePane(id: string): void
  modsCommand(plugin: string, name: string, args: string): Promise<{ text: string }>
  modsAskAnswer(id: string, answer: string | null): void
  modsPickInstall(): Promise<ModOpResult | null>
  modsCreate(spec: { name?: string; description?: string }): Promise<ModOpResult>
  modsReload(name: string): Promise<ModOpResult>
  modsReveal(name: string): Promise<ModOpResult>
  modsExport(name: string): Promise<ModOpResult | null>
  modsPort(name: string): Promise<ModOpResult>
  modsMigrate(name: string): Promise<ModOpResult>
  modsPublish(name: string): Promise<ModOpResult | null>
  modsRemove(name: string): Promise<ModOpResult>
  onModsDirty(cb: (info: ModsUiInfo) => void): () => void
  onModsToast(cb: (t: { plugin: string; text: string; timeoutMs?: number }) => void): () => void
  onModsLog(cb: (t: { plugin: string; text: string }) => void): () => void
  onModsAsk(cb: (q: { id: string; plugin: string; question: string; options: string[]; header?: string; multiSelect?: boolean }) => void): () => void
  onModsOpenPane(cb: (x: { id: string }) => void): () => void
  onModsPrefill(cb: (p: { convId: string; text: string }) => void): () => void
  onModsSendPrompt(cb: (p: { convId: string; text: string }) => void): () => void
  onModsSuggest(cb: (p: { convId: string; text: string }) => void): () => void
  modsPromptBox(detail: { text: string; cursor: number; mounted?: boolean }): Promise<void>
  pluginsSetEnabled(ids: string[]): Promise<PluginInfo[]>
  openPluginsFolder(): Promise<void>
  sshTest(host: string): Promise<{ ok: boolean; error?: string }>
  osPermissions(): Promise<{ accessibility: 'granted' | 'denied' | 'unknown'; screenRecording: 'granted' | 'denied' | 'unknown' }>
coworkApply(sessionId: string): Promise<{ applied: string[]; skipped: string[]; error?: string }>
  googleStatus(): Promise<Record<'gmail' | 'calendar' | 'sheets' | 'docs' | 'drive', { connected: boolean; email?: string }>>
  googleConnect(kind?: 'gmail' | 'calendar' | 'sheets' | 'docs' | 'drive'): Promise<{ ok: boolean; email?: string; error?: string }>
  googleDisconnect(): Promise<void>
  artifactsList(): Promise<ArtifactInfo[]>
  artifactCreate(kind: ArtifactKind, title?: string, templateId?: string): Promise<ArtifactInfo>
  templatesList(): Promise<ArtifactTemplateInfo[]>
  templateCreateFromArtifact(artifactId: string, name: string): Promise<ArtifactTemplateInfo[]>
  templateDelete(id: string): Promise<ArtifactTemplateInfo[]>
  routinesList(): Promise<RoutineInfo[]>
  routineCreate(input: Omit<RoutineInfo, 'id' | 'createdAt' | 'lastRunAt' | 'lastStatus' | 'lastConversationId'>): Promise<RoutineInfo[]>
  routineUpdate(id: string, patch: Partial<RoutineInfo>): Promise<RoutineInfo[]>
  routineDelete(id: string): Promise<RoutineInfo[]>
  routineRunNow(id: string): Promise<{ conversationId: string }>
  importClaudeConfig(): Promise<{ mcpServers: number; hooks: number; skills: number; agents: number; sources: string[] }>
  extensionPendingRequest(): Promise<ExtensionInstallRequest | null>
  extensionConfirmInstall(id: string, values: Record<string, string>): Promise<{ installed: boolean; name: string; servers: number }>
  extensionCancelInstall(id: string): Promise<void>
  onExtensionInstallRequest(cb: (req: ExtensionInstallRequest) => void): () => void
  artifactRename(id: string, title: string): Promise<ArtifactInfo[]>
  artifactDelete(id: string): Promise<ArtifactInfo[]>
  artifactSetPinned(id: string, pinned: boolean): Promise<ArtifactInfo[]>
  artifactSaveChat(input: { identifier: string; title: string; type: string; language?: string; content: string }): Promise<ArtifactInfo>
  setArtifactsFolder(folder: string): Promise<ArtifactInfo[]>
  artifactKvGet(id: string, key: string): Promise<unknown>
  artifactKvSet(id: string, key: string, value: unknown): Promise<boolean>
  artifactKvDelete(id: string, key: string): Promise<boolean>
  artifactKvKeys(id: string): Promise<string[]>
  artifactReadExtra(id: string, name: string): Promise<string | null>
  artifactWriteExtra(id: string, name: string, content: string): Promise<ArtifactInfo>
  artifactDbList(id: string, collection: string): Promise<Array<{ id: string; value: unknown; updatedAt: number }>>
  artifactDbGet(id: string, collection: string, recordId: string): Promise<unknown>
  artifactDbPut(id: string, collection: string, recordId: string, value: unknown): Promise<{ id: string; updatedAt: number }>
  artifactDbAdd(id: string, collection: string, value: unknown): Promise<{ id: string; updatedAt: number }>
  artifactDbDelete(id: string, collection: string, recordId: string): Promise<boolean>
  artifactDbClear(id: string, collection: string): Promise<number>
  artifactDbBatch(id: string, ops: Array<{ op: 'put' | 'delete' | 'clear'; collection: string; id?: string; value?: unknown }>): Promise<{ applied: number }>
  artifactDbHistory(id: string, collection?: string, recordId?: string): Promise<Array<{ id: string; collection: string; recordId: string; previous: unknown; hadPrevious: boolean; at: number; action: string }>>
  artifactDbRestore(id: string, historyId: string): Promise<{ restored: boolean; collection: string; recordId: string }>
  artifactFileList(id: string): Promise<string[]>
  artifactFileRead(id: string, rel: string): Promise<string>
  artifactFileWrite(id: string, rel: string, content: string): Promise<{ path: string; bytes: number }>
  artifactFileDelete(id: string, rel: string): Promise<boolean>
  artifactFileDir(id: string): Promise<string>
  artifactMessageAdd(id: string, text: string, anchor?: string): Promise<{ id: string; text: string; anchor?: string; createdAt: number; read: boolean }>
  artifactMessagesList(id: string, unreadOnly?: boolean): Promise<Array<{ id: string; text: string; anchor?: string; createdAt: number; read: boolean }>>
  artifactMessagesMarkRead(id: string, ids?: string[]): Promise<number>
  artifactPermission(id: string, capability: 'files.read' | 'files.write' | 'notify' | 'clipboard'): Promise<boolean>
  artifactExportPdf(id: string): Promise<{ saved: boolean; path?: string; error?: string }>
  artifactExportPptx(id: string, model?: unknown): Promise<{ saved: boolean; path?: string; error?: string }>
  artifactAppsList(): Promise<{ artifactId: string; title: string; appPath: string; bundleId: string; installedAt: number }[]>
  artifactAppInstall(id: string): Promise<{ artifactId: string; title: string; appPath: string; bundleId: string; installedAt: number }>
  artifactAppUninstall(id: string): Promise<boolean>
  logRenderer(level: string, message: string): Promise<void>
  voiceStatus(): Promise<VoiceStatusInfo>
  voiceVoices(): Promise<{ name: string; lang: string }[]>
  voiceTranscribe(wav: ArrayBuffer, opts?: { language?: string; model?: string }): Promise<{ text: string; engine: string }>
  voiceSpeak(text: string, opts?: { voiceName?: string; speed?: 'slow' | 'normal' | 'fast' }): Promise<{ engine: string; chunks: number }>
  voiceStop(): Promise<void>
  simList(): Promise<SimDevice[]>
  simBoot(udid: string): Promise<void>
  simShutdown(udid: string): Promise<void>
  simErase(udid: string): Promise<void>
  simScreenshot(udid: string): Promise<{ dataUrl: string }>
  simInstall(udid: string, appPath: string): Promise<void>
  simLaunch(udid: string, bundleId: string): Promise<void>
  simOpenUrl(udid: string, url: string): Promise<void>
  // ---- updates ----
  updaterCheck(): Promise<UpdaterStatus>
  updaterDownload(): Promise<UpdaterStatus>
  updaterQuitInstall(): Promise<UpdaterStatus>
  updaterStatus(): Promise<UpdaterStatus>
  onUpdaterStatus(cb: (s: UpdaterStatus) => void): () => void
}

declare global {
  interface Window {
    nimbus: NimbusApi
  }
}

export type { PermissionRequest }
export {}