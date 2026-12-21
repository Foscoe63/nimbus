// Multi-agent orchestration tests: parallel subagents, workflow concurrency/phases, background agents, shared tasks, teams.
// Compiles the electron-free agent core and drives it against a local scripted OpenAI-compatible mock server.
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-agent-tests-'))
const tsc = path.join(root, 'node_modules', '.bin', 'tsc')
const files = ['electron/agent/run.ts', 'shared/defaults.ts', 'electron/agent/sideTranscript.ts']
execFileSync(tsc, [...files, '--ignoreConfig', '--module', 'commonjs', '--target', 'es2022', '--esModuleInterop', '--skipLibCheck', '--types', 'node', '--outDir', tmp + '/out'], { cwd: root, stdio: 'inherit' })
try { fs.symlinkSync(path.join(root, 'node_modules'), path.join(tmp, 'node_modules'), 'dir') } catch { /* exists */ }
const req = createRequire(import.meta.url)
const runMod = req(tmp + '/out/electron/agent/run.js')
const defaults = req(tmp + '/out/shared/defaults.js')
const perms = req(tmp + '/out/electron/agent/permissions.js')
const sideTranscriptMod = req(tmp + '/out/electron/agent/sideTranscript.js')
const sessTools = req(tmp + '/out/electron/agent/tools/sessions.js')
const hooksMod = req(tmp + '/out/electron/agent/hooks.js')

let fails = 0
const t = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) fails++ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------- scripted OpenAI-compatible mock provider ----------------
let callSeq = 0
const active = { now: 0, max: 0 }
const serverState = { childCalls: 0, workflowCalls: 0, toolCallsByMain: [], resumeFromRunId: undefined, sawTalkPing: false }
const sseText = (res, text) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: text } }] }) + '\n\n')
  res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
  res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 6 } }) + '\n\n')
  res.write('data: [DONE]\n\n')
  res.end()
}
const sseTools = (res, calls) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  calls.forEach((c, i) => {
    const id = c.id || ('call_' + (++callSeq))
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: i, id, type: 'function', function: { name: c.name, arguments: '' } }] } }] }) + '\n\n')
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: JSON.stringify(c.args || {}) } }] } }] }) + '\n\n')
  })
  res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\n')
  res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 6 } }) + '\n\n')
  res.write('data: [DONE]\n\n')
  res.end()
}

function decide(body) {
  const msgs = body.messages || []
  const sys = String(msgs.find((m) => m.role === 'system')?.content || '')
  const last = msgs[msgs.length - 1] || {}
  const lastUser = String([...msgs].reverse().find((m) => m.role === 'user')?.content || '')
  const allUser = msgs.filter((m) => m.role === 'user').map((m) => String(m.content || '')).join('\n')
  const toolText = msgs.filter((m) => m.role === 'tool').map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')).join('\n')
  const lastTool = last.role === 'tool' ? String(last.content || '') : ''
  const isChild = sys.includes('You are a worker agent spawned by the main Nimbus coding agent') || sys.includes("You are Nimbus's codebase exploration specialist")
  const isMain = sys.includes('You are Nimbus, an agentic coding assistant')
  const isFork = isMain && lastUser.includes('You are now a forked copy')

  if (isFork && lastUser.includes('JOIN_THIS')) return { delay: 120, text: 'ACTUAL_REPORT' }
  if (isFork && lastUser.includes('EARLY_PARENT')) {
    if (last.role === 'tool') return { text: 'EARLY_PARENT_DONE' }
    return { tool: [{ name: 'Agent', args: { description: 'delayed nested child', prompt: 'LATE_CHILD', run_in_background: true } }] }
  }
  if (isFork) {
    if (lastUser.includes('FORK_TASK')) {
      if (lastTool.includes('FORK_CHILD_OK')) return { text: 'FORK_DONE' }
      return { tool: [{ name: 'Agent', args: { description: 'fork child', prompt: 'FORK_CHILD', subagent_type: 'Explore' } }] }
    }
  }
  if (isChild) {
    serverState.childCalls++
    if (lastUser.includes('LATE_CHILD')) return { delay: 180, text: 'LATE_UNIQUE_REPORT' }
    if (lastUser.includes('HOOK_AGENT_TASK')) return { delay: 80, text: 'HOOK_AGENT_DONE' }
    if (lastUser.includes('SLOW_WF')) return { delay: 3000, text: 'SLOW_WF_OK' }
    if (lastUser.includes('SLOW_AGENT')) return { delay: 3000, text: 'SLOW_AGENT_OK' }
    if (lastUser.includes('FOLLOW_UP')) return { text: 'TALK_FOLLOWED' }
    if (lastUser.includes('TALK_TASK')) {
      if (last.role === 'user') return { tool: [{ name: 'SendMessage', args: { to: 'main', message: 'TALK_PING' } }] }
      return { text: 'TALK_DONE' }
    }
    if (lastUser.includes('TASK_BG')) return { delay: 200, text: 'RESULT_BG' }
    if (lastUser.includes('TASK_A')) return { delay: 500, text: 'RESULT_A' }
    if (lastUser.includes('TASK_B')) return { delay: 500, text: 'RESULT_B' }
    if (lastUser.includes('WF_A')) return { delay: 500, text: 'WRA' }
    if (lastUser.includes('WF_B')) return { delay: 500, text: 'WRB' }
    if (lastUser.includes('FORK_CHILD')) return { text: 'FORK_CHILD_OK' }
    if (lastUser.includes('DO_TASK')) {
      if (last.role === 'tool') return { text: 'WORKER_DONE' }
      return { tool: [{ name: 'TaskUpdate', args: { taskId: '1', owner: 'worker', status: 'in_progress' } }] }
    }
    return { text: 'CHILD_FALLBACK' }
  }
  if (isMain) {
    if (allUser.includes('NESTED_START')) {
      if (allUser.includes('LATE_UNIQUE_REPORT')) return { text: 'NESTED_COMPLETE' }
      if (last.role === 'tool' || allUser.includes('EARLY_PARENT_DONE')) return { text: 'NESTED_WAIT' }
      return { tool: [{ name: 'Agent', args: { description: 'short fork', prompt: 'EARLY_PARENT', subagent_type: 'fork' } }] }
    }
    if (allUser.includes('WF_JOIN')) {
      if (last.role === 'tool') return { text: 'JOIN_COMPLETE' }
      return { tool: [{ name: 'Workflow', args: { script: "return await agent('JOIN_THIS', {agentType:'fork'})" } }] }
    }
    if (allUser.includes('MULTI_START')) {
      if (toolText.includes('RESULT_A') && toolText.includes('RESULT_B')) return { text: 'MULTI_COMPLETE' }
      return { tool: [
        { name: 'Agent', args: { description: 'agent a', prompt: 'TASK_A', subagent_type: 'general-purpose' } },
        { name: 'Agent', args: { description: 'agent b', prompt: 'TASK_B', subagent_type: 'general-purpose' } }
      ] }
    }
    if (allUser.includes('BGW_STOP_START')) {
      if (toolText.includes('Stopped task')) return { text: 'BGW_STOP_COMPLETE' }
      if (last.role === 'tool' && /Started workflow in the background/.test(lastTool)) {
        const m = /id ([\w-]+)/.exec(lastTool)
        return { tool: [{ name: 'TaskStop', args: { task_id: m ? m[1] : '' } }] }
      }
      if (last.role === 'tool') return { text: 'BGW_STOP_COMPLETE' }
      return { tool: [{ name: 'Workflow', args: { description: 'slow bg workflow', run_in_background: true, script: "phase('S'); const r = await agent('SLOW_WF1'); return r" } }] }
    }
    if (allUser.includes('BGW_START')) {
      if (allUser.includes('BGF:WRA')) return { text: 'BGW_COMPLETE' }
      if (last.role === 'tool') return { text: 'BGW_WAIT' }
      return { tool: [{ name: 'Workflow', args: {
        description: 'bg workflow', run_in_background: true,
        script: "phase('B1'); const r = await agent('WF_A', {description:'wf a'}); return 'BGF:' + r"
      } }] }
    }
    if (allUser.includes('WF_RESUME_START')) {
      if (toolText.includes('WF:WRA') && toolText.includes('WRB')) return { text: 'WFR_COMPLETE' }
      return { tool: [{ name: 'Workflow', args: {
        description: 'workflow test', resumeFromRunId: serverState.resumeFromRunId,
        script: "phase('P1'); const rs = await parallel([async () => agent('WF_A', {description:'wf a'}), async () => agent('WF_B', {description:'wf b'})]); phase('P2'); return 'WF:' + rs.join('+')"
      } }] }
    }
    if (allUser.includes('WF_START')) {
      if (toolText.includes('WF:WRA') && toolText.includes('WRB')) return { text: 'WF_COMPLETE' }
      serverState.workflowCalls++
      return { tool: [{ name: 'Workflow', args: {
        description: 'workflow test',
        script: "phase('P1'); const rs = await parallel([async () => agent('WF_A', {description:'wf a'}), async () => agent('WF_B', {description:'wf b'})]); phase('P2'); return 'WF:' + rs.join('+')"
      } }] }
    }
    if (allUser.includes('HOOK_START')) {
      if (allUser.includes('HOOK_AGENT_DONE')) return { text: 'HOOK_COMPLETE' }
      if (last.role === 'tool') return { text: 'HOOK_WAIT' }
      return { tool: [{ name: 'TaskCreate', args: { subject: 'Hook task', description: 'trigger hook' } }] }
    }
    if (allUser.includes('WF_STOP_START')) {
      if (toolText.includes('Workflow aborted')) return { text: 'WF_STOP_COMPLETE' }
      return { tool: [{ name: 'Workflow', args: { description: 'slow workflow', script: "phase('S'); const r = await parallel([async () => agent('SLOW_WF1'), async () => agent('SLOW_WF2')]); return r.join(',')" } }] }
    }
    if (allUser.includes('STOP_AGENT_START')) {
      if (toolText.includes('stopped before it finished')) return { text: 'STOP_AGENT_COMPLETE' }
      if (last.role === 'tool') return { text: 'STOP_AGENT_WAIT' }
      return { tool: [{ name: 'Agent', args: { description: 'slow explore', prompt: 'SLOW_AGENT', subagent_type: 'Explore' } }] }
    }
    if (allUser.includes('MSG_START')) {
      if (allUser.includes('TALK_FOLLOWED')) return { text: 'MSG_COMPLETE' }
      if (allUser.includes('TALK_PING')) serverState.sawTalkPing = true
      if (toolText.includes('TALK_DONE') && !toolText.includes('resumed with your message')) return { tool: [{ name: 'SendMessage', args: { to: 'talker', message: 'FOLLOW_UP' } }] }
      if (last.role === 'tool') return { text: 'MSG_WAIT' }
      return { tool: [{ name: 'Agent', args: { description: 'talker', prompt: 'TALK_TASK', subagent_type: 'general-purpose', name: 'talker', team_name: 'alpha' } }] }
    }
    if (allUser.includes('BG_START')) {
      if (allUser.includes('RESULT_BG')) return { text: 'BG_COMPLETE' }
      if (last.role === 'tool') return { text: 'BG_WAIT' }
      return { tool: [{ name: 'Agent', args: { description: 'bg worker', prompt: 'TASK_BG', subagent_type: 'general-purpose', run_in_background: true } }] }
    }
    if (allUser.includes('FORK_START')) {
      if (allUser.includes('FORK_DONE')) return { text: 'FORK_COMPLETE' }
      if (last.role === 'tool') return { text: 'FORK_WAIT' }
      return { tool: [{ name: 'Agent', args: { description: 'fork worker', prompt: 'FORK_TASK', subagent_type: 'fork' } }] }
    }
    if (allUser.includes('TEAM_START')) {
      if (toolText.includes('Task #1 is now completed')) return { text: 'TEAM_COMPLETE' }
      if (toolText.includes('team=alpha') && toolText.includes('@worker')) return { tool: [{ name: 'TaskUpdate', args: { taskId: '1', status: 'completed' } }] }
      if (toolText.includes('WORKER_DONE')) return { tool: [{ name: 'ListAgents', args: {} }, { name: 'TaskList', args: {} }] }
      if (toolText.includes('Created task #1')) return { tool: [{ name: 'Agent', args: { description: 'worker', prompt: 'DO_TASK', subagent_type: 'general-purpose', name: 'worker', team_name: 'alpha' } }] }
      return { tool: [{ name: 'TaskCreate', args: { subject: 'Part one', description: 'first' } }] }
    }
    return { text: 'MAIN_FALLBACK' }
  }
  return { text: 'UNKNOWN_FALLBACK' }
}

const server = http.createServer((rq, rs) => {
  if (rq.method !== 'POST' || !rq.url.endsWith('/chat/completions')) { rs.writeHead(404); rs.end(); return }
  let raw = ''
  rq.on('data', (c) => { raw += c })
  rq.on('end', async () => {
    active.now++
    active.max = Math.max(active.max, active.now)
    try {
      const body = JSON.parse(raw || '{}')
      const plan = decide(body)
      if (plan.delay) await sleep(plan.delay)
      if (plan.tool) sseTools(rs, plan.tool)
      else sseText(rs, plan.text || '')
    } catch (e) {
      rs.writeHead(500, { 'content-type': 'application/json' })
      rs.end(JSON.stringify({ error: String(e) }))
    } finally {
      active.now--
    }
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const baseURL = 'http://127.0.0.1:' + port

// ---------------- minimal agent deps ----------------
const cfg = {
  allowedSites: [], autoMemory: false, useMemory: false, compactThreshold: 0.9, generateFromChats: false,
  memoryIncludeSensitive: false, searchChats: false, scheduledTaskNotify: false, worktreeLocation: 'inside',
  branchPrefix: 'nimbus', outputStyle: 'default', codeMode: false, summaryAndNextSteps: false, unrelatedTask: 'ignore',
  dynamicWorkflows: true, maxAgentSteps: 30, projectMemory: false, autoClassifier: false, hooks: [], sandbox: 'off',
  autoBestModel: false, rememberedPermissions: [], providersEnabled: { custom: true }, computerUse: false,
  iosSimulator: false, androidEmulator: false, artifacts: true, charts: true, createFiles: true,
  mcpToolPolicies: {}, disabledAgents: []
}
const mcp = {
  tools: () => [], call: async () => ({ text: '', isError: false }), listResources: async () => [], readResource: async () => '',
  listPrompts: () => [], getPrompt: async () => '', waitForServers: async () => [], refreshTools: async () => [],
  readResourceDir: async () => '', taskCheck: async () => ({ taskId: '', status: 'done' }),
  taskResumePolling: async () => ({ taskId: '', status: 'done' }), taskShowQuestion: () => ({ taskId: '', status: 'done' }),
  eventsFor: () => [], waitForEvent: async () => null
}
const scheduler = {
  createCron: () => ({ id: 'c', kind: 'cron', next: 0, prompt: '', recurring: true, durable: true }),
  createWakeup: () => ({ id: 'w', kind: 'wakeup', next: 0, prompt: '', recurring: false, durable: false }),
  delete: () => true, list: () => [], cancelWakeups: () => 0
}
const tasksMod = req(tmp + '/out/electron/agent/types.js')
const runDir = path.join(tmp, 'work')
fs.mkdirSync(runDir, { recursive: true })
fs.mkdirSync(path.join(tmp, 'agents'), { recursive: true })

function makeDeps() {
  const bg = new tasksMod.BackgroundRegistry()
  const notes = []
  const deps = {
    mcp, skills: { list: () => [], read: () => null }, config: () => cfg, listModels: async () => ['mock-model'],
    askPermission: async () => 'allow', askQuestion: async () => null, askPlan: async () => ({ decision: 'approve' }),
    memory: { list: () => [], add: (text) => ({ id: 'm1', text, createdAt: Date.now() }) },
    scheduler, tasks: bg, userAgentsDir: path.join(tmp, 'agents'),
    notifications: { push: (title, body) => notes.push({ title, body }), list: () => notes },
    homeDir: tmp, appDataDir: tmp, artifactsDir: path.join(tmp, 'artifacts'), toolOutputsDir: path.join(tmp, 'tool-outputs'),
    workflowJournalDir: path.join(tmp, 'workflows'), classifyRisky: async () => true
  }
  return { deps, bg, notes }
}

function startRun(prompt, extra = {}) {
  const { deps, bg, notes } = makeDeps()
  const events = []
  const runId = 'run-' + Math.random().toString(36).slice(2, 10)
  const reqObj = {
    runId, providerId: 'custom', model: 'mock-model',
    messages: [{ role: 'user', content: prompt, ts: Date.now(), id: 'u1' }],
    systemPrompt: '', cwd: runDir, permissionMode: 'auto', effort: 'low', maxSteps: 30,
    baseURL, apiKey: 'test', tools: { files: true, shell: true, browser: false, mcp: false },
    trustedFolders: [runDir], bypassPermissions: false, parallelAgents: true, ...extra
  }
  const run = runMod.startAgentRun(reqObj, deps, (e) => events.push(e))
  return { run, events, bg, notes, runId }
}
const waitDone = (ctx) => Promise.race([ctx.run.done, sleep(15000).then(() => { throw new Error('run timed out') })])
const finalText = (events) => events.filter((e) => e.type === 'text').map((e) => e.content).join('')
const flatten = (events) => events.flatMap((e) => e.type === 'subagent_event' && e.event ? [e, ...flatten([e.event])] : [e])
const dump = (events) => { if (!process.env.DEBUG_AGENT) return; console.log(JSON.stringify(events.map((e) => e.type === 'tool_call' ? { type: e.type, name: e.call.name, status: e.call.status, output: String(e.call.output || '').slice(0, 180) } : e.type === 'subagent_event' ? { type: e.type, id: e.id, inner: e.event.type } : e.type === 'notice' ? { type: e.type, message: e.message } : e.type === 'text' ? { type: e.type, content: e.content } : { type: e.type, id: e.id, callId: e.callId, parentId: e.parentId, phase: e.phase, title: e.title, reason: e.reason, status: e.status, agentType: e.agentType, name: e.name, result: String(e.result || '').slice(0, 120) }), null, 1)) }

// ---------------- 1. default config ----------------
t('default dynamicWorkflows is enabled (matches Claude Desktop default)', defaults.DEFAULT_CONFIG.code.dynamicWorkflows === true)
t('default parallelAgents pool cap is 4', req(tmp + '/out/electron/agent/instance.js').MAX_PARALLEL_AGENTS === 4)

// ---------------- 2. two general-purpose agents in one turn run concurrently ----------------
{
  active.max = 0
  const began = Date.now()
  const ctx = startRun('MULTI_START')
  await waitDone(ctx)
  const ms = Date.now() - began
  const starts = ctx.events.filter((e) => e.type === 'subagent_start')
  const dones = ctx.events.filter((e) => e.type === 'subagent_done')
  const txt = finalText(ctx.events)
  t('parallel agents: both started', starts.length === 2 && dones.length === 2)
  t('parallel agents: both Agent calls share the turn and return results', txt.includes('MULTI_COMPLETE') && ctx.events.some((e) => e.type === 'tool_call' && e.call.name === 'Agent' && e.call.status === 'done' && String(e.call.output || '').includes('RESULT_A')) && ctx.events.some((e) => e.type === 'tool_call' && e.call.name === 'Agent' && e.call.status === 'done' && String(e.call.output || '').includes('RESULT_B')))
  t('parallel agents: provider saw concurrent child requests (max active >= 2)', active.max >= 2)
  t('parallel agents: both finished well under sequential time (' + ms + 'ms)', ms < 950)
  // ids: Agent handle ids are the Agent tool call ids so the UI links cards directly
  const agentCallIds = ctx.events.filter((e) => e.type === 'tool_call' && e.call.name === 'Agent').map((e) => e.call.id)
  t('parallel agents: subagent ids equal Agent tool call ids', starts.every((s) => agentCallIds.includes(s.id)) && starts.every((s) => s.callId === s.id))
  t('parallel agents: completed cleanly (done stop)', ctx.events.some((e) => e.type === 'done' && e.reason === 'stop'))
}

// ---------------- 3. Workflow parallel() is actually concurrent; phases and callId stream ----------------
{
  active.max = 0
  const began = Date.now()
  const ctx = startRun('WF_START')
  await waitDone(ctx); dump(ctx.events)
  const ms = Date.now() - began
  const wfCall = ctx.events.find((e) => e.type === 'tool_call' && e.call.name === 'Workflow')
  const wfCallId = wfCall?.call.id
  const phases = ctx.events.filter((e) => e.type === 'workflow_phase').map((e) => e.title)
  const starts = ctx.events.filter((e) => e.type === 'subagent_start')
  const txt = finalText(ctx.events)
  const doneCall = [...ctx.events].reverse().find((e) => e.type === 'tool_call' && e.call.name === 'Workflow')
  t('workflow: ran and returned joined parallel results', txt.includes('WF_COMPLETE') && String(doneCall?.call.output || '').includes('WF:WRA') && String(doneCall?.call.output || '').includes('WRB'))
  t('workflow: phases streamed in order', phases.join('>') === 'P1>P2')
  t('workflow: two agents started with callId = Workflow call id and phase P1', starts.length === 2 && starts.every((s) => s.callId === wfCallId && s.phase === 'P1'))
  const wfDur = doneCall?.call.durationMs ?? 99999
  t('workflow: parallel() ran agents concurrently (provider max active >= 2, tool ' + wfDur + 'ms, total ' + ms + 'ms)', active.max >= 2 && wfDur < 900)
  t('workflow: journal saved for resume', fs.existsSync(path.join(tmp, 'workflows')) && fs.readdirSync(path.join(tmp, 'workflows')).length > 0)
  // resumeFromRunId replays cached agent results without calling the provider for the agents
  serverState.resumeFromRunId = ctx.runId
  const beforeChildren = serverState.childCalls
  const rctx = startRun('WF_RESUME_START', { resumeFromRunId: ctx.runId })
  await waitDone(rctx)
  const rtxt = finalText(rctx.events)
  const rcached = rctx.events.filter((e) => e.type === 'notice' && /resumed \(cached\)/.test(e.message || ''))
  t('workflow resume: replayed cached agents with zero new child provider calls', rctx.events.some((e) => e.type === 'done' && e.reason === 'stop') && rtxt.includes('WFR_COMPLETE') && serverState.childCalls === beforeChildren && rcached.length === 2)
}

// ---------------- 3b. background Workflow returns a task id immediately and delivers its result later ----------------
{
  const ctx = startRun('BGW_START')
  await waitDone(ctx)
  const txt = finalText(ctx.events)
  const wfStart = ctx.events.find((e) => e.type === 'tool_call' && e.call.name === 'Workflow' && e.call.status === 'done' && /Started workflow in the background/.test(String(e.call.output || '')))
  const wfDone = ctx.events.find((e) => e.type === 'workflow_done')
  const waiting = ctx.events.some((e) => e.type === 'notice' && /Waiting for 1 background workflow/.test(e.message))
  const task = ctx.bg.list().find((x) => x.kind === 'workflow')
  t('background workflow: returns task id immediately', Boolean(wfStart) && /id call_/.test(String(wfStart.call.output)))
  t('background workflow: workflow_done event carries the result', wfDone?.status === 'done' && String(wfDone?.result || '').includes('BGF:WRA'))
  t('background workflow: root waited and got the result on a later turn', waiting && txt.includes('BGW_COMPLETE'))
  t('background workflow: tracked as a background task and completed', task?.status === 'done' && String(task?.output || '').includes('BGF:WRA'))
}

{
  const joined = startRun('WF_JOIN')
  await waitDone(joined)
  const call = joined.events.find(e => e.type === 'tool_call' && e.call.status === 'done')
  t('workflow: joins delayed fork answer, never its launch receipt', call?.call.output === 'ACTUAL_REPORT' && joined.events.filter(e => e.type === 'subagent_done').length === 1)
  fs.writeFileSync(path.join(runDir, 'edit.txt'), 'changed')
  const before = serverState.childCalls
  const edited = startRun('WF_RESUME_START')
  await waitDone(edited)
  t('workflow: changed workspace invalidates explicit resume', serverState.childCalls === before + 2 && !edited.events.some(e => /resumed \(cached\)/.test(e.message)))
}

// ---------------- 3c. TaskStop cancels a running background workflow ----------------
{
  const began = Date.now()
  const ctx = startRun('BGW_STOP_START')
  await waitDone(ctx)
  const wfStart = ctx.events.find((e) => e.type === 'tool_call' && e.call.name === 'Workflow' && e.call.status === 'done' && /Started workflow in the background/.test(String(e.call.output || '')))
  const wfDone = ctx.events.find((e) => e.type === 'workflow_done')
  const stopCall = ctx.events.find((e) => e.type === 'tool_call' && e.call.name === 'TaskStop' && e.call.status === 'done')
  const task = ctx.bg.list().find((x) => x.kind === 'workflow')
  t('stop: TaskStop stops a background workflow and reports stopped', Boolean(wfStart) && Boolean(stopCall) && /Stopped task/.test(String(stopCall?.call.output || '')) && wfDone?.status === 'stopped' && task?.status === 'stopped' && finalText(ctx.events).includes('BGW_STOP_COMPLETE') && Date.now() - began < 1600)
}

// ---------------- 4. background agent keeps root waiting and delivers result on a later turn ----------------
{
  const ctx = startRun('BG_START')
  await waitDone(ctx); dump(ctx.events)
  const txt = finalText(ctx.events)
  const start = ctx.events.find((e) => e.type === 'subagent_start')
  const done = ctx.events.find((e) => e.type === 'subagent_done')
  const waiting = ctx.events.some((e) => e.type === 'notice' && /Waiting for 1 background agent/.test(e.message))
  t('background agent: started in background and finished', Boolean(start?.background) && done?.status === 'done' && String(done?.result || '').includes('RESULT_BG'))
  t('background agent: root waited and delivered the result on a later turn', waiting && txt.includes('BG_COMPLETE'))
  t('background agent: registered as a background task', ctx.bg.list().some((x) => x.kind === 'agent' && x.status === 'done'))
}

{
  const git = req(tmp + '/out/electron/services/git.js')
  const oldDirty = git.dirtyFiles
  let unblock
  git.dirtyFiles = async () => {
    await new Promise(resolve => { unblock = resolve })
    throw new Error('cleanup sentinel')
  }
  const c = startRun('BG_START')
  for (let i = 0; i < 200 && !c.run.ctx.handles.size; i++) await sleep(5)
  const worker = [...c.run.ctx.handles.values()][0]
  worker.worktree = { path: path.join(tmp, 'dummy'), branch: 'test', base: '' }
  for (let i = 0; i < 200 && !unblock; i++) await sleep(5)
  t('cleanup keeps worker live while root waits', worker.stage === 'finalizing' && worker.status === 'running' && !c.events.some(e => e.type === 'done'))
  unblock?.()
  await waitDone(c)
  git.dirtyFiles = oldDirty
  const reports = c.events.filter(e => e.type === 'subagent_done')
  t('failed cleanup still delivers exactly one report before root done', reports.length === 1 && reports[0].reason === 'error' && reports[0].result.includes('cleanup sentinel') && c.events.indexOf(reports[0]) < c.events.findIndex(e => e.type === 'done') && finalText(c.events).includes('BG_COMPLETE'))
}

// ---------------- 5. fork can spawn a nested agent (no deadlock) and reports back ----------------
{
  const ctx = startRun('FORK_START')
  await waitDone(ctx); dump(ctx.events)
  const txt = finalText(ctx.events)
  const flat = flatten(ctx.events)
  const starts = flat.filter((e) => e.type === 'subagent_start')
  const dones = flat.filter((e) => e.type === 'subagent_done')
  t('fork: fork agent and its nested Explore child both ran', starts.some((s) => s.agentType === 'fork') && starts.some((s) => s.agentType === 'Explore') && dones.length === 2)
  t('fork: nested child linked to fork via parentId', starts.find((s) => s.agentType === 'Explore')?.parentId === starts.find((s) => s.agentType === 'fork')?.id)
  t('fork: final result delivered back to main', txt.includes('FORK_COMPLETE'))
}

{
  const c = startRun('NESTED_START')
  await waitDone(c)
  const events = flatten(c.events)
  const worker = events.find(e => e.type === 'subagent_start' && e.description === 'delayed nested child')
  const parentDone = events.findIndex(e => e.type === 'subagent_done' && e.id === worker?.parentId)
  const finalizing = events.findIndex(e => e.type === 'subagent_progress' && e.stage === 'finalizing' && e.id === worker?.id)
  const reports = events.filter(e => e.type === 'subagent_done' && e.id === worker?.id)
  t('nested background: late progress and one report survive parent completion', parentDone >= 0 && finalizing > parentDone && reports.length === 1 && reports[0].executionId === worker.executionId && reports[0].result === 'LATE_UNIQUE_REPORT')
  t('nested background: root receives the late report before finishing', finalText(c.events).includes('NESTED_COMPLETE') && events.indexOf(reports[0]) < events.findIndex(e => e.type === 'done'))
}

// ---------------- 5b. SendMessage: teammate message reaches main, and a finished agent resumes with a follow-up ----------------
{
  const ctx = startRun('MSG_START')
  await waitDone(ctx)
  const txt = finalText(ctx.events)
  const flat = flatten(ctx.events)
  const sends = flat.filter((e) => e.type === 'tool_call' && e.call.name === 'SendMessage' && e.call.status === 'done')
  const executions = flat.filter(e => e.type === 'subagent_start' && e.name === 'talker')
  t('resume: new execution id, stable worker id', executions.length === 2 && executions[1].resumed && executions[0].id === executions[1].id && new Set(executions.map(e => e.executionId)).size === 2)
  t('resume: correlated finalization and per-execution usage', executions.every(s => flat.some(e => e.type === 'subagent_progress' && e.stage === 'finalizing' && e.executionId === s.executionId) && flat.some(e => e.type === 'subagent_done' && e.reason === 'stop' && e.executionId === s.executionId && (!s.resumed || (e.toolCount === 0 && e.inputTokens === 12)))))
  const talker = flat.filter((e) => e.type === 'subagent_done' && e.id === flat.find((s) => s.type === 'subagent_start' && s.name === 'talker')?.id)
  const out = sends.map((e) => String(e.call.output || '')).join('\n')
  t('SendMessage: teammate message delivered to main (main saw it on its next turn)', sends.length === 2 && /Message delivered to the main agent/.test(out) && serverState.sawTalkPing === true)
  t('SendMessage: finished teammate resumed with the follow-up and reported back', /had finished; it was resumed/.test(out) && talker.some((e) => String(e.result || '').includes('TALK_DONE')) && talker.some((e) => String(e.result || '').includes('TALK_FOLLOWED')))
  t('SendMessage: main completed after the resumed teammate finished', txt.includes('MSG_COMPLETE'))
}

// ---------------- 6. teammates, shared task board, ListAgents/SendMessage plumbing ----------------
{
  const ctx = startRun('TEAM_START')
  await waitDone(ctx)
  const txt = finalText(ctx.events)
  const taskEvents = ctx.events.filter((e) => e.type === 'tasks')
  const lastTasks = taskEvents[taskEvents.length - 1]?.tasks || []
  const toolResults = ctx.events.filter((e) => e.type === 'tool_call' && e.call.status === 'done').map((e) => String(e.call.output || '')).join('\n')
  const workerStart = ctx.events.find((e) => e.type === 'subagent_start' && e.name === 'worker')
  t('team: worker spawned with name + team', Boolean(workerStart) && workerStart.team === 'alpha')
  t('team: worker claimed the shared task with owner and ListAgents showed team', /@worker/.test(toolResults) && /team=alpha/.test(toolResults) && lastTasks.some((x) => x.id === '1' && x.status === 'completed' && x.owner === 'worker'))
  t('team: main completed the shared task and finished', txt.includes('TEAM_COMPLETE') && taskEvents.some((e) => e.tasks.some((x) => x.status === 'in_progress' && x.owner === 'worker')))
}

// ---------------- 6b. stopping a running foreground Workflow (stopCallbacks) and foreground Agent (handle abort) ----------------
{
  const ctx = startRun('WF_STOP_START')
  for (let i = 0; i < 200 && !ctx.events.some((e) => e.type === 'subagent_start'); i++) await sleep(15)
  const wfCall = ctx.events.find((e) => e.type === 'tool_call' && e.call.name === 'Workflow' && e.call.status === 'running')
  const stop = wfCall ? ctx.run.ctx.stopCallbacks.get(wfCall.call.id) : undefined
  const t0 = Date.now()
  stop?.()
  await waitDone(ctx)
  const done = [...ctx.events].reverse().find((e) => e.type === 'tool_call' && e.call.name === 'Workflow')
  const flat = flatten(ctx.events)
  t('stop: foreground Workflow registers stopCallbacks and aborts quickly', Boolean(stop) && done?.call.status === 'error' && /Workflow aborted/.test(String(done?.call.output || '')) && Date.now() - t0 < 1500)
  t('stop: aborted workflow agents report aborted and main recovers', flat.some((e) => e.type === 'subagent_done' && e.status === 'aborted') && finalText(ctx.events).includes('WF_STOP_COMPLETE'))
}
{
  const ctx = startRun('STOP_AGENT_START')
  for (let i = 0; i < 200 && !ctx.events.some((e) => e.type === 'subagent_start'); i++) await sleep(15)
  const start = ctx.events.find((e) => e.type === 'subagent_start')
  const h = start ? ctx.run.ctx.handles.get(start.id) : undefined
  const t0 = Date.now()
  h?.inst.controller.abort()
  await waitDone(ctx)
  const done = ctx.events.find((e) => e.type === 'subagent_done' && e.id === start?.id)
  t('stop: aborting a running foreground Agent stops it quickly (host stopTask path)', Boolean(h) && done?.status === 'aborted' && Date.now() - t0 < 1500 && finalText(ctx.events).includes('STOP_AGENT_COMPLETE'))
}

{
  const { spawnAgent, deliverMessage } = req(tmp + '/out/electron/agent/subagents.js')
  const { modsBridge } = req(tmp + '/out/electron/mods/bridge.js')
  const c = startRun('STOP_AGENT_START')
  for (let i = 0; i < 200 && !c.events.some(e => e.type === 'subagent_start'); i++) await sleep(10)
  const ctx = c.run.ctx
  const launch = (input) => spawnAgent(ctx.root, { prompt: 'SLOW_AGENT', run_in_background: true, ...input }, { id: 'probe', progress() {} })
  const results = await Promise.all([launch({name:'racer'}), launch({name:'racer'})])
  t('names reserved before asynchronous setup', results.filter(r => r.isError).length === 1)
  const worker = ctx.handles.get(ctx.names.get('racer'))
  const task = () => c.bg.list().find(x => x.id === worker.id)
  task().stop()
  await worker.promise
  await launch({name:'sender', prompt:''})
  const retried = await launch({name:'sender'})
  t('setup failure releases name', !retried.isError)
  const sender = ctx.handles.get(ctx.names.get('sender')).inst
  for (const from of [sender, ctx.root]) {
    const prev = worker.executionId
    await deliverMessage(ctx, from, 'racer', 'SLOW_AGENT')
    task().stop()
    await worker.promise
    t('stop after ' + (from.isRoot ? 'direct' : 'relay') + ' resume', worker.status === 'aborted' && worker.executionId !== prev)
  }
  worker.worktree = { path: path.join(tmp,'removed'), branch:'gone', base:'' }
  t('removed worktree cannot resume', (await deliverMessage(ctx, null, 'racer', 'hello')).isError)
  ctx.root.def = { ...ctx.agentDefs[0], tools: ['Agent','Read'], readOnly:true }
  await launch({name:'limited'})
  const limited = ctx.handles.get(ctx.names.get('limited'))
  t('read-only and allowlist inherited', limited.inst.def.readOnly && limited.inst.def.tools.join(',') === 'Agent,Read')
  ctx.root.def = null
  ctx.agentDefs.push({ ...ctx.agentDefs.find(d => d.name === 'general-purpose'), name:'one-step', maxTurns:1 })
  await launch({name:'short', prompt:'TALK_TASK', subagent_type:'one-step'})
  const short = ctx.handles.get(ctx.names.get('short'))
  await short.promise
  t('step limit is never a completed answer', short.reason === 'max_steps' && short.status === 'error')
  const { Workflow } = req(tmp + '/out/electron/agent/tools/workflow.js')
  const runWorkflow = args => Workflow.run(ctx.root, args, { id: 'wf-probe', progress() {} })
  const script = "phase('verify'); return await agent('FRESH_PROBE')"
  const count = () => c.events.filter(e => e.type === 'subagent_done' && e.status === 'done' && e.inputTokens > 0).length
  const start = count()
  await runWorkflow({ script })
  await runWorkflow({ script })
  await runWorkflow({ script, resumeFromRunId: c.runId, fresh: true })
  t('workflow: no implicit same-run reuse and fresh always executes', count() === start + 3)
  const limitedResult = await runWorkflow({ script: "try { return await agent('TALK_TASK', {agentType:'one-step'}) } catch (e) { return 'REJECTED:' + e.message }" })
  t('workflow: rejects step-limited answers', limitedResult.output.includes('REJECTED:Agent max_steps'))
  const old = modsBridge.agentSpawn
  ctx.root.planMode = true
  modsBridge.agentSpawn = async () => ({subagentType:'general-purpose'})
  t('plan restrictions checked after type rewrite', (await launch({subagent_type:'Explore'})).isError)
  modsBridge.agentSpawn = old
  ctx.agentDefs = ctx.agentDefs.map(d => d.name === 'Explore' ? {...d, readOnly:false, tools:'all'} : d)
  t('overridden writable Explore rejected', (await launch({subagent_type:'Explore'})).isError)
  c.run.abort()
  await waitDone(c)
}

// ---------------- 6c. agent-action hook: PostToolUse hook spawns a background subagent ----------------
{
  cfg.hooks = [{ event: 'PostToolUse', matcher: 'TaskCreate', type: 'agent', prompt: 'HOOK_AGENT_TASK for {{tool_name}}', agentType: 'general-purpose', description: 'hook spawned worker', background: true, command: '' }]
  const ctx = startRun('HOOK_START')
  await waitDone(ctx)
  cfg.hooks = []
  const start = ctx.events.find((e) => e.type === 'subagent_start' && e.description === 'hook spawned worker')
  const done = ctx.events.find((e) => e.type === 'subagent_done' && e.id === start?.id)
  const hookedNotice = ctx.events.some((e) => e.type === 'notice' && /Hook started agent: hook spawned worker/.test(e.message || ''))
  t('agent hook type: PostToolUse hook spawned a background agent and it delivered its result', Boolean(start) && start.background === true && done?.status === 'done' && String(done?.result || '').includes('HOOK_AGENT_DONE') && finalText(ctx.events).includes('HOOK_COMPLETE'))
  t('agent hook type: hook action rendered {{tool_name}} and posted an info notice', hookedNotice)
  t('hook template rendering replaces placeholders', hooksMod.renderHookTemplate('{{event}}: {{tool_name}} {{json}}', { event: 'PostToolUse', tool_name: 'Read', cwd: '/x', session_id: 's1' }).includes('PostToolUse: Read') && hooksMod.renderHookTemplate('{{json}}', { cwd: '/x', session_id: 's1' }).includes('"cwd": "/x"'))
}

// ---------------- 6d. side transcript reducer + session tool validation/routing (stubbed host) ----------------
{
  const st = new sideTranscriptMod.SideTranscript([{ id: 'u1', role: 'user', content: 'do work', ts: 1 }])
  st.apply({ type: 'text', content: 'Working' })
  st.apply({ type: 'step', index: 1 })
  st.apply({ type: 'tool_call', call: { id: 'c1', name: 'Read', input: { file_path: '/x' }, status: 'running', startedAt: 1 } })
  st.apply({ type: 'tool_call', call: { id: 'c1', name: 'Read', input: { offset: 2 }, status: 'done', output: 'hello', durationMs: 5 } })
  st.apply({ type: 'step', index: 2 })
  st.apply({ type: 'text', content: 'Final report' })
  const msgs = st.messages
  const call = msgs.find((m) => m.role === 'assistant' && m.toolCalls && m.toolCalls.length)?.toolCalls?.[0]
  t('side transcript: builds user/assistant messages with tool calls merged and final report', msgs.length === 4 && call?.id === 'c1' && call?.output === 'hello' && call?.input?.file_path === '/x' && call?.input?.offset === 2 && call?.status === 'done' && st.finalReport() === 'Final report')
  t('side transcript: prompt helpers (fresh background, instructions)', sideTranscriptMod.sideUserMessage('fresh', 'task', 'bg') === 'bg\n\n---\n\ntask' && sideTranscriptMod.sideUserMessage('fork', 'task', 'bg') === 'task' && /Linked side session/.test(sideTranscriptMod.buildSideSessionInstructions({ name: 'w', title: 'T', parentSessionId: 'p1' })))
  t('side transcript: warning/error notices are recorded', (() => { const s2 = new sideTranscriptMod.SideTranscript([]); s2.apply({ type: 'notice', level: 'warn', message: 'watch out' }); s2.apply({ type: 'error', error: 'boom' }); return s2.messages.length === 2 && s2.failure() === 'boom' })())

  const calls = []
  const info = { sessionId: 'side-1', title: 'Worker', name: 'worker', startedBy: 'parent-1', state: 'running', running: true, branch: 'nimbus/side-worker', worktreePath: '/wt' }
  const stub = {
    start: async (parent, args) => { calls.push({ op: 'start', parent, args }); return { ok: true, session: info } },
    list: async (from, opts) => { calls.push({ op: 'list', from, opts }); return [info] },
    transcript: async (from, ref, opts) => { calls.push({ op: 'transcript', from, ref, opts }); return { ok: true, session: info, text: 'Session: "Worker" transcript body' } },
    message: async (from, fromName, ref, message) => { calls.push({ op: 'message', from, fromName, ref, message }); return { ok: true, status: 'Message delivered to session side-1' } },
    stop: async (from, ref) => { calls.push({ op: 'stop', from, ref }); return { ok: true, status: 'Stopped session side-1' } },
    get: async (from, ref) => { calls.push({ op: 'get', from, ref }); return info }
  }
  const inst = { isRoot: true, name: undefined, def: null, ctx: { req: { conversationId: 'parent-1', runId: 'r1', cwd: '/proj', providerId: 'custom', model: 'mock', effort: 'medium', tools: { files: true, shell: true, browser: false, mcp: false }, trustedFolders: [], bypassPermissions: false, systemPrompt: '', permissionMode: 'auto' }, deps: { sideSessions: stub } } }
  const shortBg = await sessTools.StartSession.run(inst, { title: 'T', prompt: 'p', initiation: 'user_asked', context: 'fresh', background: 'too short' })
  const noTitle = await sessTools.StartSession.run(inst, { title: '', prompt: 'p', initiation: 'user_asked' })
  const badInit = await sessTools.StartSession.run(inst, { title: 'T', prompt: 'p', initiation: 'nope' })
  t('start_session validates title, initiation and fresh background length', shortBg.isError && /80 characters/.test(shortBg.output) && noTitle.isError && badInit.isError)
  const bg = 'b'.repeat(90)
  const okStart = await sessTools.StartSession.run(inst, { title: 'Worker', prompt: 'do the work', initiation: 'user_asked', context: 'fresh', background: bg, name: 'worker', use_worktree: true, wake_when_done: false })
  const startCall = calls.find((c) => c.op === 'start')
  t('start_session forwards parent context and args, returns session id/name/branch', !okStart.isError && /side-1/.test(okStart.output) && /name: worker/.test(okStart.output) && startCall?.parent?.sessionId === 'parent-1' && startCall?.args?.context === 'fresh' && startCall?.args?.background === bg && startCall?.args?.useWorktree === true && startCall?.args?.wakeWhenDone === false)
  const forkStart = await sessTools.StartSession.run(inst, { title: 'Fork worker', prompt: 'task', initiation: 'own_initiative', context: 'fork' })
  const forkCall = calls.filter((c) => c.op === 'start')[1]
  t('start_session fork context works without fresh background', !forkStart.isError && forkCall?.args?.context === 'fork')
  const handoff = await sessTools.HandOffToSession.run(inst, { title: 'Continue work', remaining_plan: 'finish tests' })
  const hCall = calls.filter((c) => c.op === 'start')[2]
  t('hand_off_to_session starts a forked linked session with the remaining plan', !handoff.isError && /Handed off/.test(handoff.output) && hCall?.args?.context === 'fork' && hCall?.args?.handOff === true && hCall?.args?.prompt === 'finish tests')
  const list = await sessTools.ListSessions.run(inst, { linked: true })
  const tr = await sessTools.ReadTranscript.run(inst, { session_id: 'worker', limit: 10 })
  const msg = await sessTools.SendSessionMessage.run(inst, { session_id: 'parent', message: 'status?' })
  const got = await sessTools.GetSession.run(inst, { session_id: 'side-1' })
  const stopped = await sessTools.StopSession.run(inst, { session_id: 'side-1' })
  t('list/read/send/get/stop session tools route to the side-session host', !list.isError && /@worker/.test(list.output) && /branch=nimbus\/side-worker/.test(list.output) && /transcript body/.test(tr.output) && /Message delivered/.test(msg.output) && /"sessionId": "side-1"/.test(got.output) && /Stopped session side-1/.test(stopped.output) && calls.some((c) => c.op === 'message' && c.ref === 'parent' && c.message === 'status?'))
  const noHostRes = await sessTools.StartSession.run({ ...inst, ctx: { ...inst.ctx, deps: {} } }, { title: 'T', prompt: 'p', initiation: 'user_asked' })
  t('side-session tools fail cleanly without a host', noHostRes.isError && /not available/.test(noHostRes.output))
}

// ---------------- 7. permission policy: Workflow asks in manual mode, remembered allows ----------------
{
  const pol = new perms.PermissionPolicy({ mode: 'manual', bypass: false, cwd: runDir, trusted: [], allowedSites: () => [], sandbox: 'off' })
  const v1 = pol.evaluate('Workflow', { script: 'return 1', description: 'demo' })
  t('permissions: Workflow asks before running a dynamic workflow', v1.decision === 'ask' && /dynamic workflow/i.test(v1.summary || '') && v1.kind === 'bash')
  if (v1.decision === 'ask') pol.remember(v1.memo)
  t('permissions: remembered workflow permission allows later workflows', pol.evaluate('Workflow', { script: 'return 2' }).decision === 'allow')
  const pol2 = new perms.PermissionPolicy({ mode: 'manual', bypass: true, cwd: runDir, trusted: [], allowedSites: () => [], sandbox: 'off' })
  t('permissions: bypass allows Workflow', pol2.evaluate('Workflow', { script: 'return 3' }).decision === 'allow')
  const vS = pol.evaluate('start_session', { title: 'Worker' })
  t('permissions: start_session asks in manual mode', vS.decision === 'ask' && /linked session/i.test(vS.summary || ''))
  if (vS.decision === 'ask') pol.remember(vS.memo)
  t('permissions: remembered start_session allows later starts', pol.evaluate('hand_off_to_session', { title: 'X' }).decision === 'allow')
  t('permissions: read-only session tools are allowed', pol.evaluate('list_sessions', {}).decision === 'allow' && pol.evaluate('read_transcript', { session_id: 's' }).decision === 'allow')
  const autoPol = new perms.PermissionPolicy({ mode: 'auto', bypass: false, cwd: runDir, trusted: [], allowedSites: () => [], sandbox: 'off' })
  t('permissions: auto mode allows starting/messaging linked sessions', autoPol.evaluate('start_session', { title: 'A' }).decision === 'allow' && autoPol.evaluate('send_message', { session_id: 's', message: 'hi' }).decision === 'allow')
}

server.close()
console.log(fails ? ('FAILURES=' + fails) : 'ALL PASS')
process.exit(fails ? 1 : 0)
