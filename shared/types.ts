// Shared by electron/ (main + preload) and src/ (renderer). Single source of truth.

export type Role = 'system' | 'user' | 'assistant' | 'tool'
export type AppMode = 'chat' | 'code'
/** 'bypassPermissions' is chosen per session and only honoured while code.bypassPermissions makes it available. */
export type PermissionMode = 'manual' | 'auto' | 'acceptEdits' | 'dontAsk' | 'bypassPermissions'
export type Effort = 'low' | 'medium' | 'high'

export interface Attachment {
  name: string
  kind: 'text' | 'image'
  mime: string
  /** text content for kind=text, a data: URL for kind=image */
  data: string
  path?: string
}

export type ToolStatus = 'pending' | 'awaiting' | 'running' | 'done' | 'error' | 'denied'

export interface ToolCall {
  id: string
  name: string // e.g. bash, read_file, write_file, edit_file, list_dir, glob, grep, mcp__server__tool
  input: Record<string, unknown>
  status: ToolStatus
  output?: string
  /** mime type when the tool produced an image (e.g. screenshot); data itself is not persisted */
  image?: { mime: string }
  startedAt?: number
  durationMs?: number
}

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'tools'; calls: ToolCall[] }

export interface ChatMessage {
  role: Role
  content: string
  segments?: MessageSegment[]
  id?: string
  ts?: number
  toolCalls?: ToolCall[] // on assistant messages
  toolCallId?: string // on role:'tool' messages
  thinking?: string
  attachments?: Attachment[]
}

export type ChatChunk =
  | { type: 'delta'; content: string }
  | { type: 'done' }
  | { type: 'error'; error: string }

export type ProviderType = 'openai' | 'anthropic'

export interface ProviderDef {
  id: string
  name: string
  type: ProviderType
  defaultBaseURL: string
  requiresKey: boolean
  description: string
}

export interface ProviderConfig {
  baseURL: string
  apiKey: string
  model: string
  /** false = turned off in Settings → Providers (hidden from pickers, runs refused); undefined = on */
  enabled?: boolean
}

/** A locally installed MLX model bundle found by the built-in Local MLX provider. */
export interface MlxModelInfo {
  id: string
  name: string
  path: string
  source: string
  sizeBytes: number
  modelType: string | null
  quantizationBits: number | null
  summary: string
}

export interface MlxSkippedModel {
  path: string
  reason: 'not_mlx'
  detail: string
}

export interface MlxScanReport {
  models: MlxModelInfo[]
  skipped: MlxSkippedModel[]
  rootsScanned: string[]
}

export interface MlxLocations {
  /** Where new downloads go (custom folder or Nimbus's default MLXModels folder). */
  downloadDir: string
  customDir: string
  extra: string[]
  roots: string[]
}

export interface MlxStatusInfo {
  available: boolean
  status: 'OK' | 'MISSING' | 'UNSUPPORTED'
  message: string
  version?: string
  models: MlxScanReport
  locations: MlxLocations
}

/** The model the built-in MLX server currently holds in memory. */
export interface MlxLoadedModel {
  name: string
  loading: boolean
}

export interface MlxInstallResult {
  ok: true
  version?: string
  /** mlx-lm version before this run, if the runtime already existed. */
  previous?: string
  /** True when any package was installed or replaced. */
  changed?: boolean
}

export interface MlxSearchModel {
  repo: string
  downloads: number
}

export interface MlxSearchResult {
  models: MlxSearchModel[]
  error?: string
}

export interface MlxDownloadResult {
  ok: boolean
  id?: string
  path?: string
  error?: string
}

export interface MlxProgress {
  kind: 'download' | 'install' | 'load'
  repo?: string
  done?: number
  total?: number
  message?: string
}

/** Explicit session preferences. No model input can enable these switches. */
export interface AgentTeamOptions {
  concurrency?: boolean
  providerLimit?: number
  watchdog?: boolean
  stallSeconds?: number
  decompose?: boolean
  checkpoints?: boolean
  evidence?: boolean
  checks?: string[]
  context?: boolean
  contextTokens?: number
  routing?: boolean
  schedule?: boolean
  verify?: boolean
  retry?: boolean
  merge?: boolean
  memory?: 'off' | 'project' | 'global'
  specialize?: boolean
  incremental?: boolean
  adaptive?: boolean
  sandbox?: boolean
  budget?: {
    max_tokens?: number
    max_usd?: number
    model?: string
    input_usd_per_million?: number
    output_usd_per_million?: number
  }
}

export interface Conversation {
  team?: AgentTeamOptions
  id: string
  title: string
  providerId: string
  model: string
  messages: ChatMessage[]
  createdAt: number
  updatedAt: number
  // --- added in v2 (all optional so old files still load) ---
  mode?: AppMode // default 'chat'
  pinned?: boolean
  /** Per-chat incognito: kept in memory only; excluded from history, search, Spotlight and memory. */
  ephemeral?: boolean
  archived?: boolean
  projectId?: string // chat: belongs to a Project
  cwd?: string // code: working folder (environment)
  worktree?: boolean // code: run in a git worktree
  sandboxed?: boolean // code: run in an isolated Cowork workspace (see coworkDir)
  coworkDir?: string // materialized sandbox workspace for this session
  coworkApplied?: boolean
  worktreePath?: string
  branch?: string
  permissionMode?: PermissionMode
  effort?: Effort
  /** Only unfinished Code runs. No raw tool arguments, outputs or hidden reasoning. */
  recovery?: { planMode: boolean; count?: number; workers: Array<{ description: string; tools: string[] }> }
  status?: 'idle' | 'running' | 'waiting' | 'blocked' | 'ready' | 'done' // code session label
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number }
  goal?: Goal
  autoRenamed?: boolean
  // --- linked side sessions (Code sessions started by another session's agent) ---
  /** parent session id that started this side session */
  startedBy?: string
  /** short handle used by the linked family (SendMessage/list_sessions/read_transcript) */
  linkedName?: string
  /** true when this Code session is a linked side session */
  sideSession?: boolean
  sideState?: 'running' | 'done' | 'error' | 'stopped'
  sideRunId?: string
  sideResult?: string
  sideWakeParent?: boolean
  sideCreatedAt?: number
  sideEndedAt?: number
}

export interface Project {
  id: string
  name: string
  instructions: string
  path?: string // optional folder on disk
  createdAt: number
  updatedAt: number
}

export interface MemoryItem {
  id: string
  text: string
  createdAt: number
}

export interface SshHostConfig {
  id: string
  name: string
  /** user@host[:port] passed to ssh */
  host: string
  /** default remote base directory for sessions on this host */
  remoteDir?: string
}

export interface PluginInfo {
  id: string
  name: string
  description?: string
  path: string
  skills: number
  agents: number
  mcpServers: number
  /** hooks Nimbus skips or only partly supports, e.g. "PreToolUse (prompt)" */
  unsupportedHooks?: string[]
  enabled: boolean
}

export type PluginNoteCode = 'command' | 'exists' | 'adapted' | 'env' | 'limits' | 'filter' | 'reply' | 'code' | 'none' | 'off' | 'original' | 'invalid' | 'signin' | 'secret'

/** One part of a plugin made for another app, and how it fares in Nimbus. */
export interface PluginCheckItem {
  kind: 'skill' | 'command' | 'agent' | 'mcp' | 'hook' | 'code' | 'other'
  name: string
  /** works: as it is; converts: after migration; partial: with the limits in notes; no: not at all */
  status: 'works' | 'converts' | 'partial' | 'no'
  notes: Array<{ code: PluginNoteCode; arg?: string }>
}

export interface PluginCheck {
  name: string
  madeFor: 'claude' | 'opencode'
  items: PluginCheckItem[]
}

export interface PluginMigration {
  id: string
  name: string
  path: string
  check: PluginCheck
  /** what the migration wrote, e.g. "commands/a.md → skills/a/SKILL.md" */
  changes: string[]
}

export type ArtifactKind =
  | 'slides' | 'design' | 'design-code' | 'design-system' | 'whiteboard'
  | 'app' | 'website' | 'doc' | 'sheet' | 'data' | 'tool'

export interface ArtifactInfo {
  id: string
  kind: ArtifactKind
  title: string
  dir: string
  entry: string // absolute path to index.html
  createdAt: number
  updatedAt: number
  owner: 'you' | 'shared'
  pinned?: boolean
}

export interface ArtifactTemplateInfo {
  id: string
  kind: ArtifactKind
  name: string
  builtin: boolean
  updatedAt: number
}

export type RoutineSchedule =
  | { type: 'cron'; expr: string }
  | { type: 'daily'; time: string; days: number[] } // days 0=Sunday
  | { type: 'weekly'; weekday: number; time: string }
  | { type: 'interval'; minutes: number }

export interface RoutineInfo {
  id: string
  title: string
  instructions: string
  schedule: RoutineSchedule
  providerId?: string
  model?: string
  repoPath?: string
  enabled: boolean
  createdAt: number
  lastRunAt?: number
  lastStatus?: 'ok' | 'error' | 'running' | 'interrupted'
  lastConversationId?: string
}

export interface SimDevice {
  udid: string
  name: string
  state: 'Booted' | 'Shutdown' | 'Booting' | 'Shutting Down' | string
  runtime?: string
  deviceType?: string
}

export interface McpServerConfig {
  sandbox?: boolean
  id: string
  name: string
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  enabled: boolean
  /** streamable-HTTP / SSE endpoint (when set, transport selects HTTP) */
  url?: string
  headers?: Record<string, string>
  transport?: 'stdio' | 'http' | 'sse'
}

export interface McpServerState extends McpServerConfig {
  status: 'stopped' | 'starting' | 'ready' | 'error'
  error?: string
  tools: { name: string; description?: string }[]
}

export interface SkillInfo {
  origin?: string
  disabledBy?: string[]
  disableModelInvocation?: boolean
  userInvocable?: boolean
  id: string
  name: string
  description: string
  path: string
  source: 'user' | 'builtin' | 'mcp'
  enabled: boolean
}

export interface FsEntry {
  name: string
  path: string
  isDir: boolean
  size?: number
}

export interface GitFileChange {
  path: string
  status: string // M, A, D, ?, R ...
  staged: boolean
  additions?: number
  deletions?: number
}

export interface GitStatus {
  isRepo: boolean
  branch?: string
  ahead?: number
  behind?: number
  files: GitFileChange[]
}

// ---------------- agent (Code mode) ----------------

export interface Goal {
  text: string
  status: 'active' | 'paused' | 'met'
}

export type HookActionType = 'command' | 'http' | 'mcp_tool' | 'prompt' | 'agent'

export interface HookConfig {
  event: 'PreToolUse' | 'PostToolUse' | 'SessionStart' | 'SessionEnd' | 'StopFailure' | 'Setup' | 'UserPromptSubmit' | 'Stop' | 'SubagentStart' | 'SubagentStop' | 'PermissionRequest' | 'Notification' | 'PreCompact' | 'PostCompact' | 'TaskCreated' | 'TaskCompleted' | 'FileChanged' | 'InstructionsLoaded' | 'CwdChanged' | 'Elicitation'
  /** regex matched against the tool name (Pre/Post) or agent type (Subagent*) */
  matcher?: string
  /** action type; omitted = command (shell command with JSON payload on stdin) */
  type?: HookActionType
  /** command action: shell command (also kept required-ish for legacy configs) */
  command?: string
  timeoutMs?: number
  /** plugin id this hook came from (plugin hooks only run while the plugin is enabled) */
  source?: string
  /** folder of that plugin, given to the command as CLAUDE_PLUGIN_ROOT */
  pluginRoot?: string
  /** http action */
  url?: string
  method?: string
  headers?: Record<string, string>
  body?: string
  /** mcp_tool action */
  tool?: string
  arguments?: Record<string, unknown>
  /** prompt or agent action */
  prompt?: string
  system?: string
  model?: string
  /** agent action */
  agentType?: string
  agentName?: string
  description?: string
  /** agent action: run in background (default true). Set false to await the agent inside the hook. */
  background?: boolean
}

export interface AgentRunRequest {
  team?: AgentTeamOptions
  /** Bounded report snapshots from the active conversation only; not part of the provider prompt. */
  priorReports?: Array<{ id: string; status: string; result: string }>
  runId: string
  providerId: string
  model: string
  messages: ChatMessage[] // history incl. the new user message; NO system message
  systemPrompt: string
  cwd: string
  permissionMode: PermissionMode
  effort: Effort
  maxSteps?: number
  baseURL?: string
  apiKey?: string
  /** names of tool groups the user has enabled in Settings > Capabilities */
  tools: { files: boolean; shell: boolean; browser: boolean; mcp: boolean }
  trustedFolders: string[]
  bypassPermissions: boolean
  /** start in plan mode (read-only tools until ExitPlanMode is approved) */
  planMode?: boolean
  /** Chat-mode profile: conversational system prompt, workspace cwd, no coding directives */
  chatMode?: boolean
  /** Cowork sandbox workspace for this run (materialized cwd + isolated HOME) */
  sandboxed?: boolean
  coworkDir?: string
  /** ssh:// remote target for remote sessions / remote isolation */
  sshRemote?: string
  /** run this session's main thread as a specific agent definition (default: the main coding agent) */
  agentType?: string
  /** allow several Agent tool calls in one turn to run concurrently (config.code.dynamicWorkflows) */
  parallelAgents?: boolean
  /** extra messages queued for a running run is handled via sendToAgent; this is the resumed-run marker */
  resume?: boolean
  /** active goal for this session (SetGoal/GetGoal/PauseGoal); the loop checks it before finishing */
  goal?: Goal
  /** conversation/session id this run belongs to (mods' session context) */
  conversationId?: string
  /** id of the user message that started this run; file checkpoints for Rewind are grouped by it */
  checkpointKey?: string
}

export interface PermissionRequest {
  id: string
  runId: string
  tool: string
  kind: 'bash' | 'write' | 'edit' | 'read-outside' | 'network' | 'mcp' | 'plan' | 'simulator' | 'computer' | 'android' | 'app'
  summary: string // human readable, e.g. the command line or file path
  input: Record<string, unknown>
  /** false when "Always allow" could not save a rule, so the button is not offered */
  canRemember?: boolean
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm: string
}

export interface TaskItem {
  agentId?: string
  failure?: string
  id: string
  subject: string
  description: string
  status: 'pending' | 'in_progress' | 'completed' | 'deleted'
  activeForm?: string
  blocks?: string[]
  blockedBy?: string[]
  owner?: string
}

export interface QuestionOption {
  label: string
  description: string
}
export interface QuestionItem {
  question: string
  header: string // short chip label
  options: QuestionOption[]
  multiSelect: boolean
}
export interface QuestionRequest {
  id: string
  runId: string
  questions: QuestionItem[]
}
export interface PlanRequest {
  id: string
  runId: string
  plan: string // markdown plan produced in plan mode
}

/** An agent definition: a built-in type, a user/project markdown agent, or (future) a plugin agent. */
export interface AgentDef {
  name: string // subagent_type
  description: string // "when to use" — shown to the model and in Settings > Plugins
  tools: string[] | 'all' // tool names allowed; 'all' = every tool except Agent
  disallowedTools?: string[] // tools withheld from whatever the tools list allows (plugin-registered agents)
  model?: string // optional model id/alias override; falls back to parent's
  permissionMode?: 'default' | 'plan' | 'auto' | 'acceptEdits' | 'dontAsk' | 'bypassPermissions'
  systemPrompt: string
  source: 'builtin' | 'user' | 'project' | 'plugin'
  path?: string
  readOnly?: boolean
  /** most turns before the agent stops (plugin-registered agents) */
  maxTurns?: number
  /** first user turn template; {{intent}} takes the spawn prompt (plugin-registered agents) */
  initialPrompt?: string
  /** every spawn of this agent runs in the background (plugin-registered agents) */
  background?: boolean
  /** carry no CLAUDE.md/project-instructions block in the system prompt (plugin-registered agents) */
  omitClaudeMd?: boolean
  /** runs on the Small model; offered only while that is switched on for agents */
  usesSmallModel?: boolean
}

export type SubagentStatus = 'running' | 'done' | 'error' | 'aborted' | 'background'

export type AgentEvent =
  | { type: 'text'; content: string } // assistant text delta
  | { type: 'thinking'; content: string }
  | { type: 'tool_call'; call: ToolCall } // new or updated tool call (same id = update)
  | { type: 'permission'; request: PermissionRequest }
  | { type: 'usage'; costUsd?: number; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number }
  | { type: 'step'; index: number } // a new assistant turn begins (after tool results)
  // --- subagents (the Agent tool). Events of a subagent are wrapped and tagged with its id ---
  | { type: 'subagent_start'; id: string; executionId?: string; resumed?: boolean; acceptsMessages?: boolean; callId?: string; parentId?: string; agentType: string; description: string; name?: string; team?: string; phase?: string; model?: string; background?: boolean; isolation?: 'worktree'; startedAt: number }
  | { type: 'subagent_progress'; id: string; executionId: string; stage: 'queued' | 'running' | 'finalizing'; at: number }
  | { type: 'subagent_event'; id: string; executionId?: string; event: AgentEvent } // nested stream: text/thinking/tool_call/usage… of that subagent
  | { type: 'subagent_done'; quality?: number; id: string; executionId?: string; reason?: 'stop' | 'aborted' | 'error' | 'max_steps'; status: SubagentStatus; result: string; durationMs: number; toolCount: number; inputTokens?: number; outputTokens?: number }
  | { type: 'workflow_phase'; id: string; title: string } // a phase started inside a Workflow call (id = Workflow tool call id)
  | { type: 'workflow_done'; id: string; status: 'done' | 'error' | 'stopped'; result: string } // background workflow finished
  // --- interactive / planning ---
  | { type: 'todos'; todos: TodoItem[] } // TodoWrite
  | { type: 'tasks'; tasks: TaskItem[] } // TaskCreate/TaskUpdate (task list with dependencies)
  | { type: 'question'; request: QuestionRequest } // AskUserQuestion — answer with respondQuestion
  | { type: 'plan'; request: PlanRequest } // ExitPlanMode — approve/reject with respondPlan
  | { type: 'mode'; planMode: boolean } // plan mode entered/exited (EnterPlanMode/ExitPlanMode/user)
  | { type: 'notice'; level: 'info' | 'warn'; message: string } // e.g. "Background agent X finished"
  | { type: 'compacted'; summary: string; messageCount: number } // engine summarised earlier turns; UI mirrors it so the context pill drops
  | { type: 'goal'; goal: Goal } // SetGoal/PauseGoal/goal met
  | { type: 'error'; error: string }
  | { type: 'done'; reason: 'stop' | 'aborted' | 'error' | 'max_steps' }

// ---------------- config ----------------

export type SoundChoice = 'system' | 'chime' | 'none'
export type NotifyWhen = 'off' | 'unfocused' | 'always'

/** A persisted "Always allow" rule (see electron/agent/permissions.ts Memo). */
export interface RememberedPermission {
  kind: string
  keys: string[]
  risky: boolean
}

export interface AppConfig {
  // --- core ---
  theme: 'system' | 'light' | 'dark'
  fontSize: number // base chat text size in px
  codeTheme: 'default' | 'github' | 'dracula' | 'monokai' // legacy; superseded by appearance.codeTheme*
  defaultProviderId: string
  providers: Record<string, ProviderConfig>
  /** Built-in Local MLX runtime (Apple Silicon): model storage + extra scan folders. */
  mlx: { modelsDir: string; extraFolders: string[] }
  activeConversationId: string | null
  profile: { name: string }
  /** answers side requests (mods, memory saving, page reading); empty = off */
  smallModel: { providerId: string; model: string; mods: boolean; memory: boolean; web: boolean; agent: boolean }
  defaults: { providerId: string; model: string; effort: Effort; permissionMode: PermissionMode }

  // --- persisted UI state ---
  ui: { mode: AppMode; sidebarOpen: boolean; sidePanelOpen: boolean; lastCodeSessionId: string | null; sidebarWidth: number; sidePanelWidth: number; newLook?: boolean }

  appearance: {
    interfaceFont: 'system' | 'serif' | 'mono'
    responseFont: 'match' | 'system' | 'serif' | 'mono'
    transcriptWidth: 'narrow' | 'normal' | 'wide'
    zoom: number // percent 75..150
    motion: 'system' | 'reduce' | 'full'
    contrast: 'system' | 'more' | 'normal'
    popups: 'auto-dismiss' | 'persist'
    dynamicConversations: boolean
    scrollToBottomOnSend: boolean
    singleKeyShortcuts: boolean
    colorTheme: 'default' | 'gold-noir'
    codeThemeLight: string
    codeThemeDark: string
    codeFont: string
    codeFontSize: number
  }

  yourNimbus: {
    instructions: string
    memory: {
      useMemory: boolean
      searchChats: boolean
      generateFromChats: boolean
      includeSensitive: boolean
      items: MemoryItem[]
    }
  }

  capabilities: {
    artifacts: boolean // open code/docs/designs in a side window next to chat (model `<antArtifact>` blocks)
    charts: boolean // let Nimbus draw interactive charts/diagrams in chat artifacts
    createFiles: boolean // let Nimbus make downloadable files (docs, sheets, decks, PDFs, reports)
    voice: {
      dictation: boolean // microphone button in composers (local Whisper transcription)
      readAloud: boolean // automatically read assistant replies aloud when they finish
      language: string // spoken language for dictation + voice: 'auto' or a whisper/Google code ('en', 'es', ...)
      voiceName: string // macOS `say` voice name (the Style picker); '' = system default
      speed: 'slow' | 'normal' | 'fast'
      whisperModel: string // '' = auto (small); an MLX model id or a ggml .bin path/name
      micDeviceId: string // selected microphone deviceId; '' = system default
    }
    fileTools: boolean // agent may read/write files
    shellTool: boolean // agent may run shell commands
    browserTools: boolean // agent may fetch/browse
    autoOpenFiles: boolean
    keepCookies: 'quit' | 'forever' | 'per-session'
    allowedSites: string[]
    mcpServers: McpServerConfig[]
    disabledSkills: string[]
    disabledPlugins: string[]
    /** Claude-root (~/.claude/plugins) plugins the user explicitly enabled; Claude-root plugins default DISABLED */
    enabledPlugins?: string[]
    disabledAgents: string[]
    /** per-MCP-server per-tool permission: serverId -> toolName -> policy (default 'ask') */
    mcpToolPolicies: Record<string, Record<string, 'allow' | 'ask' | 'deny'>>
    computerUse: boolean
    /** opt-in: register Nimbus's Chrome native-messaging host and start the local bridge (default false) */
    chromeBridge?: boolean
    computerAllowedApps?: { bundleId: string; name: string }[]
    iosSimulator: boolean
    androidEmulator?: boolean
    googleConnectors: { clientId: string; clientSecret: string }
  }

  artifacts: {
    folder: string // '' = default <userData>/artifacts; live artifact folders live here
  }

  notifications: {
    sound: boolean // legacy master switch for the chime
    desktop: boolean // legacy master switch for desktop alerts
    soundChoice: SoundChoice
    dockBounce: boolean
    events: {
      finishedResponses: boolean
      questions: boolean
      scheduledTasks: boolean
      codeSessionUpdates: boolean
      codePermissionRequests: boolean
      projects: boolean
    }
    onThisComputer: { permissionRequests: NotifyWhen; questions: NotifyWhen; taskComplete: NotifyWhen }
  }

  privacy: { localConversations: boolean }

  wellbeing: {
    reduceMotion: boolean // legacy; superseded by appearance.motion
    breakReminders: { enabled: boolean; everyMinutes: number }
    quietHours: { days: boolean[]; from: string; to: string } // days[0]=Sunday, "HH:MM"
  }

  code: {
    dynamicWorkflows: boolean
    promptSuggestions: boolean
    summaryAndNextSteps: boolean
    unrelatedTask: 'ask' | 'ignore' | 'new-chat'
    autoPRs: boolean
    prAsDraft: boolean
    autoMemory: boolean
    outputStyle: string
    codeMode?: boolean
    branchPrefix: string
    labelSessions: boolean
    defaultTranscriptView: 'normal' | 'focus' | 'thinking' | 'verbose'
    bypassPermissions: boolean
    archiveInactive: 'never' | '7d' | '30d'
    worktreeLocation: 'inside' | 'home'
    keepAwake: boolean
    keepAwakeOnBattery: boolean
    trustedFolders: string[]
    pinnedFolders: string[]
    hiddenFolders: string[] // cwd folders hidden from the Code sidebar (sessions stay in Recents)
    maxAgentSteps: number
    /** inject AGENTS.md/CLAUDE.md hierarchy into the system prompt */
    projectMemory: boolean
    /** let the model classifier auto-approve borderline auto-mode calls instead of asking */
    autoClassifier: boolean
    hooks: HookConfig[]
    /** Bash sandbox: off = unsandboxed, sandbox = Seatbelt deny writes outside cwd/tmp, strict = also deny network */
    sandbox: 'off' | 'sandbox' | 'strict'
    sshHosts: SshHostConfig[]
    buddyWebhook: string
    /** pick the strongest available model when the session model is empty */
    autoBestModel: boolean
    /** Rules saved from "Always allow" permission prompts; applied in every future run until deleted. */
    rememberedPermissions: RememberedPermission[]
  }

  /** Mods (function-hook plugins) the user has switched on, by mod name. */
  modsEnabled: Record<string, boolean>

  desktop: {
    launchAtLogin: boolean
    hardwareAcceleration: boolean
    releaseChannel: 'stable' | 'beta'
    quickShortcut: 'option-twice' | 'cmd-shift-space' | 'ctrl-space' | 'none'
    menuBar: boolean
    askWhereToSave: boolean
    storageFolder: string // '' = default userData
    compactionThreshold: number // percent (50-95) of the context window at which conversations auto-compact; default 80
    skillProfile: string // last applied skill preset ('' / 'custom' = derived from manual toggles)
    skillPresets: { name: string; skills: string[] }[] // user-created presets (enabled skill names)
    broadcastMode: boolean // mask API keys / names on screen
    openLinksInBuiltInBrowser: boolean
    enterSendsMessage: boolean
    shortcuts: Record<string, string> // action id -> accelerator override
    locale: string // '' = system language, else 'en'|'de'|'es'|'fr'|'ja'|'zh'
    autoCheckUpdates: boolean
    autoDownloadUpdates: boolean
    updateFeedUrl: string // '' = default GitHub releases generic feed
    spotlightIndexing: boolean
  }
}


/* ---------------- Mods (function-hook plugins) ---------------- */

export interface ModInfo {
  name: string
  version: string
  description: string
  /** 'Nimbus' (own folder) | 'Claude Code' | 'GrizzyCode' */
  source: string
  root: string
  enabled: boolean
  status: string // 'off' | 'starting' | 'running' | 'failed' | 'stopped'
  error: string | null
  hooks: number
  /** Native Nimbus form (root plugin.json with "nimbus": true); absent/false = legacy Claude Code layout. */
  native?: boolean
}

export interface ModCommandInfo {
  name: string
  description: string
  plugin: string
  argumentHint: string
}

export interface ModPaneInfo {
  id: string
  plugin: string
  title: string
}

export interface ModsUiInfo {
  working: boolean
  band: boolean
  messageHooks: boolean
  panes: ModPaneInfo[]
  status: Array<{ plugin: string; text: string }>
  commands: ModCommandInfo[]
  extensions?: string[]
}

export interface ModOpResult {
  ok?: boolean
  error?: string
  cancelled?: boolean
  name?: string
  root?: string
  file?: string
  replaced?: boolean
  unchanged?: boolean
  created?: boolean
  status?: string
  marketName?: string
  folder?: string
  install?: string[]
  migrated?: boolean
  changedFiles?: string[]
}

/** A mod element tree (Box/Text/Button/…), JSON-safe as sent by the mod worker. */
export interface ModNode {
  type: string
  props?: Record<string, any>
  children?: Array<ModNode | string>
  press?: { plugin: string; handle: number }
  on?: Record<string, number>
}


// Desktop extension (.dxt/.mcpb) install request shown for consent before anything is installed.
export interface ExtensionUserConfigField {
  key: string
  title?: string
  description?: string
  required?: boolean
  sensitive?: boolean
  default?: string
  type?: string
}
export interface ExtensionInstallRequest {
  id: string
  filePath: string
  name: string
  version?: string
  author?: string
  description?: string
  sha256: string
  kind: 'dxt' | 'mcpb' | 'nimbus'
  userConfig: ExtensionUserConfigField[]
  serverNames: string[]
}

export interface SideSessionEventPayload {
  kind: 'finished' | 'message' | 'started' | 'stopped'
  parentSessionId?: string
  targetSessionId?: string
  fromSessionId?: string
  sessionId: string
  title?: string
  name?: string
  state?: string
  report?: string
  note: string
  wakeParent?: boolean
  deliveredLive?: boolean
}
