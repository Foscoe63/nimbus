const assert = require('node:assert/strict')
require('sucrase/register/ts')
const Module = require('module')
const load = Module._load
Module._load = function (name, ...args) {
  return name === 'electron' ? { app: { getPath: () => process.cwd() } } : load.call(this, name, ...args)
}
const { discover } = require('../electron/agent/tools/discovery')
const { ToolSearch } = require('../electron/agent/tools')
const { ListSkills } = require('../electron/agent/tools/misc')
Module._load = load

const item = (name, description = '') => ({ name, description })
const rank = (items, ...args) => discover(items, ...args).map(x => x.name)
assert.deepEqual(rank([item('z'), item('b', 'audit'), item('a', 'audit')], 'review'), ['a', 'b'])
assert.deepEqual(rank([item('z', 'audit')], 'review', 5, false), [])
assert.deepEqual(rank([item('HTTPPullRequest'), item('list_issues')], 'PR'), ['HTTPPullRequest'])
assert.deepEqual(rank([item('Über_Écran'), item('screenShot')], 'u\u0308ber écran'), ['Über_Écran'])
assert.deepEqual(rank([item('chrome_screenshot')], '截图'), ['chrome_screenshot'])
assert.deepEqual(rank([item('chrome_screenshot')], 'take a picture of the screen'), ['chrome_screenshot'])
assert.deepEqual(rank([item('sendNotification'), item('notify')], 'NOTIFY', 1), ['notify'])
assert.equal(rank(Array.from({ length: 25 }, (_, i) => item('ticket_' + i)), 'issues', 100).length, 20)

async function main() {
  const skills = [
    item('workbook', 'Excel ' + 'details'.repeat(100)),
    { ...item('hidden', 'Excel'), disableModelInvocation: true },
    { ...item('disabled', 'Excel'), enabled: false },
    item('mcp__alpha__remote', 'Excel')
  ]
  const catalog = ['sendNotification', 'audit', 'list', 'other', 'denied', 'blocked'].map(tool => ({
    ...item('mcp__alpha__' + tool), tool, serverId: 'alpha', schema: { type: 'object' }
  }))
  const inst = {
    activatedTools: new Set(),
    def: { tools: ['ToolSearch', 'mcp'], disallowedTools: ['mcp__alpha__blocked'] },
    ctx: {
      req: { tools: { mcp: false }, chatMode: true },
      deps: {
        config: () => ({ mcpToolPolicies: { alpha: { denied: 'deny' } } }),
        mcp: { tools: () => catalog }, skills: { list: () => skills }
      }
    }
  }
  const list = async input => (await ListSkills.run(inst, input)).output
  const index = await list()
  assert.match(index, /^workbook — Excel/)
  assert.ok(index.length < 120)
  assert.doesNotMatch(await list({ query: 'spreadsheet' }), /remote|hidden|disabled/)
  assert.match(await list({ query: 'spreadsheet' }), /workbook/)
  assert.match(await list({ query: 'spreadsheet', semantic: false }), /No matching/)
  const search = async input => (await ToolSearch.run(inst, input)).output
  assert.match(await search({ query: 'ping' }), /No deferred/)
  inst.ctx.req.tools.mcp = true
  assert.match(await list({ query: 'spreadsheet' }), /remote/)
  assert.match(await search({ query: 'ping', semantic: false }), /No deferred/)
  assert.match(await search({ query: 'ping' }), /sendNotification/)
  assert.match(await search({ query: 'select:mcp__alpha__audit,mcp__alpha__list,mcp__alpha__denied,mcp__alpha__blocked', max_results: 1 }), /audit, mcp__alpha__list/)
  assert.deepEqual([...inst.activatedTools], catalog.slice(0, 3).map(x => x.name))
  console.log('semantic discovery passed')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
