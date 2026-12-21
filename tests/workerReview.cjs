// Verification is a fresh read-only context inside the original worker slot.
require('sucrase/register/ts')
const assert = require('node:assert/strict')
const { AgentInstance, RunContext } = require('../electron/agent/instance')
const { runReviewed, classifyFailure } = require('../electron/agent/workerReview')
async function scenario(team, outcomes, mutate) {
  const events = []
  const emit = e => events.push(e)
  const ac = new AbortController()
  const ctx = new RunContext({ team, cwd: process.cwd() }, {}, emit, ac)
  const inst = new AgentInstance({
    id:'w',ctx, signal:ac.signal, controller:ac, messages:[{role:'user',content:'assignment'}],
    emit, model:'model', providerId:'mock', cwd:ctx.cwd, maxSteps:3, policy:{}, def:{tools:['Read']}, parent:{tasks:[]}
  })
  const h = {inst, id:'w', assignment:'assignment'}
  const visits = []
  const result = await runReviewed(h, ['Read'], async agent => {
    visits.push(agent)
    if (agent !== inst) {
      assert.equal(agent.def.readOnly,true)
      assert.deepEqual(agent.def.tools,['Read'])
      assert.equal(agent.messages.length,1)
      assert.ok(!JSON.stringify(agent.messages).includes('secret-thought'))
      agent.usage.inputTokens = 7
      agent.emit({type:'usage',inputTokens:7,outputTokens:0})
    } else mutate?.(agent)
    const next = outcomes.shift()
    if (!next) throw Error('unexpected call')
    if (next instanceof Error) throw next
    return {reason:'stop', text: next}
  })
  return {result,visits,events,inst,h}
}
;(async()=>{
  assert.equal(classifyFailure('FAIL: assertion mismatch'), 'model')
  assert.equal(classifyFailure(Error('ECONNRESET')), 'infrastructure')
  assert.equal(classifyFailure('EACCES: permission denied'), 'permission')
  assert.equal(classifyFailure('ENOENT: no such file'), 'assumption')
  assert.equal(classifyFailure('quota exceeded'), 'blocked')
  const normal = await scenario({},['normal'])
  assert.deepEqual(normal.result,{reason:'stop',text:'normal'})
  const approved = await scenario({verify:true,retry:true},['draft','FAIL: check missing','fixed','PASS: checked files'], a=>a.messages.push({role:'assistant',content:'secret-thought'}))
  assert.equal(approved.visits.length,4)
  assert.equal(approved.inst.usage.inputTokens,14)
  assert.equal(approved.result.reason,'stop')
  assert.match(approved.result.text,/fixed/)
  assert.equal(approved.h.quality,90)
  const rejected = await scenario({verify:true},['bad','looks fine'])
  assert.equal(rejected.result.reason,'error')
  const unsafe = await scenario({retry:true},[Error('service interrupted')],a=>a.emitCall({name:'Bash',status:'running'}))
  assert.equal(unsafe.result.reason,'error')
  assert.equal(unsafe.visits.length,1)
  const repaired = await scenario({retry:true},[Error('service interrupted'),'good'])
  assert.equal(repaired.result.reason,'stop')
  assert.match(repaired.inst.messages.at(-1).content,/retry/i)
  assert.match(repaired.inst.messages.at(-1).content,/infrastructure/)
  const assumption = await scenario({retry:true},[Error('failed'),'repaired'],a=>a.emitCall({name:'Read',status:'error',output:'File not found: missing'}))
  assert.match(assumption.inst.messages.at(-1).content,/assumption.*actual paths/)
  const deniedRead = await scenario({retry:true},[Error('service interrupted')],a=>a.emitCall({name:'Read',status:'denied',output:'No'}))
  assert.equal(deniedRead.visits.length,1)
  assert.match(deniedRead.result.text,/Failure: permission/)
  const coded = await scenario({retry:true},[Object.assign(Error('Request failed'), {status:403})])
  assert.equal(coded.visits.length,1)
  const deniedError = await scenario({retry:true},[Error('failed')],a=>a.emitCall({name:'Read',status:'error',output:'EPERM'}))
  assert.equal(deniedError.visits.length,1)
  const limited = await scenario({retry:true},[Error('bad answer'),Error('bad answer'),'unexpected'])
  assert.equal(limited.visits.length,2)
  assert.equal(limited.result.reason,'error')
  const denied = await scenario({retry:true},[Error('permission denied')])
  assert.equal(denied.visits.length,1)
  const aborted = await scenario({retry:true,verify:true},['partial'],a=>a.controller.abort())
  assert.equal(aborted.result.reason,'aborted')
  assert.equal(aborted.visits.length,1)
  console.log('PASS independent review, corrective retry, attribution, abstention, cancellation and unsafe replay guards')
})().catch(e=>{console.error(e);process.exitCode=1})
