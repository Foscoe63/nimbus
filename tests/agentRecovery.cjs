require('sucrase/register/ts')
const assert = require('node:assert/strict')
const Module = require('node:module')
const load = Module._load
Module._load = function (name,...args) {
  if (name === '../common') return { toast() {} }
  return load.call(this,name,...args)
}
const requests = []
global.localStorage = { getItem: () => null }
global.window = { nimbus: { agentRun(req, dispatch) { requests.push({req, dispatch}); return () => {} } } }
const session = {id:'recover', model:'demo', providerId:'mock', status:'running',
  messages:[{role:'user',content:'Inspect'}, {role:'assistant',content:'',toolCalls:[{id:'a',name:'Agent',status:'running'}]}],
  recovery:{planMode:true, workers:[{description:'Check files', tools:['Read']}]}}
let saved = session
function reboot() {
  const path = require.resolve('../src/components/code/useAgentRun.ts')
  delete require.cache[path]
  const engine = require(path)
  engine.setHost({sessions:[saved], onSessionChange:s => {saved=JSON.parse(JSON.stringify(s))},
    config:{providers:{}, code:{}, desktop:{}, defaults:{}, capabilities:{}}})
  engine.recoverInterrupted(saved)
  return engine
}
let engine = reboot()
assert.equal(saved.messages[1].toolCalls[0].status,'error')
assert.equal(engine.liveOf(session.id).recoveryCount,1)
engine = reboot()
assert.equal(engine.liveOf(session.id).recoveryAvailable,true)
assert.equal(requests.length,0)
engine.resumeInterrupted(saved)
engine.resumeInterrupted(saved)
assert.equal(requests.length,1)
assert.equal(requests[0].req.planMode,true)
assert.match(JSON.stringify(requests[0].req.messages),/Check files/)
assert.equal(saved.messages[0].content,'Inspect')
requests[0].dispatch({type:'subagent_start', id:'worker', description:'Verify progress', startedAt:Date.now()})
requests[0].dispatch({type:'subagent_event',id:'worker',event:{type:'tool_call',call:{id:'b',name:'Read',input:{secret:'PRIVATE'}}}})
requests[0].dispatch({type:'question',request:{id:'prompt'}})
assert.equal(saved.recovery.workers[0].description,'Verify progress')
assert.deepEqual(saved.recovery.workers[0].tools,['Read'])
assert.doesNotMatch(JSON.stringify(saved.recovery),/PRIVATE/)
engine = reboot()
engine.dismissInterrupted(saved)
assert.equal(saved.recovery,undefined)
engine = reboot()
assert.equal(engine.liveOf(session.id).recoveryAvailable,false)
assert.equal(requests.length,1)
console.log('PASS restart, no automatic replay, continuation, plan mode, checkpoint and dismissal')
