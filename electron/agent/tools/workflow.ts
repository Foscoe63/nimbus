import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { AgentInstance, Tool, ToolResult } from '../instance'
import { spawnNodeScript } from '../../services/nodeRunner'
import { launchAgent } from '../subagents'
import { waitForWorker } from '../teamRuntime'
import { childEnv, expandHome } from '../env'
import { truncateMiddle } from './util'
import { RUNNER_SOURCE } from './workflowRunner'
import { journalKey, loadJournal, saveJournal, workspaceRevision } from '../workflowJournal'
import type { BgTask } from '../types'

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000

function resolveScript(inst: AgentInstance, input: Record<string, any>): { source?: string; error?: string } {
  if (input.scriptPath) {
    const p = path.resolve(inst.cwd, expandHome(String(input.scriptPath)))
    try { return { source: fs.readFileSync(p, 'utf8') } } catch { return { error: 'Cannot read scriptPath ' + p } }
  }
  if (typeof input.script === 'string' && input.script.trim()) return { source: input.script }
  if (input.name) {
    const name = String(input.name).replace(/\.mjs$/, '')
    for (const dir of [path.join(inst.cwd, '.nimbus', 'workflows'), path.join(os.homedir(), '.nimbus', 'workflows')]) {
      const p = path.join(dir, name + '.mjs')
      try { return { source: fs.readFileSync(p, 'utf8') } } catch { /* next */ }
    }
    return { error: 'Workflow "' + name + '" not found in <cwd>/.nimbus/workflows or ~/.nimbus/workflows.' }
  }
  return { error: 'Provide one of: script (inline), scriptPath, or name.' }
}

/** Run one workflow child process to completion. Agent requests from the script are dispatched concurrently. */
async function runWorkflow(inst: AgentInstance, input: Record<string, any>, h: { id: string; progress(o: string): void }, controller: AbortController): Promise<ToolResult> {
  const journalDir: string | undefined = inst.ctx.deps.workflowJournalDir
  if (input.resumeFromRunId && !journalDir) return { output: 'Workflow resume is not available (no journal directory configured).', isError: true }
  const previous = journalDir && input.resumeFromRunId ? loadJournal(journalDir, String(input.resumeFromRunId)) : {}
  const pending = new Set<Promise<void>>()
  const resolved = resolveScript(inst, input)
  if (resolved.error || !resolved.source) return { output: resolved.error || 'No script source.', isError: true }
  if (controller.signal.aborted) return { output: 'Workflow aborted.', isError: true }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-wf-'))
  const runnerPath = path.join(tmpDir, 'runner.mjs')
  const scriptPath = path.join(tmpDir, 'script.mjs')
  let child: ChildProcess | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    fs.writeFileSync(runnerPath, RUNNER_SOURCE)
    fs.writeFileSync(scriptPath, resolved.source)
    const argsJson = JSON.stringify(input.args ?? null)
    child = spawnNodeScript(runnerPath, [scriptPath, argsJson], {
      cwd: inst.cwd,
      env: childEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true
    })
    const timeout = Math.min(Math.max(Number(input.timeoutMs) || DEFAULT_TIMEOUT_MS, 1000), 30 * 60 * 1000)
    const killChild = (): void => { try { if (child && child.pid) process.kill(-child.pid, 'SIGKILL') } catch { try { child?.kill('SIGKILL') } catch { /* gone */ } } }
    // Writes after the child exits (e.g. a late aborted agent result) must never crash the main process.
    child.stdin?.on('error', () => { /* child gone */ })
    child.stdout?.on('error', () => { /* ignore */ })
    child.stderr?.on('error', () => { /* ignore */ })
    onAbort = (): void => { killChild(); controller.abort() }
    controller.signal.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(onAbort, timeout)
    let stderr = ''
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
    let buffer = ''
    let phase = ''
    const writeChild = (obj: Record<string, unknown>): void => {
      try { if (child && child.stdin && !child.stdin.destroyed) child.stdin.write(JSON.stringify(obj) + '\n') } catch { /* child gone */ }
    }
    // Each agent request runs independently so parallel() in the workflow script is truly concurrent.
    const handleAgent = async (m: any): Promise<void> => {
      const opts = m.opts || {}
      const label = String(opts.description || opts.label || String(m.prompt).slice(0, 40))
      const phaseAtLaunch = phase || undefined
      const base = {
        description: label, prompt: String(m.prompt || ''), subagent_type: opts.agentType || opts.subagent_type,
        model: opts.model, complexity: opts.complexity, model_options: opts.model_options, budget: opts.budget,
        effort: opts.effort, isolation: opts.isolation, name: opts.name, team_name: opts.team_name, mode: opts.mode
      }
      const reply = (result: string, isError = false): void => writeChild({ type: 'agent-result', id: m.id, result, isError })
      h.progress('Running agent: ' + label.slice(0, 60))
      try {
        let key: string | undefined
        let revision: string | undefined
        const launch = await launchAgent(inst, base, h, {
          callId: h.id, phase: phaseAtLaunch, signal: controller.signal, workflow: true,
          reuse: async resolvedAgent => {
            // Forks depend on the live parent transcript. Isolated workers also have
            // workspaces whose lifetime and contents cannot be inferred from cwd.
            if (!journalDir || opts.name || opts.team_name || opts.fresh || input.fresh || opts.isolation || resolvedAgent.def.name === 'fork' || resolvedAgent.cwd !== inst.cwd) return
            revision = await workspaceRevision(inst.cwd)
            if (!revision || controller.signal.aborted) return
            key = journalKey({
              version: 3, team: inst.ctx.req.team, budget: opts.budget, phase: phaseAtLaunch, label, ...resolvedAgent, isolation: opts.isolation || 'local',
              provider: inst.providerId, endpoint: inst.baseURL, effort: opts.effort || inst.effort,
              conversation: inst.ctx.req.conversationId, tools: inst.ctx.req.tools, instructions: inst.ctx.projectInstructions,
              permissions: [inst.policy.mode, inst.policy.dontAsk, inst.policy.acceptEdits, inst.bypass],
              revision, source: resolved.source, args: input.args, inputRevision: opts.inputRevision ?? input.inputRevision
            })
            const cached = previous[key]
            if (cached?.reason !== 'stop' || cached.key !== key || typeof cached.result !== 'string') return
            const id = inst.ctx.newId('ag_')
            const executionId = inst.ctx.newId('exec_')
            inst.emit({ type: 'subagent_start', id, executionId, acceptsMessages: false, callId: h.id, agentType: resolvedAgent.def.name, description: label, phase: phaseAtLaunch, model: resolvedAgent.model, background: false, startedAt: Date.now() })
            inst.emit({ type: 'notice', level: 'info', message: 'Workflow agent resumed (cached): ' + label })
            inst.emit({ type: 'subagent_done', id, executionId, reason: 'stop', status: 'done', result: cached.result, durationMs: 0, toolCount: 0, inputTokens: 0, outputTokens: 0 })
            return { output: cached.result }
          }
        })
        if ('output' in launch) return reply(launch.output, launch.isError)
        const clear = waitForWorker(inst, launch.id)
        try { await launch.promise } finally { clear() }
        if (launch.reason !== 'stop') return reply('Agent ' + launch.reason + ': ' + launch.result, true)
        if (key && journalDir && revision && revision === await workspaceRevision(inst.cwd) && !controller.signal.aborted) {
          const journal = loadJournal(journalDir, inst.ctx.req.runId)
          journal[key] = { key, label, prompt: base.prompt, reason: 'stop', result: launch.result, at: Date.now() }
          saveJournal(journalDir, inst.ctx.req.runId, journal)
        }
        reply(launch.result)
      } catch (e) {
        writeChild({ type: 'agent-result', id: m.id, result: 'Workflow agent failed: ' + (e instanceof Error ? e.message : String(e)), isError: true })
      }
    }
    const finish = await new Promise<{ result?: unknown; error?: string }>((resolve) => {
      let settled = false
      const done = (v: { result?: unknown; error?: string }): void => { if (!settled) { settled = true; resolve(v) } }
      child!.on('close', (code) => done({ error: controller.signal.aborted ? 'Workflow aborted.' : (stderr || 'Workflow process exited with code ' + code).split('\n').filter(Boolean).slice(-3).join(' | ') }))
      child!.on('error', (e) => done({ error: e.message }))
      child!.stdout?.on('data', (d: Buffer) => {
        buffer += d.toString('utf8')
        let nl: number
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim(); buffer = buffer.slice(nl + 1)
          if (!line) continue
          let m: any
          try { m = JSON.parse(line) } catch { continue }
          if (m.type === 'done') { if (timer) clearTimeout(timer); done({ result: m.result }); break }
          if (m.type === 'event') { inst.emit(m.event); continue }
          if (m.type === 'phase') {
            phase = String(m.title || '')
            h.progress('Phase: ' + phase.slice(0, 80))
            inst.emit({ type: 'workflow_phase', id: h.id, title: phase })
            continue
          }
          if (m.type === 'log') { inst.emit({ type: 'notice', level: 'info', message: String(m.message ?? '') }); continue }
          if (m.type === 'agent' && !settled) {
            const job = handleAgent(m)
            pending.add(job)
            void job.finally(() => pending.delete(job))
          }
        }
      })
    })
    if (timer) clearTimeout(timer)
    if (onAbort) controller.signal.removeEventListener('abort', onAbort)
    if (finish.error) return { output: controller.signal.aborted ? 'Workflow aborted.' : 'Workflow failed: ' + finish.error, isError: true }
    const value = finish.result
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    return { output: truncateMiddle(text === undefined ? '(workflow returned no value)' : text) }
  } catch (e) {
    return { output: 'Workflow failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) controller.signal.removeEventListener('abort', onAbort)
    try { if (child && child.exitCode === null) child.kill('SIGKILL') } catch { /* gone */ }
    // Stop any agent the script started but did not await.
    controller.abort()
    await Promise.allSettled(pending)
    // Detached descendants may still be finalizing after their fork returned.
    const owned = Array.from(inst.ctx.handles.values()).filter(agent => agent.workflowSignal === controller.signal)
    await Promise.allSettled(owned.map(agent => agent.promise))
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

export const Workflow: Tool = {
  name: 'Workflow',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () =>
    'Run a workflow script: a small JavaScript async function body orchestrating subagents in a child Node process (10 min timeout). Use top-level await and return the result. Globals: ' +
    'agent(prompt, opts?) -> Promise<string> (opts: agentType, model (auto for complexity selection), complexity, model_options, budget (same fields as Agent), effort, isolation, description, name, team_name, mode, fresh, inputRevision); use fresh:true for verification. Only explicit resumeFromRunId may reuse matching completed answers; ' +
    'parallel(thunks, opts?) (cap 4, failures become null unless {throwOnError:true}); phase(title); log(msg); args. ' +
    'Set run_in_background:true for a task id (TaskGet/TaskStop). Source: script, scriptPath (.mjs), or name in .nimbus/workflows/<name>.mjs. Each agent() streams as a subagent card. Example: phase(\'review\'); const rs = await parallel([async () => agent(\'review security\', {agentType:\'general-purpose\'}), async () => agent(\'review tests\')]); return rs.join(\'\\n---\\n\')',
  schema: {
    type: 'object',
    properties: {
      script: { type: 'string', description: 'Inline workflow script (async function body)' },
      scriptPath: { type: 'string', description: 'Path to a .mjs workflow file' },
      name: { type: 'string', description: 'Named workflow in .nimbus/workflows' },
      description: { type: 'string' },
      title: { type: 'string' },
      args: { description: 'Passed to the script as the args global (any JSON value)' },
      resumeFromRunId: { type: 'string' },
      fresh: { type: 'boolean', description: 'Never reuse or cache verification results' },
      inputRevision: { type: 'string', description: 'Revision of external inputs for explicit resume' },
      run_in_background: { type: 'boolean', description: 'Return a task id immediately and deliver the result on a later turn' },
      timeoutMs: { type: 'number' }
    }
  },
  async run(inst, input, h) {
    const controller = new AbortController()
    let abortedByCaller = false
    const onOuter = (): void => { abortedByCaller = true; controller.abort() }
    if (inst.signal.aborted) onOuter()
    else inst.signal.addEventListener('abort', onOuter, { once: true })
    const stop = (): void => { abortedByCaller = true; controller.abort() }
    inst.ctx.stopCallbacks.set(h.id, stop)
    const cleanup = (): void => {
      inst.signal.removeEventListener('abort', onOuter)
      if (inst.ctx.stopCallbacks.get(h.id) === stop) inst.ctx.stopCallbacks.delete(h.id)
    }
    const description = String(input.description || input.title || input.name || 'Dynamic workflow')
    if (input.run_in_background) {
      const id = h.id
      const startedAt = Date.now()
      let status: BgTask['status'] = 'running'
      let resultText = ''
      let progressText = ''
      let endedAt: number | undefined
      const task: BgTask = {
        id,
        kind: 'workflow',
        description,
        get status(): BgTask['status'] { return status },
        get output(): string { return resultText || progressText || '(workflow still running)' },
        startedAt,
        get endedAt(): number | undefined { return endedAt },
        ownerRunId: inst.ctx.req.runId,
        stop: () => stop()
      }
      inst.ctx.deps.tasks.add(task)
      const job = { description, running: (): boolean => status === 'running', stop, promise: Promise.resolve() }
      inst.ctx.bgJobs.add(job)
      // The Workflow call already returned its task id: keep progress on the background task, not on the finished tool call.
      const bgH = { id: h.id, progress: (o: string): void => { progressText = o } }
      job.promise = runWorkflow(inst, input, bgH, controller).then((res) => {
        status = res.isError ? (abortedByCaller ? 'stopped' : 'error') : 'done'
        resultText = res.output
        endedAt = Date.now()
        inst.ctx.bgJobs.delete(job)
        const target = inst.ended ? inst.ctx.root : inst
        const label = 'Background workflow "' + description + '" ' + (status === 'done' ? 'finished' : status)
        const head = '[Background workflow ' + id + ' (' + description + ') ' + (status === 'done' ? 'finished' : status) + '.]'
        target.push(head + '\n' + res.output)
        inst.ctx.emitRoot({ type: 'notice', level: status === 'done' ? 'info' : 'warn', message: label })
        try { inst.ctx.deps.notify?.('Background workflow ' + (status === 'done' ? 'finished' : status), description) } catch { /* optional */ }
        inst.emit({ type: 'workflow_done', id, status: status === 'done' ? 'done' : status === 'stopped' ? 'stopped' : 'error', result: res.output })
      }).catch((e) => {
        status = 'error'
        resultText = 'Workflow failed: ' + (e instanceof Error ? e.message : String(e))
        endedAt = Date.now()
        inst.ctx.bgJobs.delete(job)
        const target = inst.ended ? inst.ctx.root : inst
        target.push('[Background workflow ' + id + ' (' + description + ') failed.]\n' + resultText)
        inst.ctx.emitRoot({ type: 'notice', level: 'warn', message: 'Background workflow "' + description + '" failed' })
        inst.emit({ type: 'workflow_done', id, status: 'error', result: resultText })
      }).finally(cleanup)
      return { output: 'Started workflow in the background: id ' + id + '. It works independently; you will be told when it finishes (result arrives on a later turn). Use TaskGet("' + id + '") to check progress, TaskStop to cancel.' }
    }
    try {
      return await runWorkflow(inst, input, h, controller)
    } finally {
      cleanup()
    }
  }
}
