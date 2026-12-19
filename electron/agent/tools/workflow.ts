import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ChildProcess } from 'child_process'
import type { AgentInstance, Tool } from '../instance'
import { spawnNodeScript } from '../../services/nodeRunner'
import { spawnAgent } from '../subagents'
import { childEnv, expandHome } from '../env'
import { truncateMiddle } from './util'
import { RUNNER_SOURCE } from './workflowRunner'
import { journalKey, loadJournal, saveJournal } from '../workflowJournal'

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

export const Workflow: Tool = {
  name: 'Workflow',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () =>
    'Run a workflow script: a small JavaScript program orchestrating subagents in an isolated child Node process (10 min timeout). ' +
    'The script is an async function body: use top-level await and a final return for the result value. Available globals: ' +
    'agent(prompt, opts?) -> Promise<string> launches a subagent (opts: agentType, model, effort, isolation, description, name) and resolves with its final message; ' +
    'parallel(thunks, opts?) runs thunks concurrently (cap 4; failures become null unless {throwOnError:true}); ' +
    'phase(title) marks a phase (shown as a notice); log(msg) writes a notice; args is the args you passed. ' +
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
      timeoutMs: { type: 'number' }
    }
  },
  async run(inst, input, h) {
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
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-wf-'))
    const runnerPath = path.join(tmpDir, 'runner.mjs')
    const scriptPath = path.join(tmpDir, 'script.mjs')
    let child: ChildProcess | null = null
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
      const onAbort = (): void => { try { if (child && child.pid) process.kill(-child.pid, 'SIGKILL') } catch { try { child?.kill('SIGKILL') } catch { /* gone */ } } }
      inst.signal.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(onAbort, timeout)
      let stderr = ''
      child.stderr?.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
      let buffer = ''
      const finish = await new Promise<{ result?: unknown; error?: string }>((resolve) => {
        let settled = false
        const done = (v: { result?: unknown; error?: string }) => { if (!settled) { settled = true; resolve(v) } }
        child!.on('close', (code) => done({ error: inst.signal.aborted ? 'Workflow aborted.' : (stderr || 'Workflow process exited with code ' + code).split('\n').filter(Boolean).slice(-3).join(' | ') }))
        child!.on('error', (e) => done({ error: e.message }))
        child!.stdout?.on('data', async (d: Buffer) => {
          buffer += d.toString('utf8')
          let nl: number
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl).trim(); buffer = buffer.slice(nl + 1)
            if (!line) continue
            let m: any
            try { m = JSON.parse(line) } catch { continue }
            if (m.type === 'done') { clearTimeout(timer); done({ result: m.result }); return }
            if (m.type === 'event') { inst.emit(m.event); continue }
            if (m.type === 'agent') {
              const opts = m.opts || {}
              const label = String(opts.description || opts.label || String(m.prompt).slice(0, 40))
              const jkey = journalKey(label, String(m.prompt || ''), opts.agentType || opts.subagent_type, opts.model)
              const cached = journal[jkey]
              if (cached && typeof cached.result === 'string') {
                const cid = inst.ctx.newId('ag_')
                inst.emit({ type: 'subagent_start', id: cid, agentType: String(opts.agentType || 'general-purpose'), description: label, model: opts.model || inst.model, background: false, startedAt: Date.now() })
                inst.emit({ type: 'notice', level: 'info', message: 'Workflow agent resumed (cached): ' + label })
                inst.emit({ type: 'subagent_done', id: cid, status: 'done', result: cached.result, durationMs: 0, toolCount: 0, inputTokens: 0, outputTokens: 0 })
                try { child!.stdin!.write(JSON.stringify({ type: 'agent-result', id: m.id, result: cached.result, isError: false }) + '\n') } catch { /* child gone */ }
                continue
              }
              h.progress('Running agent: ' + String(opts.description || m.prompt).slice(0, 60))
              const res = await spawnAgent(inst, {
                description: opts.description || String(m.prompt).slice(0, 40),
                prompt: String(m.prompt || ''),
                subagent_type: opts.agentType || opts.subagent_type,
                model: opts.model,
                effort: opts.effort,
                isolation: opts.isolation,
                name: opts.name,
                team_name: opts.team_name
              }, h)
              if (!res.isError) { journal[jkey] = { key: jkey, label, prompt: String(m.prompt || ''), result: res.output, at: Date.now() }; saveJournalNow() }
              try { child!.stdin!.write(JSON.stringify({ type: 'agent-result', id: m.id, result: res.output, isError: Boolean(res.isError) }) + '\n') } catch { /* child gone */ }
            }
          }
        })
      })
      clearTimeout(timer)
      inst.signal.removeEventListener('abort', onAbort)
      if (finish.error) return { output: 'Workflow failed: ' + finish.error, isError: true }
      const value = finish.result
      const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
      return { output: truncateMiddle(text === undefined ? '(workflow returned no value)' : text) }
    } catch (e) {
      return { output: 'Workflow failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
    } finally {
      try { if (child && child.exitCode === null) child.kill('SIGKILL') } catch { /* gone */ }
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}
