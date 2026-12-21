// Offline provider protocol fixtures; exercise real streaming and runLoop without a key.
const assert = require('node:assert/strict')
require('sucrase/register/ts')
const Module = require('module')
const load = Module._load
Module._load = function (name, ...args) {
  if (name === 'electron') return { app: { getPath: () => process.cwd() } }
  if (name === './workspaceGuard') return { guardedTool: (_, __, ___, run) => run() }
  return load.call(this, name, ...args)
}
const llm = require('../electron/agent/llm')
const { runLoop } = require('../electron/agent/loop')
const { AgentInstance, RunContext } = require('../electron/agent/instance')
const { SYSTEM_STATIC_BREAKPOINT } = require('../electron/agent/prompt')
const { AgentBudget } = require('../electron/agent/agentControls')
Module._load = load

const originalFetch = global.fetch
const requests = []
const pending = []
global.fetch = async (url, { body }) => {
  requests.push({ url, ...JSON.parse(body) })
  assert.ok(pending.length, 'unexpected provider call')
  return pending.shift()
}
const sse = (...events) => new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
const chat = () => sse({ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 20 } } })
const complete = (...output) => sse({ type: 'response.completed', response: {
  id: 'resp_1', output, usage: { input_tokens: 20, output_tokens: 5, input_tokens_details: { cached_tokens: 12 } }
} })
const p = {
  model: 'gpt-5', baseURL: 'https://api.openai.com/v1', effort: 'low',
  sessionId: 'test', system: 'fixed' + SYSTEM_STATIC_BREAKPOINT + 'dynamic',
  tools: ['Z', 'A'].map(name => ({ name, schema: { type: 'object' } })),
  messages: [{ role: 'user', content: 'Find names' }], signal: new AbortController().signal
}
const h = { onText() {}, onToolStart() {}, onThinking() {} }
const rates = { max_usd: 1, model: p.model, input_usd_per_million: 1, output_usd_per_million: 5 }
function fixture(team, parent) {
  const events = []
  const emit = e => events.push(e)
  const controller = new AbortController()
  const cwd = process.cwd()
  const ctx = parent?.ctx || new RunContext({ runId: 'same', team, cwd, tools: {}, model: p.model }, {
    config: () => ({ hooks: [] }), skills: { list: () => [] }, mcp: { tools: () => [] }
  }, emit, controller)
  const inst = new AgentInstance({ ...p, id: parent ? 'child' : 'main', cwd, ctx, parent, controller,
    signal: controller.signal, providerId: 'custom', effort: 'high', messages: structuredClone(p.messages),
    maxSteps: 1, emit, def: parent ? { name: 'test', tools: [] } : null, policy: { mode: 'manual' } })
  if (!parent) ctx.root = inst
  return Object.assign(inst, { events })
}

async function main() {
  pending.push(chat(), chat())
  await llm.streamOpenAITurn(p, h)
  await llm.streamOpenAITurn({ ...p, sessionId: 'different', tools: [...p.tools].reverse(), system: p.system + '!' }, h)
  assert.equal(requests[0].store, undefined)
  assert.equal(requests[0].prompt_cache_key, requests[1].prompt_cache_key)
  assert.deepEqual(requests[0].tools, requests[1].tools)
  assert.equal(requests[0].reasoning_effort, 'low')
  assert.ok(!requests[0].messages[0].content.includes(SYSTEM_STATIC_BREAKPOINT))
  pending.push(chat())
  await llm.streamOpenAITurn({ ...p, cursor: {}, baseURL: 'https://api.openai.com.example.org/v1' }, h)
  assert.equal(requests.at(-1).store, undefined)
  assert.equal(requests.at(-1).prompt_cache_key, undefined)
  assert.equal(requests.at(-1).reasoning_effort, undefined)
  const cursor = {}
  const item = { type: 'function_call', name: 'A', arguments: '{"x":1}', call_id: 'call_a' }
  pending.push(complete(item))
  const first = await llm.streamOpenAITurn({ ...p, cursor }, h)
  assert.equal(first.usage.cacheReadTokens, 12)
  assert.equal(requests.at(-1).store, true)
  const next = { ...p, cursor, messages: [...p.messages, { role: 'assistant', content: '', toolCalls: first.toolCalls },
    { role: 'tool', toolCallId: 'call_a', content: 'result' }] }
  pending.push(complete(item))
  await llm.streamOpenAITurn(next, h)
  assert.equal(requests.at(-1).previous_response_id, 'resp_1')
  assert.deepEqual(requests.at(-1).input, [{ type: 'function_call_output', call_id: 'call_a', output: 'result' }])
  next.messages[1].toolCalls[0].input.x = 2
  next.messages.push(...next.messages.slice(1))
  pending.push(complete(item))
  await llm.streamOpenAITurn(next, h)
  assert.equal(requests.at(-1).previous_response_id, undefined)
  assert.equal(requests.at(-1).input[1].arguments, '{"x":2}')
  pending.push(new Response('unsupported', { status: 400 }), chat())
  await llm.streamOpenAITurn(next, h)
  assert.ok(cursor.disabled)
  assert.equal(requests.at(-1).messages.length, next.messages.length + 1)
  pending.push(sse({ type: 'response.output_text.delta', delta: 'partial' }))
  await assert.rejects(llm.streamOpenAITurn({ ...p, cursor: {} }, h), /interrupted/)
  console.log('PASS opt-in incremental tool history, mutation reset, stateless fallback, interrupted stream')
  // Drive real runLoop transcript creation, including the assistant object
  // and resulting tool error. No test-constructed assistant message here.
  const active = fixture({ incremental: true, adaptive: true, budget: rates })
  active.maxSteps = 2
  pending.push(complete(item), complete({ type: 'message', content: [{ type: 'output_text', text: 'done' }] }))
  assert.deepEqual(await runLoop(active), { reason: 'stop', text: 'done' })
  assert.equal(requests.at(-2).previous_response_id, undefined)
  assert.equal(requests.at(-1).previous_response_id, 'resp_1')
  assert.deepEqual(requests.at(-1).input, [{ type: 'function_call_output', call_id: item.call_id, output: active.messages[2].content }])
  assert.match(active.messages[2].content, /Unknown tool/)
  assert.equal(active.events.filter(e => e.type === 'usage').length, 2)
  const fresh = fixture({ incremental: true })
  pending.push(complete({ type: 'message', content: [{ type: 'output_text', text: 'fresh' }] }))
  await runLoop(fresh)
  assert.equal(requests.at(-1).previous_response_id, undefined)
  assert.equal(requests.at(-1).input[0].content, 'Find names')
  console.log('PASS real loop second turn sends only tool output, no cursor reuse across runs')

  const repair = fixture({ incremental: true, budget: rates })
  repair.maxSteps = 2
  pending.push(complete({ ...item, arguments: '?!' }), sse({
    choices: [{ delta: { tool_calls: [{ id: 'fixed', index: 0, function: { name: 'A', arguments: '{"x":2}' } }] } }],
    usage: { prompt_tokens: 30, completion_tokens: 2 }
  }), complete({ type: 'message', content: [{ type: 'output_text', text: 'done' }] }))
  await runLoop(repair)
  assert.match(requests.at(-2).url, /chat\/completions$/)
  assert.equal(requests.at(-2).store, undefined)
  assert.equal(requests.at(-1).previous_response_id, undefined)
  assert.equal(requests.at(-1).input[1].arguments, '{"x":2}')
  assert.equal(repair.events.filter(e => e.type === 'usage').length, 3)
  console.log('PASS metered repair is stateless and corrected history starts a new chain')

  const anthropic = llm.anthropicRequestBody({ ...p, effort: 'high', maxOutputTokens: 100 }, true)
  assert.equal(anthropic.max_tokens, 100)
  assert.equal(anthropic.thinking, undefined)
  assert.equal(JSON.stringify(anthropic).match(/cache_control/g).length, 4)
  pending.push(sse(
    { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 } } },
    { type: 'message_delta', usage: { input_tokens: 10, output_tokens: 5 } }
  ))
  assert.equal((await llm.streamAnthropicTurn(p, h)).usage.inputTokens, 60)
  console.log('PASS stable prefixes, Anthropic cache markers and inclusive input accounting')

  const ledger = new AgentBudget({ ...rates, max_tokens: 100 }, p.model)
  assert.throws(() => ledger.reserve('wrong', 5, 5), /price/)
  const held = ledger.reserve(p.model, 25, 50)
  assert.throws(() => ledger.reserve(p.model, 25, 50), /pending/)
  held.release()
  ledger.charge(25, 20)
  assert.equal(ledger.reserve(p.model, 40, 50).maxOutputTokens, 15)
  const root = fixture({ adaptive: true, budget: rates })
  pending.push(chat(), chat())
  await runLoop(root)
  assert.equal(requests.at(-1).reasoning_effort, 'low')
  assert.equal(root.events.find(e => e.type === 'usage').costUsd, 40 / 1e6)
  const child = fixture(null, root)
  await runLoop(child)
  assert.equal(requests.at(-1).reasoning_effort, 'high')
  const shared = fixture({ budget: { max_tokens: 50000 } })
  pending.push(sse({ choices: [], usage: { prompt_tokens: 49999, completion_tokens: 1 } }))
  await assert.rejects(runLoop(fixture(null, shared)), /token budget/)
  await assert.rejects(runLoop(shared), /token budget/)
  const tight = fixture({ budget: { max_tokens: 1 } })
  await assert.rejects(runLoop(tight), /budget/)
  const failed = fixture({ budget: rates })
  pending.push(new Response('', { status: 503 }))
  await assert.rejects(runLoop(failed), /automatic retry blocked/)
  await assert.rejects(runLoop(fixture(null, failed)), /automatic retry blocked/)
  pending.push(chat())
  await runLoop(fixture({ budget: rates }))
  assert.equal(pending.length, 0)
  console.log('PASS adaptive root, explicit child, aggregate reservations, preflight, usage, retry and run isolation')
}
main().finally(() => { global.fetch = originalFetch }).catch(err => { console.error(err); process.exitCode = 1 })
