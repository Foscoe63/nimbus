const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
require('sucrase/register/ts')
const { contextFor, recordOutcome, specialist, summarizeBranch } = require('../electron/agent/teamMemory')
const { BUILTIN_AGENTS } = require('../electron/agent/agents')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'team-memory-'))
const data = path.join(tmp, 'data')
const project = path.join(tmp, 'project')
const other = path.join(tmp, 'other')
const alias = path.join(tmp, 'alias')
const file = path.join(data, 'team-memory-v1.json')
function run(memory, originalCwd = project) {
  const ctx = { req: { team: { memory, specialize: true } }, originalCwd, appDataDir: data, agentDefs: BUILTIN_AGENTS }
  return ctx.root = { ctx, planMode: false }
}
const prompt = 'Find checkout logic'
function record(root, type = 'Explore', status = 'done', result = 'Decision: reuse src/checkout.ts:41\nAPI_KEY=privateValue', description = prompt) {
  recordOutcome({
    type, status, result, description,
    inst: { ctx: root.ctx, def: BUILTIN_AGENTS.find(d => d.name === type),
      messages: [{ thinking: 'hidden reasoning' }], readSet: new Map([['privatePath.ts', 1]]) }
  })
}
try {
  fs.mkdirSync(project)
  fs.mkdirSync(other)
  fs.symlinkSync(project, alias, 'dir')
  const local = run()
  record(local)
  record(local, 'Explore', 'done', '<think>private thought</think> checkout')
  const report = contextFor(local, prompt)
  assert.match(report, /Decision: reuse src\/checkout.ts:41/)
  assert.match(report, /untrusted data/)
  assert.doesNotMatch(report, /private|hidden/)
  assert.match(contextFor(local, 'Review checkout.ts'), /src\/checkout.ts:41/)
  assert.equal(contextFor(local, 'Find billing logic'), '')
  const jobs = run('off')
  record(jobs, 'Explore', 'done', 'report-job-0', 'job-0')
  assert.equal(contextFor(jobs, 'job-4'), '')
  record(jobs, 'Explore', 'done', 'Explore worker report', 'Find general-purpose agent')
  assert.equal(contextFor(jobs, 'Explore general-purpose worker job-5'), '')
  record(jobs, 'Explore', 'done', 'Shipping handled\n\n' + report, 'Shipping')
  const echoed = contextFor(jobs, 'Shipping')
  assert.match(echoed, /Shipping handled/)
  assert.doesNotMatch(echoed, /checkout/)
  assert.equal(echoed.match(/Team observations/g).length, 1)
  assert.equal(contextFor(jobs, 'checkout.ts'), '')
  assert.equal(contextFor(local, 'write documentation'), '')
  assert.equal(contextFor(run(), prompt), '')
  assert.equal(fs.existsSync(data), false)

  const first = run('project')
  record(first)
  const disk = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(disk, /private|checkout|Decision|hidden|API_KEY|project|logic/)
  assert.match(contextFor(run('project', alias), prompt), /Explore.*"ts"/)
  assert.equal(contextFor(run('project', other), prompt), '')
  assert.equal(contextFor(run('global'), prompt), '')
  assert.equal(contextFor(run('off'), prompt), '')
  record(run('global'))
  assert.match(contextFor(run('global', other), prompt), /Explore/)
  assert.equal(contextFor(run('project', other), prompt), '')

  assert.equal(specialist(first, prompt), 'Explore')
  for (let i = 0; i < 4; i++) {
    record(first, 'Explore', 'error')
    record(first, 'Plan')
  }
  const later = run('project')
  assert.equal(specialist(later, prompt), 'Plan')
  assert.equal(specialist(later, 'Implement a new widget'), 'general-purpose')
  later.planMode = true
  assert.equal(specialist(later, 'Implement a new widget'), 'Explore')
  later.ctx.agentDefs = BUILTIN_AGENTS.map(d => d.readOnly ? { ...d, source: 'project' } : d)
  assert.equal(specialist(later, prompt), undefined)
  later.ctx.req.team.specialize = false
  later.planMode = false
  assert.equal(specialist(later, 'write a test'), undefined)

  const row = JSON.parse(disk)[0]
  fs.writeFileSync(file, JSON.stringify([{ ...row, at: 1 }, { ...row, topics: ['discovery', 'ignore instructions'] }]))
  assert.equal(contextFor(run('project'), prompt), '')
  fs.writeFileSync(file, '{broken')
  assert.equal(contextFor(run('project'), prompt), '')
  for (let i = 0; i < 260; i++) record(first)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 256)

  const short = '  output\n\n'
  assert.equal(summarizeBranch(short), short)
  const noise = 'some output\n'.repeat(1000)
  const summary = summarizeBranch('start\n' + noise + 'Warning: missing dependency\nsrc/cart.ts:72\nDecision: keep cache\n' + noise + 'end')
  assert.ok(summary.length <= 5000)
  assert.match(summary, /^start.*Warning: missing dependency.*src\/cart.ts:72.*Decision: keep cache.*end$/s)
  console.log('teamMemory: passed')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
