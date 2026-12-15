// Input schemas of the reference engine's core built-in tools (from the SDK typings, via REA). Nimbus tool params must match.
Agent: {
  description: string
  prompt: string
  subagent_type?: string
  model?: "sonnet" | "opus" | "haiku" | "fable"
  effort?: "low" | "medium" | "high" | "xhigh" | "max"
  run_in_background?: boolean
  name?: string
  team_name?: string
  mode?: "acceptEdits" | "auto" | "bypassPermissions" | "default" | "dontAsk" | "plan" | "bubble"
  isolation?: "worktree" | "remote"
}

AskUserQuestion: {
  questions: Array<{
    question: string
    header: string
    options: Array<{
      label: string
      description: string
      preview?: string
    }>
    multiSelect: boolean
  }>
  answers?: {}
  annotations?: {}
  metadata?: {
    source?: string
  }
}

Bash: {
  command: string
  timeout?: number
  description?: string
  run_in_background?: boolean
  dangerouslyDisableSandbox?: boolean
}

Edit: {
  file_path: string
  old_string: string
  new_string: string
  replace_all?: boolean
}

Glob: {
  pattern: string
  path?: string
}

Grep: {
  pattern: string
  path?: string
  glob?: string
  output_mode?: "content" | "files_with_matches" | "count"
  "-B"?: number
  "-A"?: number
  "-C"?: number
  context?: number
  "-n"?: boolean
  "-i"?: boolean
  "-o"?: boolean
  type?: string
  head_limit?: number
  offset?: number
  multiline?: boolean
}

Read: {
  file_path: string
  offset?: number
  limit?: number
  pages?: string
  allow_large?: boolean
}

Write: {
  file_path: string
  content: string
}

NotebookEdit: {
  notebook_path: string
  cell_id?: string
  new_source: string
  cell_type?: "code" | "markdown"
  edit_mode?: "replace" | "insert" | "delete"
}

WebFetch: {
  url: string
  prompt: string
  offset?: number
}

WebSearch: {
  query: string
  allowed_domains?: string[]
  blocked_domains?: string[]
}

TodoWrite: {
  todos: Array<{
    content: string
    status: "pending" | "in_progress" | "completed"
    activeForm: string
  }>
}

TaskCreate: {
  subject: string
  description: string
  activeForm?: string
  metadata?: {}
}

TaskUpdate: {
  taskId: string
  subject?: string
  description?: string
  activeForm?: string
  status?: "pending" | "in_progress" | "completed" | "deleted"
  addBlocks?: string[]
  addBlockedBy?: string[]
  owner?: string
  metadata?: {}
}

TaskGet: {
  taskId: string
}

TaskStop: {
  task_id?: string
  shell_id?: string
}

Skill: {
  skill: string
  args?: string
}

ExitPlanMode: {
  allowedPrompts?: Array<{
    tool: "Bash"
    prompt: string
  }>
}

EnterWorktree: {
  name?: string
  path?: string
}

ExitWorktree: {
  action: "keep" | "remove"
  discard_changes?: boolean
}

Monitor: {
  description: string
  timeout_ms: number
  command?: string
  ws?: {
    url: string
    protocols?: string[]
  }
}

ScheduleWakeup: {
  delaySeconds?: number
  reason?: string
  prompt?: string
  stop?: boolean
  noop?: boolean
}

CronCreate: {
  cron: string
  prompt: string
  recurring?: boolean
  durable?: boolean
}

SendMessage: {
  to: unknown & unknown
  summary?: string
  message: string
  notify_when_idle?: boolean
}

ToolSearch: {
  query: string
  max_results?: number
}

LSP: {
  operation: "goToDefinition" | "findReferences" | "hover" | "documentSymbol" | "workspaceSymbol" | "goToImplementation" | "prepareCallHierarchy" | "incomingCalls" | "outgoingCalls"
  filePath: string
  line: number
  character: number
  query?: string
}
