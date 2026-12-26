// The agent loop: assistant turn -> tool calls -> tool results -> next turn. Used for the main agent and every subagent.
import type { PermissionRequest, ToolCall, ToolStatus } from '../../shared/types'
import type { AgentInstance } from './instance'
import { collectTools, dispatchPolicies, mcpPolicy, textToolAgents, STATIC_TOOLS, type ToolSet } from './tools'
import { modsBridge } from '../mods/bridge'
import { streamAnthropicTurn, streamOpenAITurn } from './llm'
import { buildSystemPrompt } from './prompt'
import { isAnthropic, providerBase } from './oneshot'
import { isMlxBaseURL, resolveMlxTarget } from '../services/mlx'
import { maybeCompact, estimateTokens } from './compact'
import { stableStringify, stuckFor } from './stuck'
import { findInstructionFile } from './projectMemory'
import path from 'path'
import fsNode from 'fs'
import { isReadOnlyShell } from './tools/shell'
import { readOnlyBashViolation } from './readonly'
import { truncateMiddle, MAX_RESULT_CHARS } from './tools/util'
import { fireHooks, hookPayloadBase, runHooks } from './hooks'
import { classifierBlocked, type Verdict, canRemember } from './permissions'
import { oneShot } from './oneshot'
import { AgentBudget, complexity } from './agentControls'
import { guardedTool } from './workspaceGuard'
import type { LoopMessage, ResponseCursor, TurnResult } from './types'
import { repairCalls } from './repairCalls'
import { fitContext } from './contextBudget'
import { acquireProvider, pauseWatch, reportThrottle, waitForWorker } from './teamRuntime'
import { observeEstimated, observeMalformed } from './modelRouting'
import { invalidateEvidence } from './workerReview'
import { beginWorkerStep, saveWorkerStep } from './workerCheckpoint'
import { classifyFailure } from './retry'

export interface LoopResult {
  reason: 'stop' | 'aborted' | 'error' | 'max_steps'
  text: string
}

function rid(): string {
  return 'call_' + Math.random().toString(36).slice(2, 12)
}

// ---------------------------------------------------------------- text gate (models that print tool calls as text)
export class TextGate {
  private buf = ''
  private mode: 'start' | 'pass' | 'hold' = 'start'
  constructor(private enabled: boolean, private out: (s: string) => void) {}

  push(s: string): void {
    if (!this.enabled) { this.out(s); return }
    this.buf += s
    if (this.mode === 'start') {
      const t = this.buf.trimStart()
      if (!t) return
      if (this.startsLikeToolCall(t)) { this.mode = 'hold'; return }
      this.mode = 'pass'
    }
    if (this.mode === 'hold') return
    // pass mode: only watch for an embedded <tool_call> block
    const i = this.buf.indexOf('<tool_call>')
    if (i >= 0) {
      if (i > 0) this.out(this.buf.slice(0, i))
      this.buf = this.buf.slice(i)
      this.mode = 'hold'
      return
    }
    let keep = 0
    const tag = '<tool_call>'
    for (let k = Math.min(tag.length - 1, this.buf.length); k > 0; k--) {
      if (tag.startsWith(this.buf.slice(this.buf.length - k))) { keep = k; break }
    }
    const emit = this.buf.slice(0, this.buf.length - keep)
    if (emit) this.out(emit)
    this.buf = this.buf.slice(this.buf.length - keep)
  }

  private startsLikeToolCall(t: string): boolean {
    if (t.startsWith('{') || t.startsWith('[{')) return true
    if (t.startsWith('<tool_call') || '<tool_call'.startsWith(t)) return true
    if (t.startsWith('```')) {
      const nl = t.indexOf('\n')
      if (nl < 0) return true
      const lang = t.slice(3, nl).trim().toLowerCase()
      const rest = t.slice(nl + 1).trimStart()
      return (lang === '' || lang === 'json' || lang === 'tool_call') && (rest === '' || rest.startsWith('{') || rest.startsWith('['))
    }
    return false
  }

  get holding(): boolean {
    return this.mode === 'hold' && this.buf.length > 0
  }
  flush(): void {
    if (this.buf) this.out(this.buf)
    this.buf = ''
  }
  discard(): void {
    this.buf = ''
  }
}

export function parseTextToolCalls(text: string, names: Set<string>): { calls: TurnResult['toolCalls']; rest: string } | null {
  const calls: TurnResult['toolCalls'] = []
  const lower = new Map(Array.from(names).map((n) => [n.toLowerCase(), n]))
  const take = (obj: any): boolean => {
    if (!obj || typeof obj !== 'object') return false
    let name = obj.name ?? obj.tool ?? obj.function
    let args = obj.arguments ?? obj.parameters ?? obj.input ?? obj.args
    if (name && typeof name === 'object') { args = args ?? name.arguments; name = name.name }
    if (typeof name !== 'string') return false
    const real = lower.get(name.toLowerCase())
    if (!real) return false
    if (args === undefined) args = {}
    if (typeof args === 'string') { try { args = JSON.parse(args) } catch { /* report below */ } }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      calls.push({ id: rid(), name: real, input: {}, parseError: 'Expected JSON object: ' + String(args).slice(0, 200) })
    } else calls.push({ id: rid(), name: real, input: args })
    return true
  }
  let rest = text
  const re = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g
  let m: RegExpExecArray | null
  let any = false
  while ((m = re.exec(text))) {
    try { if (take(JSON.parse(m[1]))) any = true } catch { /* not JSON */ }
  }
  if (any) return { calls, rest: rest.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '').trim() }
  let body = text.trim()
  const fence = /^```(?:json|tool_call)?\s*\n([\s\S]*?)\n?```$/.exec(body)
  if (fence) body = fence[1].trim()
  try {
    const v = JSON.parse(body)
    const arr = Array.isArray(v) ? v : [v]
    if (arr.length && arr.every((o) => take(o))) return { calls, rest: '' }
  } catch { /* plain text */ }
  rest = text
  return null
}

// ---------------------------------------------------------------- one provider turn
const ledgers = new WeakMap<AgentInstance['ctx'], AgentBudget>()

function teamLedger(inst: AgentInstance): AgentBudget | undefined {
  const { ctx } = inst
  const raw = ctx.req.team?.budget
  if (raw === undefined) return
  let ledger = ledgers.get(ctx)
  if (!ledger) {
    ledger = new AgentBudget(raw, ctx.root?.model ?? ctx.req.model)
    ledgers.set(ctx, ledger)
  }
  return ledger
}

async function streamTurn(inst: AgentInstance, set: ToolSet, request?: LoopMessage, cursor?: ResponseCursor, repairHistory?: LoopMessage[]): Promise<{ turn: TurnResult; text: string; calls: TurnResult['toolCalls'] }> {
  const { system, messages, tools, diagnostics } = fitContext(inst, buildSystemPrompt(inst), repairHistory ?? inst.messages, set.defs, request)
  if (diagnostics && diagnostics.before > diagnostics.after) {
    inst.emit({ type: 'notice', level: 'info', message: 'Context: ~' + diagnostics.before + ' → ' + diagnostics.after + ' input tokens (' + diagnostics.limit + ' available). Full history retained locally.' })
  }
  const budget = inst.budget
  const team = teamLedger(inst)
  const metered = team || budget
  const estimatedInput = metered ? diagnostics?.after ?? estimateTokens(system, messages) + Math.ceil(JSON.stringify(tools).length / 4)
    + messages.reduce((sum, m) => sum + 4 + (m.image ? 4000 : 0) + (m.rawBlocks ? Math.ceil(JSON.stringify(m.rawBlocks).length / 4) : 0), 0) : 0
  budget?.check(estimatedInput)
  const reservation = team?.reserve(inst.model, estimatedInput, inst.effort === 'high' ? 16384 : inst.effort === 'medium' ? 10240 : 8192)
  // Idle watchdog: a provider stream that sends nothing for 120s is dead —
  // abort with a clear error instead of hanging the run forever.
  const ac = new AbortController()
  const onOuterAbort = (): void => ac.abort(inst.signal.reason)
  if (inst.signal.aborted) ac.abort(inst.signal.reason)
  else inst.signal.addEventListener('abort', onOuterAbort, { once: true })
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const armIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => ac.abort(new Error('Provider stream timed out after 120s without sending any data. Check your connection or provider status, then retry.')), 120000)
  }
  const started = new Map<string, string>()
  const used = new Set(inst.messages.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []))
  const gate = new TextGate(set.tools.length > 0, (s) => !repairHistory && inst.emit({ type: 'text', content: s }))
  const handlers = {
    onText: (s: string) => { armIdle(); gate.push(s) },
    onThinking: (s: string) => { armIdle(); if (!repairHistory) inst.emit({ type: 'thinking', content: s }) },
    onRetry: (message: string) => {
      if (/429|rate.?limit|throttl/i.test(message)) reportThrottle(inst)
      // The transport has no usage record for failed attempts. Never silently
      // replenish a budget by retrying an unmetered request.
      metered?.stop('usage unknown after provider failure; automatic retry blocked.')
      armIdle()
      inst.emit({ type: 'notice', level: 'warn', message })
    },
    onWait: () => armIdle(),
    onToolStart: (id: string, name: string) => {
      if (repairHistory || used.has(id) || started.has(id)) return
      started.set(id, name)
      inst.emitCall({ id, name, input: {}, status: 'pending', startedAt: Date.now() })
    }
  }
  const params = {
    baseURL: providerBase(inst.providerId, inst.baseURL),
    apiKey: inst.apiKey,
    model: inst.model,
    system,
    messages,
    sessionId: inst.ctx.req.runId,
    cursor: repairHistory ? undefined : cursor,
    maxOutputTokens: reservation?.maxOutputTokens,
    tools,
    effort: inst.effort,
    signal: ac.signal
  }
  let turn: TurnResult
  try {
    // Start/load the built-in MLX model before arming the 120s first-byte watchdog; model loading can take longer.
    if (isMlxBaseURL(params.baseURL)) {
      const target = await resolveMlxTarget(inst.model, params.baseURL, ac.signal)
      params.baseURL = target.baseURL
      params.model = target.model
    }
    armIdle()
    turn = isAnthropic(inst.providerId) ? await streamAnthropicTurn(params, handlers) : await streamOpenAITurn(params, handlers)
  } catch (e) {
    if (classifyFailure(e).kind === 'rate') reportThrottle(inst)
    if (cursor) cursor.previous = undefined
    if (team) team.blocked ??= 'Team incomplete: provider stream interrupted; usage unknown.'
    if (budget) budget.blocked ??= 'Agent incomplete: provider stream interrupted; usage unknown.'
    for (const [id, name] of started) inst.emitCall({ id, name, input: {}, status: 'error', output: 'Provider stream interrupted' })
    throw e
  } finally {
    reservation?.release()
    if (idleTimer) clearTimeout(idleTimer)
    inst.signal.removeEventListener('abort', onOuterAbort)
  }
  let text = turn.text
  let calls = turn.toolCalls
  if (!calls.length && gate.holding) {
    const parsed = parseTextToolCalls(text, new Set(set.tools.map((t) => t.name)))
    if (parsed) {
      textToolAgents.add(inst)
      calls = parsed.calls
      text = parsed.rest
      gate.discard()
    } else gate.flush()
  } else gate.flush()
  const estimated = !turn.usage || (!turn.usage.outputTokens && Boolean(text || turn.thinking || calls.length))
  if (!turn.usage || (metered && estimated)) {
    const thinking = metered ? turn.thinking || '' : ''
    turn.usage = {
      ...turn.usage,
      inputTokens: turn.usage?.inputTokens ?? (estimatedInput || estimateTokens(system, messages)),
      outputTokens: Math.ceil((text.length + thinking.length + JSON.stringify(calls).length) / 4)
    }
  }
  const u = turn.usage
  inst.usage.inputTokens += u.inputTokens
  inst.usage.outputTokens += u.outputTokens
  inst.lastInputTokens = u.inputTokens
  const costUsd = team?.cost(inst.model, u.inputTokens, u.outputTokens) ?? budget?.cost(inst.model, u.inputTokens, u.outputTokens)
  // Settle both ledgers even if the same turn breaches one of the limits.
  let failure: unknown
  for (const ledger of [team, budget]) {
    try { ledger?.charge(u.inputTokens, u.outputTokens, estimated) } catch (e) { failure ??= e }
  }
  if (estimated) observeEstimated(inst)
  inst.emit({ type: 'usage', ...u, ...(costUsd !== undefined && Number.isFinite(costUsd) ? { costUsd } : {}) })
  if (failure) {
    for (const [id, name] of started) inst.emitCall({ id, name, input: {}, status: 'error', output: String(failure) })
    throw failure
  }
  if (!repairHistory) {
    const originals = new Map<string, typeof calls[number]>()
    calls = calls.filter((c) => {
      const original = originals.get(c.id)
      if (!original && c.id) originals.set(c.id, c)
      return !original || original.name !== c.name || original.parseError !== c.parseError ||
        stableStringify(original.input) !== stableStringify(c.input)
    })
    for (const c of calls) {
      started.delete(c.id)
      if (!c.id || used.has(c.id)) c.id = rid()
      used.add(c.id)
    }
    for (const [id, name] of started) inst.emitCall({ id, name, input: {}, status: 'error', output: 'Incomplete tool call' })
  }
  observeMalformed(inst, calls.filter(c => c.parseError).length, calls.length)
  return { turn, text, calls }
}

function isContextError(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e)
  return /context (length|window)|maximum context|too many tokens|prompt is too long|exceeds the (model|context)|n_ctx|context_length_exceeded/i.test(m)
}

export function spillOrTruncate(inst: AgentInstance, callId: string, full: string): string {
  if (full.length <= MAX_RESULT_CHARS) return full
  const spill = inst.ctx.deps.spillOutput
  if (spill) {
    try {
      const p = spill(inst.ctx.req.runId, callId, full)
      const head = full.slice(0, 10000)
      const tail = full.slice(full.length - 10000)
      return head + '\n… [full output saved to ' + p + ' — ' + full.length + ' chars; use Read with offset/limit to read more] …\n' + tail
    } catch { /* fall through to truncation */ }
  }
  return truncateMiddle(full, MAX_RESULT_CHARS)
}

// ---------------------------------------------------------------- tool execution
function isParallel(set: ToolSet, inst: AgentInstance, name: string, input: Record<string, unknown>): boolean {
  const t = set.byName.get(name)
  if (!t) return false
  return typeof t.parallel === 'function' ? t.parallel(inst, input) : t.parallel
}

async function execTool(inst: AgentInstance, set: ToolSet, c: { id: string; name: string; input: Record<string, unknown>; parseError?: string }): Promise<{ content: string; isError: boolean; image?: { mime: string; data: string } }> {
  const { ctx } = inst
  const call: ToolCall = { id: c.id, name: c.name, input: c.input, status: 'pending', startedAt: Date.now() }
  inst.toolCount++
  const finish = (status: ToolStatus, output: string, image?: { mime: string; data: string }): { content: string; isError: boolean; image?: { mime: string; data: string } } => {
    call.status = status
    const reminder = stuckFor(inst).afterResult(c.name, c.input || {}, status !== 'done')
    call.output = spillOrTruncate(inst, c.id, reminder ? output + '\n\n[System reminder] ' + reminder : output)
    if (image) call.image = { mime: image.mime }
    call.durationMs = Date.now() - (call.startedAt || Date.now())
    inst.emitCall(call)
    return { content: call.output, isError: status !== 'done', image }
  }
  inst.emitCall(call)

  const blocked = stuckFor(inst).beforeCall(c.name, c.input || {})
  if (blocked) return finish('error', blocked)

  const tool = set.byName.get(c.name)
  if (!tool) {
    const exists = STATIC_TOOLS.find((t) => t.name === c.name)
    if (exists && inst.planMode) return finish('error', 'Plan mode is on: ' + c.name + ' is not allowed while planning. Finish exploring, then present the plan with ExitPlanMode.')
    if (exists && inst.def && inst.def.readOnly) return finish('denied', c.name + ' is not available: this agent is read-only.')
    if (exists) return finish('error', c.name + ' is not available to you right now (disabled in Settings, or not permitted for this agent).')
    return finish('error', 'Unknown tool "' + c.name + '". Available tools: ' + set.tools.map((t) => t.name).join(', '))
  }
  // The tool set is a snapshot from before the turn. A sibling call or the
  // root can enter plan mode while hooks, approvals or mods are awaiting.
  const planDenial = (input: Record<string, unknown>): string | undefined => {
    if (!(inst.planMode || ctx.root?.planMode || inst.parent?.planMode)) return
    if (!tool.readOnly) return 'Plan mode is on: ' + tool.name + ' is no longer allowed.'
    if (tool.name === 'Bash') {
      const violation = readOnlyBashViolation(String(input.command || ''))
      if (violation) return 'Plan mode is on: ' + violation
    }
  }
  const denied = planDenial(c.input)
  if (denied) return finish('denied', denied)
  if (c.parseError) return finish('error', 'Invalid arguments for ' + c.name + ': ' + c.parseError)
  if (inst.signal.aborted) return finish('error', 'Aborted')
  const selection = mcpPolicy(inst, tool)
  const isModToolCall = !selection && modsBridge.isModTool(tool.name)

  // PreToolUse hooks (can deny, ask for confirmation or rewrite input)
  let hookAsk: string | undefined
  if (!isModToolCall) {
    const hooks = ctx.effectiveHooks || ctx.deps.config().hooks
    if (hooks && hooks.length) {
      const outcome = await runHooks(hooks, 'PreToolUse', { ...hookPayloadBase(inst, ctx.req.runId, inst.def?.name), tool_name: tool.name, tool_input: c.input })
      for (const w of outcome.warnings) { if (ctx.hookWarned.has(w)) continue; ctx.hookWarned.add(w); inst.emit({ type: 'notice', level: 'warn', message: w }) }
      for (const m of outcome.messages) inst.emit({ type: 'notice', level: 'info', message: m })
      if (outcome.deny) return finish('denied', 'Blocked by hook: ' + outcome.deny)
      hookAsk = outcome.ask
      if (outcome.updatedInput) {
        c.input = outcome.updatedInput
        call.input = outcome.updatedInput
        inst.emitCall(call)
      }
    }
  }

  // permission (mod tools belong to mods the user switched on; their tool.call hooks gate them instead)
  if (isModToolCall) {
    // no permission prompt for mod tools
  } else {
    const readOnlyShell = tool.name === 'Bash' && isReadOnlyShell(inst)
    if (readOnlyShell) {
      const v = readOnlyBashViolation(String(c.input.command || ''))
      if (v) return finish('error', 'Rejected: ' + v + '. This agent is read-only.')
    }
    const base: Verdict = readOnlyShell ? { decision: 'allow' } : inst.policy.evaluate(tool.name, c.input, selection)
    const verdict = hookAsk ? inst.policy.confirm(base, tool.name, c.input, hookAsk, !!selection) : base
    if (verdict.decision === 'deny') return finish('denied', verdict.reason)
    if (verdict.decision === 'ask') {
      call.status = 'awaiting'
      inst.emitCall(call)
      const req: PermissionRequest = {
        id: ctx.newId('perm_'),
        runId: ctx.req.runId,
        tool: tool.name,
        kind: verdict.kind,
        summary: (inst.isRoot ? '' : '[' + (inst.name || (inst.def && inst.def.name) || inst.id) + '] ') + verdict.summary,
        input: c.input,
        canRemember: canRemember(verdict.memo)
      }
      // auto-mode safety classifier (never for hard-risk summaries)
      let classifierAllowed = false
      const cfg = ctx.deps.config()
      // the safety check never runs on the Small model
      const judge = inst.def?.usesSmallModel ? ctx.root : inst
      if (!verdict.userOnly && !inst.budget && !ctx.req.team?.budget && selection?.policy !== 'ask' && inst.policy.mode === 'auto' && cfg.autoClassifier && ctx.deps.classifyRisky && !classifierBlocked(verdict.summary) && !classifierBlocked(tool.name + ' ' + JSON.stringify(c.input))) {
        try {
          classifierAllowed = await ctx.deps.classifyRisky(
            { providerId: judge.providerId, model: judge.model, baseURL: judge.baseURL, apiKey: judge.apiKey, signal: inst.signal },
            { tool: tool.name, summary: verdict.summary, input: c.input, cwd: inst.cwd }
          )
        } catch { classifierAllowed = false }
      }
      if (classifierAllowed) {
        inst.emit({ type: 'notice', level: 'info', message: 'Auto-approved by classifier: ' + verdict.summary.slice(0, 120) })
      } else {
        {
          const hooks = ctx.effectiveHooks || ctx.deps.config().hooks
          if (hooks && hooks.length) {
            await fireHooks(hooks, 'PermissionRequest', { ...hookPayloadBase(inst, ctx.req.runId, inst.def?.name), tool_name: tool.name, tool_input: c.input, summary: verdict.summary }, inst.emit, inst.ctx.hookWarned)
            await fireHooks(hooks, 'Notification', { ...hookPayloadBase(inst, ctx.req.runId, inst.def?.name), kind: 'permission', tool_name: tool.name, summary: verdict.summary }, inst.emit, inst.ctx.hookWarned)
          }
        }
        try { ctx.deps.buddy?.({ event: 'permission_pending', sessionId: ctx.req.runId, title: 'Permission needed: ' + tool.name, status: verdict.kind, time: new Date().toISOString() }) } catch { /* ignore */ }
        ctx.emitRoot({ type: 'permission', request: req })
        const resumeWatch = pauseWatch(inst)
        let d
        try { d = await ctx.deps.askPermission(req, inst.signal) } finally { resumeWatch() }
        if (inst.signal.aborted) return finish('error', 'Aborted')
        if (d === 'deny') return finish('denied', 'User denied this action')
        const blockedNow = planDenial(c.input)
        if (blockedNow) return finish('denied', blockedNow)
        if (d === 'allow-always') inst.policy.remember(verdict.memo)
      }
    }
  }

  const blockedNow = planDenial(c.input)
  if (blockedNow) return finish('denied', blockedNow)
  call.status = 'running'
  inst.emitCall(call)
  try {
    let execErr = false
    let execImage
    const execute = async (input: Record<string, unknown>) => {
      const handle = {
        id: c.id,
        progress: (output: string) => {
          call.output = output
          inst.emitCall(call)
        }
      }
      if (selection) dispatchPolicies.set(handle, selection.policy)
      // WebFetch's optional summarizer is an unmetered oneShot call.
      const args = (inst.budget || ctx.req.team?.budget) && tool.name === 'WebFetch' ? { ...input, prompt: '' } : input
      const denial = planDenial(args)
      if (denial || inst.signal.aborted) {
        execErr = true
        return denial || 'Aborted'
      }
      invalidateEvidence(inst, tool.name)
      const r = await guardedTool(inst, tool.name, args, () => Promise.resolve(tool.run(inst, args, handle)))
      execErr = !!r.isError
      execImage = r.image
      return r.output
    }
    // A mod may retry its continuation. Share the original work, including failures.
    let execution: Promise<string> | undefined
    const outText = await modsBridge.toolCall(tool.name, c.input, c.id, (input) => execution ??= execute(input), inst.isRoot ? undefined : inst.id)
    const res = { output: outText, isError: execErr, image: execImage }
    if (inst.signal.aborted && res.isError) return finish('error', res.output || 'Aborted')
    {
      const hooks = ctx.effectiveHooks || ctx.deps.config().hooks
      if (hooks && hooks.length) {
        const outcome = await runHooks(hooks, 'PostToolUse', { ...hookPayloadBase(inst, ctx.req.runId, inst.def?.name), tool_name: tool.name, tool_input: c.input, tool_result: truncateMiddle(res.output, 2000) })
        for (const w of outcome.warnings) { if (ctx.hookWarned.has(w)) continue; ctx.hookWarned.add(w); inst.emit({ type: 'notice', level: 'warn', message: w }) }
        for (const m of outcome.messages) inst.emit({ type: 'notice', level: 'info', message: m })
      }
    }
    return finish(res.isError ? 'error' : 'done', res.output, res.image)
  } catch (e) {
    return finish('error', inst.signal.aborted ? 'Aborted' : 'Tool failed: ' + (e instanceof Error ? e.message : String(e)))
  }
}

function injectNestedInstructions(inst: AgentInstance, calls: Array<{ name: string; input: Record<string, unknown> }>, results: Array<{ content: string }>): void {
  const cfg = inst.ctx.deps.config()
  if (!cfg.projectMemory || inst.ctx.ssh) return
  const cwd = path.resolve(inst.cwd)
  const touched = new Set<string>()
  const addPath = (p: unknown): void => { if (typeof p === 'string' && p) touched.add(path.resolve(cwd, p)) }
  for (let i = 0; i < calls.length; i++) {
    const inp = calls[i].input
    if (calls[i].name === 'Read' || calls[i].name === 'Write' || calls[i].name === 'Edit' || calls[i].name === 'NotebookEdit') addPath(inp.file_path || inp.notebook_path)
    if (calls[i].name === 'Glob' || calls[i].name === 'Grep') {
      for (const line of results[i].content.split('\n').slice(0, 60)) {
        const cand = line.trim().split(':')[0]
        if (cand && cand.includes('/') && !cand.includes(' ')) touched.add(path.resolve(cwd, cand))
      }
    }
  }
  const notes: string[] = []
  for (const file of touched) {
    let dir = path.dirname(file)
    const chain: string[] = []
    while (dir === cwd || dir.startsWith(cwd + path.sep)) { chain.push(dir); if (dir === cwd) break; dir = path.dirname(dir) }
    for (const d of chain.reverse()) {
      if (inst.ctx.loadedInstructionDirs.has(d)) continue
      inst.ctx.loadedInstructionDirs.add(d)
      const found = findInstructionFile(d)
      if (!found) continue
      let st: fsNode.Stats | null = null
      try { st = fsNode.statSync(file) } catch { /* output-only paths */ }
      void st
      const room = 16000 - inst.ctx.nestedMemoryChars
      if (room <= 0) break
      const content = found.content.length > room ? found.content.slice(0, room) + '\n… [truncated]' : found.content
      inst.ctx.nestedMemoryChars += content.length
      notes.push('[Project instructions from ' + found.path + ']\n' + content)
      inst.emit({ type: 'notice', level: 'info', message: 'Loaded nested project instructions: ' + found.path })
    }
  }
  if (notes.length) inst.messages.push({ role: 'user', content: notes.join('\n\n') })
}

// ---------------------------------------------------------------- loop
export async function runLoop(inst: AgentInstance): Promise<LoopResult> {
  const { ctx } = inst
  // Evidence prompts, checkpoint instructions and retries follow the actual assignment.
  const request = !inst.isRoot && !inst.isFork && inst.messages[0]?.role === 'user'
    ? inst.messages[0] : [...inst.messages].reverse().find(m => m.role === 'user')
  const cursor: ResponseCursor | undefined = ctx.req.team?.incremental === true ? {} : undefined
  const metered = inst.budget || ctx.req.team?.budget
  if (inst.isRoot && ctx.req.team?.adaptive === true) {
    const task = [...inst.messages].reverse().find(m => m.role === 'user')
    if (task) inst.effort = ({ simple: 'low', standard: 'medium', complex: 'high' } as const)[complexity(task.content)]
  }
  let step = 0
  let lastText = ''
  let retriedContext = false
  const flushInbox = (): void => {
    const msgs = inst.drainInbox()
    if (msgs.length) inst.messages.push({ role: 'user', content: msgs.join('\n\n') })
  }
  try {
    for (;;) {
      if (inst.signal.aborted) return { reason: 'aborted', text: lastText }
      flushInbox()
      const set = collectTools(inst)
      // Include tool-schema and system-prompt sizes in the compaction estimate:
      // messages alone undercount badly (the UI pill counts them, hence 91% there
      // while this check still saw a comfortable margin).
      const toolsEst = Math.ceil(JSON.stringify(set.defs).length / 4)
      const sysText = ((inst as any).systemOverride as string | undefined) || inst.def?.systemPrompt || ctx.projectInstructions || ctx.req.systemPrompt || ''
      const systemEst = Math.ceil(sysText.length / 4)
      // Compaction uses an unmetered oneShot call outside streamTurn.
      if (!metered && !ctx.req.team?.context) await maybeCompact(inst, false, '', toolsEst + systemEst)
      if (step > 0) inst.emit({ type: 'step', index: step })

      // One provider turn, wrapped in the mods' turn.step chain (memoized so a chain retry cannot double-call the model).
      const stepStreamTurn = async (repairHistory?: LoopMessage[]) => {
        let pending: ReturnType<typeof streamTurn> | undefined
        const dispatch = async () => {
          const release = await acquireProvider(inst)
          try {
            if (inst.signal.aborted) throw new Error('Aborted while queued for provider')
            return await streamTurn(inst, set, request, cursor, repairHistory)
          } finally { release() }
        }
        const once = () => pending ??= dispatch()
        const exec = async () => (await once()).turn.usage
        try {
          await modsBridge.turnStep({ turnId: ctx.req.runId, index: step, model: inst.model, messageCount: (repairHistory ?? inst.messages).length, effort: inst.effort, ...(inst.isRoot ? {} : { agentId: inst.id }) }, exec)
        } catch { /* propagate provider errors below, not mod errors */ }
        return once()
      }

      let res
      try {
        res = await stepStreamTurn()
      } catch (e) {
        if (inst.signal.aborted) return { reason: 'aborted', text: lastText }
        if (!metered && !ctx.req.team?.context && !retriedContext && isContextError(e) && (await maybeCompact(inst, true))) { retriedContext = true; continue }
        throw e
      }
      const { turn, text, calls } = res
      await repairCalls(inst.messages, turn, text, calls, async (history) => {
        if (inst.signal.aborted) return []
        if (cursor) cursor.previous = undefined
        inst.emit({ type: 'notice', level: 'warn', message: 'Repairing malformed tool arguments.' })
        try {
          return (await stepStreamTurn(history)).calls
        } catch (e) {
          if (inst.budget?.blocked || ctx.req.team?.budget) throw e
          inst.emit({ type: 'notice', level: 'warn', message: 'Tool repair failed: ' + String(e).slice(0, 200) })
          return []
        }
      })
      step++
      await modsBridge.sessionAppend({ door: 'assistant', ...(inst.isRoot ? {} : { agentId: inst.id }), message: { role: 'assistant', content: [{ type: 'text', text }] } }, async () => ({ uuid: rid() })).catch(() => undefined)
      inst.messages.push({
        role: 'assistant',
        content: text,
        toolCalls: calls.length ? calls.map((c) => ({ id: c.id, name: c.name, input: c.input })) : undefined,
        rawBlocks: turn.rawBlocks
      })
      inst.currentTurnIndex = inst.messages.length - 1

      if (!calls.length) {
        if (inst.signal.aborted) return { reason: 'aborted', text: text || lastText }
        lastText = text || lastText
        inst.finalText = lastText
        if (turn.stop === 'length') inst.emit({ type: 'notice', level: 'warn', message: 'The model stopped because it hit its output limit.' })
        if (!metered && inst.isRoot && ctx.goal && ctx.goal.status === 'active') {
          if (step >= inst.maxSteps) return { reason: 'max_steps', text: lastText }
          if (ctx.goalChecks < 10 && !inst.signal.aborted) {
            ctx.goalChecks++
            const changed = Array.from(ctx.changedFiles).slice(-20).join('\n') || '(no files changed recorded)'
            let verdict = ''
            try {
              const r = await oneShot(inst, 'You are a strict goal evaluator. Answer with exactly MET or NOT_MET as the first word, then a one-sentence reason.', [{ role: 'user', content: 'Goal: ' + ctx.goal.text + '\n\nLast assistant message:\n' + truncateMiddle(lastText, 4000) + '\n\nFiles changed this run:\n' + changed }])
              verdict = r.text.trim()
            } catch { verdict = '' }
            const notMet = /NOT[_ ]?MET/i.test(verdict)
            const met = !notMet && /\bMET\b/.test(verdict)
            if (met) {
              ctx.goal = { ...ctx.goal, status: 'met' }
              inst.emit({ type: 'goal', goal: { ...ctx.goal } })
              inst.emit({ type: 'notice', level: 'info', message: 'Goal met: ' + ctx.goal.text })
              try { ctx.deps.buddy?.({ event: 'goal_met', sessionId: ctx.req.runId, title: 'Goal met', status: ctx.goal.text, time: new Date().toISOString() }) } catch { /* ignore */ }
            } else if (verdict) {
              const reason = verdict.replace(/^NOT[_ ]?MET\s*:?\s*/i, '').slice(0, 600)
              inst.emit({ type: 'notice', level: 'info', message: 'Goal not yet met (check ' + ctx.goalChecks + '/10): ' + reason })
              inst.messages.push({ role: 'user', content: '[Goal check] The goal is not yet met. Evaluator: ' + reason + '\nKeep working until this goal is actually met, then finish: ' + ctx.goal.text })
              continue
            }
          } else {
            inst.emit({ type: 'notice', level: 'warn', message: 'Goal check limit reached; finishing with the goal still ' + ctx.goal.status + '.' })
          }
        }
        if (inst.inbox.length) continue
        if (inst.isRoot) {
          const running = Array.from(ctx.handles.values()).filter((h) => h.background && h.status === 'running')
          const jobs = Array.from(ctx.bgJobs).filter((j) => j.running())
          if (running.length || jobs.length) {
            const parts: string[] = []
            if (running.length) parts.push(running.length + ' background agent' + (running.length === 1 ? '' : 's'))
            if (jobs.length) parts.push(jobs.length + ' background workflow' + (jobs.length === 1 ? '' : 's'))
            inst.emit({ type: 'notice', level: 'info', message: 'Waiting for ' + parts.join(' and ') + ' to finish…' })
            const waits: Array<() => void> = []
            try {
              for (const child of running) waits.push(waitForWorker(inst, child.id))
              await inst.waitForInbox()
            } finally { for (const clear of waits) clear() }
            if (inst.signal.aborted) return { reason: 'aborted', text: lastText }
            continue
          }
        }
        return { reason: 'stop', text: lastText }
      }

      if (ctx.req.team?.checkpoints && !inst.isRoot) await beginWorkerStep(inst)
      // tool execution: independent calls run concurrently, others in order
      const results: Array<{ content: string; isError: boolean; image?: { mime: string; data: string } }> = new Array(calls.length)
      let i = 0
      while (i < calls.length) {
        if (inst.signal.aborted) {
          for (let k = i; k < calls.length; k++) {
            results[k] = { content: 'Aborted', isError: true }
            inst.emitCall({ ...calls[k], status: 'error', output: 'Aborted' })
          }
          break
        }
        inst.nestedExec = async (name: string, input: Record<string, unknown>) => {
          const r = await execTool(inst, set, { id: ctx.newId('code_'), name, input })
          return { content: r.content, isError: r.isError }
        }
        if (isParallel(set, inst, calls[i].name, calls[i].input)) {
          const group: number[] = []
          let j = i
          while (j < calls.length && isParallel(set, inst, calls[j].name, calls[j].input)) group.push(j++)
          await Promise.all(group.map(async (k) => { results[k] = await execTool(inst, set, calls[k]) }))
          i = j
        } else {
          results[i] = await execTool(inst, set, calls[i])
          i++
        }
      }
      for (let k = 0; k < calls.length; k++) {
        inst.messages.push({ role: 'tool', toolCallId: calls[k].id, content: results[k].content, isError: results[k].isError, image: results[k].image })
      }
      injectNestedInstructions(inst, calls, results)
      if (ctx.req.team?.checkpoints && !inst.isRoot && !inst.signal.aborted && results.every(r => !r.isError)) {
        await saveWorkerStep(inst)
      }
      if (inst.signal.aborted) return { reason: 'aborted', text: lastText }
      if (step >= inst.maxSteps) return { reason: 'max_steps', text: lastText }
    }
  } catch (e) {
    if (inst.signal.aborted) return { reason: 'aborted', text: lastText }
    if (inst.budget?.blocked) return { reason: 'error', text: inst.budget.blocked }
    throw e
  }
}
