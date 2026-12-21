// Offline integration: real task tools, agent launches, event stream and run loop.
const assert = require('node:assert/strict')
const test = require('node:test')
require('sucrase/register/ts')
const Module = require('module')
const load = Module._load
Module._load = function (name, ...args) {
  return name === 'electron' ? { app: { getPath: () => process.cwd() } } : load.call(this, name, ...args)
}
const llm = require('../electron/agent/llm')
require('../electron/agent/loop')
const { AgentInstance, RunContext, MAX_PARALLEL_AGENTS } = require('../electron/agent/instance')
const { TaskCreate, TaskRun, TaskUpdate } = require('../electron/agent/tools/tasks')
Module._load = load

const answer = text => ({ text, thinking: '', toolCalls: [], usage: { inputTokens: 10, outputTokens: 10 } })
async function setup(count) {
  const cwd = process.cwd()
  const events = []
  const emit = e => events.push(structuredClone(e))
  const abort = new AbortController()
  const ctx = new RunContext({ cwd, runId: 'schedule', tools: {}, team: { schedule: true } }, {
    config: () => ({ hooks: [], sandbox: 'off' }), skills: { list: () => [] },
    mcp: { tools: () => [] }, tasks: { list: () => [], add: () => {} }
  }, emit, abort)
  ctx.agentDefs = [{ name: 'general-purpose', source: 'builtin', systemPrompt: 'help', tools: [] }]
  const root = ctx.root = new AgentInstance({
    ctx, id: 'main', def: null, emit, model: 'base', providerId: 'openai', cwd,
    signal: abort.signal, controller: abort, system: 'help', messages: [], maxSteps: 2,
    policy: { mode: 'manual', evaluate: () => ({ decision: 'allow' }) }
  })
  const h = { id: 'batch', progress: output => events.push({ type: 'progress', output }) }
  for (let i = 1; i <= count; i++) {
    await TaskCreate.run(root, { subject: `job ${i}`, description: `instructions ${i}` }, h)
  }
  const update = (taskId, fields) => TaskUpdate.run(root, { taskId, ...fields }, h)
  const run = (taskIds = root.tasks.map(t => t.id)) => TaskRun.run(root, { taskIds }, h)
  return { ctx, root, events, run, update, tasks: root.tasks }
}

test('opt-in, root-only, plan mode, selection bounds and denied Agent', async () => {
  const { ctx, root, run } = await setup(1)
  ctx.req.team = undefined
  assert.equal(TaskRun.available(root), false)
  assert.equal((await run()).isError, true)
  ctx.req.team = { schedule: true }
  assert.equal(TaskRun.available({ ...root, isRoot: false }), false)
  root.planMode = true
  assert.equal((await run()).isError, true)
  root.planMode = false
  assert.equal(TaskRun.available(root), true)
  for (const ids of [[], [''], [1], Array(17).fill('1')]) assert.equal((await run(ids)).isError, true)
  root.policy.evaluate = () => ({ decision: 'deny', reason: 'no delegation' })
  assert.match((await run()).output, /no delegation/)
  assert.equal(ctx.handles.size, 0)
})

test('parallel prerequisites, protected acceptance, reports and unique launch IDs', async () => {
  const { events, tasks, run, update, ctx } = await setup(4)
  await update('3', { addBlockedBy: ['1', '2'] })
  const prompts = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  let protectedUpdate
  llm.streamOpenAITurn = async ({ messages }) => {
    const prompt = messages.at(-1).content
    prompts.push(prompt)
    if (prompts.length === 1) {
      protectedUpdate = await update('1', { status: 'completed' })
      await gate
    } else release()
    return answer('report for ' + prompt.match(/instructions \d/)[0])
  }
  const result = await run(['3', '1', '2', '1'])
  assert.equal(result.isError, false, result.output)
  assert.equal(protectedUpdate.isError, true)
  assert.equal(prompts.length, 3)
  assert.match(prompts[2], /report for instructions 1/)
  assert.match(prompts[2], /report for instructions 2/)
  assert.equal(tasks[3].status, 'pending')
  assert.equal(new Set(tasks.slice(0, 3).map(t => t.agentId)).size, 3)
  assert.ok([...ctx.handles.values()].every(h => h.callId === 'batch'))
  assert.ok(events.some(e => e.type === 'tasks' && e.tasks.filter(t => t.status === 'in_progress').length === 2))
  assert.equal((await update('1', { status: 'pending' })).isError, undefined)
})

test('failure blocks descendants; cycles, owners and manual work are left alone', async () => {
  const { run, tasks, update, ctx } = await setup(7)
  await update('1', { addBlocks: ['2'] })
  await update('3', { addBlocks: ['4'], addBlockedBy: ['4'] })
  await update('5', { owner: 'manual' })
  await update('6', { status: 'in_progress' })
  llm.streamOpenAITurn = async ({ messages }) => {
    if (messages.at(-1).content.includes('instructions 1')) throw new Error('provider failed')
    return answer('ok')
  }
  const result = await run()
  assert.equal(result.isError, true)
  assert.match(result.output, /#2 blocked by #1/)
  assert.match(result.output, /#3 blocked by #4/)
  assert.equal(ctx.handles.size, 2)
  assert.match(tasks[0].failure, /provider failed/)
  assert.equal(tasks[0].status, 'pending')
  assert.equal(tasks[4].owner, 'manual')
  assert.equal(tasks[5].status, 'in_progress')
  assert.equal(tasks[6].status, 'completed')
  llm.streamOpenAITurn = async () => answer('fixed')
  assert.equal((await run(['1', '2'])).isError, false)
  assert.equal(tasks[0].failure, undefined)
})

test('stop aborts active workers and prevents queued launches', async () => {
  const { ctx, run, tasks } = await setup(MAX_PARALLEL_AGENTS + 2)
  let calls = 0
  llm.streamOpenAITurn = async ({ signal }) => {
    if (++calls === MAX_PARALLEL_AGENTS) ctx.stopCallbacks.get('batch')()
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    return answer('late')
  }
  const result = await run()
  assert.match(result.output, /cancelled/)
  assert.equal(ctx.handles.size, MAX_PARALLEL_AGENTS)
  assert.ok(tasks.every(t => t.status === 'pending'))
  assert.equal(ctx.stopCallbacks.size, 0)
})
