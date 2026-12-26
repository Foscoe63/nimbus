const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
require('sucrase/register/ts')
const { chooseMeasuredModel, recordModelOutcome, observeModel, observeEstimated, observeMalformed } =
  require('../electron/agent/modelRouting')

const prompt = 'Read /private/secret.md'
const models = ['baseline', 'alternative']
function run(appDataDir, routing = true) {
  return { ctx: { req: { team: { routing } }, appDataDir }, providerId: 'vendor', baseURL: 'https://secret.endpoint/api' }
}
function choose(parent, input = {}, available = models) {
  return chooseMeasuredModel(parent, available, { model: 'auto', prompt, ...input }, 'baseline')
}
function sample(parent, model, { quality, ms = 100, costs = [], estimated, bad = 0, calls = 0, reason = 'stop' } = {}) {
  const inst = { ...parent, id: 'worker', model }
  if (estimated) observeEstimated(inst)
  for (const costUsd of costs) observeModel(inst, { type: 'usage', costUsd })
  observeMalformed(inst, bad, calls)
  recordModelOutcome({ inst, quality, reason, assignment: prompt, startedAt: 1, endedAt: ms + 1 })
}
function compare(a, b, winner) {
  const parent = run()
  sample(parent, models[0], a)
  sample(parent, models[1], b)
  assert.equal(choose(parent), winner)
}
compare({ quality: 90, ms: 1 }, { quality: 100 }, 'alternative')
compare({ reason: 'error' }, {}, 'alternative')
compare({ calls: 4, bad: 2 }, { calls: 8, bad: 2 }, 'alternative')
compare({ costs: [1, 3], ms: 1 }, { costs: [2] }, 'alternative')
compare({}, { ms: 5 }, 'alternative')
compare({}, { quality: 100, calls: 3, costs: [1] }, 'baseline')
compare({ costs: [1], ms: 1 }, { costs: [0.1, undefined] }, 'baseline')
compare({ costs: [1], ms: 1 }, { costs: [0.1], estimated: true }, 'baseline')
compare({ reason: 'aborted', quality: 0 }, { quality: 100 }, 'baseline')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-routing-'))
try {
  const off = run(dir, false)
  sample(off, models[0])
  assert.deepEqual(fs.readdirSync(dir), [])
  const parent = run(dir)
  assert.equal(choose(parent), 'baseline')
  sample(parent, models[1], { quality: 100 })
  assert.equal(choose(parent), 'baseline') // no comparison
  sample(parent, models[0], { quality: 0 })
  assert.equal(choose(parent), 'alternative')
  assert.equal(choose(run(dir)), 'alternative')
  assert.equal(choose(run(dir, false)), 'baseline')
  assert.equal(choose({ ...parent, providerId: 'other' }), 'baseline')
  assert.equal(choose({ ...parent, baseURL: 'https://other' }), 'baseline')
  assert.equal(choose(parent, { prompt: 'Design a multi-file refactor' }), 'baseline')
  assert.equal(choose(parent, {}, ['baseline']), 'baseline')
  for (const input of [{ model: 'baseline' }, { model: 'inherit' }, { model_options: {} }, { budget: { model: 'baseline' } }]) {
    assert.equal(choose(parent, input), 'baseline')
  }
  parent.ctx.req.team.budget = { model: 'baseline' }
  assert.equal(choose(parent), 'baseline')
  const file = path.join(dir, fs.readdirSync(dir)[0])
  assert.equal(fs.statSync(file).mode & 0o077, 0)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /secret|private|vendor|alternative|baseline/)
  fs.writeFileSync(file, 'not JSON')
  assert.equal(choose(run(dir)), 'baseline')
  for (let n = 0; n < 260; n++) sample(parent, models[0])
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 256)
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
console.log('modelRouting: passed')
{
  require('sucrase/register/ts')
  const assert = require('node:assert/strict')
  const { test } = require('node:test')
  const { modRoute } = require('../electron/agent/modRoute')
  const cfg = {
    defaults: { providerId: 'opencode', model: 'default-model' },
    providers: { opencode: { apiKey: 'a' }, openrouter: { apiKey: 'b', baseURL: 'https://or' }, ollama: { enabled: false } }
  }
  test('a forked chat is answered by its own model; otherwise the default', () => {
    const pick = (want, chat) => { const r = modRoute(cfg, want, chat); return r.providerId + ':' + r.model }
    const chat = { providerId: 'openrouter', model: 'chat-model' }
    assert.deepEqual(modRoute(cfg, '', chat), { providerId: 'openrouter', model: 'chat-model', baseURL: 'https://or', apiKey: 'b' })
    assert.equal(pick('', null), 'opencode:default-model')
    assert.equal(pick('haiku', chat), 'openrouter:chat-model')
    assert.equal(pick('opencode:asked', chat), 'opencode:asked')
    assert.equal(pick('', { providerId: 'ollama', model: 'off' }), 'opencode:default-model')
    assert.equal(pick('', { providerId: 'gone', model: 'x' }), 'opencode:default-model')
  })
}

{
  require('sucrase/register/ts')
  const assert = require('node:assert/strict')
  const { test } = require('node:test')
  const { modRoute, smallRoute } = require('../electron/agent/modRoute')
  const { sideShot } = require('../electron/agent/sideModel')
  const cfg = (smallModel, enabled = true) => ({
    defaults: { providerId: 'opencode', model: 'default-model' }, smallModel,
    providers: { opencode: {}, openrouter: {}, localmlx: { enabled, baseURL: 'mlx://in-process' } }
  })
  const chat = { providerId: 'openrouter', model: 'chat-model' }
  const small = { providerId: 'localmlx', model: 'tiny', mods: true, memory: true, web: true, agent: false }

  test('the Small model answers mod requests only when set and its provider is on', () => {
    assert.equal(modRoute(cfg(small), '', chat).model, 'tiny')
    assert.equal(modRoute(cfg(small), 'opencode:asked', chat).model, 'asked')
    assert.equal(modRoute(cfg(small), '', chat, false).model, 'chat-model')
    assert.equal(modRoute(cfg(small, false), '', chat).model, 'chat-model')
    assert.equal(smallRoute(cfg({ ...small, providerId: '', model: '' }), 'mods'), undefined)
    assert.equal(smallRoute(cfg({ ...small, model: '' }), 'mods'), undefined)
    // each job has its own switch
    assert.equal(modRoute(cfg({ ...small, mods: false }), '', chat).model, 'chat-model')
    assert.equal(smallRoute(cfg(small), 'agent'), undefined)
    assert.equal(smallRoute(cfg({ ...small, mods: false }), 'memory').model, 'tiny')
  })

  test('side requests fall back to the session model when the small one does not answer', async () => {
    const inst = { providerId: 'openrouter', model: 'chat-model', signal: new AbortController().signal }
    const run = async (smallReply) => {
      const asked = [], failures = []
      const send = async (target) => {
        asked.push(target.model)
        if (target.model !== 'tiny') return { text: 'from chat' }
        if (smallReply instanceof Error) throw smallReply
        return { text: smallReply }
      }
      const res = await sideShot(inst, { ...small, failed: (w) => failures.push(w) }, 's', [], inst.signal, send)
      return [res.text, asked, failures]
    }
    assert.deepEqual(await run('from small'), ['from small', ['tiny'], []])
    assert.deepEqual(await run(''), ['from chat', ['tiny', 'chat-model'], ['empty reply']])
    assert.deepEqual(await run(new Error('down')), ['from chat', ['tiny', 'chat-model'], ['down']])
  })
}
