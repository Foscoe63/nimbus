// Run-wide context + per-agent state. No electron imports.
import type { AgentDef, AgentEvent, AgentRunRequest, Goal, SubagentStatus, TaskItem, TodoItem, ToolCall } from '../../shared/types'
import type { AgentDeps, EmitFn, LoopMessage } from './types'
import { PermissionPolicy, type Memo } from './permissions'
import { Semaphore } from './types'

export const MAX_PARALLEL_AGENTS = 4
export const MAX_AGENT_DEPTH = 2
const MAX_NESTED_AGENTS = 8

export interface ToolHandle {
  id: string
  /** stream partial output while the tool runs */
  progress(output: string): void
}
export interface ToolResult {
  output: string
  isError?: boolean
  /** image produced by the tool (base64 data, no prefix); forwarded to the model where supported */
  image?: { mime: string; data: string }
}

export interface Tool {
  name: string
  group: 'files' | 'shell' | 'browser' | 'mcp' | 'core'
  /** allowed in plan mode and for read-only agents */
  readOnly: boolean
  /** may run concurrently with its siblings in one assistant turn */
  parallel: boolean | ((inst: AgentInstance, input: Record<string, unknown>) => boolean)
  description(inst: AgentInstance): string
  schema: Record<string, unknown>
  /** hidden behind ToolSearch until loaded (when deferral is active) */
  defer?: boolean
  available?(inst: AgentInstance): boolean
  run(inst: AgentInstance, input: Record<string, any>, h: ToolHandle): Promise<ToolResult>
}

export interface AgentHandle {
  id: string
  executionId: string
  assignment?: string
  stallReason?: string
  quality?: number
  stage: 'queued' | 'running' | 'finalizing'
  reason?: import('./loop').LoopResult['reason']
  workflowOwned?: boolean
  workflowSignal?: AbortSignal
  /** A foreground child cannot detach via SendMessage from a temporary parent workspace. */
  parentIsolated?: boolean
  workspaceRemoved?: boolean
  merged?: boolean
  name?: string
  type: string
  description: string
  inst: AgentInstance
  status: SubagentStatus
  background: boolean
  result: string
  startedAt: number
  endedAt?: number
  promise: Promise<void>
  worktree?: { path: string; branch: string; base: string; parentCwd?: string }
  teamName?: string
  team?: string
  /** Tool call id this agent belongs to (Agent tool call id, or the Workflow call id for workflow-spawned agents). */
  callId?: string
  /** Phase title for workflow-spawned agents. */
  phase?: string
  remoteWork?: { remoteDir: string; localDir: string }
}

export class RunContext {
  cwd: string
  originalCwd: string
  trusted: string[]
  limiter = new Semaphore(MAX_PARALLEL_AGENTS)
  /** Separate limiter for agents spawned by a subagent (fork) so nesting cannot deadlock the main pool. */
  nestedLimiter = new Semaphore(MAX_NESTED_AGENTS)
  handles = new Map<string, AgentHandle>()
  /** Abort callbacks for running tool-managed jobs (e.g. a foreground Workflow), keyed by tool call id. */
  stopCallbacks = new Map<string, () => void>()
  /** Running background jobs the root loop waits for (background workflows). */
  bgJobs = new Set<{ description: string; running(): boolean; stop(): void; promise: Promise<void> }>()
  reservations = new Set<string>()
  closing = false
  names = new Map<string, string>()
  remembered: Memo[] = []
  agentDefs: AgentDef[] = []
  root!: AgentInstance
  worktrees: Array<{ from: string; path: string; branch: string }> = []
  modelsCache?: string[]
  branch?: string
  isRepo = false
  /** true while MCP tool schemas are deferred behind ToolSearch */
  deferActive = false
  /** run-scoped team registry: team name -> member name -> agent id */
  teams = new Map<string, Map<string, string>>()
  /** active session goal (SetGoal/GetGoal/PauseGoal), stop-checked before the model may finish */
  goal?: Goal
  goalChecks = 0
  /** files changed by Write/Edit/NotebookEdit this run (goal evaluation summary) */
  changedFiles = new Set<string>()
  /** project instruction files rendered into the system prompt ('' = none/disabled) */
  projectInstructions = ''
  projectInstructionPaths: string[] = []
  sandboxWarned = false
  /** effective Bash sandbox mode for this run (cowork may raise it to at least 'sandbox') */
  sandboxMode?: 'off' | 'sandbox' | 'strict'
  /** isolated HOME for cowork runs (Bash env) */
  envHome?: string
  /** ssh transport when the run cwd is an ssh:// URL */
  ssh?: import('./ssh').SshTransport | null
  /** per-instance ssh override (remote-isolation subagents) */
  sshOverride?: import('./ssh').SshTransport | null
  /** instruction dirs already loaded this run (nested on-demand memory) */
  loadedInstructionDirs = new Set<string>()
  nestedMemoryChars = 0
  /** root dir of spill files (Read allowed without permission) */
  toolOutputsDir?: string
  artifactsDir?: string
  appDataDir?: string
  effectiveHooks?: import('../../shared/types').HookConfig[]
  /** prompt.compose sections contributed by enabled mods this run */
  modPromptSections: string[] = []
  /** additionalContext returned by SessionStart hooks */
  hookContext: string[] = []
  /** hook warning dedupe (per run) */
  hookWarned = new Set<string>()
  private taskSeqShared = { n: 0 }
  nextTaskId(): string { return String(++this.taskSeqShared.n) }
  private seq = 0
  constructor(
    public req: AgentRunRequest,
    public deps: AgentDeps,
    public emitRoot: EmitFn,
    public abort: AbortController
  ) {
    this.cwd = req.cwd
    this.originalCwd = req.cwd
    this.trusted = [...(req.trustedFolders || [])]
  }
  newId(prefix: string): string {
    return prefix + Date.now().toString(36).slice(-4) + (++this.seq).toString(36) + Math.random().toString(36).slice(2, 5)
  }
}

export interface AgentOptions {
  id: string
  def: AgentDef | null // null = main coding agent
  ctx: RunContext
  parent?: AgentInstance
  emit: EmitFn
  signal: AbortSignal
  controller: AbortController
  messages: LoopMessage[]
  providerId: string
  model: string
  baseURL?: string
  apiKey?: string
  effort: 'low' | 'medium' | 'high'
  maxSteps: number
  policy: PermissionPolicy
  planMode: boolean
  cwd: string
  isFork?: boolean
  /** system prompt override (children / forks) */
  system?: string
  name?: string
}

export class AgentInstance {
  id: string
  def: AgentDef | null
  ctx: RunContext
  parent?: AgentInstance
  emit: EmitFn
  signal: AbortSignal
  controller: AbortController
  messages: LoopMessage[]
  providerId: string
  model: string
  baseURL?: string
  apiKey?: string
  effort: 'low' | 'medium' | 'high'
  maxSteps: number
  policy: PermissionPolicy
  planMode: boolean
  cwd: string
  shellCwd: string
  isFork: boolean
  systemOverride?: string
  name?: string
  sshOverride?: import('./ssh').SshTransport | null
  inbox: string[] = []
  private pendingReports = new Set<string>()
  readSet = new Map<string, number>() // abs path -> mtimeMs at last read/write
  todos: TodoItem[] = []
  /** shared with the whole run when this is a child: teammate tasks appear in the root task list */
  tasks: TaskItem[] = []
  taskSeq = 0
  bypass = false
  toolCount = 0
  budget?: import('./agentControls').AgentBudget
  usage = { inputTokens: 0, outputTokens: 0 }
  lastInputTokens = 0
  activatedTools = new Set<string>()
  /** experimental Code Mode: call another tool from inside RunCode (set by the loop) */
  nestedExec?: (name: string, input: Record<string, unknown>) => Promise<{ content: string; isError: boolean }>
  /** index in messages of the assistant turn that is currently executing tool calls (for fork) */
  currentTurnIndex = -1
  finalText = ''
  /** set when the agent's loop has finished (late notifications go to the root instead) */
  ended = false
  private wakers: Array<() => void> = []

  constructor(o: AgentOptions) {
    this.id = o.id
    this.def = o.def
    this.ctx = o.ctx
    this.parent = o.parent
    this.emit = o.emit
    this.signal = o.signal
    this.controller = o.controller
    this.messages = o.messages
    this.providerId = o.providerId
    this.model = o.model
    this.baseURL = o.baseURL
    this.apiKey = o.apiKey
    this.effort = o.effort
    this.maxSteps = o.maxSteps
    this.policy = o.policy
    this.planMode = o.planMode
    this.cwd = o.cwd
    this.shellCwd = o.cwd
    if (o.parent) this.tasks = o.parent.tasks
    this.isFork = Boolean(o.isFork)
    this.systemOverride = o.system
    this.name = o.name
  }

  get isRoot(): boolean {
    return !this.parent
  }
  get depth(): number {
    return this.parent ? this.parent.depth + 1 : 0
  }
  get typeName(): string {
    return this.def ? this.def.name : 'main'
  }

  /** queue a message for this agent's next step */
  push(text: string): void {
    this.inbox.push(text)
    const w = this.wakers
    this.wakers = []
    for (const f of w) f()
  }

  /** resolves when something is pushed, the agent aborts, or `extra` fires */
  waitForInbox(extra?: Promise<unknown>): Promise<void> {
    return new Promise((resolve) => {
      if (this.inbox.length || this.signal.aborted) return resolve()
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        this.signal.removeEventListener('abort', done)
        this.wakers = this.wakers.filter((f) => f !== done)
        resolve()
      }
      this.wakers.push(done)
      this.signal.addEventListener('abort', done, { once: true })
      if (extra) void extra.then(done, done)
    })
  }

  pushReport(text: string): void {
    if (!this.isRoot) this.pendingReports.add(text)
    this.push(text)
  }

  /** If a worker exits between its final inbox check and delivery, the root takes over. */
  forwardPendingReports(): void {
    if (!this.pendingReports.size) return
    for (const text of this.pendingReports) this.ctx.root.push(text)
    this.inbox = this.inbox.filter(text => !this.pendingReports.has(text))
    this.pendingReports.clear()
  }

  drainInbox(): string[] {
    this.pendingReports.clear()
    const out = this.inbox
    this.inbox = []
    return out
  }

  emitCall(call: ToolCall): void {
    this.emit({ type: 'tool_call', call: { ...call } } as AgentEvent)
  }
}
