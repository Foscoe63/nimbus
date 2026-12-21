require('sucrase/register/ts')
const assert = require('node:assert/strict')
const Module = require('node:module')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { AgentInstance, RunContext } = require('../electron/agent/instance')

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-worker-'))
const cwd = path.join(base, 'project')
const data = path.join(base, 'profile')
const dir = path.join(data, 'worker-steps')
fs.mkdirSync(cwd)
let usable = true
let serialized
const safeStorage = {
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString(text) {
    serialized = text
    return Buffer.from(Buffer.from(text).toString('base64'))
  },
  decryptString(buf) { return Buffer.from(buf.toString(), 'base64').toString() }
}
const load = Module._load
let inventory = ['Read', 'Write']
Module._load = function (name, parent, ...args) {
  if (name === 'electron') return { safeStorage }
  if (name === '../store') return { safeStorageUsable: () => usable }
  if (name === './tools' && parent.filename.endsWith('workerCheckpoint.ts')) {
    return { toolInventory: () => ({ eager: inventory.map(name => ({ name })), deferred: [] }) }
  }
  return load.call(this, name, parent, ...args)
}
const modulePath = require.resolve('../electron/agent/workerCheckpoint')
function restart() {
  delete require.cache[modulePath]
  return require(modulePath)
}
let api = restart()
function worker() {
  const ac = new AbortController()
  const ctx = new RunContext({ cwd, conversationId: 'session', team: { checkpoints: true } },
    { config: () => ({}) }, () => {}, ac)
  ctx.appDataDir = data
  const inst = new AgentInstance({
    id: 'w', ctx, parent: { tasks: [] }, messages: [{ role: 'user', content: 'private assignment' }],
    def: { name: 'test', tools: 'all' }, model: 'demo', providerId: 'mock', cwd,
    policy: { mode: 'manual' }, apiKey: 'private-key', signal: ac.signal
  })
  const h = { id: 'w', inst, assignment: inst.messages[0].content, reason: 'error' }
  ctx.handles.set(h.id, h)
  return h
}
function call(w, name = 'Read', id = 'one') {
  w.messages.push({ role: 'assistant', content: 'checking', rawBlocks: [{ thinking: 'private thought' }],
    toolCalls: [{ name, id, input: { file_path: 'test.txt' } }] })
}
function result(w, id = 'one') {
  w.messages.push({ role: 'tool', toolCallId: id, content: 'private result' })
}
async function snapshot(h) {
  call(h.inst)
  result(h.inst)
  await api.saveWorkerStep(h.inst)
  await api.finishWorker(h)
  return api.workerStepKey(h.inst)
}
async function test() {
  for (const bad of [
    w => { w.messages.at(-1).isError = true },
    w => { w.messages.at(-1).toolCallId = 'unmatched' },
    w => { w.messages.at(-1).content = w.apiKey },
    w => { w.messages.at(-1).content = 'x'.repeat(300000) },
    w => { w.messages[1].toolCalls.push({ id: 'two', name: 'Write', input: {} }) },
    w => { w.budget = {} }
  ]) {
    const { inst } = worker()
    call(inst)
    result(inst)
    bad(inst)
    await api.saveWorkerStep(inst)
    assert.equal(api.workerStepKey(inst), undefined)
  }
  const h = worker()
  const key = await snapshot(h)
  assert.ok(key)
  call(h.inst)
  await assert.rejects(api.beginWorkerStep(h.inst))
  assert.doesNotMatch(serialized, /private thought|private assignment|private-key|rawBlocks/)
  assert.match(serialized, /private result/)
  const file = path.join(dir, key)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /private|checking|test.txt/)
  api = restart()
  const fresh = worker()
  assert.match((await api.listWorkerSteps(fresh.inst.ctx)).join(''), new RegExp(key))
  for (const change of [
    h => { h.assignment += '!' }, h => { h.inst.model = 'other' },
    h => { h.inst.ctx.req.conversationId = 'other' }, h => { h.inst.bypass = true },
    h => { h.inst.isFork = true }, h => { h.worktree = {} }, h => { h.remoteWork = {} },
    h => { h.inst.ctx.req.team.checkpoints = false }, h => { h.inst.budget = {} }
  ]) {
    const next = worker()
    change(next)
    await assert.rejects(api.restoreWorker(next, key))
    assert.equal(next.inst.messages.length, 1)
  }
  inventory.push('Bash')
  await assert.rejects(api.restoreWorker(worker(), key))
  inventory.pop()
  await assert.rejects(api.restoreWorker(worker(), '../' + key))
  fresh.inst.readSet.set('test.txt', 1)
  await api.restoreWorker(fresh, key)
  assert.equal(fresh.inst.readSet.size, 0)
  assert.equal(fresh.inst.messages[2].content, 'private result')
  assert.equal(fresh.inst.messages[1].rawBlocks, undefined)
  await assert.rejects(api.restoreWorker(worker(), key))

  call(fresh.inst, 'Read', 'two')
  await api.beginWorkerStep(fresh.inst)
  assert.ok(fs.existsSync(file))
  result(fresh.inst, 'two')
  const rename = fs.renameSync
  fs.renameSync = () => { throw Error('interrupted') }
  try { await api.saveWorkerStep(fresh.inst) } finally { fs.renameSync = rename }
  api = restart()
  const resumed = worker()
  await api.restoreWorker(resumed, key)
  assert.equal(resumed.inst.messages.length, 4)
  call(resumed.inst, 'Write', 'two')
  const unlink = fs.unlinkSync
  fs.unlinkSync = () => { throw Error('invalidation failed') }
  try { await assert.rejects(api.beginWorkerStep(resumed.inst)) } finally { fs.unlinkSync = unlink }
  await api.beginWorkerStep(resumed.inst)
  assert.ok(!fs.existsSync(file))
  api = restart()
  await assert.rejects(api.restoreWorker(worker(), key))
  await api.saveWorkerStep(resumed.inst)
  assert.equal(api.workerStepKey(resumed.inst), undefined)
  result(resumed.inst, 'two')
  await api.saveWorkerStep(resumed.inst)
  assert.ok(api.workerStepKey(resumed.inst))
  resumed.reason = 'stop'
  await api.finishWorker(resumed)
  assert.deepEqual(fs.readdirSync(dir), [])

  const changed = await snapshot(worker())
  fs.writeFileSync(path.join(cwd, 'changed'), 'updated')
  await assert.rejects(api.restoreWorker(worker(), changed))
  const stale = await snapshot(worker())
  const now = Date.now
  Date.now = () => now() + 25 * 3600 * 1000
  try { await assert.rejects(api.restoreWorker(worker(), stale)) } finally { Date.now = now }
  fs.symlinkSync(cwd, path.join(cwd, 'unsupported'))
  assert.equal(await snapshot(worker()), undefined)
  fs.unlinkSync(path.join(cwd, 'unsupported'))
  usable = false
  const before = fs.readdirSync(dir)
  const volatile = await snapshot(worker())
  assert.deepEqual(fs.readdirSync(dir), before)
  await api.restoreWorker(worker(), volatile)
  api = restart()
  await assert.rejects(api.restoreWorker(worker(), volatile))
  console.log('PASS worker checkpoints: boundaries, encryption, interruption, scope, expiry and explicit resume')
}
test().finally(() => {
  Module._load = load
  fs.rmSync(base, { recursive: true, force: true })
}).catch(e => { console.error(e); process.exitCode = 1 })
