const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')
require('sucrase/register/ts')
const load = Module._load
Module._load = function (name, ...rest) {
  if (name === 'electron') return {}
  if (rest[0]?.filename.endsWith('/agent/host.ts')) {
    if (name === './run') return { startAgentRun(req, deps) {
      const abort = new AbortController()
      let finish
      const done = new Promise(resolve => { finish = resolve })
      return { ctx: { abort, deps, handles: new Map(), stopCallbacks: new Map() }, abort: () => abort.abort(), done, finish }
    } }
    if (name === './subagents' || name === './oneshot') return {}
  }
  return load.call(this, name, ...rest)
}
const { McpManager, McpClient, HttpTransport } = require('../electron/agent/mcp.ts')
const { AgentHost } = require('../electron/agent/host.ts')
const { McpTaskCheck, McpTaskResumePolling, McpEvents } = require('../electron/agent/tools/mcpTasks.ts')
Module._load = load

const signal = new AbortController().signal
const tick = () => new Promise(resolve => setImmediate(resolve))
const config = (id, name = id) => ({ id, name, command: 'mock', args: [], enabled: true })
const text = value => ({ content: [{ type: 'text', text: value }] })

function mock(t, configs, responder) {
  const manager = new McpManager()
  const wires = new Map()
  t.mock.method(McpClient.prototype, 'makeTransport', function () {
    const id = this.cfg.id
    const wire = {
      sent: [], close() {}, stderrTail: () => '',
      reply(msg, result) { this.onMessage({ id: msg.id, result }) },
      send(msg) {
        this.sent.push(msg)
        if (!msg.method || !msg.id) return
        const result = responder(id, msg)
        if (result !== undefined) this.reply(msg, result)
      }
    }
    wires.set(id, wire)
    return wire
  })
  t.after(() => manager.stopAll())
  return { manager, wires, ready: manager.apply(configs) }
}
function catalog(id, msg) {
  if (msg.method === 'initialize') return { capabilities: { tools: {} } }
  if (msg.method === 'tools/list') return { tools: [{ name: 'report' }] }
}

test('unique, bounded aliases route by binding and reject stale selections', async t => {
  const configs = [config('a', 'Demo A'), config('b', 'Demo.A'), config('c', 'Demo A')]
  const { manager, ready } = mock(t, configs, (id, msg) => {
    if (msg.method === 'tools/list') return { tools: ['report', 'report', 'x'.repeat(80), 'x'.repeat(81), 'a.b', 'a b'].map(name => ({ name })) }
    if (msg.method === 'tools/call') return text(id + ':' + msg.params.name)
    return catalog(id, msg)
  })
  await ready
  const rows = manager.tools()
  assert.equal(new Set(rows.map(row => row.name)).size, 15)
  for (const row of rows) {
    assert.match(row.name, /^mcp__[a-zA-Z0-9_-]{1,59}$/)
    assert.equal((await manager.call(row.name, {}, signal, row)).text, row.serverId + ':' + row.tool)
  }
  assert.equal((await manager.call(rows[0].name, {}, signal, rows[5])).isError, true)
  await manager.refreshTools('a')
  assert.equal((await manager.call(rows[0].name, {}, signal, rows[0])).isError, true)
  manager.stopAll()
  await manager.apply(configs)
  assert.deepEqual(manager.tools().map(r => r.name), rows.map(r => r.name))
  assert.equal((await manager.call(rows[5].name, {}, signal, rows[5])).isError, true)
})

test('prompt-only and resource-only discovery pages independently', async t => {
  const { manager, ready, wires } = mock(t, [config('prompts'), config('resources')], (id, msg) => {
    if (msg.method === 'initialize') return { capabilities: { [id]: {} } }
    if (msg.method === 'prompts/get') return { messages: [{ content: { text: id } }] }
    if (msg.method === id + '/list') {
      const n = msg.params.cursor || '1'
      return { [id]: [{ name: n, uri: n }], nextCursor: n === '1' ? '2' : undefined }
    }
  })
  await ready
  await manager.refreshTools()
  assert.ok(manager.list().every(c => c.status === 'ready'))
  assert.ok([...wires.values()].every(w => !w.sent.some(m => m.method === 'tools/list')))
  assert.equal(manager.hasResources(), true)
  assert.deepEqual((await manager.listResources()).map(r => r.uri), ['1', '2'])
  assert.deepEqual(manager.listPrompts().map(p => p.name), ['1', '2'])
  assert.equal(await manager.getPrompt('prompts', '2', {}, 'prompts'), 'prompts')
  await assert.rejects(manager.getPrompt('prompts', '2', {}, 'resources'))
})

test('list changes discard older completions; stop drains and ignores old connection', async t => {
  let hold = false
  const { manager, ready, wires } = mock(t, [config('a')], (id, msg) => hold ? undefined : catalog(id, msg))
  await ready
  const wire = wires.get('a')
  hold = true
  const oldMessage = wire.onMessage
  oldMessage({ method: 'notifications/tools/list_changed' })
  const first = wire.sent.at(-1)
  oldMessage({ method: 'notifications/tools/list_changed' })
  wire.reply(wire.sent.at(-1), { tools: [{ name: 'new' }] })
  wire.reply(first, { tools: [{ name: 'old' }] })
  await tick()
  assert.equal(manager.tools()[0].tool, 'new')
  const client = manager.clients.get('a')
  const sent = wire.sent.length
  await assert.rejects(client.request('tools/call', {}, 100, AbortSignal.abort()), /aborted/)
  assert.equal(wire.sent.length, sent)
  const pending = client.request('tools/call', {}, 60000)
  manager.stopAll()
  await assert.rejects(pending, /stopped/)
  assert.equal(client.pending.size, 0)
  hold = false
  await manager.apply([config('a')])
  oldMessage({ method: 'notifications/tools/list_changed' })
  assert.equal(manager.tools()[0].tool, 'report')
})

for (const first of [0, 1]) test('run callbacks and cancellation, first disposed: ' + first, async t => {
  const { manager, wires, ready } = mock(t, [config('a')], catalog)
  await ready
  const runs = [manager.forRun('one'), manager.forRun('two')]
  const wire = wires.get('a')
  const row = manager.tools()[0]
  const calls = runs.map((run, i) => {
    run.elicitationHandler = async () => ({ action: 'accept', content: { i } })
    run.samplingHandler = async () => ({ text: String(i), model: 'mock' })
    return run.call(row.name, {}, signal, row)
  })
  const sent = wire.sent.filter(m => m.method === 'tools/call')
  for (const i of [1, 0]) {
    const params = { _meta: { relatedRequestId: sent[i].id } }
    wire.onMessage({ method: 'elicitation/create', id: 'ask' + i, params })
    wire.onMessage({ method: 'sampling/createMessage', id: 'sample' + i, params })
    wire.onMessage({ method: 'notifications/progress', params: { progressToken: sent[i].params._meta.progressToken } })
    await tick()
    assert.equal(wire.sent.find(m => m.id === 'ask' + i).result.content.i, i)
    assert.equal(wire.sent.find(m => m.id === 'sample' + i).result.content[0].text, String(i))
    assert.equal(runs[i].eventsFor().length, 1)
  }
  wire.onMessage({ method: 'elicitation/create', id: 'ambiguous' })
  assert.equal(wire.sent.at(-1).result.action, 'cancel')
  runs[first].dispose()
  assert.equal((await calls[first]).isError, true)
  const other = 1 - first
  wire.onMessage({ method: 'elicitation/create', id: 'late', params: { requestId: sent[first].id } })
  assert.equal(wire.sent.at(-1).result.action, 'cancel')
  wire.onMessage({ method: 'elicitation/create', id: 'live', params: { requestId: sent[other].id } })
  await tick()
  assert.equal(wire.sent.at(-1).result.content.i, other)
  wire.reply(sent[other], text('ok'))
  assert.equal((await calls[other]).text, 'ok')
  runs[other].dispose()
})

test('duplicate remote task IDs remain private to a run and server', async t => {
  const { manager, ready } = mock(t, [config('a', 'same'), config('b', 'same')], (id, msg) => {
    if (msg.method === 'tools/call') return { task: { taskId: 'duplicate' } }
    if (msg.method === 'tasks/get') return { status: 'completed' }
    if (msg.method === 'tasks/result') return text(id + ':' + msg.params.taskId)
    return catalog(id, msg)
  })
  await ready
  const a = manager.forRun('A'), b = manager.forRun('B')
  const notices = []
  a.onTaskNotice = msg => notices.push(msg)
  const launch = async (run, row) => (await run.call(row.name, {}, signal, row)).text.match(/Async MCP task (\S+)/)[1]
  const [x, y] = await Promise.all(a.tools().map(row => launch(a, row)))
  const z = await launch(b, b.tools()[0])
  assert.equal(new Set([x, y, z]).size, 3)
  assert.equal((await a.taskCheck(x)).result, 'a:duplicate')
  assert.equal((await a.taskCheck(y)).result, 'b:duplicate')
  assert.equal((await b.taskCheck(x)).status, 'unknown')
  assert.equal((await a.taskCheck(z)).status, 'unknown')
  assert.equal(notices.length, 2)
  a.dispose()
  b.dispose()
})

test('HTTP GET retries with negotiated session and stops on close', async t => {
  const gets = []
  let reconnected
  const retry = new Promise(resolve => { reconnected = resolve })
  t.mock.method(global, 'fetch', async (_, opts) => {
    if (opts.method === 'POST') return new Response(null, { status: 202, headers: { 'mcp-session-id': 'session' } })
    gets.push(opts)
    if (gets.length === 2) reconnected()
    return new Response('data: {"method":"event"}\r\n\r\n')
  })
  const http = new HttpTransport('https://mock.invalid', {}, false)
  t.after(() => http.close())
  const messages = []
  http.onMessage = msg => messages.push(msg)
  await http.start()
  await http.sendAsync({ method: 'initialize', id: 1 })
  await http.sendAsync({ method: 'notifications/initialized' })
  const timer = setTimeout(() => reconnected(), 2000)
  await retry
  clearTimeout(timer)
  assert.equal(gets.length, 2)
  assert.equal(gets[0].headers['mcp-session-id'], 'session')
  assert.equal(messages[0].method, 'event')
  http.close()
  assert.ok(gets[1].signal.aborted)
})

test('host tears down only its own callbacks, questions and task stops', async () => {
  const manager = new McpManager()
  const host = new AgentHost({ config: () => ({}), mcp: manager })
  const events = []
  const start = runId => host.start({ runId }, event => events.push({ runId, event }))
  const a = start('a'), b = start('b')
  const runA = host.runs.get('a'), runB = host.runs.get('b')
  const scopeA = runA.ctx.deps.mcp, scopeB = runB.ctx.deps.mcp
  assert.notEqual(scopeA, scopeB)
  assert.equal(manager.elicitationHandler, undefined)
  const question = scopeA.elicitationHandler('mock', {})
  const stopped = []
  for (const ownerRunId of ['a', 'b']) {
    host.tasks.add({ ownerRunId, id: 'same', status: 'running', stop: () => stopped.push(ownerRunId) })
  }
  host.stopTask('b', 'same')
  assert.deepEqual(stopped, ['b'])
  host.abort('a')
  assert.equal((await question).action, 'decline')
  runA.finish()
  await a
  assert.equal(scopeA.onTaskNotice, undefined)
  scopeB.onTaskNotice('alive')
  assert.equal(events.at(-1).runId, 'b')
  const live = scopeB.elicitationHandler('mock', {})
  assert.equal(host.respondQuestion(events.at(-1).event.request.id, {}), true)
  assert.equal((await live).action, 'accept')
  runB.finish()
  await b
  assert.equal(scopeB.onTaskNotice, undefined)
})

test('child waiters can abort shared task polling during input without cancelling the run question', { timeout: 2000 }, async t => {
  const { manager, ready, wires } = mock(t, [config('server')], (id, msg) => {
    if (msg.method === 'tools/call') return { task: { taskId: 'pending' } }
    if (msg.method === 'tasks/get') return { status: 'input-required', elicitation: { message: 'question' } }
    if (msg.method === 'tasks/respond') return {}
    return catalog(id, msg)
  })
  await ready
  const run = manager.forRun('run')
  t.after(() => run.dispose())
  let answer, questionSignal
  run.elicitationHandler = (_, params, signal) => new Promise(resolve => {
    answer = resolve
    questionSignal = signal
  })
  const [tool] = run.tools()
  const launch = await run.call(tool.name, {}, signal, tool)
  const task_id = launch.text.match(/Async MCP task (\S+)/)[1]
  await tick()
  const survivor = run.taskCheck(task_id)
  for (const waiter of [McpTaskCheck, McpTaskResumePolling]) {
    const controller = new AbortController()
    const result = waiter.run({ ctx: { deps: { mcp: run } }, signal: controller.signal }, { task_id })
    controller.abort()
    const outcome = await Promise.race([result, tick().then(() => null)])
    assert.match(outcome?.output || '', /input-required/)
    assert.equal(questionSignal.aborted, false)
  }
  assert.equal(run.taskShowQuestion(task_id).elicitation.message, 'question')
  answer({ action: 'accept' })
  assert.equal((await survivor).elicitation, undefined)
  const sent = wires.get('server').sent
  assert.equal(sent.filter(msg => msg.method === 'tasks/get').length, 1)
  assert.equal(sent.filter(msg => msg.method === 'tasks/respond').length, 1)
})

test('unsolicited notifications need an exact live subscription and never expose payloads', async t => {
  const { manager, ready, wires } = mock(t, [config('a', 'same'), config('b', 'same')], catalog)
  await ready
  const a = manager.forRun('a'), b = manager.forRun('b')
  const wire = wires.get('a')
  const event = { method: 'notifications/custom', params: { secret: 'do not leak' } }
  wire.onMessage(event)
  const exact = { server: 'a', event: event.method }
  const blocked = [
    b.waitForEvent({}, 1000, signal),
    b.waitForEvent({ ...exact, event: 'custom' }, 1000, signal),
    b.waitForEvent({ ...exact, server: 'same' }, 1000, signal)
  ]
  const hit = McpEvents.run({ ctx: { deps: { mcp: a } }, signal }, exact)
  wires.get('b').onMessage(event)
  wire.onMessage({ ...event, params: { requestId: 9999 } })
  assert.equal(await Promise.race([hit, tick().then(() => 'waiting')]), 'waiting')
  wire.onMessage(event)
  const json = JSON.parse((await hit).output)
  assert.equal(json.method, event.method)
  assert.equal(json.params, null)
  assert.deepEqual(a.eventsFor(), [])
  assert.deepEqual(b.eventsFor(), [])
  b.dispose()
  assert.deepEqual(await Promise.all(blocked), [null, null, null])
  const catalogHit = a.waitForEvent({ event: 'list_changed' }, 1000, signal)
  wire.onMessage({ method: 'notifications/resources/list_changed', params: event.params })
  assert.equal((await catalogHit).params, undefined)
  assert.equal(a.eventsFor()[0].params, undefined)
  a.dispose()
  assert.equal(manager.clients.get('a').listeners.size, 0)
})

test('a live subscription cannot intercept another run’s correlated or stale notification', async t => {
  const { manager, ready, wires } = mock(t, [config('a')], catalog)
  await ready
  const a = manager.forRun('a'), b = manager.forRun('b')
  const wire = wires.get('a')
  const [tool] = a.tools()
  const result = a.call(tool.name, {}, signal, tool)
  const msg = wire.sent.at(-1)
  const match = { server: 'a', event: 'notifications/progress' }
  const own = a.waitForEvent({}, 1000, signal)
  const other = b.waitForEvent(match, 1000, signal)
  const notification = { method: match.event, params: { progressToken: msg.id, message: 'private' } }
  wire.onMessage(notification)
  assert.equal((await own).params.message, 'private')
  wire.reply(msg, text('done'))
  await result
  wire.onMessage(notification)
  b.dispose()
  assert.equal(await other, null)
  a.dispose()
})
