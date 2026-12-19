import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { AgentInstance, Tool, ToolResult } from '../instance'
import { spawnNodeScript } from '../../services/nodeRunner'
import { spawnAgent } from '../subagents'
import { childEnv, expandHome } from '../env'
import { truncateMiddle } from './util'
import { RUNNER_SOURCE } from './workflowRunner'
import { journalKey, loadJournal, saveJournal } from '../workflowJournal'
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
  let journal: Record<string, any> = {}
  if (input.resumeFromRunId) {
    if (!journalDir) return { output: 'Workflow resume is not available (no journal directory configured).', isError: true }
    journal = loadJournal(journalDir, String(input.resumeFromRunId))
  } else if (journalDir) {
    journal = loadJournal(journalDir, inst.ctx.req.runId)
  }
  const saveJournalNow = (): void => { if (journalDir && !input.resumeFromRunId) saveJournal(journalDir, inst.ctx.req.runId, journal) }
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
      const jkey = journalKey(label, String(m.prompt || ''), opts.agentType || opts.subagent_type, opts.model)
      const cached = journal[jkey]
      const base = {
        description: label,
        prompt: String(m.prompt || ''),
        subagent_type: opts.agentType || opts.subagent_type,
        model: opts.model,
        effort: opts.effort,
        isolation: opts.isolation,
        name: opts.name,
        team_name: opts.team_name,
        mode: opts.mode
      }
      if (cached && typeof cached.result === 'string') {
        const cid = inst.ctx.newId('ag_')
        inst.emit({ type: 'subagent_start', id: cid, callId: h.id, agentType: String(opts.agentType || 'general-purpose'), description: label, name: opts.name ? String(opts.name) : undefined, team: opts.team_name ? String(opts.team_name) : undefined, phase: phase || undefined, model: opts.model || inst.model, background: false, startedAt: Date.now() })
        inst.emit({ type: 'notice', level: 'info', message: 'Workflow agent resumed (cached): ' + label })
        inst.emit({ type: 'subagent_done', id: cid, status: 'done', result: cached.result, durationMs: 0, toolCount: 0, inputTokens: 0, outputTokens: 0 })
        writeChild({ type: 'agent-result', id: m.id, result: cached.result, isError: false })
        return
      }
      h.progress('Running agent: ' + String(opts.description || m.prompt).slice(0, 60))
      try {
        const res = await spawnAgent(inst, base, h, { callId: h.id, phase: phase || undefined, signal: controller.signal })
        if (!res.isError) {
          journal[jkey] = { key: jkey, label, prompt: String(m.prompt || ''), result: res.output, at: Date.now() }
          saveJournalNow()
        }
        writeChild({ type: 'agent-result', id: m.id, result: res.output, isError: Boolean(res.isError) })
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
          if (m.type === 'agent') { void handleAgent(m); continue }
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
    'Run a workflow script: a small JavaScript program orchestrating subagents in an isolated child Node process (10 min timeout). ' +
    'The script is an async function body: use top-level await and a final return for the result value. Available globals: ' +
    'agent(prompt, opts?) -> Promise<string> launches a subagent (opts: agentType, model, effort, isolation, description, name, team_name, mode) and resolves with its final message; ' +
    'parallel(thunks, opts?) runs thunks concurrently (cap 4; failures become null unless {throwOnError:true}); ' +
    'phase(title) starts a named phase (shown on the workflow card and attached to the agents that start in it); log(msg) writes a notice; args is the args you passed. ' +
    'Set run_in_background:true to get a task id back immediately and receive the result when it finishes (check with TaskGet, stop with TaskStop). ' +
    'Source: inline script text, scriptPath to a .mjs file, or name (looked up in .nimbus/workflows/<name>.mjs, project then user). ' +
    'Each agent() call streams into the UI as a subagent card inside this tool call. The returned value becomes the tool result. Example: phase(\'review\'); const rs = await parallel([async () => agent(\'review security\', {agentType:\'general-purpose\'}), async () => agent(\'review tests\')]); return rs.join(\'\\n---\\n\')',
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
      const job = { description, running: (): boolean => status === 'running' }
      inst.ctx.bgJobs.add(job)
      // The Workflow call already returned its task id: keep progress on the background task, not on the finished tool call.
      const bgH = { id: h.id, progress: (o: string): void => { progressText = o } }
      void runWorkflow(inst, input, bgH, controller).then((res) => {
        status = res.isError ? (abortedByCaller ? 'stopped' : 'error') : 'done'
        resultText = res.output
        endedAt = Date.now()
        inst.ctx.bgJobs.delete(job)
        const target = inst.ended ? inst.ctx.root : inst
        const label = 'Background workflow "' + description + '" ' + (status === 'done' ? 'finished' : status)
        const head = '[Background workflow ' + id + ' (' + description + ') ' + (status === 'done' ? 'finished' : status) + '.]'
        target.push(head + '\n' + res.output)
        inst.ctx.emitRoot({ type: 'notice', level: status === 'done' ? 'info' : 'warn', message: label })
        inst.ctx.deps.notify?.('Background workflow ' + (status === 'done' ? 'finished' : status), description)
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
