const assert = require('node:assert/strict')
require('sucrase/register/ts')
const Module = require('module')
const load = Module._load
Module._load = function (name, ...args) {
  return name === 'electron' ? { app: { getPath: () => process.cwd() } } : load.call(this, name, ...args)
}
const llm = require('../electron/agent/llm')
const { runLoop } = require('../electron/agent/loop')
const { PermissionPolicy } = require('../electron/agent/permissions')
const { buildSystemPrompt } = require('../electron/agent/prompt')
const { collectTools, deferredToolList, STATIC_TOOLS, ToolSearch } = require('../electron/agent/tools')
Module._load = load
const name = i => 'mcp__Alpha__tool' + i
function fixture(tools, chatMode = true, count = 4) {
  const cfg = { mcpToolPolicies: { alpha: {} } }
  const catalog = Array.from({ length: count }, (_, i) => ({
    name: name(i), serverId: 'alpha', revision: 7, server: 'Alpha', tool: 'tool' + i,
    description: 'reports', schema: { type: 'object', description: 'schema sentinel' }
  }))
  const events = []
  const ctx = {
    agentDefs: [], req: { runId: 'test', tools: { mcp: true }, chatMode },
    newId: () => 'perm', emitRoot: e => events.push(e),
    deps: { config: () => cfg, mcp: { tools: () => catalog }, skills: { list: () => [] } }
  }
  return {
    ctx, cfg, events, catalog, def: { tools }, systemOverride: 'base', depth: 0,
    isRoot: false, activatedTools: new Set(), signal: new AbortController().signal,
    messages: [], maxSteps: 1, drainInbox: () => [], toolCount: 0,
    emit: e => events.push(e), emitCall: c => events.push({ call: { ...c } }),
    model: 'fake', providerId: 'openai', baseURL: 'https://example.invalid',
    usage: { inputTokens: 0, outputTokens: 0 },
    policy: new PermissionPolicy({ cwd: process.cwd(), mode: 'auto', bypass: true, trusted: [], toolAllow: new Set([name(0)]) })
  }
}

async function simulate(inst, turns) {
  llm.streamOpenAITurn = async (p, h) => {
    assert.ok(turns.length)
    const batch = turns.shift()
    if (batch instanceof Error) throw batch
    const text = typeof batch === 'string' ? batch : ''
    if (text) h.onText(text)
    const toolCalls = text ? [] : batch
    for (const c of toolCalls) h.onToolStart(c.id, c.name)
    return { text, toolCalls, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3 } }
  }
  assert.equal((await runLoop(inst)).reason, 'max_steps')
  assert.equal(turns.length, 0)
  const ids = inst.messages.flatMap(m => (m.toolCalls || []).map(c => c.id))
  assert.deepEqual(inst.messages.filter(m => m.role === 'tool').map(m => m.toolCallId), ids)
  assert.deepEqual(inst.events.filter(e => ['done', 'denied', 'error'].includes(e.call?.status)).map(e => e.call.id).sort(), ids.sort())
  return inst.messages.filter(m => m.role === 'tool')
}

async function main() {
  for (const chat of [false, true]) for (const count of [3, 4]) {
    for (const tools of [['mcp'], ['mcp__Alpha__'], [name(0)]]) {
      const inst = fixture(tools, chat, count)
      inst.ctx.deferActive = true
      assert.equal(collectTools(inst).tools.length, tools[0] === name(0) ? 1 : count)
      assert.equal(deferredToolList(inst).length, 0)
      inst.def.readOnly = true
      assert.equal(collectTools(inst).tools.length, 0)
      inst.def.readOnly = false
      inst.ctx.req.tools.mcp = false
      assert.equal(collectTools(inst).tools.length, 0)
    }
  }
  const parent = fixture(['ToolSearch', 'mcp'])
  assert.deepEqual(collectTools(parent).tools, [ToolSearch])
  const fork = fixture([name(0)])
  fork.systemOverride = buildSystemPrompt(parent)
  assert.ok(!buildSystemPrompt(fork).includes(name(1)))
  assert.match(buildSystemPrompt(fork), /Connected MCP tools/)
  const resources = fixture(['ListMcpResources', 'ReadMcpResource'], true, 0)
  resources.ctx.deps.mcp.hasResources = () => true
  assert.equal(collectTools(resources).tools.length, 2)

  const search = id => ({ id, name: 'ToolSearch', input: { query: 'reports', max_results: 1 } })
  const receipts = await simulate(parent, [[search('s1'), search('s2')]])
  assert.equal(receipts[0].content, receipts[1].content)
  assert.doesNotMatch(receipts[0].content, /schema sentinel/)
  assert.ok(collectTools(parent).byName.has(name(0)))
  const local = fixture(['ToolSearch', 'mcp'])
  const [receipt] = await simulate(local, [JSON.stringify(search('s3'))])
  assert.match(receipt.content, /schema sentinel/)

  const agent = STATIC_TOOLS.find(t => t.name === 'Agent')
  const invoked = []
  agent.run = async (_, input) => { invoked.push(input.prompt); return { output: input.prompt } }
  const call = (id, prompt) => ({ id, name: 'Agent', input: prompt ? { prompt } : {}, parseError: prompt ? undefined : 'invalid JSON' })
  for (const exhausted of [false, true]) {
    const inst = fixture(['Agent'])
    inst.isRoot = true
    const turns = [[call('good', 'first'), call('broken')], [call('dup', 'first')], exhausted ? [call('again')] : [call('new', 'second'), call('extra', 'second')]]
    const results = await simulate(inst, turns)
    assert.deepEqual(invoked.splice(0), exhausted ? ['first'] : ['first', 'second'])
    assert.equal(results[1].isError, exhausted)
    assert.deepEqual(inst.usage, { inputTokens: 30, outputTokens: 6 })
    assert.equal(inst.events.filter(e => e.type === 'usage').reduce((n, e) => n + e.cacheReadTokens, 0), 9)
  }
  const repeated = fixture(['Agent'])
  repeated.isRoot = true
  await simulate(repeated, [[call('same', 'once'), call('same', 'once')]])
  assert.deepEqual(invoked.splice(0), ['once'])

  const failed = fixture(['Agent'])
  failed.isRoot = true
  const failedResults = await simulate(failed, [
    [call('broken'), call('good', 'keep me')],
    [call('good', 'unrelated'), { ...call('other', 'wrong tool'), name: 'Write' }],
    new Error('repair stream failed')
  ])
  assert.equal(failedResults[0].isError, true)
  assert.deepEqual(invoked.splice(0), ['keep me'])
  assert.deepEqual(failed.usage, { inputTokens: 20, outputTokens: 4 })

  const inst = fixture(['mcp'])
  const invokedMcp = []
  inst.ctx.deps.mcp.call = async (...args) => { invokedMcp.push(args); return { text: 'ok' } }
  const selected = collectTools(inst).byName.get(name(0))
  inst.cfg.mcpToolPolicies.alpha.tool0 = 'deny'
  assert.ok((await selected.run(inst, {}, {})).isError)
  inst.cfg.mcpToolPolicies.alpha.tool0 = 'ask'
  inst.ctx.deps.askPermission = async () => 'allow'
  await simulate(inst, [[{ id: 'm1', name: name(0), input: {} }]])
  assert.equal(inst.events.filter(e => e.type === 'permission').length, 1)
  assert.equal(invokedMcp.length, 1)
  assert.equal(invokedMcp[0][3], inst.catalog[0])
  inst.ctx.deps.askPermission = async () => {
    inst.cfg.mcpToolPolicies.alpha.tool0 = 'deny'
    return 'allow'
  }
  const dispatch = await simulate(inst, [[{ id: 'm2', name: name(0), input: {} }]])
  assert.ok(dispatch.at(-1).isError)
  assert.equal(invokedMcp.length, 1)

  // PreToolUse hooks gate the call itself, even when permissions are bypassed
  const hooked = fixture(['mcp'])
  let ran = 0
  hooked.ctx.deps.mcp.call = async () => { ran++; return { text: 'ok' } }
  hooked.ctx.hookWarned = new Set()
  hooked.cwd = process.cwd()
  const decide = (permissionDecision) => { hooked.ctx.effectiveHooks = [{ event: 'PreToolUse', command: `echo '${JSON.stringify({ hookSpecificOutput: { permissionDecision, permissionDecisionReason: 'hook says' } })}'` }] }
  const use = async (id) => (await simulate(hooked, [[{ id, name: name(0), input: {} }]])).at(-1)
  decide('deny')
  const blocked = await use('h1')
  assert.match(blocked.content, /Blocked by hook: hook says/)
  assert.equal(ran, 0)
  decide('ask')
  hooked.ctx.deps.askPermission = async () => 'deny'
  await use('h2')
  assert.equal(ran, 0)
  hooked.ctx.deps.askPermission = async () => 'allow'
  await use('h3')
  assert.equal(ran, 1)
  assert.equal(hooked.events.filter(e => e.type === 'permission').length, 2)
  console.log('toolCalling: passed')
}
main().catch(e => { console.error(e); process.exitCode = 1 })
