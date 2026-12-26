import type {
  AgentDef,
  AgentEvent,
  AgentRunRequest,
  Attachment,
  PermissionMode,
  MemoryItem,
  PermissionRequest,
  RememberedPermission,
  PlanRequest,
  QuestionRequest,
  RoutineInfo,
  SubagentStatus
} from '../../shared/types'

export interface ToolDef {
  name: string
  description: string
  /** JSON schema for the arguments object */
  schema: Record<string, unknown>
}

export interface LoopMessage {
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  attachments?: Attachment[]
  /** assistant tool calls */
  toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>
  /** tool result messages */
  toolCallId?: string
  isError?: boolean
  /** Raw provider blocks (Anthropic thinking blocks with signatures) that must be echoed back within a tool loop. */
  rawBlocks?: Array<Record<string, unknown>>
  /** image attached to a tool result (screenshot etc.), base64 without prefix */
  image?: { mime: string; data: string }
}

export interface TurnResult {
  text: string
  thinking: string
  toolCalls: Array<{ id: string; name: string; input: Record<string, unknown>; parseError?: string }>
  stop: 'stop' | 'tool_use' | 'length' | 'other'
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number }
  rawBlocks?: Array<Record<string, unknown>>
}

export interface TurnHandlers {
  onText(s: string): void
  onThinking(s: string): void
  onToolStart(id: string, name: string): void
  /** transient provider failure being retried (429/5xx/network before first token) */
  onRetry?(message: string): void
  /** called every ~30s while waiting to retry, so idle watchdogs know the run is alive */
  onWait?(): void
}

export interface ResponseCursor {
  previous?: { id: string; count: number; digest: string }
  disabled?: boolean
}

export interface TurnParams {
  /** Only supplied by a run that explicitly consents to server-side storage. */
  cursor?: ResponseCursor
  maxOutputTokens?: number
  /** per-session/run lineage seed for provider prompt-cache routing (OpenAI-compatible) */
  sessionId?: string
  baseURL: string
  apiKey?: string
  model: string
  system: string
  messages: LoopMessage[]
  tools: ToolDef[]
  effort: 'low' | 'medium' | 'high'
  signal: AbortSignal
}

export type PermissionDecision = 'allow' | 'allow-always' | 'deny'
export type PlanDecision = { decision: 'approve' | 'approve-auto' | 'reject'; feedback?: string }

export interface SkillBundle {
  name: string
  description: string
  body: string
  dir: string
  files: string[]
}

export interface SkillsHost {
  /** enabled skills (name + description) */
  list(mcpEnabled?: boolean): Array<{ name: string; description: string }>
  read(name: string): SkillBundle | null
  /** Resolve a model-invocable skill. Absence of an MCP host means MCP is disabled. */
  load?(name: string, args: string, mcp: McpHost | undefined): Promise<SkillBundle | null>
  loadManual?(name: string, args: string, mcp: McpHost | undefined): Promise<SkillBundle | null>
}

export interface SideSessionStartArgs {
  title: string
  prompt: string
  context: 'fresh' | 'fork'
  background?: string
  useWorktree?: boolean
  model?: string
  effort?: string
  name?: string
  permissionMode?: string
  initiation?: 'offer' | 'user_asked' | 'own_initiative'
  handOff?: boolean
  remainingPlan?: string
  wakeWhenDone?: boolean
}

export interface SideSessionInfo {
  sessionId: string
  title: string
  name?: string
  startedBy?: string
  state: string
  running: boolean
  archived?: boolean
  cwd?: string
  worktreePath?: string
  branch?: string
  updatedAt?: number
  createdAt?: number
  resultPreview?: string
}

export interface SideSessionParentContext {
  sessionId: string
  runId: string
  title?: string
  cwd: string
  providerId: string
  model: string
  baseURL?: string
  apiKey?: string
  effort: 'low' | 'medium' | 'high'
  tools: { files: boolean; shell: boolean; browser: boolean; mcp: boolean }
  trustedFolders: string[]
  bypassPermissions: boolean
  systemPrompt?: string
  permissionMode?: PermissionMode
}

export interface SideSessionsHost {
  start(parent: SideSessionParentContext, args: SideSessionStartArgs): Promise<{ ok: true; session: SideSessionInfo } | { ok: false; error: string }>
  list(fromSessionId: string, opts: { linked?: boolean; includeArchived?: boolean; limit?: number }): Promise<SideSessionInfo[]>
  transcript(fromSessionId: string, ref: string, opts?: { limit?: number; before?: string }): Promise<{ ok: true; session: SideSessionInfo; text: string } | { ok: false; error: string }>
  message(fromSessionId: string, fromName: string, ref: string, message: string): Promise<{ ok: true; status: string } | { ok: false; error: string }>
  stop(fromSessionId: string, ref: string): Promise<{ ok: true; status: string } | { ok: false; error: string }>
  get(fromSessionId: string, ref: string): Promise<SideSessionInfo | null>
}

export interface McpEventRecord { server: string; method: string; params?: unknown; at: number }

export interface McpTaskInfo { taskId: string; server: string; status: string; result?: string; elicitation?: unknown }

export interface McpToolBinding {
  serverId: string
  tool: string
  revision?: number
}

export interface McpHost {
  forRun?(runId: string): McpHost & { dispose(): void }
  hasResources?(): boolean
  /** tool definitions currently exposed (already namespaced mcp__server__tool) */
  tools(): Array<ToolDef & McpToolBinding & { server: string }>
  call(exposedName: string, args: Record<string, unknown>, signal: AbortSignal, binding?: McpToolBinding): Promise<{ text: string; isError: boolean }>
  listResources(server?: string): Promise<Array<{ server: string; uri: string; name?: string; description?: string; mimeType?: string }>>
  readResource(server: string | undefined, uri: string): Promise<string>
  listPrompts(): Array<{ server: string; serverId?: string; name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }>
  getPrompt(server: string, prompt: string, args: Record<string, string>, serverId?: string): Promise<string>
  waitForServers(servers?: string[], timeoutMs?: number, signal?: AbortSignal): Promise<Array<{ name: string; status: string; error?: string }>>
  refreshTools(server?: string): Promise<Array<{ server: string; tools: number }>>
  readResourceDir(server: string | undefined, uri: string): Promise<string>
  taskCheck(taskId: string, signal?: AbortSignal): Promise<McpTaskInfo>
  taskResumePolling(taskId: string, signal: AbortSignal): Promise<McpTaskInfo>
  taskShowQuestion(taskId: string): McpTaskInfo
  eventsFor(server?: string): McpEventRecord[]
  waitForEvent(match: { server?: string; event?: string }, timeoutMs: number, signal: AbortSignal): Promise<McpEventRecord | null>
  elicitationHandler?: (serverName: string, params: any, signal?: AbortSignal) => Promise<any>
  samplingHandler?: (serverName: string, params: any, signal?: AbortSignal) => Promise<{ text: string; model: string }>
  onTaskNotice?: (message: string) => void
}

export interface ScheduleJob {
  id: string
  kind: 'cron' | 'wakeup'
  cron?: string
  /** epoch ms of the next firing */
  next: number
  prompt: string
  reason?: string
  recurring: boolean
  durable: boolean
  runId?: string
  cwd?: string
}

export interface SchedulerHost {
  createCron(j: { cron: string; prompt: string; recurring: boolean; durable: boolean; runId?: string; cwd?: string }): ScheduleJob | { error: string }
  createWakeup(j: { delaySeconds: number; prompt: string; reason?: string; runId?: string; cwd?: string }): ScheduleJob | { error: string }
  delete(id: string): boolean
  list(): ScheduleJob[]
  cancelWakeups(runId: string): number
}

export interface CoreConfig {
  allowedSites: string[]
  autoMemory: boolean
  useMemory: boolean
  worktreeLocation: 'inside' | 'home'
  branchPrefix: string
  outputStyle: string
  codeMode?: boolean
  summaryAndNextSteps: boolean
  unrelatedTask: 'ask' | 'ignore' | 'new-chat'
  dynamicWorkflows: boolean
  /** context window override (tokens) */
  contextWindow?: number
  /** auto-compact trigger as a fraction of the context window (from Settings → Desktop app) */
  compactThreshold?: number
  generateFromChats?: boolean
  memoryIncludeSensitive?: boolean
  searchChats?: boolean
  scheduledTaskNotify?: boolean
  maxAgentSteps: number
  sandbox: 'off' | 'sandbox' | 'strict'
  autoBestModel: boolean
  rememberedPermissions: RememberedPermission[]
  /** per-provider on/off (Settings → Providers); absent entry = on */
  providersEnabled?: Record<string, boolean>
  computerUse: boolean
  computerAllowedApps?: { bundleId: string; name: string }[]
  iosSimulator: boolean
  androidEmulator?: boolean
  /** chat artifacts capability (Settings → Capabilities); absent = on */
  artifacts?: boolean
  charts?: boolean
  createFiles?: boolean
  mcpToolPolicies: Record<string, Record<string, 'allow' | 'ask' | 'deny'>>
  disabledAgents: string[]
  /** the Small model, for each job it is switched on for (Settings → Providers → Small model) */
  smallModels?: { memory?: import('./sideModel').SmallModel; web?: import('./sideModel').SmallModel; agent?: import('./sideModel').SmallModel }
  projectMemory: boolean
  autoClassifier: boolean
  hooks: import('../../shared/types').HookConfig[]
}

export interface MemoryHost {
  list(): MemoryItem[]
  add(text: string): MemoryItem
  /** persist a memory item to the file-backed store (services layer) */
  saveToFile?(cwd: string, item: MemoryItem): void
  /** file-backed items for cwd (services layer), merged into memory_list/read */
  listFiles?(cwd: string): MemoryItem[]
  /** MEMORY.md index content for cwd, injected with project instructions */
  readIndex?(cwd: string): { path: string; content: string } | null
}

export interface BrowserDriver {
  open(url: string): Promise<void>
  text(): Promise<string>
  screenshot(): Promise<{ mime: string; data: string } | null>
  clickText(text?: string, selector?: string): Promise<string>
  typeText(selector: string, text: string): Promise<void>
  evaluate(script: string): Promise<string>
  /** Optional structured browser runtime used by browser_repl. */
  exec?(method: string, params: Record<string, unknown>): Promise<unknown>
  close(): void
}

export interface ClassifyInfo {
  tool: string
  summary: string
  input: Record<string, unknown>
  cwd: string
}

export interface NotificationRecord { title: string; body: string; at: number }

export interface ComputerDriver {
  click(x: number, y: number, button?: string, clicks?: number): Promise<void>
  drag(x1: number, y1: number, x2: number, y2: number): Promise<void>
  move(x: number, y: number): Promise<void>
  type(text: string): Promise<void>
  key(keys: string[]): Promise<void>
  scroll(x: number, y: number, dy: number): Promise<void>
  permissions(): Promise<{ accessibility: 'granted' | 'denied' | 'unknown'; screenRecording: 'granted' | 'denied' | 'unknown' }>
  axTree?(maxNodes?: number): Promise<string>
}

export interface SimulatorDriver {
  list(): Promise<import('../../shared/types').SimDevice[]>
  boot(udid: string): Promise<void>
  shutdown(udid: string): Promise<void>
  erase(udid: string): Promise<void>
  screenshot(udid: string): Promise<{ mime: string; data: string }>
  install(udid: string, appPath: string): Promise<void>
  launch(udid: string, bundleId: string): Promise<void>
  openUrl(udid: string, url: string): Promise<void>
}

export interface AgentDeps {
  mcp: McpHost
  skills: SkillsHost
  config(): CoreConfig
  listModels(providerId: string, baseURL?: string, apiKey?: string): Promise<string[]>
  askPermission(req: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision>
  askQuestion(req: QuestionRequest, signal: AbortSignal): Promise<Record<string, string> | null>
  askPlan(req: PlanRequest, signal: AbortSignal): Promise<PlanDecision>
  memory: MemoryHost
  scheduler: SchedulerHost
  tasks: BackgroundRegistry
  /** directory with user agent definitions (~/.nimbus/agents) */
  userAgentsDir: string
  /** persist an "Always allow" memo to config (services layer supplies) */
  rememberPermission?(memo: { kind: string; keys: string[]; risky: boolean }): void
  notify?(title: string, body: string): void
  /** push/read notification centre backing (host-owned, in-memory) */
  notifications: { push(title: string, body: string): void; list(): NotificationRecord[] }
  /** optional desktop delivery for PushNotification (services layer) */
  notifyPush?(title: string, body: string): void
  /** spill oversized tool output to a file; returns the spill path (services: <userData>/tool-outputs/<runId>/<callId>.txt) */
  spillOutput?(runId: string, callId: string, fullText: string): string
  /** directory holding spill files (always-readable for Read) */
  toolOutputsDir?: string
  /** hidden in-app browser shared per run (services layer supplies the Electron implementation) */
  browser?: BrowserDriver
  /** iOS Simulator driver (services supplies simctl-backed impl) */
  simulator?: SimulatorDriver
  /** app data dir (self-config editing: always-readable, auto-allowed writes) */
  appDataDir?: string
  /** absolute nimbus-config.json path (for prompts) */
  configPath?: string
  /** Nimbus's own settings and plugins (services layer) */
  self?: {
    settings(): import('../../shared/types').AppConfig
    update(mutate: (cfg: import('../../shared/types').AppConfig) => void): Promise<unknown>
    plugins(cmd: import('./pluginInstall').PluginCommand): Promise<string>
  }
  /** the installed .app that is running; unset in development */
  appBundle?: string
  /** home dir (for ~/.nimbus + Claude config paths in prompts) */
  homeDir?: string
  /** default workspace for chat-mode runs with no cwd */
  chatWorkspaceDir?: string
  /** Search past conversations for excerpts relevant to a query (Settings → Your Nimbus → Search chats). */
  searchChats?(query: string, excludeConversationId?: string): string
  /** artifacts root (always-readable for the Read tool) */
  /** Artifacts root, or a getter resolved per run so folder changes apply without restart. */
  artifactsDir?: string | (() => string)
  /** synthetic input driver (computer-use tools); services supplies the CGEvent helper */
  computer?: ComputerDriver
  /** multipane window layout driver (services layer supplies) */
  layout?: import('../services/windowLayout').WindowLayoutDriver
  /** buddy webhook sink (services layer POSTs); core calls on lifecycle events */
  buddy?(e: { event: string; sessionId: string; title: string; status: string; time: string }): void
  /** workflow resume journal directory (services: userData/workflows) */
  workflowJournalDir?: string
  /** linked side-session orchestration (services layer) */
  sideSessions?: SideSessionsHost
  /** enabled-plugin hooks (computed per run by services; not persisted into config) */
  pluginHooksProvider?(): import('../../shared/types').HookConfig[]
  /** full agent definitions incl. plugins + disabledAgents filtering (services layer) */
  listAgentDefs?(cwd: string): import('../../shared/types').AgentDef[]
  /** routines host backing the Cron* tools (services layer) */
  routinesHost?: {
    listRoutines?: () => RoutineInfo[]
    run?: (id: string) => Promise<{ conversationId: string }>
    createFromCron(j: { cron: string; prompt: string; recurring: boolean }): { id: string; next: number } | { error: string }
    list(): Array<{ id: string; kind: string; cron?: string; next: number; prompt: string; recurring: boolean; durable: boolean }>
    delete(id: string): boolean
  }
  /** primary-screen capture (services layer) */
  captureScreen?(): Promise<{ mime: string; data: string } | null>
  /** auto-mode safety classifier: true = safe to run without asking. Optional; run.ts installs a default. */
  classifyRisky?(a: { providerId: string; model: string; baseURL?: string; apiKey?: string; signal: AbortSignal }, info: ClassifyInfo): Promise<boolean>
}

export type EmitFn = (e: AgentEvent) => void

// ---------------------------------------------------------------- background tasks (global registry)
export interface BgTask {
  id: string
  kind: 'shell' | 'agent' | 'monitor' | 'workflow'
  description: string
  status: 'running' | 'done' | 'error' | 'stopped'
  output: string
  exitCode?: number | null
  startedAt: number
  endedAt?: number
  ownerRunId: string
  stop(): void
}

export class BackgroundRegistry {
  private tasks = new Map<string, BgTask>()
  add(t: BgTask): void {
    this.tasks.set(JSON.stringify([t.ownerRunId, t.id]), t)
    // keep the registry bounded
    if (this.tasks.size > 200) {
      for (const [id, x] of this.tasks) {
        if (x.status !== 'running') { this.tasks.delete(id); if (this.tasks.size <= 150) break }
      }
    }
  }
  get(id: string, runId: string): BgTask | undefined {
    return this.tasks.get(JSON.stringify([runId, id]))
  }
  list(runId?: string): BgTask[] {
    return Array.from(this.tasks.values()).filter((t) => runId === undefined || t.ownerRunId === runId)
  }
  stopAll(): void {
    for (const t of this.tasks.values()) if (t.status === 'running') { try { t.stop() } catch { /* ignore */ } }
  }
}

// ---------------------------------------------------------------- misc primitives
export class Semaphore {
  private waiting = new Set<() => boolean>()
  private active = 0
  constructor(private max: number) {}

  /** Reserve synchronously before waking a waiter. Never bypass a costly head waiter. */
  drain(): void {
    for (const admit of this.waiting) if (!admit()) break
  }

  acquire(): Promise<() => void>
  acquire(signal: AbortSignal, cost?: number, capacity?: () => number): Promise<(() => void) | undefined>
  acquire(signal?: AbortSignal, cost = 1, capacity?: () => number): Promise<(() => void) | undefined> {
    return new Promise(resolve => {
      if (signal?.aborted) return resolve(undefined)
      const cancel = (): void => {
        this.waiting.delete(admit)
        resolve(undefined)
        this.drain()
      }
      const admit = (): boolean => {
        const limit = Math.min(this.max, capacity?.() ?? this.max)
        // Even a job larger than today's capacity can run alone.
        if (this.active && this.active + cost > limit) return false
        this.waiting.delete(admit)
        signal?.removeEventListener('abort', cancel)
        this.active += cost
        let released = false
        resolve(() => {
          if (released) return
          released = true
          this.active -= cost
          this.drain()
        })
        return true
      }
      signal?.addEventListener('abort', cancel, { once: true })
      this.waiting.add(admit)
      this.drain()
    })
  }
}

/** Waits for external answers keyed by id (permission / question / plan). */
export class Broker<T> {
  private pending = new Map<string, (v: T) => void>()
  ask(id: string, signal: AbortSignal, onAbort: T): Promise<T> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(onAbort)
      const finish = (v: T): void => {
        signal.removeEventListener('abort', abort)
        this.pending.delete(id)
        resolve(v)
      }
      const abort = (): void => finish(onAbort)
      signal.addEventListener('abort', abort, { once: true })
      this.pending.set(id, finish)
    })
  }
  respond(id: string, v: T): boolean {
    const fn = this.pending.get(id)
    if (!fn) return false
    fn(v)
    return true
  }
  size(): number {
    return this.pending.size
  }
}

export type { AgentDef, AgentRunRequest, SubagentStatus }
