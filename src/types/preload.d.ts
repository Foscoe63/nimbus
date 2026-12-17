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
  PluginInfo,
  Project,
  RoutineInfo,
  SimDevice,
  SkillInfo,
  ModInfo,
  ModNode,
  ModOpResult,
  ModsUiInfo
} from '../../shared/types'
import type { MenuAction } from '../../shared/shortcuts'

export interface VoiceStatusInfo {
  engine: 'whisper-cli' | 'mlx-whisper' | 'openai-whisper' | 'none'
  enginePath: string | null
  ggmlModel: string | null
  say: boolean
  mic: string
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

  // ---- providers / chat (Chat mode, no tools) ----
  listModels(id: string, cfg: { baseURL?: string; apiKey?: string }): Promise<string[]>
  checkProvider(id: string, cfg: { baseURL?: string; apiKey?: string }): Promise<{ ok: boolean; model?: string; error?: string }>
  sendChat(
    req: { providerId: string; model: string; messages: ChatMessage[]; apiKey?: string; baseURL?: string },
    onChunk: (c: ChatChunk) => void
  ): () => void // returns cancel (aborts the upstream request)

  // ---- agent (Code mode, with tools) ----
  agentRun(req: AgentRunRequest, onEvent: (e: AgentEvent) => void): () => void // returns cancel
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
  quickSubmit(prompt: string): Promise<void> // from the Quick Entry window
  quickClose(): Promise<void>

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
  artifactRename(id: string, title: string): Promise<ArtifactInfo[]>
  artifactDelete(id: string): Promise<ArtifactInfo[]>
  artifactSetPinned(id: string, pinned: boolean): Promise<ArtifactInfo[]>
  artifactSaveChat(input: { identifier: string; title: string; type: string; language?: string; content: string }): Promise<ArtifactInfo>
  setArtifactsFolder(folder: string): Promise<ArtifactInfo[]>
  artifactKvGet(id: string, key: string): Promise<unknown>
  artifactKvSet(id: string, key: string, value: unknown): Promise<boolean>
  artifactKvDelete(id: string, key: string): Promise<boolean>
  artifactKvKeys(id: string): Promise<string[]>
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
}

declare global {
  interface Window {
    nimbus: NimbusApi
  }
}

export type { PermissionRequest }
export {}