// Standalone: [NIMBUS_BENCH_ROOT=/path/to/checkout] node tests/agentBenchmark.cjs
// Measures engine overhead and context, not model intelligence or network latency.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')

const root = path.resolve(process.env.NIMBUS_BENCH_ROOT || path.join(__dirname, '..'))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-bench-'))
after(() => fs.rmSync(home, { recursive: true, force: true }))
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: '1'
})
global.fetch = async () => { throw new Error('Benchmark network disabled') }
require('sucrase/register/ts')
const load = Module._load
Module._load = function (name, ...args) {
  if (name === 'electron') return { app: { getPath: () => home } }
  return load.call(this, name, ...args)
}
const agent = name => require(path.join(root, 'electron/agent', name))
const llm = agent('llm')
const { AgentHost } = agent('host')
const { McpManager } = agent('mcp')
Module._load = load

const read = id => [{ id, name: 'Read', input: { file_path: 'ledger.txt' } }]
const total = text => text.match(/total=(\d+)/)?.[1]
const workerPrompt = 'Read ledger.txt and report total.'
const tasks = [
  { id: 'repeat', expected: '17/17/17', calls: 3, promptBudget: 48000 },
  { id: 'changed', expected: '17/17/42', calls: 3, promptBudget: 48000 },
  { id: 'handoff', expected: 'verified 17', calls: 2, promptBudget: 36000, worker: 'stop' },
  { id: 'worker-error', expected: 'unverified: worker offline', calls: 1, promptBudget: 27000, worker: 'error' },
  { id: 'missing', expected: 'ledger unavailable', calls: 1, promptBudget: 18000 }
]

async function benchmark(t, task) {
  const cwd = fs.mkdtempSync(path.join(home, 'task-'))
  const file = path.join(cwd, 'ledger.txt')
  const write = value => fs.writeFileSync(file, 'item amount=001 currency=USD\n'.repeat(400) + `total=${value}`)
  if (task.id !== 'missing') write(17)
  const mcp = new McpManager()
  const host = new AgentHost({
    config: () => ({}), homeDir: home, appDataDir: home, userAgentsDir: path.join(home, 'agents'),
    skills: { list: () => [] }, mcp, listModels: async () => ['local']
  })
  t.after(() => { host.shutdown(); mcp.stopAll() })
  let estimatedPromptTokens = 0, turns = 0, diskReads = 0
  const results = [], events = []
  const originalRead = fs.readFileSync
  t.mock.method(fs, 'readFileSync', function (target, ...args) {
    if (target === file) diskReads++
    return originalRead.call(this, target, ...args)
  })

  function respond(messages) {
    const last = messages.filter(m => m.role === 'tool').at(-1)
    if (messages[0].content === workerPrompt) {
      if (task.worker === 'error') throw new Error('worker offline')
      return last ? `total=${total(last.content)}` : read('worker-read')
    }
    if (task.worker) {
      if (!last) return [{ id: 'delegate', name: 'Agent', input: { description: 'Verify ledger total', prompt: workerPrompt } }]
      if (last.isError && last.content.includes('worker offline')) return 'unverified: worker offline'
      return `verified ${total(last.content)}`
    }
    if (!last) return read('read1')
    if (last.isError) return /not found/i.test(last.content) ? 'ledger unavailable' : 'unexpected failure'
    // An explicit unchanged reference can reuse a prior observation, never an empty reply.
    const value = total(last.content) ?? (/unchanged|not changed|same as/i.test(last.content) ? results.at(-1) : undefined)
    results.push(value)
    if (results.length === 2 && task.id === 'changed') {
      write(42)
      const later = new Date(Date.now() + 2000)
      fs.utimesSync(file, later, later)
    }
    return results.length < 3 ? read('read' + (results.length + 1)) : results.join('/')
  }

  t.mock.method(llm, 'streamOpenAITurn', async ({ system, messages, tools }, h) => {
    if (++turns > 8) throw new Error('Unexpected provider loop')
    // Four serialized characters per token; include worker requests and tool definitions.
    const inputTokens = Math.ceil(JSON.stringify({ system, messages, tools }).length / 4)
    estimatedPromptTokens += inputTokens
    const reply = respond(messages)
    const text = typeof reply === 'string' ? reply : ''
    const toolCalls = text ? [] : reply
    if (text) h.onText(text)
    for (const call of toolCalls) h.onToolStart(call.id, call.name)
    return { text, toolCalls, usage: { inputTokens, outputTokens: Math.ceil(JSON.stringify(reply).length / 4) } }
  })

  const started = performance.now()
  await host.start({
    runId: task.id, cwd, providerId: 'openai', model: 'local', baseURL: 'https://provider.invalid',
    tools: { files: true }, bypassPermissions: true,
    messages: [{ role: 'user', content: task.worker ? 'Delegate ledger verification and report the outcome.'
      : 'Read ledger.txt three times. Report totals in order or explain if unavailable.' }]
  }, e => events.push(e))
  const latencyMs = Math.round(performance.now() - started)
  const of = type => events.filter(e => e.type === type)
  const output = of('text').map(e => e.content).join('').trim()
  const calls = events.map(e => e.type === 'subagent_event' ? e.event : e)
    .filter(e => e.type === 'tool_call' && ['done', 'error'].includes(e.call.status)).map(e => e.call)
  const workers = of('subagent_done').map(e => e.reason)
  const correct = output === task.expected && of('error').length === 0 &&
    of('done').length === 1 && events.at(-1).reason === 'stop' &&
    workers.join() === (task.worker || '') && calls.length >= task.calls &&
    calls.filter(c => c.status === 'error').length === Number(['worker-error', 'missing'].includes(task.id))
  // Wrong answers earn zero. Otherwise 70 for correctness plus up to 10 per budget.
  // Fixed soft targets permit comparisons without flaky timing assertions.
  const points = (actual, target) => 10 * Math.min(1, target / Math.max(1, actual))
  const score = correct ? Math.round(70 + points(calls.length, task.calls) +
    points(latencyMs, 100) + points(estimatedPromptTokens, task.promptBudget)) : 0
  console.log(JSON.stringify({ task: task.id, output, correct, score, turns, toolCalls: calls.length,
    diskReads, readChars: calls.filter(c => c.name === 'Read').map(c => c.output?.length),
    latencyMs, estimatedPromptTokens, workers }))
  assert.ok(correct, JSON.stringify({ expected: task.expected, errors: of('error'), done: of('done') }))
}

for (const task of tasks) test(task.id, { timeout: 15000 }, t => benchmark(t, task))
