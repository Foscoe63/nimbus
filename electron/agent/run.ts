// Entry point for one agent run: builds the run context, normalizes history, drives the loop, emits done.
import { applyManualSkill } from './manualSkill'
import { withTrace } from './trace'
import type { AgentEvent, AgentRunRequest, ChatMessage } from '../../shared/types'
import { AgentInstance, RunContext } from './instance'
import type { AgentDeps, EmitFn, LoopMessage } from './types'
import { findAgent, loadAgents } from './agents'
import { PermissionPolicy } from './permissions'
import { runLoop } from './loop'
import { modsBridge } from '../mods/bridge'
import { maybeCompact } from './compact'
import { decomposeRequest } from './taskDecomposition'
import { maybeGenerateMemory } from './memoryGen'
import { currentBranch, repoRoot } from '../services/git'
import { collectProjectInstructions, renderProjectInstructions } from './projectMemory'
import { hookPayloadBase, runHooks } from './hooks'
import './hookActions' // registers the agent/prompt/mcp hook-action runtime
import { oneShot } from './oneshot'
import { isSshCwd, parseSshUrl, SshTransport } from './ssh'

const MODEL_RANK: Array<[string, string]> = [
  ['opus', 'claude-opus'],
  ['sonnet', 'claude-sonnet'],
  ['gpt-5', 'gpt-5'],
  ['gemini-pro', 'gemini-pro'],
  ['gemini', 'gemini'],
  ['qwen3-coder-next', 'qwen3-coder'],
  ['llama-4-maverick', 'maverick'],
  ['llama', 'llama'],
  ['qwen', 'qwen'],
  ['mistral', 'mistral']
]

function pathJoinHome(coworkDir: string): string {
  // coworkDir is the work dir (<root>/work); HOME is the sibling home dir
  const root = coworkDir.endsWith('/work') || coworkDir.endsWith('\\work') ? coworkDir.slice(0, -5) : coworkDir
  return root + '/home'
}

export function pickBestModel(models: string[]): string | undefined {
  if (!models.length) return undefined
  const scored = models.map((m) => {
    const lower = m.toLowerCase()
    let rank = MODEL_RANK.findIndex(([, pat]) => lower.includes(pat))
    if (rank < 0) rank = MODEL_RANK.length
    return { m, rank }
  })
  scored.sort((a, b) => a.rank - b.rank)
  return scored[0].m
}
import type { ClassifyInfo } from './types'

/** Turn stored chat history (assistant.toolCalls with outputs and/or role:'tool' messages) into a consistent loop transcript. */
export function normalizeHistory(messages: ChatMessage[]): LoopMessage[] {
  const toolMsgs = new Map<string, ChatMessage>()
  for (const m of messages) if (m.role === 'tool' && m.toolCallId) toolMsgs.set(m.toolCallId, m)
  const out: LoopMessage[] = []
  for (const m of messages) {
    if (m.role === 'system') continue
    if (m.role === 'tool') continue
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content || '', attachments: m.attachments })
      continue
    }
    const calls = (m.toolCalls || []).filter((c) => c && c.id && c.name)
    out.push({
      role: 'assistant',
      content: m.content || '',
      toolCalls: calls.length ? calls.map((c) => ({ id: c.id, name: c.name, input: (c.input || {}) as Record<string, unknown> })) : undefined
    })
    for (const c of calls) {
      const tm = toolMsgs.get(c.id)
      const content = tm ? tm.content : c.output != null ? c.output : c.status === 'denied' ? 'User denied this action' : '(interrupted before finishing)'
      out.push({ role: 'tool', toolCallId: c.id, content, isError: c.status === 'error' || c.status === 'denied' })
    }
  }
  // drop empty assistant turns that would be rejected by providers
  return out.filter((m, i) => !(m.role === 'assistant' && !m.content.trim() && !m.toolCalls && i < out.length))
}

export interface AgentRun {
  runId: string
  ctx: RunContext
  abort(): void
  done: Promise<void>
}

export function defaultClassifyRisky(a: { providerId: string; model: string; baseURL?: string; apiKey?: string; signal: AbortSignal }, info: ClassifyInfo): Promise<boolean> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 15000)
  const onAbort = (): void => ac.abort()
  a.signal.addEventListener('abort', onAbort, { once: true })
  const fake = { providerId: a.providerId, model: a.model, baseURL: a.baseURL, apiKey: a.apiKey, signal: ac.signal }
  return oneShot(fake, 'You are a safety classifier for an autonomous coding agent. Decide whether the action is safe to run without asking the user. Reply with exactly ALLOW or DENY as the first word, then a one-line reason. Deny destructive, irreversible, credential-exposing or system-modifying actions.', [{ role: 'user', content: 'Tool: ' + info.tool + '\nWorking directory: ' + info.cwd + '\nInput: ' + JSON.stringify(info.input).slice(0, 2000) + '\nSummary: ' + info.summary }])
    .then((r) => /^ALLOW\b/i.test(r.text.trim()))
    .catch(() => false)
    .finally(() => { clearTimeout(timer); a.signal.removeEventListener('abort', onAbort); ac.abort() })
}

export function startAgentRun(reqIn: AgentRunRequest, depsIn: AgentDeps, emitIn: EmitFn): AgentRun {
  const emit = withTrace(emitIn, reqIn.runId)
  const req: AgentRunRequest = reqIn.chatMode && !reqIn.cwd ? { ...reqIn, cwd: depsIn.chatWorkspaceDir || reqIn.cwd } : reqIn
  if (req.chatMode && req.cwd) { try { require('fs').mkdirSync(req.cwd, { recursive: true }) } catch { /* noop */ } }
  const deps = depsIn.classifyRisky ? depsIn : { ...depsIn, classifyRisky: defaultClassifyRisky }
  const ac = new AbortController()
  const ctx = new RunContext(req, deps, emit, ac)
  ctx.goal = req.goal ? { ...req.goal } : undefined
  if (isSshCwd(req.cwd)) { const t = parseSshUrl(req.cwd); if (t) ctx.ssh = new SshTransport(t) }
  ctx.toolOutputsDir = deps.toolOutputsDir
  const artifactsDir = typeof deps.artifactsDir === 'function' ? deps.artifactsDir() : deps.artifactsDir
  ctx.artifactsDir = artifactsDir
  ctx.appDataDir = deps.appDataDir
  ctx.sandboxMode = req.sandboxed ? (deps.config().sandbox === 'strict' ? 'strict' : 'sandbox') : deps.config().sandbox
  if (req.sandboxed && req.coworkDir) ctx.envHome = pathJoinHome(req.coworkDir)
  const cfg = deps.config()
  ctx.remembered = (cfg.rememberedPermissions || []).map((m) => ({ kind: m.kind as never, keys: [...(m.keys || [])], risky: !!m.risky }))
  const def = req.agentType ? findAgent(loadAgents(req.cwd, deps.userAgentsDir), req.agentType) || null : null
  const policy = new PermissionPolicy({
    toolAllow: new Set(deps.mcp.tools().filter((t) => deps.config().mcpToolPolicies?.[t.serverId]?.[t.tool] === 'allow').map((t) => t.name)),
    mode: req.permissionMode === 'auto' ? 'auto' : 'manual',
    acceptEdits: req.permissionMode === 'acceptEdits',
    dontAsk: req.permissionMode === 'dontAsk',
    sandbox: deps.config().sandbox,
    toolOutputsRoot: deps.toolOutputsDir,
    artifactsRoot: artifactsDir,
    appDirs: [deps.appDataDir, deps.homeDir ? deps.homeDir + '/.nimbus' : ''].filter(Boolean) as string[],
    appBundle: deps.appBundle,
    bypass: req.bypassPermissions,
    cwd: req.cwd,
    trusted: ctx.trusted,
    allowedSites: () => deps.config().allowedSites,
    remembered: ctx.remembered,
    onRemember: (memo) => deps.rememberPermission?.(memo)
  })
  const root = new AgentInstance({
    id: 'main',
    def,
    ctx,
    emit,
    signal: ac.signal,
    controller: ac,
    messages: normalizeHistory(req.messages),
    providerId: req.providerId,
    model: req.model,
    baseURL: req.baseURL,
    apiKey: req.apiKey,
    effort: req.effort,
    maxSteps: req.maxSteps && req.maxSteps > 0 ? req.maxSteps : cfg.maxAgentSteps || 40,
    policy,
    planMode: Boolean(req.planMode) || (def ? def.permissionMode === 'plan' : false),
    cwd: req.cwd
  })
  root.bypass = req.bypassPermissions
  ctx.root = root

  const done = (async () => {
    let reason: Extract<AgentEvent, { type: 'done' }>['reason'] = 'stop'
    const runStartedAt = Date.now()
    let finalText = ''
    let promptDropped = false
    try {
      {
        const hookKey = (h: import('../../shared/types').HookConfig): string => h.event + '|' + (h.matcher || '') + '|' + h.command
        const seen = new Set<string>()
        const eff: import('../../shared/types').HookConfig[] = []
        for (const h of [...(deps.config().hooks || []), ...(deps.pluginHooksProvider ? deps.pluginHooksProvider() : [])]) { const k = hookKey(h); if (!seen.has(k)) { seen.add(k); eff.push(h) } }
        ctx.effectiveHooks = eff
      }
      ctx.agentDefs = (deps.listAgentDefs ? deps.listAgentDefs(req.cwd) : loadAgents(req.cwd, deps.userAgentsDir)).filter((d) => !d.usesSmallModel || deps.config().smallModels?.agent).filter((d) => !(deps.config().disabledAgents || []).some((x) => x.toLowerCase() === d.name.toLowerCase()))
      try { const offered = await modsBridge.agentOfferList(ctx.agentDefs); if (offered.length) ctx.agentDefs = ctx.agentDefs.filter((d) => offered.includes(d.name)) } catch { /* keep all */ }
      await applyManualSkill(req, deps, root.messages)
      if (root.effort === 'low') {
        const lastUser = [...root.messages].reverse().find((m) => m.role === 'user')
        const promptText = lastUser ? lastUser.content : ''
        if (promptText.length > 1500 || /(refactor|migrate|migration|debug|architecture|redesign|overhaul)/i.test(promptText)) {
          root.effort = 'medium'
          emit({ type: 'notice', level: 'info', message: 'Effort raised to medium for this large/complex prompt (was low).' })
        }
      }
      if (cfg.autoBestModel && !root.model) { try { const ms = await deps.listModels(req.providerId, req.baseURL, req.apiKey); const best = pickBestModel(ms); if (best) root.model = best } catch { /* keep empty */ } }
      for (const p of ctx.projectInstructionPaths) ctx.loadedInstructionDirs.add(p.slice(0, p.lastIndexOf('/')))
      try { deps.buddy?.({ event: 'run_started', sessionId: req.runId, title: 'Code session started', status: root.planMode ? 'plan' : 'running', time: new Date().toISOString() }) } catch { /* buddy is fire-and-forget */ }
      ctx.isRepo = Boolean(await repoRoot(req.cwd))
      ctx.branch = ctx.isRepo ? await currentBranch(req.cwd) : undefined
      if (cfg.projectMemory) {
        try {
          const extra = deps.memory.readIndex ? deps.memory.readIndex(req.cwd) : null
          const files = await collectProjectInstructions(req.cwd, extra)
          ctx.projectInstructions = renderProjectInstructions(files)
          ctx.projectInstructionPaths = files.map((f) => f.path)
          for (const fp of ctx.projectInstructionPaths) ctx.loadedInstructionDirs.add(fp.slice(0, fp.lastIndexOf('/')))
        } catch { ctx.projectInstructions = '' }
      }
      if (cfg.searchChats && deps.searchChats) {
        try {
          const lastUser = [...root.messages].reverse().find((m) => m.role === 'user')
          if (lastUser) {
            const found = deps.searchChats(lastUser.content, req.conversationId)
            if (found) ctx.projectInstructions = (ctx.projectInstructions ? ctx.projectInstructions + '\n\n' : '') + found
          }
        } catch { /* chat search is best-effort */ }
      }
      if (ctx.goal && ctx.goal.status === 'active') emit({ type: 'goal', goal: { ...ctx.goal } })
      {
        const hooks = ctx.effectiveHooks || deps.config().hooks
        if (hooks && hooks.length) {
          await runHooks(hooks, 'Setup', hookPayloadBase(root, req.runId))
          const ss = await runHooks(hooks, 'SessionStart', hookPayloadBase(root, req.runId))
          for (const w of ss.warnings) emit({ type: 'notice', level: 'warn', message: w })
          ctx.hookContext = ss.context
          for (const mm of ss.messages) emit({ type: 'notice', level: 'info', message: mm })
          if (cfg.projectMemory) await runHooks(hooks, 'InstructionsLoaded', { ...hookPayloadBase(root, req.runId), files: ctx.projectInstructionPaths || [] })
          const lastUser = [...root.messages].reverse().find((mm) => mm.role === 'user')
          if (lastUser) {
            const up = await runHooks(hooks, 'UserPromptSubmit', { ...hookPayloadBase(root, req.runId), prompt: lastUser.content })
            for (const w of up.warnings) emit({ type: 'notice', level: 'warn', message: w })
            for (const mm of up.messages) emit({ type: 'notice', level: 'info', message: mm })
          }
        }
      }
      if (root.planMode) emit({ type: 'mode', planMode: true })
      // Mods: point the host at this conversation, let prompt.submit hooks rewrite or drop the prompt,
      // collect prompt.compose sections, and open the turn.
      modsBridge.setSession(req.conversationId || '', req.cwd || '')
      {
        const lastUser = [...root.messages].reverse().find((m) => m.role === 'user')
        if (lastUser) {
          const sub = await modsBridge.promptSubmit(lastUser.content)
          if (sub.drop) promptDropped = true
          else if (typeof sub.text === 'string' && sub.text !== lastUser.content) lastUser.content = sub.text
        }
        try { ctx.modPromptSections = (await modsBridge.promptCompose(root.model || '')).map((s) => s.text) } catch { ctx.modPromptSections = [] }
        await modsBridge.turnStart({ text: lastUser ? lastUser.content : '', turnId: req.runId })
        if (lastUser) {
          const blocks: any[] = [{ type: 'text', text: lastUser.content }]
          for (const a of lastUser.attachments || []) if (a.kind === 'image') blocks.push({ type: 'image' })
          await modsBridge.sessionAppend({ door: 'prompt', message: { role: 'user', content: blocks } }, async () => ({ uuid: (lastUser as any).id || '' })).catch(() => undefined)
        }
      }
      const last = root.messages[root.messages.length - 1]
      if (last && last.role === 'user' && /^\/compact(\s|$)/.test(last.content.trim())) {
        if (req.team?.budget) throw new Error('Manual compaction uses an unmetered model call. Disable the team budget to compact.')
        root.messages.pop()
        const ok = await maybeCompact(root, true)
        if (ok) emit({ type: 'text', content: String(root.messages[0].content) })
        else emit({ type: 'notice', level: 'warn', message: 'Nothing to compact yet.' })
      } else if (promptDropped) {
        reason = 'stop'
      } else {
        if (req.team?.decompose && last?.role === 'user' && !ac.signal.aborted) await decomposeRequest(root, last.content)
        const r = await runLoop(root)
        reason = r.reason
        finalText = r.text || ''
      }
    } catch (e) {
      if (ac.signal.aborted) reason = 'aborted'
      else {
        reason = 'error'
        emit({ type: 'error', error: e instanceof Error ? e.message : String(e) })
      }
    } finally {
      try {
        const hooks = ctx.effectiveHooks || deps.config().hooks
        if (hooks && hooks.length) {
          if (reason === 'error' || reason === 'aborted') await runHooks(hooks, 'StopFailure', { ...hookPayloadBase(root, req.runId), reason })
          const st = await runHooks(hooks, 'Stop', hookPayloadBase(root, req.runId))
          for (const w of st.warnings) emit({ type: 'notice', level: 'warn', message: w })
          for (const mm of st.messages) emit({ type: 'notice', level: 'info', message: mm })
          if (reason === 'stop' || reason === 'max_steps') await runHooks(hooks, 'SessionEnd', { ...hookPayloadBase(root, req.runId), reason })
        }
      } catch { /* hooks never crash the run */ }
      try { deps.buddy?.({ event: reason === 'error' ? 'run_error' : 'run_finished', sessionId: req.runId, title: 'Code session ' + reason, status: reason, time: new Date().toISOString() }) } catch { /* ignore */ }
      // Even error, abort and step-limit exits must not overtake a worker's terminal event.
      ctx.closing = true
      const workflows = [...ctx.bgJobs]
      for (const job of workflows) job.stop()
      const outstanding = [...ctx.handles.values()].filter(h => h.status === 'running')
      for (const h of outstanding) h.inst.controller.abort()
      await Promise.allSettled([...outstanding, ...workflows].map(h => h.promise))
      root.ended = true
      emit({ type: 'done', reason })
      // Mods hear the turn is complete after 'done': the renderer has persisted the final text by then,
      // so a mod that forks the conversation (next-steps, handoff) sees the finished turn.
      await modsBridge.turnComplete({ answer: finalText, durationMs: Date.now() - runStartedAt, isAborted: ac.signal.aborted, turnId: req.runId, reason: reason === 'aborted' ? 'aborted' : reason === 'error' ? 'error' : 'answer', messages: root.messages }).catch(() => undefined)
      // Extract durable memories from this run (Settings → Your Nimbus toggle).
      if (root.isRoot && !req.team?.budget) void maybeGenerateMemory(root).catch(() => undefined)
      // stop anything still running (background agents) now that the run is over
      ac.abort()
    }
  })()
  return { runId: req.runId, ctx, abort: () => ac.abort(), done }
}
