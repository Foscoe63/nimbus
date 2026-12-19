// Subagent runner: the Agent tool, SendMessage, background agents, worktree isolation.
import type { AgentDef } from '../../shared/types'
import { AgentInstance, MAX_AGENT_DEPTH, type AgentHandle, type RunContext, type ToolHandle, type ToolResult } from './instance'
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

export async function resolveModel(ctx: RunContext, parent: AgentInstance, requested?: string): Promise<string> {
  const want = (requested || '').trim()
  if (!want || want === 'inherit') return parent.model
  const lower = want.toLowerCase()
  if (!ctx.modelsCache) {
    try { ctx.modelsCache = await ctx.deps.listModels(parent.providerId, parent.baseURL, parent.apiKey) } catch { ctx.modelsCache = [] }
  }
  const models = ctx.modelsCache || []
  return models.find((m) => m.toLowerCase() === lower) || models.find((m) => m.toLowerCase().includes(lower)) || (models.length === 0 && /[-:\d]/.test(want) ? want : parent.model)
}

function previewResult(s: string): string {
  return s.length > 200000 ? s.slice(0, 200000) + '\n… [truncated]' : s
}

function footer(h: AgentHandle): string {
  const secs = (((h.endedAt || Date.now()) - h.startedAt) / 1000).toFixed(1)
  return '\n\n[agent ' + h.id + ' · ' + h.inst.toolCount + ' tool call' + (h.inst.toolCount === 1 ? '' : 's') + ' · ' + secs + 's]'
}

function linkAbort(parentSignal: AbortSignal, child: AbortController): void {
  if (parentSignal.aborted) child.abort()
  else parentSignal.addEventListener('abort', () => child.abort(), { once: true })
}

/** Runs the child's loop to completion and finalizes the handle. */
async function execute(h: AgentHandle, ctx: RunContext, notify: AgentInstance, emitParent: AgentInstance['emit'], initial: boolean): Promise<void> {
  // Root's children share the main cap. Children of a fork use the nested pool so a fork holding a main slot
  // can never deadlock waiting for its own child.
  const limiter = h.inst.parent && !h.inst.parent.isRoot ? ctx.nestedLimiter : ctx.limiter
  const release = await limiter.acquire()
  const inst = h.inst
  {
    const hooks = ctx.effectiveHooks || ctx.deps.config().hooks
    if (hooks && hooks.length) {
      const o = await runHooks(hooks, 'SubagentStart', { ...hookPayloadBase(inst, ctx.req.runId, h.type), agent_name: h.name, description: h.description })
      for (const w of o.warnings) ctx.emitRoot({ type: 'notice', level: 'warn', message: w })
      for (const mm of o.messages) ctx.emitRoot({ type: 'notice', level: 'info', message: mm })
    }
  }
  try {
    h.status = 'running'
    inst.ended = false
    let reason: string
    let text: string
    try {
      const r = await runLoop(inst)
      reason = r.reason
      text = r.text
    } catch (e) {
      reason = 'error'
      text = 'Agent failed: ' + (e instanceof Error ? e.message : String(e))
    }
    inst.ended = true
    await modsBridge.turnComplete({ agentId: h.id, turnId: ctx.req.runId, answer: text, reason: reason === 'aborted' ? 'aborted' : reason === 'error' ? 'error' : 'answer', isAborted: reason === 'aborted', durationMs: Date.now() - h.startedAt }).catch(() => undefined)
    h.endedAt = Date.now()
    h.status = reason === 'aborted' ? 'aborted' : reason === 'error' ? 'error' : 'done'
    let result = text.trim() || (reason === 'max_steps' ? '(the agent stopped after reaching its step limit without a final message)' : '(the agent returned no text)')
    if (reason === 'max_steps' && text.trim()) result += '\n\n[note: the agent stopped at its step limit; the work may be incomplete]'
    if (reason === 'aborted') result = text.trim() || 'The agent was stopped before it finished.'
    if (h.remoteWork) {
      try {
        const rw = h.remoteWork
        const target = parseSshUrl(ctx.req.sshRemote || '')
        if (target) {
          const transport = new SshTransport(target)
          const dry = await transport.rsyncPull(rw.remoteDir, rw.localDir, true)
          const changed = dry.stdout.split('\n').map((l) => /^[<fc].{9}\s+(.+)$/.exec(l.trim())?.[1]).filter((x): x is string => Boolean(x))
          const real = await transport.rsyncPull(rw.remoteDir, rw.localDir, false)
          result += '\n\n[remote changes synced back from ' + rw.remoteDir + ']' + (real.ok ? (changed.length ? '\nChanged files:\n' + changed.map((c) => '- ' + c).join('\n') : '\n(no remote changes)') : '\n(sync-back failed: ' + real.error + ')')
        }
      } catch (e) { result += '\n\n[remote sync-back failed: ' + (e instanceof Error ? e.message : String(e)) + ']' }
    }
    // worktree cleanup / report
    if (h.worktree) {
      const dirty = await dirtyFiles(h.worktree.path)
      const head = await headSha(h.worktree.path)
      if (!dirty.length && head && head === h.worktree.base) {
        await gitRemoveWorktree(h.worktree.path, h.worktree.branch, true)
        result += '\n\n[isolated worktree had no changes and was removed]'
      } else {
        result += '\n\n[changes are in worktree ' + h.worktree.path + ' on branch ' + h.worktree.branch + ']'
      }
    }
    h.result = previewResult(result)
    emitParent({
      type: 'subagent_done',
      id: h.id,
      status: h.status,
      result: h.result,
      durationMs: (h.endedAt || Date.now()) - h.startedAt,
      toolCount: inst.toolCount,
      inputTokens: inst.usage.inputTokens,
      outputTokens: inst.usage.outputTokens
    })
    if (h.background) {
      const target = notify.ended ? ctx.root : notify
      target.push('[Background agent ' + h.id + (h.name ? ' "' + h.name + '"' : '') + ' (' + h.description + ') ' + (h.status === 'done' ? 'finished' : h.status) + '. Its final message follows.]\n' + h.result)
      ctx.emitRoot({ type: 'notice', level: h.status === 'error' ? 'warn' : 'info', message: 'Background agent "' + h.description + '" ' + (h.status === 'done' ? 'finished' : h.status) })
      ctx.deps.notify?.('Background agent ' + (h.status === 'done' ? 'finished' : h.status), h.description)
    }
    if (h.name || h.teamName) {
      ctx.emitRoot({ type: 'notice', level: h.status === 'error' ? 'warn' : 'info', message: 'Teammate "' + (h.name || h.id) + '" ' + (h.status === 'done' ? 'finished' : h.status) })
      const hooks = ctx.effectiveHooks || ctx.deps.config().hooks
      if (hooks && hooks.length) {
        const o = await runHooks(hooks, 'SubagentStop', { ...hookPayloadBase(inst, ctx.req.runId, h.type), agent_name: h.name, description: h.description })
        for (const w of o.warnings) ctx.emitRoot({ type: 'notice', level: 'warn', message: w })
        for (const mm of o.messages) ctx.emitRoot({ type: 'notice', level: 'info', message: mm })
      }
    }
    void initial
  } finally {
    release()
  }
}

export async function spawnAgent(parent: AgentInstance, input: Record<string, any>, _h: ToolHandle, opts?: { id?: string; callId?: string; phase?: string; signal?: AbortSignal }): Promise<ToolResult> {
  const ctx = parent.ctx
  const typeName = String(input.subagent_type || 'general-purpose')
  let def: AgentDef | undefined = findAgent(ctx.agentDefs, typeName)
  if (!def) {
    return { output: 'Unknown agent type "' + typeName + '". Available: ' + ctx.agentDefs.map((d) => d.name).join(', '), isError: true }
  }
  if (parent.depth >= MAX_AGENT_DEPTH) {
    return { output: 'Subagents cannot be nested deeper than ' + MAX_AGENT_DEPTH + ' levels.', isError: true }
  }
  const offerRes: any = await modsBridge.agentOffer({ agent: def.name, description: def.description, source: def.source === 'builtin' ? 'built-in' : def.source, provider: def.source === 'builtin' ? { plugin: 'engine', tier: 'core' } : { plugin: 'engine', tier: 'community' } }).catch(() => ({ isOffered: true }))
  if (offerRes && offerRes.isOffered === false) {
    return { output: 'Agent type "' + def.name + '" is not offered right now.', isError: true }
  }
  let remoteTransport: SshTransport | null = null
  let remoteDest = ''
  let remoteLocalDir = ''
  if (input.isolation === 'remote') {
    const remoteUrl = ctx.req.sshRemote || ''
    const target = remoteUrl ? parseSshUrl(remoteUrl) : null
    if (!target) return { output: 'Remote isolation needs an ssh:// remote configured for this session (sshRemote).', isError: true }
    remoteTransport = new SshTransport(target)
    remoteDest = (target.remotePath.replace(/\/$/, '') || '') + '/.nimbus-remote/' + ctx.req.runId
    remoteLocalDir = parent.cwd
    const pushed = await remoteTransport.rsyncPush(parent.cwd, remoteDest)
    if (!pushed.ok) return { output: 'Remote isolation setup failed (rsync to ' + target.dest + '): ' + pushed.error, isError: true }
  }
  let prompt = String(input.prompt || '').trim()
  if (!prompt) return { output: 'prompt is required', isError: true }
  let isFork = def.name === 'fork'
  if (parent.planMode && !['explore', 'plan'].includes(def.name.toLowerCase())) {
    return { output: 'In plan mode only the Explore and Plan agents may be used.', isError: true }
  }
  if (input.name && ctx.names.has(String(input.name)) && ctx.handles.get(ctx.names.get(String(input.name)) as string)?.status === 'running') {
    return { output: 'An agent named "' + input.name + '" is already running; pick another name or use SendMessage.', isError: true }
  }

  const id = opts?.id || ctx.newId('ag_')
  let model = await resolveModel(ctx, parent, input.model || def.model)
  const effort = toEffort(input.effort, parent.effort)
  // permission mode (resolved before the spawn event so hooks see the effective mode)
  const mode: string = input.mode && input.mode !== 'default' ? String(input.mode) : def.permissionMode || 'default'
  // agent.spawn event: hooks may rewrite prompt/description/type/model/background/cwd, or deny.
  let spawnCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : ''
  let background = Boolean(input.run_in_background) || isFork || def.background === true
  {
    const spawnRes: any = await modsBridge.agentSpawn({ tool_use_id: (_h as any)?.id || '', agentId: id, prompt, description: String(input.description || prompt.slice(0, 40)), subagentType: def.name, model, parentModel: parent.model, parentAgentId: parent.isRoot ? undefined : parent.id, permissionMode: mode, background, fork: isFork, name: input.name ? String(input.name) : undefined, cwd: spawnCwd || undefined }).catch(() => null)
    if (spawnRes) {
      if (spawnRes.deny) return { output: String(spawnRes.deny), isError: true }
      if (typeof spawnRes.prompt === 'string' && spawnRes.prompt.trim()) prompt = spawnRes.prompt
      if (typeof spawnRes.model === 'string' && spawnRes.model && spawnRes.model !== model) model = await resolveModel(ctx, parent, spawnRes.model)
      if (typeof spawnRes.description === 'string' && spawnRes.description) input = { ...input, description: spawnRes.description }
      if (spawnRes.background !== undefined) background = Boolean(spawnRes.background) || isFork || def.background === true
      if (typeof spawnRes.cwd === 'string' && spawnRes.cwd) spawnCwd = spawnRes.cwd
      if (typeof spawnRes.subagentType === 'string' && spawnRes.subagentType !== def.name && !isFork) {
        const def2 = findAgent(ctx.agentDefs, spawnRes.subagentType)
        if (!def2) return { output: 'Agent type "' + spawnRes.subagentType + '" is not available.', isError: true }
        def = def2; isFork = def.name === 'fork'
      }
    }
  }
  const controller = new AbortController()
  // background agents outlive the call that spawned them: tie them to the whole run (or to the workflow that owns them)
  linkAbort(opts?.signal ?? (background ? ctx.abort.signal : parent.signal), controller)
  const parentBypass = ctx.req.bypassPermissions
  const policy = new PermissionPolicy({
    toolAllow: new Set(ctx.deps.mcp.tools().filter((t) => ctx.deps.config().mcpToolPolicies?.[t.serverId]?.[t.tool] === 'allow').map((t) => t.name)),
    mode: mode === 'auto' ? 'auto' : parent.policy.mode,
    bypass: parentBypass && (mode === 'bypassPermissions' || mode === 'default' || mode === 'bubble' || mode === 'auto'),
    acceptEdits: mode === 'acceptEdits' || (mode === 'default' && parent.policy.acceptEdits),
    dontAsk: mode === 'dontAsk' || (mode === 'default' && parent.policy.dontAsk),
    sandbox: ctx.deps.config().sandbox,
    toolOutputsRoot: ctx.deps.toolOutputsDir,
    artifactsRoot: typeof ctx.deps.artifactsDir === 'function' ? ctx.deps.artifactsDir() : ctx.deps.artifactsDir,
    appDirs: [ctx.deps.appDataDir, ctx.deps.homeDir ? ctx.deps.homeDir + '/.nimbus' : ''].filter(Boolean) as string[],
    cwd: parent.cwd,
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
    const wt = await gitCreateWorktree(parent.cwd, 'nimbus/agent-' + id.replace(/^ag_/, ''), 'inside')
    if ('error' in wt) return { output: 'Could not create an isolated worktree: ' + wt.error, isError: true }
    cwd = wt.path
    worktree = { path: wt.path, branch: wt.branch, base: base || '' }
    policy.setCwd(cwd)
  }

  // messages + system prompt
  let messages: LoopMessage[]
  let system: string
  if (isFork) {
    const cut = parent.currentTurnIndex >= 0 ? parent.currentTurnIndex : parent.messages.length
    messages = parent.messages.slice(0, cut).map((m) => ({ ...m }))
    messages.push({
      role: 'user',
      content: 'You are now a forked copy of the agent above, running in the background on a side task. Do not repeat work already done. Complete this task and finish with a short report for the original agent:\n\n' + prompt
    })
    system = buildSystemPrompt(parent)
  } else {
    messages = [{ role: 'user', content: def.initialPrompt ? def.initialPrompt.replace('{{intent}}', prompt) : prompt }]
    system = buildChildSystem(def, ctx, cwd, worktree ? 'You are working in an isolated git worktree at ' + cwd + '.' : undefined, input.name ? String(input.name) : undefined)
  }

  const description = String(input.description || prompt.slice(0, 40))
  const emitParent = parent.emit
  const childEmit = (e: Parameters<typeof emitParent>[0]): void => emitParent({ type: 'subagent_event', id, event: e })
  const inst = new AgentInstance({
    id,
    def,
    ctx,
    parent,
    emit: childEmit,
    signal: controller.signal,
    controller,
    messages,
    providerId: parent.providerId,
    model,
    baseURL: parent.baseURL,
    apiKey: parent.apiKey,
    effort,
    maxSteps: def.maxTurns ? Math.min(parent.maxSteps, Math.max(1, def.maxTurns)) : Math.min(parent.maxSteps, MAX_CHILD_STEPS),
    policy,
    planMode: mode === 'plan' || def.permissionMode === 'plan' || (def.readOnly === true && def.name === 'Plan'),
    cwd,
    isFork,
    system,
    name: input.name ? String(input.name) : undefined
  })
  // read-only agents (Explore/Plan) are enforced by tool filtering, not plan-mode flags
  if (def.readOnly) inst.planMode = false

  if (remoteTransport) inst.sshOverride = remoteTransport
  const handle: AgentHandle = {
    id,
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
  ctx.handles.set(id, handle)
  if (inst.name) ctx.names.set(inst.name, id)
  handle.teamName = input.team_name ? String(input.team_name) : (inst.name ? 'default' : undefined)
  registerTeammate(ctx, inst.name, handle.teamName, id, parent.isRoot && false)
  if (inst.name || handle.teamName) ctx.emitRoot({ type: 'notice', level: 'info', message: 'Teammate "' + (inst.name || id) + '" (' + def.name + ') started: ' + description })

  emitParent({
    type: 'subagent_start',
    id,
    callId: handle.callId,
    parentId: parent.isRoot ? undefined : parent.id,
    agentType: def.name,
    description,
    name: inst.name,
    team: handle.teamName,
    phase: handle.phase,
    model,
    background,
    isolation: worktree ? 'worktree' : undefined,
    startedAt: handle.startedAt
  })

  if (background) {
    const task: BgTask = {
      id,
      kind: 'agent',
      description,
      get status(): BgTask['status'] {
        return handle.status === 'running' || handle.status === 'background' ? 'running' : handle.status === 'done' ? 'done' : handle.status === 'aborted' ? 'stopped' : 'error'
      },
      get output(): string {
        return handle.result || inst.finalText || '(no output yet)'
      },
      startedAt: handle.startedAt,
      get endedAt(): number | undefined {
        return handle.endedAt
      },
      ownerRunId: ctx.req.runId,
      stop: () => controller.abort()
    } as BgTask
    ctx.deps.tasks.add(task)
  }

  handle.promise = execute(handle, ctx, parent, emitParent, true)
  if (background) {
    return { output: 'Started ' + (isFork ? 'fork' : def.name + ' agent') + ' in the background: id ' + id + (inst.name ? ' (name "' + inst.name + '")' : '') + '. It works independently; you will be told when it finishes (result is delivered on a later turn). Use TaskGet("' + id + '") to check progress, TaskStop to cancel, SendMessage to talk to it.' }
  }
  await handle.promise
  return { output: handle.result + footer(handle), isError: handle.status === 'error' }
}

/** SendMessage / sendToAgent: queue a message for a running agent, or resume a finished one. */
export async function deliverMessage(ctx: RunContext, from: AgentInstance | null, to: string, message: string): Promise<ToolResult> {
  const text = message.trim()
  if (!text) return { output: 'message is empty', isError: true }
  const tag = from && !from.isRoot ? (from.name || from.id) : 'main agent'
  if (to === 'main' || to === 'parent' || to === 'main agent') {
    ctx.root.push('[Message from ' + tag + '] ' + text)
    return { output: 'Message delivered to the main agent.' }
  }
  // teammate-to-teammate: parent-mediated relay (teammates run isolated; the parent is notified)
  if (from && isTeammateMessage(ctx, from.name, to)) {
    ctx.emitRoot({ type: 'notice', level: 'info', message: '\u2933 ' + (from.name || from.id) + ' \u2192 ' + to + ': ' + text.slice(0, 300) })
    const tid = ctx.names.get(to)
    const th = tid ? ctx.handles.get(tid) : undefined
    if (th && (th.status === 'running' || th.status === 'background')) {
      th.inst.push('[Message from teammate ' + (from.name || from.id) + ' (relayed via the main agent)] ' + text)
      return { output: 'Message relayed to teammate "' + to + '" (parent notified).' }
    }
    if (th) {
      th.inst.messages.push({ role: 'user', content: '[Message from teammate ' + (from.name || from.id) + ' (relayed via the main agent)] ' + text })
      th.background = true; th.status = 'running'; th.endedAt = undefined; th.startedAt = Date.now()
      const notifyT = ctx.root
      const emitT = th.inst.parent ? th.inst.parent.emit : ctx.emitRoot
      th.promise = execute(th, ctx, notifyT, emitT, false)
      return { output: 'Teammate "' + to + '" had finished; it was resumed with the relayed message.' }
    }
  }
  const id = ctx.names.get(to) || (ctx.handles.has(to) ? to : undefined)
  const h = id ? ctx.handles.get(id) : undefined
  if (!h) {
    // Cross-session messaging: a session id, linked short name or "parent" delivered when no in-run agent matches.
    const side = ctx.deps.sideSessions
    const fromSessionId = ctx.req.conversationId
    if (side && fromSessionId) {
      const fromLabel = from ? (from.name || (from.def && from.def.name) || from.id) : 'main agent'
      const res = await side.message(fromSessionId, fromLabel, to, text)
      if (res.ok) return { output: res.status }
    }
    return { output: 'No agent named "' + to + '". Known: ' + (Array.from(ctx.names.keys()).join(', ') || '(none)'), isError: true }
  }
  if (h.status === 'running' || h.status === 'background') {
    h.inst.push('[Message from ' + tag + '] ' + text)
    return { output: 'Message queued for "' + to + '"; it will see it on its next step.' }
  }
  // resume a finished agent with the message appended to its transcript
  if (h.inst.signal.aborted) {
    const c = new AbortController()
    linkAbort(ctx.abort.signal, c)
    h.inst.controller = c
    h.inst.signal = c.signal
  }
  h.inst.messages.push({ role: 'user', content: '[Message from ' + tag + '] ' + text })
  h.background = true
  h.status = 'running'
  h.endedAt = undefined
  h.startedAt = Date.now()
  const notify = from || ctx.root
  const emitParent = h.inst.parent ? h.inst.parent.emit : ctx.emitRoot
  h.promise = execute(h, ctx, notify, emitParent, false)
  return { output: 'Agent "' + to + '" had finished; it was resumed with your message and works in the background. You will be notified when it completes.' }
}

export { commonRoot, currentBranch, repoRoot }
