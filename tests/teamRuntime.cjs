const assert = require('node:assert/strict')
const { test } = require('node:test')
const os = require('node:os')
require('sucrase/register/ts')
const { AgentInstance, RunContext } = require('../electron/agent/instance')
const {
  acquireWorker, acquireProvider, reportThrottle, waitForWorker, watchWorker, pauseWatch, pulse
} = require('../electron/agent/teamRuntime')

function run(team) {
  const abort = new AbortController()
  const ctx = new RunContext({ team, cwd: '.' }, {}, () => {}, abort)
  ctx.root = new AgentInstance({ id: 'main', ctx, signal: abort.signal, controller: abort })
  return ctx
}

function worker(ctx, id, assignment = 'Find files', parent = ctx.root) {
  const controller = new AbortController()
  const inst = new AgentInstance({
    ctx, id, parent, controller, signal: controller.signal, providerId: 'openai',
    baseURL: 'https://example.org/v1/'
  })
  const h = { inst, id, assignment }
  ctx.handles.set(id, h)
  return h
}

async function pending(p) {
  assert.equal(await Promise.race([p, new Promise(resolve => setImmediate(resolve, 'pending'))]), 'pending')
}

test('fixed pool preserves four slots, cancellation and separate nested capacity', async () => {
  const ctx = run()
  const first = worker(ctx, 'first')
  const slots = await Promise.all([first, ...[1, 2, 3].map(i => worker(ctx, String(i)))].map(acquireWorker))
  const cancelled = worker(ctx, 'cancelled')
  const job = acquireWorker(cancelled)
  await pending(job)
  cancelled.inst.controller.abort()
  assert.equal(await job, undefined)
  const next = acquireWorker(worker(ctx, 'next'))
  await pending(next)
  ;(await acquireWorker(worker(ctx, 'nested', 'Refactor', first.inst)))()
  slots[0]()
  ;(await next)()
  slots.forEach(release => release())
})

test('complex work costs more; re-sample free memory before admitting queued work', async t => {
  let free = 8 * 1024 ** 3
  t.mock.method(os, 'freemem', () => free)
  const ctx = run({ concurrency: true })
  const a = await acquireWorker(worker(ctx, 'a', 'Migrate database'))
  const b = await acquireWorker(worker(ctx, 'b', 'Refactor'))
  const c = acquireWorker(worker(ctx, 'c'))
  await pending(c)
  free = 0
  a()
  await pending(c)
  b()
  const release = await c
  const d = acquireWorker(worker(ctx, 'd'))
  await pending(d)
  free = 8 * 1024 ** 3
  const e = acquireWorker(worker(ctx, 'e'))
  ;(await d)()
  ;(await e)()
  release()
})

test('endpoint limits span sessions; cancelled requests leave queue and cooldown recovers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const make = id => worker(run({ concurrency: true, providerLimit: 2 }), id).inst
  const a = make('a'), b = make('b'), c = make('c')
  b.baseURL = 'https://EXAMPLE.org/v1'
  const one = await acquireProvider(a)
  const two = await acquireProvider(b)
  const queued = acquireProvider(c)
  await pending(queued)
  c.controller.abort()
  await assert.rejects(queued, { name: 'AbortError' })
  const other = make('other')
  other.baseURL = 'https://another.example.org/v1'
  ;(await acquireProvider(other))()
  reportThrottle(a)
  one()
  const waiting = acquireProvider(a)
  await pending(waiting)
  t.mock.timers.tick(30_000)
  ;(await waiting)()
  two()
})

test('wait graph cleans up joins and aborts only the workers in a circular wait', () => {
  const ctx = run({ watchdog: true })
  const a = worker(ctx, 'a'), b = worker(ctx, 'b')
  waitForWorker(a.inst, 'b')()
  waitForWorker(b.inst, 'a')
  assert.equal(a.inst.signal.aborted, false)
  const clear = waitForWorker(ctx.root, 'b')
  waitForWorker(a.inst, 'main')
  for (const h of [a, b]) {
    assert.match(h.stallReason, /circular wait a → main → b → a/)
    assert.equal(h.inst.signal.aborted, true)
  }
  assert.equal(ctx.root.signal.aborted, false)
  clear()
})

test('disabled features leave provider calls and waits unrestricted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const ctx = run({ providerLimit: 1, stallSeconds: 30 })
  const a = worker(ctx, 'a')
  const stop = watchWorker(a)
  const clear = waitForWorker(a.inst, a.id)
  const release = await acquireProvider(a.inst)
  reportThrottle(a.inst)
  const second = await acquireProvider(a.inst)
  t.mock.timers.tick(60_000)
  assert.equal(a.inst.signal.aborted, false)
  second()
  release()
  clear()
  stop()
})

test('child progress and approvals protect waiting ancestors; quiet waits expire, cleanup disarms', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const ctx = run({ watchdog: true, stallSeconds: 30 })
  const a = worker(ctx, 'a'), b = worker(ctx, 'b')
  const stopA = watchWorker(a), stopB = watchWorker(b)
  const clear = waitForWorker(a.inst, 'b')
  const resume = pauseWatch(b.inst)
  t.mock.timers.tick(45_000)
  resume()
  t.mock.timers.tick(20_000)
  pulse(b.inst, { type: 'text', content: 'working' })
  t.mock.timers.tick(20_000)
  assert.equal(a.inst.signal.aborted || b.inst.signal.aborted, false)
  stopB()
  pulse(a.inst, { type: 'notice', message: 'still waiting' })
  t.mock.timers.tick(10_000)
  assert.equal(a.inst.signal.aborted, true)
  assert.match(a.stallReason, /waiting for b/)
  assert.equal(b.inst.signal.aborted, false)
  clear()
  stopA()
})
