// Standalone: node tests/agentStress.cjs. No Electron profile, credentials or network.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-stress-'))
after(() => fs.rmSync(profile, { recursive: true, force: true }))
Object.assign(process.env, { HOME: profile, USERPROFILE: profile, XDG_CONFIG_HOME: profile, TMPDIR: profile, GIT_CONFIG_NOSYSTEM: '1' })
global.fetch = async () => { throw new Error('Network disabled in agentStress') }
require('sucrase/register/ts')
const load = Module._load
Module._load = function (name, ...args) {
  if (name === 'electron') return { app: { getPath: () => profile } }
  return load.call(this, name, ...args)
}
const llm = require('../electron/agent/llm')
const { AgentHost } = require('../electron/agent/host')
const { launchAgent } = require('../electron/agent/subagents')
const { MAX_PARALLEL_AGENTS: cap } = require('../electron/agent/instance')
const { McpManager, McpClient, HttpTransport } = require('../electron/agent/mcp')
Module._load = load

function gate() {
  let open
  const promise = new Promise(resolve => { open = resolve })
  return { open, promise }
}

// Barriers, not elapsed time, determine when a worker may finish.
async function hold(barrier, signal) {
  if (signal.aborted) throw signal.reason
  const cancel = gate()
  signal.addEventListener('abort', cancel.open, { once: true })
  try {
    await Promise.race([barrier.promise, cancel.promise])
    signal.throwIfAborted()
  } finally { signal.removeEventListener('abort', cancel.open) }
}

function engine(t, script) {
  const mcp = new McpManager()
  const host = new AgentHost({
    config: () => ({}), homeDir: profile, appDataDir: profile, userAgentsDir: path.join(profile, 'agents'),
    skills: { list: () => [] }, mcp, listModels: async () => ['scripted']
  })
  t.after(() => { host.shutdown(); mcp.stopAll() })
  t.mock.method(llm, 'streamOpenAITurn', async (p, h) => {
    const reply = await script(p, h)
    const text = typeof reply === 'string' ? reply : ''
    const toolCalls = text ? [] : reply
    if (text) h.onText(text)
    for (const call of toolCalls) h.onToolStart(call.id, call.name)
    return { text, toolCalls, usage: { inputTokens: 10, outputTokens: 2 } }
  })
  function start(runId) {
    const events = []
    const cwd = fs.mkdtempSync(path.join(profile, 'run-'))
    const done = host.start({
      runId, cwd, providerId: 'openai', baseURL: 'https://provider.invalid', model: 'scripted',
      tools: { shell: true, files: true }, bypassPermissions: true,
      messages: [{ role: 'user', content: 'root' }]
    }, e => events.push(e))
    return { done, ctx: host.runs.get(runId).ctx, events }
  }
  return { host, start }
}

function checkRun(run, reason, count) {
  const of = type => run.events.filter(e => e.type === type)
  assert.deepEqual(of('error'), [])
  assert.deepEqual(of('done').map(e => e.reason), [reason])
  assert.equal(run.events.at(-1).type, 'done')
  const starts = of('subagent_start').map(e => e.executionId)
  assert.equal(new Set(starts).size, count)
  assert.equal(starts.length, count)
  assert.deepEqual(of('subagent_done').map(e => e.executionId).sort(), starts.sort())
  const active = new Set()
  for (const e of run.events) {
    if (e.type === 'subagent_progress' && e.stage === 'running') active.add(e.executionId)
    if (e.type === 'subagent_done') active.delete(e.executionId)
    assert.ok(active.size <= cap, 'worker pool exceeded its cap')
  }
  assert.equal(active.size, 0)
}

test('overlapping runs: saturated queues, scoped cancellation and stale callbacks after resume', { timeout: 30000 }, async t => {
  const roots = gate(), workers = gate(), resume = gate(), resumed = gate()
  const ready = { A: gate(), B: gate() }
  const entered = { A: [], B: [] }
  const saturated = { A: gate(), B: gate() }
  const replacement = gate()
  const { host, start } = engine(t, async ({ messages, sessionId: id, signal }) => {
    const prompt = messages[0].content
    if (prompt === 'root') {
      ready[id].open()
      await hold(roots, signal)
      return 'finished ' + id
    }
    if (messages.length > 1) {
      resumed.open()
      await hold(resume, signal)
      return 'second report'
    }
    entered[id].push(prompt)
    if (entered[id].length === cap) saturated[id].open()
    if (id === 'A' && entered.A.length === cap + 1) replacement.open()
    await hold(workers, signal)
    return id + ':' + prompt
  })
  const a = start('A'), b = start('B')
  for (const [id, run] of [['A', a], ['B', b]]) {
    await Promise.race([ready[id].promise, run.done.then(() => assert.fail(JSON.stringify(run.events.slice(-3))))])
  }
  const ids = Array.from({ length: cap * 2 }, (_, i) => 'worker-' + i)
  async function fill(run) {
    return Promise.all(ids.map(async id => {
      const h = await launchAgent(run.ctx.root, { prompt: id, run_in_background: true }, { id, progress() {} }, { id })
      assert.equal(h.id, id, h.output)
      return h
    }))
  }
  const [left, right] = await Promise.all([fill(a), fill(b)])
  await Promise.all([saturated.A.promise, saturated.B.promise])
  for (const group of [left, right]) {
    assert.equal(group.filter(h => h.stage === 'running').length, cap)
    assert.equal(group.filter(h => h.stage === 'queued').length, cap)
  }
  const queued = left.find(h => h.stage === 'queued')
  const running = left.find(h => h.stage === 'running')
  host.stopTask('A', queued.id)
  await queued.promise
  assert.equal(queued.status, 'aborted')
  host.stopTask('A', running.id)
  await running.promise
  await replacement.promise
  assert.equal(running.status, 'aborted')
  assert.equal(left.filter(h => h.stage === 'running' && h.status === 'running').length, cap)
  assert.ok(right.every(h => !h.inst.signal.aborted))
  host.abort('B')
  await b.done
  checkRun(b, 'aborted', ids.length)
  assert.ok(right.every(h => h.status === 'aborted'))
  assert.equal(entered.B.length, cap)
  workers.open()
  await Promise.all(left.map(h => h.promise))
  assert.ok(!entered.A.includes(queued.id))
  const completed = left.filter(h => h !== queued && h !== running)
  for (const h of completed) assert.equal(h.result, 'A:' + h.id)
  const h = completed[0]
  const oldEmit = h.inst.emit, oldTask = host.tasks.get(h.id, 'A'), oldExecution = h.executionId
  await host.sendToAgent('A', h.id, 'continue')
  await resumed.promise
  assert.notEqual(h.executionId, oldExecution)
  const before = a.events.length
  oldEmit({ type: 'text', content: 'obsolete' })
  oldTask.stop()
  assert.equal(a.events.length, before)
  assert.equal(h.inst.signal.aborted, false)
  resume.open()
  await h.promise
  assert.equal(h.result, 'second report')
  roots.open()
  await a.done
  checkRun(a, 'stop', ids.length + 1)
  assert.equal(host.runs.size, 0)
  assert.equal(host.injectPrompt('A', 'too late'), false)
})

test('long workflow: real runner, phased fan-out and ordered report delivery', { timeout: 30000 }, async t => {
  const script = `
    const all = []
    for (let i = 0; i < args; i++) {
      phase('batch-' + i)
      all.push(...await parallel(Array.from({ length: 4 }, (_, j) =>
        () => agent('job-' + (i * 4 + j))), { throwOnError: true }))
    }
    return all.join('|')`
  const batches = 16
  let receipt
  const { start } = engine(t, async ({ messages }) => {
    const prompt = messages[0].content
    if (prompt !== 'root') return 'report-' + prompt
    if (messages.length === 1) return [{ id: 'wf', name: 'Workflow', input: { script, args: batches } }]
    receipt = messages.find(m => m.role === 'tool')
    return 'complete'
  })
  const run = start('workflow')
  await run.done
  assert.equal(receipt?.content, Array.from({ length: batches * 4 }, (_, i) => 'report-job-' + i).join('|'),
    JSON.stringify(run.events.slice(-4)))
  checkRun(run, 'stop', batches * 4)
  assert.deepEqual(run.events.filter(e => e.type === 'workflow_phase').map(e => e.title),
    Array.from({ length: batches }, (_, i) => 'batch-' + i))
  assert.equal(run.ctx.stopCallbacks.size, 0)
})

test('MCP reconnect drains outstanding calls and ignores late replies with current IDs', { timeout: 15000 }, async t => {
  const manager = new McpManager()
  t.after(() => manager.stopAll())
  const wires = []
  class MockHTTP extends HttpTransport {
    calls = []
    async start() {}
    close() {}
    send(msg) {
      if (msg.method === 'tools/call') this.calls.push(msg)
      if (msg.method === 'initialize') this.onMessage({ id: msg.id, result: { capabilities: { tools: {} } } })
      if (msg.method === 'tools/list') this.onMessage({ id: msg.id, result: { tools: [{ name: 'echo' }] } })
    }
  }
  t.mock.method(McpClient.prototype, 'makeTransport', () => {
    const wire = new MockHTTP('https://mock.invalid', {}, false)
    wires.push(wire)
    return wire
  })
  const config = [{ id: 'test', name: 'test', enabled: true, url: 'https://mock.invalid' }]
  await manager.apply(config)
  const batch = binding => Array.from({ length: 32 }, (_, index) =>
    manager.call(binding.name, { index }, new AbortController().signal, binding))
  const [old] = manager.tools()
  const pending = batch(old)
  const staleReply = wires[0].onMessage
  assert.equal(wires[0].calls.length, pending.length)
  wires[0].onExit('disconnected')
  assert.ok((await Promise.all(pending)).every(r => r.isError))
  // Reapply immediately to reconnect without waiting on a backoff timer.
  await manager.apply(config)
  assert.equal(wires.length, 2)
  const [current] = manager.tools()
  assert.notEqual(old.revision, current.revision)
  assert.equal((await manager.call(old.name, {}, new AbortController().signal, old)).isError, true)
  const fresh = batch(current)
  assert.equal(wires[1].calls.length, fresh.length)
  const reply = (id, text) => ({ id, result: { content: [{ type: 'text', text }] } })
  for (const { id, params } of wires[1].calls.reverse()) {
    staleReply(reply(id, 'obsolete'))
    wires[1].onMessage(reply(id, 'new-' + params.arguments.index))
  }
  assert.deepEqual(await Promise.all(fresh), fresh.map((_, i) => ({ text: 'new-' + i, isError: false })))
})
