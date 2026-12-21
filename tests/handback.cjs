// No network or Electron: run IDs and persisted agent reports are protocol boundaries.
require('sucrase/register/ts')
const assert = require('node:assert/strict')
const { BackgroundRegistry } = require('../electron/agent/types.ts')
const tasks = new BackgroundRegistry()
const first = { id: 'shared', ownerRunId: 'A', status: 'running' }
const second = { ...first, ownerRunId: 'B' }
tasks.add(first)
tasks.add(second)
assert.equal(tasks.get('shared', 'A'), first)
assert.equal(tasks.get('shared', 'B'), second)
assert.equal(tasks.get('shared', 'unrelated'), undefined)
assert.deepEqual(tasks.list('A'), [first])
console.log('PASS run-scoped task IDs')

const { buildHistory } = require('../src/components/code/util.ts')
const { TaskGet } = require('../electron/agent/tools/tasks.ts')
const { collectReports, reportDigest, acceptsExecution } = require('../src/lib/agentReports.ts')
const { applyManualSkill } = require('../electron/agent/manualSkill.ts')
const { resolveChatSkill } = require('../src/components/chat/slash.ts')
const sub = { executionId: 'e1', status: 'done', result: 'unique finding ' + 'x'.repeat(8000) }
const call = { name: 'Agent', id: 'work', input: { __sub: sub }, status: 'done', output: 'launch receipt' }
const wf = { name: 'Workflow', id: 'wf', input: { __subs: { child: { status:'error', result:'partial work' } } } }
const messages = [{ role:'assistant', toolCalls:[call, wf], segments:[{kind:'tools',calls:[call,wf]}], content:'' }]
const priorReports = collectReports(messages)
const digest = buildHistory(messages)[0].content
assert.match(digest, /unique finding/)
assert.match(digest, /partial work/)
assert.doesNotMatch(digest, /launch receipt/)
assert.ok(digest.length < 1800)
assert.equal(reportDigest(call).includes(priorReports[0].id), true)
assert.equal(acceptsExecution({ executionId:'new', finished:false }, 'old'), false)
assert.equal(acceptsExecution({ executionId:'new', finished:true }, 'new'), false)
assert.equal(acceptsExecution({ executionId:'new', finished:false }, 'new'), true)
assert.equal(resolveChatSkill('/internal', [{ name:'internal', enabled:true, userInvocable:false }]), null)
const { canonicalDisabled, disabledForPreset } = require('../src/lib/skillProfiles.ts')
assert.equal(resolveChatSkill('/翻译 page', [{name:'翻译',enabled:true}])?.args, 'page')
const skills = [
  { id:'file:a', name:'same__a', source:'user', enabled:false, disabledBy:['same'] },
  { id:'file:b', name:'same__b', source:'user', enabled:false, disabledBy:['same'] },
  { id:'mcp:x', name:'prompt', source:'mcp', enabled:false, disabledBy:['prompt'] }
]
assert.deepEqual([...canonicalDisabled(skills,['same','prompt','uninstalled'])].sort(), ['file:a','file:b','mcp:x','uninstalled'])
assert.deepEqual(disabledForPreset(skills,['same','prompt','uninstalled'],['same__a']).sort(), ['file:b','mcp:x','uninstalled'])
console.log('PASS shared legacy aliases migrate without losing disabled prompts')
async function verify() {
  const inst = {tasks:[],isRoot:true,ctx:{deps:{tasks},req:{priorReports,runId:'next'}}}
  assert.match((await TaskGet.run(inst,{taskId:priorReports[0].id})).output, /unique finding/)
  assert.ok((await TaskGet.run({...inst,isRoot:false},{taskId:priorReports[0].id})).isError)
  console.log('PASS agent reports survive segmented history, stay bounded and scoped')
  const input = { id:'cmd:skill:doc:123', role:'user', content:'/doc demo' }
  const req = { messages:buildHistory([input]), tools:{mcp:false} }
  let loads = 0
  const deps = { skills:{loadManual:async(name,args,mcp)=>{
    loads++
    assert.deepEqual([name,args,mcp], ['doc','demo',undefined])
    return {name,body:'manual content',files:[],dir:''}
  }},mcp:{} }
  const loop = req.messages.map(m=>({...m}))
  await applyManualSkill(req,deps,loop)
  assert.match(loop[0].content,/manual content/)
  await applyManualSkill({...req,messages:[input,{role:'user',content:'/doc demo'}]},deps,loop)
  assert.equal(loads,1)
  await assert.rejects(applyManualSkill(req,{ skills:{loadManual:async()=>null} },loop),/not available/i)
  console.log('PASS only explicit current user skill selections are expanded')
}
verify().catch(err=>{console.error(err);process.exitCode=1})

// Exercise the actual renderer event sink with a fake preload bridge, including
// interleaved streaming before the frame flush and a delayed stale completion.
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } })
const Module = require('node:module')
const load = Module._load
let request, emit, saved, seq = 0
Module._load = function(name, ...rest) {
  if (name === '../common') return {}
  if (name === '../../lib/api') return {
    uid: () => 'id-' + ++seq,
    api: {agentRun(req, cb) { request = req; emit = cb; return () => {} }}
  }
  return load.call(this, name, ...rest)
}
const live = require('../src/components/code/useAgentRun.ts')
Module._load = load
const session = {id:'session', model:'test', providerId:'fake', title:'Test', messages:[]}
live.setHost({
  config:{providers:{},defaults:{},code:{},capabilities:{},desktop:{compactionThreshold:100}},
  sessions:[session],onSessionChange(c){saved=c}
})
live.sendMessage(session,'go')
const start = (id, executionId, resumed = false) => emit({ type:'subagent_start', id, executionId, resumed,
  agentType:'worker', description:id, background:true, startedAt:10 })
const done = (id, executionId, result) => emit({ type:'subagent_done', id, executionId, result,
  reason:'stop', status:'done', durationMs:5, toolCount:0 })
for (const id of ['one','two']) {
  emit({type:'tool_call',call:{id,name:'Agent',input:{description:id},status:'done',output:'receipt'}})
  start(id,id)
}
for (const id of ['one','two']) emit({type:'subagent_event',id,executionId:id,event:{type:'usage',inputTokens:5,outputTokens:3}})
done('one','one','first')
done('two','two','second')
assert.equal(live.liveOf(session.id).subagents.one.inputTokens,5)
assert.equal(live.liveOf(session.id).subagents.two.inputTokens,5)
start('one','retry',true)
done('one','one','stale')
assert.equal(live.liveOf(session.id).subagents.one.finished,false)
done('one','retry','revised')
emit({type:'done',reason:'stop'})
assert.equal(saved.usage.inputTokens,10)
assert.match(buildHistory(saved.messages).map(m=>m.content).join(' '),/revised/)
assert.equal(saved.messages[1].segments[0].calls[0].input.__sub.executionId,'retry')
live.sendMessage(saved,'what changed?')
assert.ok(request.priorReports.some(r=>r.result==='revised'))
assert.ok(!request.priorReports.some(r=>r.result==='stale'))
emit({ type:'tool_call',call:{id:'one',name:'Agent',status:'running',input:{description:'unrelated'}} })
emit({type:'done',reason:'aborted'})
assert.ok(saved.messages[1].toolCalls[0].input.__sub.result==='revised' && saved.messages[1].toolCalls[0].status==='done')
assert.equal(saved.messages.at(-1).segments[0].calls[0].status,'error')
console.log('PASS renderer correlates executions, usage and segmented history across runs')
