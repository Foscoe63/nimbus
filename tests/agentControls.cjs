// Offline: mock only Electron and the streaming provider, exercise real dispatch/launch.
const assert = require('node:assert/strict')
require('sucrase/register/ts')
const Module = require('module')
const load = Module._load
Module._load = function (name, ...args) {
  return name === 'electron' ? { app: { getPath: () => process.cwd() } } : load.call(this, name, ...args)
}
const llm = require('../electron/agent/llm')
const { runLoop } = require('../electron/agent/loop')
const { launchAgent, deliverMessage } = require('../electron/agent/subagents')
const { AgentInstance, RunContext } = require('../electron/agent/instance')
const { AgentBudget } = require('../electron/agent/agentControls')
const { TaskList, TaskUpdate } = require('../electron/agent/tools/tasks')
const { STATIC_TOOLS } = require('../electron/agent/tools')
Module._load = load

const cwd = process.cwd()
const events = []
const emit = e => events.push(structuredClone(e))
const abort = new AbortController()
const models = ['tiny-v1', 'base', 'big-v1']
const ctx = new RunContext({ runId: 'test', cwd, tools: { files: true, shell: true } }, {
  config: () => ({ hooks: [], sandbox: 'off' }),
  listModels: async provider => { assert.equal(provider, 'openai'); return models },
  skills: { list: () => [] }, mcp: { tools: () => [] }, tasks: { list: () => [], add: () => {} }
}, emit, abort)
const def = { name: 'general-purpose', source: 'builtin', systemPrompt: 'help', tools: [] }
ctx.agentDefs = [def, { ...def, name: 'fork' }]
const root = ctx.root = new AgentInstance({
  ctx, id: 'main', def: null, emit, model: 'base', providerId: 'openai', cwd,
  signal: abort.signal, controller: abort, system: 'help', messages: [], maxSteps: 1,
  policy: { mode: 'manual', evaluate: () => ({ decision: 'allow' }) }
})
const launch = (input, parent = root, opts = {}) =>
  launchAgent(parent, { prompt: 'Find config', ...input }, { id: 'test' }, opts)
let calls = 0
const answer = (tokens = 50000, toolCalls = []) => ({
  text: 'answer', thinking: '', toolCalls, usage: { inputTokens: tokens, outputTokens: 10 }
})
async function main() {
  llm.streamOpenAITurn = async p => {
    calls++
    assert.equal(p.model, 'tiny-v1')
    return answer()
  }
  const model_options = { simple: models[0], complex: models[2] }
  for (const [input, expected] of [
    [{}, 'base'], [{ model: 'auto', model_options }, 'tiny-v1'],
    [{ model: 'auto', model_options, prompt: 'Refactor security policy' }, 'big-v1'],
    [{ model: 'auto', complexity: 'complex', model_options: { complex: 'other' } }, 'base'],
    [{ model: 'big-v1', model_options }, 'big-v1'], [{ model: 'inherit', model_options }, 'base']
  ]) {
    const result = await launch(input, root, { reuse: async r => ({ output: r.model }) })
    assert.equal(result.output, expected)
  }
  assert.equal(calls, 0)
  console.log('PASS same-provider complexity selection, explicit and inheritance fallbacks')
  // the small-task agent runs on the Small model's own provider, and not at all while switched off
  {
    const smallDef = { ...def, name: 'small-task', readOnly: true, usesSmallModel: true }
    ctx.agentDefs.push(smallDef)
    assert.match((await launch({ subagent_type: 'small-task' })).output, /not switched on/)
    const config = ctx.deps.config
    ctx.deps.config = () => ({ ...config(), smallModels: { agent: { providerId: 'localmlx', model: 'tiny-small', baseURL: 'mlx://in-process' } } })
    let ran
    await launch({ subagent_type: 'small-task', model: 'big-v1' }, root, { reuse: async r => { ran = r.model; return { output: 'seen' } } })
    assert.equal(ran, 'tiny-small')
    ctx.deps.config = config
    ctx.agentDefs.pop()
    console.log('PASS small-task agent uses the Small model and needs it switched on')
  }
  const rates = { max_usd: 0.05, model: 'base', input_usd_per_million: 1, output_usd_per_million: 5 }
  for (const budget of [{ max_usd: 1 }, { ...rates, model: 'wrong' }, { max_tokens: -1 }]) {
    assert.equal((await launch({ budget })).isError, true)
  }
  const money = new AgentBudget(rates, 'base')
  assert.throws(() => money.charge(10000, 10000), /spending budget/)
  assert.throws(() => new AgentBudget(rates, 'base').charge(100, 1, true), /usage unavailable/)
  const tiny = await launch({ budget: { max_tokens: 1 } })
  await tiny.promise
  assert.match(tiny.result, /incomplete: token budget/)
  assert.equal(calls, 0)
  const agent = await launch({ model: 'auto', model_options, budget: { max_tokens: 90000 } })
  await agent.promise
  assert.equal(agent.status, 'done', agent.result)
  await deliverMessage(ctx, root, agent.id, 'continue')
  await agent.promise
  assert.equal(agent.status, 'error')
  assert.match(agent.result, /incomplete: token budget/)
  assert.equal(agent.inst.usage.inputTokens, 50000)
  assert.equal((await deliverMessage(ctx, root, agent.id, 'continue')).isError, true)
  assert.equal(calls, 2)
  llm.streamOpenAITurn = async () => answer(50000, [{ id: 'bad', name: 'Write', input: {}, parseError: 'broken' }])
  const repair = await launch({ budget: { max_tokens: 90000 } })
  await repair.promise
  assert.equal(repair.inst.usage.inputTokens, 100000)
  assert.match(repair.result, /token budget/)
  assert.equal(repair.inst.toolCount, 0)
  llm.streamOpenAITurn = async (_, h) => h.onRetry('retry')
  const retry = await launch({ budget: { max_tokens: 90000 } })
  await retry.promise
  assert.match(retry.result, /retry blocked/)
  console.log('PASS preflight, unknown rates, spending, resume lifetime, repair and transport retries')
  root.tasks.push(...['a', 'b', 'c', 'd'].map(id => ({ id, subject: 'Find config', description: '', status: 'pending' })))
  await TaskUpdate.run(root, { taskId: 'b', addBlockedBy: ['a'] })
  await TaskUpdate.run(root, { taskId: 'c', owner: 'worker' })
  let list = (await TaskList.run(root)).output
  assert.match(list, /delegating #a .*#d .*parallel/)
  assert.match(list, /#b awaits #a/)
  assert.doesNotMatch(list, /delegating .*#c/)
  await TaskUpdate.run(root, { taskId: 'a', status: 'completed' })
  list = (await TaskList.run(root)).output
  assert.match(list, /delegating #b/)
  assert.doesNotMatch(list, /blocked by|awaits/)
  console.log('PASS dependency recommendations exclude owned and blocked work')

  const write = STATIC_TOOLS.find(t => t.name === 'Write')
  let writes = 0
  const bash = STATIC_TOOLS.find(t => t.name === 'Bash')
  const originalBash = bash.run
  const original = write.run
  write.run = async () => { writes++; return { output: 'unexpected' } }
  bash.run = write.run
  const writeCall = { id: 'write', name: 'Write', input: { file_path: 'dummy', content: '' } }
  llm.streamOpenAITurn = async () => answer(100, [{ id: 'plan', name: 'EnterPlanMode', input: {} }, writeCall])
  await runLoop(root)
  assert.equal(root.planMode, true)
  assert.match(root.messages.at(-1).content, /Plan mode/)
  root.planMode = false
  const child = agent.inst
  child.def.tools = ['Write', 'Bash']
  child.policy.evaluate = () => ({ decision: 'ask', summary: 'write' })
  ctx.deps.askPermission = async () => { root.planMode = true; return 'allow' }
  child.budget = undefined
  llm.streamOpenAITurn = async () => answer(100, [writeCall])
  await runLoop(child)
  assert.match(child.messages.at(-1).content, /Plan mode/)
  llm.streamOpenAITurn = async () => answer(100, [{ id: 'shell', name: 'Bash', input: { command: 'touch dummy' } }])
  await runLoop(child)
  assert.match(child.messages.at(-1).content, /Plan mode/)
  root.planMode = false
  assert.equal(writes, 0)
  write.run = original
  bash.run = originalBash
  console.log('PASS plan mode after sibling, pending approval, and during running child')

  const workflow = new AbortController()
  llm.streamOpenAITurn = async () => answer()
  const fork = await launch({ subagent_type: 'fork' }, root, { workflow: true, signal: workflow.signal })
  await fork.promise
  fork.worktree = { path: 'fake' }
  assert.match((await launch({ run_in_background: true }, fork.inst)).output, /isolated parent/)
  delete fork.worktree
  let started
  const streaming = new Promise(resolve => { started = resolve })
  llm.streamOpenAITurn = async p => new Promise((_, reject) => {
    p.signal.addEventListener('abort', () => reject(Error('stopped')))
    started()
  })
  const detached = await launch({ run_in_background: true }, fork.inst)
  assert.equal(detached.workflowOwned, true)
  assert.equal((await deliverMessage(ctx, root, detached.id, 'resume')).isError, true)
  await streaming
  workflow.abort()
  await detached.promise
  assert.equal(detached.status, 'aborted')
  assert.equal(abort.signal.aborted, false)
  console.log('PASS isolated parent rejects detached children; workflow ownership and abort propagate')
}
const watchdog = setTimeout(() => { throw new Error('Agent control test stalled') }, 10000)
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => clearTimeout(watchdog))