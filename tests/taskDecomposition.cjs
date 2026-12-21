const test = require('node:test')
const assert = require('node:assert/strict')
require('sucrase/register/ts')

// No real provider, filesystem checkpoints or worker timers.
const Module = require('node:module')
const load = Module._load
const launched = []
const waiting = new Set()
Module._load = function (name, ...args) {
  if (name === '../workerCheckpoint') return { listWorkerSteps: async () => ['"key-1" job'] }
  if (name === './teamRuntime') return {
    waitForWorker(_, id) {
      waiting.add(id)
      return () => waiting.delete(id)
    }
  }
  if (name === './subagents') return {
    async launchAgent(_, input) {
      launched.push(input)
      return { id: 'worker', promise: Promise.resolve(), reason: 'stop', result: 'ok' }
    }
  }
  return load.call(this, name, ...args)
}
test.after(() => { Module._load = load })
const { decomposeRequest } = require('../electron/agent/taskDecomposition')
const { TaskUpdate, TaskRun, TaskList } = require('../electron/agent/tools/tasks')

function setup(req = {}) {
  let n = 10
  const events = []
  const abort = new AbortController()
  const ctx = {
    abort, stopCallbacks: new Map(), newId: () => 'worker',
    req: { team: { schedule: true, decompose: true }, ...req },
    deps: { config: () => ({ hooks: [] }), tasks: { list: () => [] } },
    emitRoot: e => events.push(e), nextTaskId: () => String(++n)
  }
  const inst = {
    ctx, events, isRoot: true, tasks: [], inbox: [], signal: abort.signal,
    policy: { evaluate: () => ({ decision: 'allow' }) },
    push(s) { this.inbox.push(s) }
  }
  return inst
}

test('numbered steps, explicit references and phase barriers become visible pending tasks, not launches', async () => {
  const root = setup()
  const plan = `Phase 1 (parallel):
1. Inspect UI
2. Audit API
Phase 2:
Step 3: Implement changes
4) Test changes (depends on #3)
5. Update docs (after 3)`
  await decomposeRequest(root, plan)
  await decomposeRequest(root, plan)
  assert.deepEqual(root.tasks.map(t => t.blockedBy), [[], [], ['11', '12'], ['11', '12', '13'], ['11', '12', '13']])
  assert.deepEqual(root.tasks[2].blocks, ['14', '15'])
  assert.equal(root.tasks[3].subject, 'Test changes')
  assert.ok(root.tasks.every(t => t.status === 'pending'))
  assert.deepEqual(root.events, [{ type: 'tasks', tasks: root.tasks }])
  assert.match(root.inbox[0], /Review TaskList.*TaskRun/)
  assert.equal(launched.length, 0)
})

test('serial fallback, bullet steps and explicit fan-in', async () => {
  for (const prompt of ['Please inspect code, then fix bugs and then run tests', 'Tasks:\n- Inspect code\n- Fix bugs\n- Run tests']) {
    const root = setup()
    await decomposeRequest(root, prompt)
    assert.deepEqual(root.tasks.map(t => t.blockedBy), [[], ['11'], ['12']])
  }
  const root = setup()
  await decomposeRequest(root, '1. Add CLI\n2. Add GUI\n3. Test both (depends on 1, 2)')
  assert.deepEqual(root.tasks[2].blockedBy, ['11', '12'])
  const fork = setup()
  await decomposeRequest(fork, 'Inspect code\nFix GUI\nFix CLI (after 1)\nTest both')
  assert.deepEqual(fork.tasks.map(t => t.blockedBy), [[], ['11'], ['11'], ['12', '13']])
})

test('no partial graphs for ambiguous prose, code, invalid dependencies, single or oversized requests', async () => {
  for (const prompt of ['Review notes', 'I would run tests, then fix errors', 'Explain:\n1. Add UI\n2. Test UI',
    '```\n1. Build UI\n2. Run tests\n```', '1. Add UI\n2. Test UI (depends on 9)',
    '1. Add UI\n2. Test UI (depends on foo)', '1. Add UI\n3. Run tests', 'Run tests\n'.repeat(17)]) {
    const root = setup()
    await decomposeRequest(root, prompt)
    assert.deepEqual(root.events, [], prompt)
  }
})

test('requires explicit switches and eligible fresh code root', async () => {
  for (const req of [{ team: {} }, { team: { schedule: true } }, { team: { decompose: true } },
    { chatMode: true }, { sandboxed: true }, { resume: true }, { coworkDir: 'cowork' }, {}]) {
    const root = setup(req)
    if (!Object.keys(req).length) root.isRoot = false
    await decomposeRequest(root, 'Inspect code then fix bugs')
    assert.equal(root.tasks.length, 0)
  }
  const root = setup()
  root.planMode = true
  await decomposeRequest(root, 'Inspect code then fix bugs')
  assert.equal(root.tasks.length, 0)
})

test('cycle is diagnosed on update and preflight, even through unselected prerequisites', async () => {
  const root = setup()
  await decomposeRequest(root, 'Build UI then run tests then write docs')
  const update = await TaskUpdate.run(root, { taskId: '11', addBlockedBy: ['13'] })
  assert.match(update.output, /#11 -> #13 -> #12 -> #11/)
  const progress = []
  const r = await TaskRun.run(root, { taskIds: ['13'] }, { id: 'run', progress: s => progress.push(s) })
  assert.match(progress[0], /#13 -> #12 -> #11 -> #13/)
  assert.match(r.output, /Dependency cycle/)
  assert.equal(launched.length, 0)
})

test('checkpoints are listed and applied only to explicitly mapped assignments; worker waits cleaned up', async () => {
  const root = setup()
  root.ctx.req.team.checkpoints = true
  await decomposeRequest(root, 'Build UI then run tests')
  const listing = await TaskList.run(root, {})
  assert.match(listing.output, /Agent\.resume_checkpoint/)
  assert.match(listing.output, /"key-1"/)
  const run = resumeCheckpoints => TaskRun.run(root, { taskIds: ['11', '12'], resumeCheckpoints }, { id: 'run', progress() {} })
  assert.equal((await run({ 99: 'key-1' })).isError, true)
  const result = await run({ 11: 'key-1' })
  assert.equal(result.isError, false, result.output)
  assert.deepEqual(launched.map(i => i.resume_checkpoint), ['key-1', undefined])
  await TaskUpdate.run(root, { taskId: '12', status: 'pending' })
  assert.equal((await run({ 12: 'key-2' })).isError, false)
  assert.equal(launched[2].prompt, launched[1].prompt)
  assert.equal(launched[2].resume_checkpoint, 'key-2')
  assert.equal(waiting.size, 0)
})
