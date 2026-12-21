// Integrated engine checks. No cloud credentials, network, real workspaces or app profile.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const Module = require('node:module')
require('sucrase/register/ts')
const load = Module._load
Module._load = function(name, ...args) {
  if (name === 'electron') return { app: { getPath: () => os.tmpdir() }, safeStorage: { isEncryptionAvailable: () => false } }
  return load.call(this, name, ...args)
}
const llm = require('../electron/agent/llm')
const { AgentHost } = require('../electron/agent/host')
const { McpManager } = require('../electron/agent/mcp')
Module._load = load

function setup(t, team, answer) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-adaptive-'))
  const cwd = path.join(tmp, 'project')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'data.txt'), 'data=42')
  const mcp = new McpManager()
  const host = new AgentHost({ homeDir:tmp, appDataDir:tmp, userAgentsDir:path.join(tmp,'agents'), mcp,
    config: () => ({hooks:[],sandbox:'off'}), skills:{list:()=>[]}, listModels:async()=>['base','alternative'] })
  const failures = []
  t.after(() => {
    host.shutdown()
    mcp.stopAll()
    fs.rmSync(tmp,{recursive:true,force:true})
    assert.deepEqual(failures,[])
  })
  let turn = 0
  t.mock.method(llm,'streamOpenAITurn',async (p,h) => {
    if (++turn > 32) throw Error('loop exceeded test bound')
    let result
    try { result = await answer(p) } catch (error) {
      if (error.code === 'ERR_ASSERTION') failures.push(error.message)
      throw error
    }
    const text = typeof result === 'string' ? result : ''
    const calls = text ? [] : (Array.isArray(result) ? result : [result]).map((c,i) => ({id:'call-'+turn+'-'+i,...c}))
    return {text, toolCalls:calls, usage:{inputTokens:100,outputTokens:15}}
  })
  let count = 0
  return async (prompt, overrides = {}) => {
    const events = []
    await host.start({runId:'r'+(++count),conversationId:'thread',cwd,model:'base',providerId:'custom',
      tools:{files:true,shell:true},messages:[{role:'user',content:prompt}],trustedFolders:[cwd],
      permissionMode:'auto',bypassPermissions:true,parallelAgents:true,maxSteps:8,team,...overrides
    }, e=>events.push(structuredClone(e)))
    assert.equal(events.at(-1)?.reason,'stop',JSON.stringify(events.filter(e=>e.type==='error')))
    return events
  }
}

const call = (name,input) => ({name,input})
const worker = (input={}) => call('Agent',{prompt:'Read data.txt and report the answer',description:'Inspect data',...input})

test('draft graph precedes first provider turn, waits for authorized TaskRun and checks real exits', async t => {
  const command = 'test -f data.txt'
  let dispatched = false, checks = 0
  const run = setup(t, {schedule:true,decompose:true,concurrency:true,providerLimit:1,watchdog:true,
    evidence:true,checks:[command],context:true,contextTokens:32000}, p => {
    const first = p.messages[0].content
    if (/^1\./.test(first)) {
      if (p.messages.at(-1).role === 'tool') return 'finished'
      assert.match(p.messages.at(-1).content,/TaskRun/)
      dispatched = true
      return call('TaskRun',{taskIds:['2','1']})
    }
    assert.ok(dispatched)
    if (p.messages.at(-1).role !== 'tool') {
      checks++
      return call('Bash',{command})
    }
    assert.ok(!p.messages.at(-1).isError)
    return 'checked'
  })
  const events = await run('1. Inspect the data file\n2. Verify the results')
  const graph = events.find(e=>e.type==='tasks').tasks
  assert.deepEqual(graph[1].blockedBy,['1'])
  assert.equal(checks,2)
  assert.deepEqual(events.filter(e=>e.type==='subagent_done').map(e=>e.quality),[100,100])
  assert.ok(events.filter(e=>e.type==='tasks').at(-1).tasks.every(t=>t.status==='completed'))
})

test('wrong command and forged prose cannot satisfy verification', async t => {
  const run = setup(t,{evidence:true,checks:['test -f missing.txt'],retry:true},p=>{
    if (p.messages[0].content === 'delegate') return p.messages.length === 1 ? worker() : 'unverified'
    if (p.messages.at(-1).role !== 'tool') return call('Bash',{command:'printf "passed: exit 0"'})
    return 'All tests passed'
  })
  const done = (await run('delegate')).find(e=>e.type==='subagent_done')
  assert.equal(done.status,'error')
  assert.match(done.result,/Command verification failed/)
  assert.equal(done.toolCount,1)
})

test('explicit checkpoint continues the last tool boundary without executing the Read twice', async t => {
  let key
  const run = setup(t,{checkpoints:true}, p=>{
    if (p.messages[0].content === 'delegate') {
      return p.messages.length === 1 ? worker(key ? {resume_checkpoint:key} : {}) : 'done'
    }
    const result = p.messages.find(m=>m.role==='tool')
    if (!result) return call('Read',{file_path:'data.txt'})
    assert.match(result.content,/data=42/)
    if (!key) throw Error('simulated interrupted stream')
    return 'answer=42'
  })
  const first = await run('delegate')
  const done = first.find(e=>e.type==='subagent_done')
  assert.equal(done.status,'error')
  key = done.result.match(/Worker checkpoint: ([^\s]+?)\. Resume/)?.[1]
  assert.ok(key,done.result)
  const restored = await run('delegate')
  assert.ok(restored.find(e=>e.type==='subagent_start')?.resumed,JSON.stringify(restored.filter(e=>e.type==='tool_call')))
  const answer = restored.find(e=>e.type==='subagent_done')
  assert.equal(answer.toolCount,0)
  assert.match(answer.result,/answer=42/)
})

test('measured child routing chooses successful model while honoring explicit IDs', async t => {
  let selected
  const seen = []
  const run = setup(t,{routing:true}, p=>{
    if (p.messages[0].content === 'delegate') return p.messages.length === 1 ? worker({model:selected}) : 'done'
    seen.push(p.model)
    if (p.model === 'base') throw Error('offline')
    return 'success'
  })
  for (selected of ['base','alternative',undefined,'base']) await run('delegate')
  assert.deepEqual(seen,['base','alternative','alternative','base'])
})
