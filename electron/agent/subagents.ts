import fs from 'fs'
// Subagent runner: the Agent tool, SendMessage, background agents, worktree isolation.
import type { AgentDef } from '../../shared/types'
import { AgentInstance, MAX_AGENT_DEPTH, type AgentHandle, type RunContext, type ToolHandle, type ToolResult } from './instance'
import { AgentBudget, autoModel, complexity } from './agentControls'
import { contextFor, recordOutcome, specialist, summarizeBranch } from './teamMemory'
import { mergeWorktree } from './workspaceGuard'
import { runReviewed } from './workerReview'
import { acquireWorker, watchWorker, pulse, waitForWorker } from './teamRuntime'
import { chooseMeasuredModel, observeModel, recordModelOutcome } from './modelRouting'
import { restoreWorker, finishWorker, workerStepKey } from './workerCheckpoint'
import { findAgent } from './agents'
import { buildChildSystem, buildSystemPrompt } from './prompt'
import { PermissionPolicy } from './permissions'
import { runLoop } from './loop'
import { modsBridge } from '../mods/bridge'
import type { BgTask, LoopMessage } from './types'
import { commonRoot, currentBranch, dirtyFiles, gitCreateWorktree, gitRemoveWorktree, headSha, repoRoot } from '../services/git'
import { registerTeammate, isTeammateMessage } from './teams'
import { hookPayloadBase, runHooks } from './hooks'
import { parseSshUrl, sshUrlFor, SshTransport } from './ssh'

const MAX_CHILD_STEPS = 25

function toEffort(e: unknown, fallback: 'low' | 'medium' | 'high'): 'low' | 'medium' | 'high' {
  if (e === 'low' || e === 'medium' || e === 'high') return e
  if (e === 'xhigh' || e === 'max') return 'high'
  return fallback
}

export async function resolveModel(ctx: RunContext, parent: AgentInstance, requested?: string, input?: Record<string, any>): Promise<string> {
  const want = (requested || '').trim()
  if (!want || want === 'inherit') return parent.model
  const lower = want.toLowerCase()
  if (!ctx.modelsCache) {
    try { ctx.modelsCache = await ctx.deps.listModels(parent.providerId, parent.baseURL, parent.apiKey) } catch { ctx.modelsCache = [] }
  }
  const models = ctx.modelsCache || []
  if (want === 'auto' && input) {
    const fallback = input.model === 'auto' ? autoModel(parent.model, models, input) : parent.model
    return ctx.req.team?.routing ? chooseMeasuredModel(parent, models, input, fallback) : fallback
  }
  return models.find((m) => m.toLowerCase() === lower) || models.find((m) => m.toLowerCase().includes(lower)) || (models.length === 0 && /[-:\d]/.test(want) ? want : parent.model)
}

function previewResult(s: string): string {
  return s.length > 200000 ? s.slice(0, 200000) + '\n… [truncated]' : s
}

function footer(h: AgentHandle): string {
  const secs = (((h.endedAt || Date.now()) - h.startedAt) / 1000).toFixed(1)
  return '\n\n[agent ' + h.id + ' · ' + h.inst.toolCount + ' tool call' + (h.inst.toolCount === 1 ? '' : 's') + ' · ' + secs + 's]'
}

function restrictDefinition(parent: AgentInstance, def: AgentDef, readOnly: boolean): AgentDef {
  const inherited = parent.def
  let tools = def.tools
  if (inherited && inherited.tools !== 'all') {
    const allow = inherited.tools
    if (tools === 'all') tools = allow
    else {
      const covers = (a: string, b: string): boolean => a === b || (a === 'mcp' && b.startsWith('mcp__')) || (a.startsWith('mcp__') && b.startsWith(a))
      tools = tools.flatMap(child => allow.flatMap(p => covers(p.toLowerCase(), child.toLowerCase()) ? [child] : covers(child.toLowerCase(), p.toLowerCase()) ? [p] : []))
    }
  }
  return {
    ...def, tools, readOnly: readOnly || def.readOnly,
    disallowedTools: [...(inherited?.disallowedTools || []), ...(def.disallowedTools || []), 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'Workflow', 'SetGoal', 'PauseGoal']
  }
}

function linkAbort(signal: AbortSignal, controller: AbortController): () => void {
  const abort = (): void => controller.abort()
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  return () => signal.removeEventListener('abort', abort)
}

async function lifecycleHook(h: AgentHandle, event: 'SubagentStart' | 'SubagentStop'): Promise<void> {
  const { inst } = h
  const { ctx } = inst
  const hooks = ctx.effectiveHooks || ctx.deps.config().hooks
  if (!hooks?.length) return
  const o = await runHooks(hooks, event, { ...hookPayloadBase(inst, ctx.req.runId, h.type), agent_name: h.name, description: h.description })
  for (const message of o.warnings) ctx.emitRoot({ type: 'notice', level: 'warn', message })
  for (const message of o.messages) ctx.emitRoot({ type: 'notice', level: 'info', message })
}

async function finalizeWorkspace(h: AgentHandle, successful: boolean): Promise<string> {
  const rw = h.remoteWork
  if (rw) {
    const target = parseSshUrl(h.inst.ctx.req.sshRemote || '')
    if (!target) throw new Error('Remote target unavailable')
    const transport = new SshTransport(target)
    const dry = await transport.rsyncPull(rw.remoteDir, rw.localDir, true)
    const changed = dry.stdout.split('\n').map(l => /^[<fc].{9}\s+(.+)$/.exec(l.trim())?.[1]).filter(Boolean)
    const real = await transport.rsyncPull(rw.remoteDir, rw.localDir, false)
    if (!real.ok) throw new Error('Remote sync-back failed: ' + real.error)
    return '\n\n[remote changes synced back from ' + rw.remoteDir + ']' + (changed.length ? '\nChanged files:\n- ' + changed.join('\n- ') : '\n(no remote changes)')
  }
  const wt = h.worktree
  if (!wt) return ''
  if (!(await dirtyFiles(wt.path)).length && wt.base && await headSha(wt.path) === wt.base) {
    const removed = await gitRemoveWorktree(wt.path, wt.branch)
    if (!removed.ok) throw new Error('Worktree cleanup failed for ' + wt.path + ': ' + removed.error)
    h.workspaceRemoved = true
    return '\n\n[isolated worktree had no changes and was removed; cannot resume]'
  }
  const { inst } = h
  if (successful && inst.ctx.req.team?.merge && !inst.signal.aborted) {
    if (!inst.parent || inst.parent.cwd !== wt.parentCwd || inst.ctx.root.planMode || inst.parent.planMode || inst.parent.def?.readOnly) {
      throw new Error('Parent checkout or permission mode changed. Changes retained at ' + wt.path)
    }
    const detail = await mergeWorktree(h)
    h.merged = true
    return '\n\n' + detail
  }
  return '\n\n[changes are in worktree ' + wt.path + ' on branch ' + wt.branch + ']'
}

async function execute(h: AgentHandle, notify: AgentInstance, emit: AgentInstance['emit']): Promise<void> {
  const { inst, executionId, id } = h
  const { ctx, signal } = inst
  const recipientExecution = notify.emit
  const stage = (stage: AgentHandle['stage']): void => {
    h.stage = stage
    emit({ type: 'subagent_progress', id, executionId, stage, at: Date.now() })
  }
  stage('queued')
  let reason: NonNullable<AgentHandle['reason']> = 'aborted'
  let text = ''
  let release: (() => void) | undefined
  let stopWatch: (() => void) | undefined
  try {
    try {
      release = await acquireWorker(h)
      if (release && !signal.aborted) {
        stage('running')
        stopWatch = watchWorker(h)
        await lifecycleHook(h, 'SubagentStart')
        // The parent's mode can change while we wait for a slot or hooks.
        if ((ctx.root.planMode || inst.parent?.planMode) &&
            (!inst.def?.readOnly || !['explore', 'plan'].includes(h.type.toLowerCase()))) {
          throw new Error('Agent is no longer eligible in plan mode.')
        }
        const tools = inst.def?.tools
        const reviewTools = ['Read', 'Grep', 'Glob'].filter(name =>
          (tools === 'all' || tools?.some(t => t.toLowerCase() === name.toLowerCase())) &&
          !inst.def?.disallowedTools?.some(t => t.toLowerCase() === name.toLowerCase()))
        const answer = await runReviewed(h, reviewTools, runLoop)
        reason = answer.reason
        text = answer.text
      }
    } catch (e) {
      reason = 'error'
      text = 'Agent failed: ' + String(e)
    }
    stopWatch?.()
    inst.ended = true
    inst.forwardPendingReports()
    stage('finalizing')
    let result = text.trim()
    if (reason === 'max_steps') result += '\n[Agent stopped at its step limit; the work may be incomplete.]'
    if (!result && reason === 'aborted') result = 'The agent was stopped before it finished.'
    if (!result) result = '(the agent returned no text)'
    try { result += await finalizeWorkspace(h, reason === 'stop') } catch (e) {
      result += '\n\n[Agent finalization failed: ' + String(e) + ']'
      if (reason === 'stop') reason = 'error'
    }
    try { await lifecycleHook(h, 'SubagentStop') } catch (e) { result += '\n[SubagentStop failed: ' + String(e) + ']' }
    if (signal.aborted) reason = 'aborted'
    await modsBridge.turnComplete({ agentId: id, turnId: ctx.req.runId, answer: text, reason: reason === 'aborted' ? 'aborted' : reason === 'stop' ? 'answer' : 'error', isAborted: reason === 'aborted', durationMs: Date.now() - h.startedAt }).catch(() => undefined)
    if (signal.aborted) reason = 'aborted'
    if (h.stallReason) {
      reason = 'error'
      result = h.stallReason + '\n' + result
    }
    const status = reason === 'aborted' ? 'aborted' : reason === 'stop' ? 'done' : 'error'
    h.reason = reason
    if (ctx.req.team?.checkpoints) {
      try {
        await finishWorker(h)
        const key = workerStepKey(inst)
        if (reason !== 'stop' && key) result = '[Worker checkpoint: ' + key + '. Resume explicitly via TaskList.]\n' + result
      } catch { result += '\n[Worker checkpoint unavailable.]' }
    }
    h.result = previewResult(result)
    h.endedAt = Date.now()
    if (reason !== 'stop' && h.quality != null) h.quality = 0
    const label = reason === 'stop' ? 'finished' : reason
    // Do not publish terminal status until both consumers have their report.
    if (h.background) {
      const target = notify.ended || notify.emit !== recipientExecution ? ctx.root : notify
      target.pushReport('[Background agent ' + id + (h.name ? ' "' + h.name + '"' : '') + ' (' + h.description + ') ' + label + '. Its final message follows.]\n' + summarizeBranch(h.result))
    }
    emit({ type: 'subagent_done', id, executionId, quality: h.quality, reason, status, result: h.result, durationMs: h.endedAt - h.startedAt, toolCount: inst.toolCount, ...inst.usage })
    h.status = status
    if (ctx.req.team?.routing) {
      try { recordModelOutcome(h) } catch { /* analytics must not affect delivery */ }
    }
    try { recordOutcome(h) } catch { /* optional knowledge cannot block report delivery */ }
    if (h.background || h.name || h.teamName) {
      ctx.emitRoot({ type: 'notice', level: status === 'error' ? 'warn' : 'info', message: (h.name ? 'Teammate "' + h.name : 'Background agent "' + h.description) + '" ' + label })
      if (h.background) try { ctx.deps.notify?.('Background agent ' + label, h.description) } catch { /* optional */ }
    }
  } finally {
    release?.()
  }
}

function startExecution(h: AgentHandle, notify: AgentInstance, signal: AbortSignal, resumed: boolean): void {
  const { inst, id } = h
  const { ctx } = inst
  const executionId = h.executionId = ctx.newId('exec_')
  const parent = inst.parent
  const parentEmit = parent?.emit || ctx.emitRoot
  // A nested background worker may outlive its spawning execution. Never
  // attribute its events to a subsequent execution of that parent.
  const emit: AgentInstance['emit'] = event => {
    if (parent && (parent.ended || parent.emit !== parentEmit)) ctx.emitRoot(event)
    else parentEmit(event)
  }
  inst.emit = event => {
    if (executionId !== h.executionId || inst.ended) return
    if (ctx.req.team?.watchdog) pulse(inst, event)
    if (ctx.req.team?.routing) observeModel(inst, event)
    emit({ type: 'subagent_event', id, executionId, event })
  }
  const unlink = linkAbort(signal, inst.controller)
  inst.ended = false
  inst.toolCount = inst.lastInputTokens = 0
  inst.usage = { inputTokens: 0, outputTokens: 0 }
  inst.finalText = ''
  inst.currentTurnIndex = -1
  h.reason = undefined
  h.stallReason = undefined
  h.status = 'running'
  h.stage = 'queued'
  h.result = ''
  h.startedAt = Date.now()
  h.endedAt = undefined
  if (h.background) {
    ctx.deps.tasks.add({
      id, kind: 'agent', description: h.description,
      get status(): BgTask['status'] {
        return h.status === 'running' || h.status === 'background' ? 'running' : h.status === 'done' ? 'done' : h.status === 'aborted' ? 'stopped' : 'error'
      },
      get output() { return h.result || inst.finalText || '(' + h.stage + ')' },
      startedAt: h.startedAt,
      get endedAt() { return h.endedAt },
      ownerRunId: ctx.req.runId,
      stop: () => { if (h.executionId === executionId) inst.controller.abort() }
    })
  }
  emit({
    type: 'subagent_start', id, executionId, resumed, acceptsMessages: !h.workflowOwned && !h.remoteWork && !h.parentIsolated,
    callId: h.callId, parentId: inst.parent?.isRoot ? undefined : inst.parent?.id, agentType: h.type,
    description: h.description, name: inst.name, team: h.teamName, phase: h.phase, model: inst.model,
    background: h.background, isolation: h.worktree ? 'worktree' : undefined, startedAt: h.startedAt
  })
  h.promise = execute(h, notify, emit).finally(unlink)
}

// Keep whole user turns, never an orphan tool result or partial signed provider block.
function forkHistory(parent: AgentInstance): LoopMessage[] {
  const end = parent.currentTurnIndex >= 0 ? parent.currentTurnIndex : parent.messages.length
  let start = end
  let budget = 128_000
  for (let i = end - 1; i >= 0 && end - i <= 128; i--) {
    const m = parent.messages[i]
    if (m.content.length > budget || (budget -= JSON.stringify(m).length) < 0) break
    if (m.role === 'user') start = i
  }
  return structuredClone(parent.messages.slice(start, end))
}

interface LaunchOptions {
  id?: string
  callId?: string
  phase?: string
  signal?: AbortSignal
  workflow?: boolean
  reuse?: (resolved: { def: AgentDef; model: string; cwd: string; prompt: string; mode: string }) => Promise<ToolResult | undefined>
}

export async function launchAgent(parent: AgentInstance, input: Record<string, any>, tool: ToolHandle, opts: LaunchOptions = {}): Promise<AgentHandle | ToolResult> {
  const { ctx } = parent
  const name = String(input.name || '').trim()
  // A provider can recycle a tool id on a later turn. Keep the original
  // callId for correlation, but don't overwrite an older worker or task.
  const id = opts.id && !ctx.handles.has(opts.id) && !ctx.reservations.has(opts.id) ? opts.id : ctx.newId('ag_')
  const keys = [id, ...(name ? [name] : [])]
  if (keys.some(key => ctx.names.has(key) || ctx.handles.has(key) || ctx.reservations.has(key) || ['main', 'parent', 'main agent'].includes(key))) {
    return { output: 'Agent name or id already in use; choose another name or use SendMessage.', isError: true }
  }
  keys.forEach(key => ctx.reservations.add(key))
  try {
    return await prepareAgent(parent, { ...input, name }, tool, id, opts)
  } finally {
    keys.forEach(key => ctx.reservations.delete(key))
  }
}

async function prepareAgent(parent: AgentInstance, input: Record<string, any>, tool: ToolHandle, id: string, opts: LaunchOptions): Promise<AgentHandle | ToolResult> {
  const ctx = parent.ctx
  const resumeKey = input.resume_checkpoint
  if (resumeKey !== undefined && (!ctx.req.team?.checkpoints || !parent.isRoot || typeof resumeKey !== 'string' || !resumeKey.trim() ||
      input.isolation || input.budget || input.subagent_type === 'fork')) {
    return { output: 'Worker checkpoint resume requires a valid ID, a local root assignment and checkpointing enabled.', isError: true }
  }
  const auto = input.subagent_type === 'auto' || (!input.subagent_type && ctx.req.team?.specialize)
  const selected = auto && ctx.req.team?.specialize ? specialist(parent, String(input.prompt || '')) : undefined
  let def = findAgent(ctx.agentDefs, auto ? selected || 'general-purpose' : String(input.subagent_type || 'general-purpose'))
  if (!def) return { output: 'Unknown agent type. Available: ' + ctx.agentDefs.map(d => d.name).join(', '), isError: true }
  if (parent.depth >= MAX_AGENT_DEPTH) return { output: 'Subagents cannot be nested deeper than ' + MAX_AGENT_DEPTH + ' levels.', isError: true }
  let prompt = String(input.prompt || '').trim()
  if (!prompt) return { output: 'prompt is required', isError: true }
  const requested = def
  const chooseModel = (d: AgentDef) => resolveModel(ctx, parent,
    input.model === 'auto' ? d.model || 'auto' : input.model || d.model || (ctx.req.team?.routing && !resumeKey ? 'auto' : undefined), { ...input, prompt })
  let model = await chooseModel(requested)
  const modeFor = (d: AgentDef): string => input.mode && input.mode !== 'default' ? String(input.mode) : d.permissionMode || 'default'
  let spawnCwd = typeof input.cwd === 'string' ? input.cwd : ''
  const initialBackground = Boolean(input.run_in_background || requested.background || requested.name === 'fork')
  const rewrite = await modsBridge.agentSpawn({
    tool_use_id: tool.id, agentId: id, prompt, description: String(input.description || prompt.slice(0, 40)),
    subagentType: requested.name, model, parentModel: parent.model, parentAgentId: parent.isRoot ? undefined : parent.id,
    permissionMode: modeFor(requested), background: initialBackground, fork: requested.name === 'fork',
    name: input.name || undefined, cwd: spawnCwd || undefined
  }).catch(() => null)
  if (rewrite?.deny) return { output: String(rewrite.deny), isError: true }
  if (typeof rewrite?.prompt === 'string' && rewrite.prompt.trim()) prompt = rewrite.prompt
  if (typeof rewrite?.description === 'string' && rewrite.description) input.description = rewrite.description
  if (typeof rewrite?.cwd === 'string' && rewrite.cwd) spawnCwd = rewrite.cwd
  if (spawnCwd && !parent.policy.allowsDir(spawnCwd)) return { output: 'Agent cwd must be inside the project or a trusted folder: ' + spawnCwd, isError: true }
  if (typeof rewrite?.subagentType === 'string') {
    def = findAgent(ctx.agentDefs, rewrite.subagentType)
    if (!def) return { output: 'Agent type "' + rewrite.subagentType + '" is not available.', isError: true }
  }
  if (typeof rewrite?.model === 'string' && rewrite.model && rewrite.model !== model) model = await resolveModel(ctx, parent, rewrite.model)
  else if (requested !== def || (input.model === 'auto' && prompt !== input.prompt)) model = await chooseModel(def)
  // the small-task agent runs on the Small model's own provider, whatever was asked for
  const small = def.usesSmallModel ? ctx.deps.config().smallModels?.agent : undefined
  if (def.usesSmallModel && !small) return { output: 'The Small model is not switched on for agents (Settings → Providers).', isError: true }
  if (small) model = small.model
  let budget: AgentBudget | undefined
  if (input.budget !== undefined) {
    try { budget = new AgentBudget(input.budget, model) } catch (e) {
      return { output: 'Agent incomplete: ' + String(e), isError: true }
    }
  }
  const offer = await modsBridge.agentOffer({ agent: def.name, description: def.description, source: def.source === 'builtin' ? 'built-in' : def.source, provider: { plugin: 'engine', tier: def.source === 'builtin' ? 'core' : 'community' } })
  if (!offer.isOffered) return { output: 'Agent type "' + def.name + '" is not offered right now.', isError: true }

  const mode = def.permissionMode === 'dontAsk' ? 'dontAsk' : modeFor(def)
  const tier = ctx.req.team?.adaptive ? complexity(prompt) : undefined
  const effort = toEffort(input.effort, tier === 'simple' ? 'low' : tier === 'complex' ? 'high' : tier ? 'medium' : parent.effort)
  const isFork = def.name === 'fork'
  const background = !opts.workflow && Boolean(isFork || def.background || (rewrite?.background ?? input.run_in_background))
  const parentHandle = ctx.handles.get(parent.id)
  const parentIsolated = Boolean(parentHandle?.worktree || parentHandle?.remoteWork || parentHandle?.parentIsolated)
  if (background && parentIsolated) return { output: 'Background agents cannot outlive an isolated parent workspace. Use a foreground agent.', isError: true }
  const workflowSignal = opts.workflow ? opts.signal ?? parent.signal : parentHandle?.workflowSignal
  const readOnly = Boolean(ctx.root.planMode || parent.planMode || parent.def?.readOnly || requested.readOnly || requested.permissionMode === 'plan' || input.mode === 'plan')
  if ((ctx.root.planMode || parent.planMode) && (!['explore', 'plan'].includes(def.name.toLowerCase()) || !def.readOnly)) {
    return { output: 'In plan mode only read-only Explore and Plan agents may be used.', isError: true }
  }
  if ((readOnly || def.readOnly || mode === 'plan' || def.permissionMode === 'plan') && input.isolation) {
    return { output: 'Read-only agents cannot create isolated workspaces.', isError: true }
  }
  def = restrictDefinition(parent, def, readOnly || mode === 'plan' || def.permissionMode === 'plan')
  const signal = opts.signal ?? (background ? workflowSignal ?? ctx.abort.signal : parent.signal)
  const closed = (): boolean => ctx.closing || ctx.abort.signal.aborted || signal.aborted
  if (closed()) return { output: 'Agent launch aborted.', isError: true }
  const knowledge = isFork ? '' : contextFor(parent, prompt)
  const delegated = knowledge ? prompt + '\n\n' + knowledge : prompt
  const reused = !resumeKey && await opts.reuse?.({ def, model, prompt: delegated, mode, cwd: spawnCwd || parent.cwd })
  if (reused) return reused
  if (closed()) return { output: 'Agent launch aborted.', isError: true }
  let remoteTransport: SshTransport | null = null
  let remoteDest = ''
  let remoteLocalDir = ''
  if (input.isolation === 'remote') {
    const remoteUrl = ctx.req.sshRemote || ''
    const target = remoteUrl ? parseSshUrl(remoteUrl) : null
    if (!target) return { output: 'Remote isolation needs an ssh:// remote configured for this session (sshRemote).', isError: true }
    remoteTransport = new SshTransport(target)
    remoteDest = (target.remotePath.replace(/\/$/, '') || '') + '/.nimbus-remote/' + ctx.req.runId + '/' + ctx.newId('worker_')
    remoteLocalDir = parent.cwd
    const pushed = await remoteTransport.rsyncPush(parent.cwd, remoteDest)
    if (!pushed.ok) return { output: 'Remote isolation setup failed (rsync to ' + target.dest + '): ' + pushed.error, isError: true }
  }
  const controller = new AbortController()
  const bypass = parent.bypass && !parent.policy.dontAsk && ['bypassPermissions', 'default', 'bubble', 'auto'].includes(mode)
  const policy = new PermissionPolicy({
    toolAllow: new Set(ctx.deps.mcp.tools().filter((t) => ctx.deps.config().mcpToolPolicies?.[t.serverId]?.[t.tool] === 'allow').map((t) => t.name)),
    mode: parent.policy.mode === 'auto' && ['auto', 'default', 'bubble'].includes(mode) ? 'auto' : 'manual',
    bypass,
    acceptEdits: (mode === 'acceptEdits' && (parent.policy.mode === 'auto' || parent.bypass)) || ((mode === 'default' || mode === 'acceptEdits') && parent.policy.acceptEdits),
    dontAsk: parent.policy.dontAsk || mode === 'dontAsk' || def.permissionMode === 'dontAsk',
    sandbox: ctx.deps.config().sandbox,
    toolOutputsRoot: ctx.deps.toolOutputsDir,
    artifactsRoot: typeof ctx.deps.artifactsDir === 'function' ? ctx.deps.artifactsDir() : ctx.deps.artifactsDir,
    appDirs: [ctx.deps.appDataDir, ctx.deps.homeDir ? ctx.deps.homeDir + '/.nimbus' : ''].filter(Boolean) as string[],
    appBundle: ctx.deps.appBundle,
    cwd: spawnCwd || parent.cwd,
    trusted: ctx.trusted,
    allowedSites: () => ctx.deps.config().allowedSites,
    remembered: ctx.remembered,
    onRemember: (memo) => ctx.deps.rememberPermission?.(memo)
  })

  // working directory (optionally an isolated worktree)
  let cwd = spawnCwd || parent.cwd
  if (remoteTransport) cwd = sshUrlFor(remoteTransport.target, remoteDest)
  let worktree: AgentHandle['worktree']
  if (input.isolation === 'worktree') {
    const base = await headSha(parent.cwd)
    const wt = await gitCreateWorktree(parent.cwd, 'nimbus/agent-' + ctx.newId('wt_'), 'inside')
    if ('error' in wt) return { output: 'Could not create an isolated worktree: ' + wt.error, isError: true }
    cwd = wt.path
    worktree = { path: wt.path, branch: wt.branch, base: base || '', parentCwd: parent.cwd }
    policy.setCwd(cwd)
  }


  if (closed() || ((ctx.root.planMode || parent.planMode) && !def.readOnly)) {
    if (worktree) await gitRemoveWorktree(worktree.path, worktree.branch)
    return { output: 'Agent launch aborted.', isError: true }
  }
  // messages + system prompt
  let messages: LoopMessage[]
  let system: string
  if (isFork) {
    messages = forkHistory(parent)
    messages.push({
      role: 'user',
      content: 'You are now a forked copy of the agent above, running in the background on a side task. Do not repeat work already done. Complete this task and finish with a short report for the original agent:\n\n' + prompt
    })
    system = buildSystemPrompt(parent)
  } else {
    messages = [{ role: 'user', content: def.initialPrompt ? def.initialPrompt.replace('{{intent}}', delegated) : delegated }]
    system = buildChildSystem(def, ctx, cwd, worktree ? 'You are working in an isolated git worktree at ' + cwd + '.' : undefined, input.name ? String(input.name) : undefined)
  }

  const description = String(input.description || prompt.slice(0, 40))
  const inst = new AgentInstance({
    id,
    def,
    ctx,
    parent,
    emit: parent.emit,
    signal: controller.signal,
    controller,
    messages,
    providerId: small ? small.providerId : parent.providerId,
    model,
    baseURL: small ? small.baseURL : parent.baseURL,
    apiKey: small ? small.apiKey : parent.apiKey,
    effort,
    maxSteps: def.maxTurns ? Math.min(parent.maxSteps, Math.max(1, def.maxTurns)) : Math.min(parent.maxSteps, MAX_CHILD_STEPS),
    policy,
    planMode: mode === 'plan' || def.permissionMode === 'plan',
    cwd,
    isFork,
    system,
    name: input.name ? String(input.name) : undefined
  })
  inst.budget = budget
  inst.bypass = bypass
  if (remoteTransport) inst.sshOverride = remoteTransport
  const handle: AgentHandle = {
    id,
    stage: 'queued',
    assignment: prompt,
    executionId: '',
    workflowOwned: Boolean(workflowSignal),
    workflowSignal,
    parentIsolated,
    name: inst.name,
    type: def.name,
    description,
    inst,
    status: 'running',
    background,
    result: '',
    startedAt: Date.now(),
    promise: Promise.resolve(),
    worktree,
    callId: opts?.callId ?? opts?.id,
    phase: opts?.phase,
    remoteWork: remoteTransport ? { remoteDir: remoteDest, localDir: remoteLocalDir } : undefined
  }
  if (resumeKey) {
    try {
      const confirmation = await restoreWorker(handle, resumeKey)
      if (closed()) {
        await finishWorker(handle)
        return { output: 'Agent launch aborted.', isError: true }
      }
      parent.emit({ type: 'notice', level: 'info', message: confirmation })
    } catch (error) {
      return { output: 'Cannot resume worker: ' + (error instanceof Error ? error.message : String(error)), isError: true }
    }
  }
  ctx.handles.set(id, handle)
  handle.teamName = input.team_name ? String(input.team_name) : (inst.name ? 'default' : undefined)
  registerTeammate(ctx, inst.name, handle.teamName, id, false)
  if (inst.name || handle.teamName) ctx.emitRoot({ type: 'notice', level: 'info', message: 'Teammate "' + (inst.name || id) + '" (' + def.name + ') started: ' + description })

  startExecution(handle, parent, signal, Boolean(resumeKey))
  return handle
}

export async function spawnAgent(parent: AgentInstance, input: Record<string, any>, tool: ToolHandle, opts?: LaunchOptions): Promise<ToolResult> {
  const h = await launchAgent(parent, input, tool, opts)
  if ('output' in h) return h
  if (h.background) {
    return { output: 'Started ' + h.type + ' agent in the background: id ' + h.id + (h.name ? ' (name "' + h.name + '")' : '') + ', execution ' + h.executionId + '. This is a receipt, not the report. The final result arrives on a later turn. Use TaskGet("' + h.id + '") for progress, TaskStop to cancel.' + (h.remoteWork ? ' Messaging unavailable.' : ' SendMessage accepts text while the workspace remains available.') }
  }
  const clear = waitForWorker(parent, h.id)
  try { await h.promise } finally { clear() }
  return { output: summarizeBranch(h.result) + footer(h), isError: h.reason !== 'stop' }
}

/** SendMessage / sendToAgent: queue a message for a running agent, or resume a finished one. */
export async function deliverMessage(ctx: RunContext, from: AgentInstance | null, to: string, message: string): Promise<ToolResult> {
  if (from && from.ctx !== ctx) return { output: 'Agent belongs to a different run.', isError: true }
  const text = message.trim()
  if (!text) return { output: 'message is empty', isError: true }
  const tag = from && !from.isRoot ? (from.name || from.id) : 'main agent'
  if (to === 'main' || to === 'parent' || to === 'main agent') {
    ctx.root.push('[Message from ' + tag + '] ' + text)
    return { output: 'Message delivered to the main agent.' }
  }
  const id = ctx.names.get(to) || (ctx.handles.has(to) ? to : undefined)
  const h = id ? ctx.handles.get(id) : undefined
  if (!h) {
    // Cross-session messaging: a session id, linked short name or "parent" delivered when no in-run agent matches.
    const side = ctx.deps.sideSessions
    const fromSessionId = ctx.req.conversationId
    if (side && fromSessionId && !ctx.req.team?.budget && !from?.budget) {
      const fromLabel = from ? (from.name || (from.def && from.def.name) || from.id) : 'main agent'
      const res = await side.message(fromSessionId, fromLabel, to, text)
      if (res.ok) return { output: res.status }
    }
    return { output: 'No agent named "' + to + '". Known: ' + (Array.from(ctx.names.keys()).join(', ') || '(none)'), isError: true }
  }
  const relay = Boolean(from && isTeammateMessage(ctx, from.name, h.name || to))
  const content = relay ? '[Message from teammate ' + tag + ' (relayed via the main agent)] ' + text : '[Message from ' + tag + '] ' + text
  if (ctx.closing || ctx.abort.signal.aborted || h.workflowOwned || h.remoteWork || h.parentIsolated) {
    return { output: 'This agent does not accept messages.', isError: true }
  }
  if ((ctx.root.planMode || from?.planMode || from?.def?.readOnly) && !h.inst.def?.readOnly) {
    return { output: 'A read-only caller cannot direct a writable agent.', isError: true }
  }
  if (relay) ctx.emitRoot({ type: 'notice', level: 'info', message: '⤳ ' + tag + ' → ' + to + ': ' + text.slice(0, 300) })
  if (h.status === 'running' || h.status === 'background') {
    if (h.stage === 'finalizing' || h.inst.signal.aborted) return { output: 'Agent is stopping or finalizing. Retry after its final report.', isError: true }
    h.inst.push(content)
    return { output: 'Message queued for "' + to + '"; it will see it on its next step.' }
  }
  if (ctx.req.team?.checkpoints && workerStepKey(h.inst)) {
    return { output: 'This worker has a checkpoint. Resume explicitly with Agent and its resume_checkpoint ID from TaskList.', isError: true }
  }
  if (h.inst.budget?.blocked) return { output: h.inst.budget.blocked + ' Start a new agent with a new budget.', isError: true }
  if (h.merged) return { output: 'Merged worktree retained for inspection. Use a new agent to make additional changes.', isError: true }
  if (h.workspaceRemoved || (h.worktree && !fs.existsSync(h.worktree.path + '/.git')) ||
      (h.inst.cwd && !h.inst.cwd.startsWith('ssh://') && !fs.statSync(h.inst.cwd, { throwIfNoEntry: false })?.isDirectory())) {
    return { output: 'Agent workspace no longer available. Start a new agent.', isError: true }
  }
  h.inst.controller = new AbortController()
  h.inst.signal = h.inst.controller.signal
  h.assignment = text
  h.inst.messages.push({ role: 'user', content })
  h.background = true
  startExecution(h, relay ? ctx.root : from || ctx.root, ctx.abort.signal, true)
  return { output: 'Agent "' + to + '" had finished; it was resumed with your message and works in the background. Execution ' + h.executionId + '.' }
}

export { commonRoot, currentBranch, repoRoot }
