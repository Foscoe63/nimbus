// Registry of active agent runs + interaction brokers. Electron-free: the main process wires it to IPC.
import type { AgentEvent, AgentRunRequest } from '../../shared/types'
import { Broker, BackgroundRegistry, type AgentDeps, type PermissionDecision, type PlanDecision } from './types'
import { startAgentRun, type AgentRun } from './run'
import { deliverMessage } from './subagents'
import { oneShot } from './oneshot'
import type { QuestionRequest } from '../../shared/types'

function elicitationToQuestions(serverName: string, params: any, makeId: (p: string) => string, runId: string): QuestionRequest {
  const qs: QuestionRequest['questions'] = []
  if (params && params.mode === 'url') {
    qs.push({
      question: String(params.message || ('Open this page to continue on ' + serverName + ': ' + (params.url || ''))),
      header: 'External',
      options: [ { label: 'Done', description: 'I have completed the step at ' + String(params.url || '') }, { label: 'Cancel', description: 'Cancel this' } ],
      multiSelect: false
    })
  } else {
    const props = (params && params.requestedSchema && params.requestedSchema.properties) || {}
    const entries = Object.entries(props)
    if (!entries.length) qs.push({ question: String((params && params.message) || ('Input needed by ' + serverName)), header: 'Input', options: [{ label: 'OK', description: 'Proceed' }], multiSelect: false })
    for (const [field, raw] of entries) {
      const f: any = raw || {}
      const label = String(f.title || f.description || field)
      const options = Array.isArray(f.enum) && f.enum.length
        ? f.enum.map((v: any) => ({ label: String(v), description: '' }))
        : f.type === 'boolean'
          ? [{ label: 'Yes', description: '' }, { label: 'No', description: '' }]
          : [{ label: 'Yes', description: 'Use this' }, { label: 'No', description: 'Use a different value (type it in Other)' }]
      qs.push({ question: label, header: String(field).slice(0, 24), options, multiSelect: false })
    }
  }
  return { id: makeId('elic_'), runId, questions: qs.slice(0, 4) }
}

export type HostDeps = Omit<AgentDeps, 'askPermission' | 'askQuestion' | 'askPlan' | 'tasks' | 'notifications' | 'routinesHost'> & { routinesHost?: AgentDeps['routinesHost'] }

export class AgentHost {
  readonly runs = new Map<string, AgentRun>()
  readonly tasks = new BackgroundRegistry()
  readonly notifHistory: import('./types').NotificationRecord[] = []
  private permissions = new Broker<PermissionDecision>()
  private questions = new Broker<Record<string, string> | null>()
  private plans = new Broker<PlanDecision>()
  /** notified when the number of active runs changes (keep-awake) */
  onActiveChange?: (count: number) => void

  constructor(private base: HostDeps) {}

  private deps(overrides?: Partial<AgentDeps>): AgentDeps {
    return {
      ...this.base,
      // one hidden browser window per run (closed when the run ends)
      browser: this.base.browser || (typeof (globalThis as any).__nimbusMakeBrowser === 'function' ? (globalThis as any).__nimbusMakeBrowser() : undefined),
      tasks: this.tasks,
      notifications: {
        push: (title, body) => {
          this.notifHistory.unshift({ title, body, at: Date.now() })
          if (this.notifHistory.length > 50) this.notifHistory.length = 50
          this.base.notifyPush?.(title, body)
        },
        list: () => this.notifHistory.map((n) => ({ ...n }))
      },
      askPermission: (req, signal) => this.permissions.ask(req.id, signal, 'deny'),
      askQuestion: (req, signal) => this.questions.ask(req.id, signal, null),
      askPlan: (req, signal) => this.plans.ask(req.id, signal, { decision: 'reject', feedback: 'Cancelled' }),
      ...(overrides || {})
    }
  }

  /** Runs to completion; events are delivered through `emit`. Optional deps overrides are used for headless/linked runs. */
  async start(req: AgentRunRequest, emit: (e: AgentEvent) => void, overrides?: Partial<AgentDeps>): Promise<void> {
    const enabledMap = this.base.config().providersEnabled
    if (enabledMap && enabledMap[req.providerId] === false) {
      emit({ type: 'error', error: 'This provider is turned off (Settings → Providers). Pick another model to continue.' })
      emit({ type: 'done', reason: 'error' })
      return
    }
    const deps = this.deps(overrides)
    const scope = deps.mcp.forRun?.(req.runId)
    if (scope) deps.mcp = scope
    let run: AgentRun
    try { run = startAgentRun(req, deps, emit) } catch (error) { scope?.dispose(); throw error }
    const callbacks = new AbortController()
    const dispose = (): void => {
      callbacks.abort()
      scope?.dispose()
    }
    if (scope) scope.elicitationHandler = async (_serverName: string, params: any, origin?: AbortSignal) => {
      const signal = origin ? AbortSignal.any([callbacks.signal, origin]) : callbacks.signal
      const reqQ = elicitationToQuestions(_serverName, params, (p) => p + Math.random().toString(36).slice(2, 10), req.runId)
      const pending = deps.askQuestion(reqQ, signal)
      emit({ type: 'question', request: reqQ })
      const answers = await pending
      if (!answers) return { action: 'decline' }
      const content: Record<string, string> = {}
      const props = (params && params.requestedSchema && params.requestedSchema.properties) || {}
      const fields = Object.keys(props)
      if (params && params.mode === 'url') {
        content.confirmed = answers[reqQ.questions[0].question] || ''
      } else {
        reqQ.questions.forEach((q, i) => { const f = fields[i]; if (f) content[f] = answers[q.question] ?? '' })
      }
      return { action: 'accept', content }
    }
    if (scope) scope.samplingHandler = async (_serverName: string, params: any, origin?: AbortSignal) => {
      const signal = origin ? AbortSignal.any([callbacks.signal, origin]) : callbacks.signal
      if (req.team?.budget) throw new Error('MCP sampling is unavailable during a budgeted run.')
      const root = run.ctx.root
      const msgs = ((params && params.messages) || []).map((m: any) => ({
        role: m.role === 'assistant' ? 'assistant' as const : 'user' as const,
        content: typeof m.content === 'string' ? m.content : ((Array.isArray(m.content) ? m.content : [m.content]).filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n'))
      }))
      const { providerId, model, baseURL, apiKey } = root
      const r = await oneShot({ providerId, model, baseURL, apiKey, signal }, String((params && params.systemPrompt) || ''), msgs.length ? msgs : [{ role: 'user' as const, content: 'Respond.' }])
      return { text: r.text, model: root.model }
    }
    if (scope) scope.onTaskNotice = (message: string) => emit({ type: 'notice', level: 'info', message })
    if (run.ctx.abort.signal.aborted) dispose()
    else run.ctx.abort.signal.addEventListener('abort', dispose, { once: true })
    this.runs.set(req.runId, run)
    this.onActiveChange?.(this.runs.size)
    try {
      await run.done
    } finally {
      run.ctx.abort.signal.removeEventListener('abort', dispose)
      dispose()
      try { run.ctx.deps.browser?.close() } catch { /* ignore */ }
      this.runs.delete(req.runId)
      this.onActiveChange?.(this.runs.size)
    }
  }

  abort(runId: string): void {
    this.runs.get(runId)?.abort()
  }
  abortAll(): void {
    for (const r of this.runs.values()) r.abort()
  }
  respondPermission(id: string, d: PermissionDecision): boolean {
    return this.permissions.respond(id, d)
  }
  respondQuestion(id: string, answers: Record<string, string> | null): boolean {
    return this.questions.respond(id, answers)
  }
  respondPlan(id: string, decision: 'approve' | 'approve-auto' | 'reject', feedback?: string): boolean {
    return this.plans.respond(id, { decision, feedback })
  }
  setPlanMode(runId: string, on: boolean): void {
    const run = this.runs.get(runId)
    if (!run) return
    const root = run.ctx.root
    if (root.planMode === on) return
    root.planMode = on
    root.emit({ type: 'mode', planMode: on })
  }
  stopTask(runId: string, taskId: string): void {
    const t = this.tasks.get(taskId, runId)
    if (t) {
      if (t.status === 'running') t.stop()
      return
    }
    const run = this.runs.get(runId)
    if (!run) return
    const h = run.ctx.handles.get(taskId)
    if (h && (h.status === 'running' || h.status === 'background')) {
      try { h.inst.controller.abort() } catch { /* already gone */ }
      return
    }
    const stop = run.ctx.stopCallbacks.get(taskId)
    if (stop) {
      try { stop() } catch { /* already gone */ }
    }
  }
  async sendToAgent(runId: string, to: string, message: string): Promise<void> {
    const run = this.runs.get(runId)
    if (!run) return
    await deliverMessage(run.ctx, null, to, message)
  }
  /** Deliver a scheduled prompt to a live run. Returns false if that run is not active. */
  injectPrompt(runId: string, text: string): boolean {
    const run = this.runs.get(runId)
    if (!run || run.ctx.root.ended) return false
    run.ctx.root.push(text)
    return true
  }
  shutdown(): void {
    this.abortAll()
    this.tasks.stopAll()
  }
}

