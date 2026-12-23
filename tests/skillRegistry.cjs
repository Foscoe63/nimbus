require('sucrase/register/ts')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { skillRegistry } = require('../electron/agent/skillRegistry')
const { enabledPluginDirs, countPluginSkills } = require('../electron/agent/plugins')
const { Skill, ListSkills } = require('../electron/agent/tools/misc')

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-skills-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  function put(file, content) {
    const dest = path.join(temp, file)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, content)
    return dest
  }
  const plugins = path.join(temp, 'plugins')
  const dirs = [path.join(temp, 'skills')]
  const catalog = (disabled = [], off = []) => skillRegistry(dirs, enabledPluginDirs([plugins], off), disabled)
  return { put, catalog }
}

test('plugin files, local collisions and independent disable keys', async t => {
  const { put, catalog } = fixture(t)
  put('skills/example/SKILL.md', '---\nname: Example\n---\nlocal')
  const root = path.dirname(put('plugins/p/manifest.json', '{"name":"Plugin P"}'))
  put('plugins/p/skills/ex/SKILL.md', '---\nname: example\n---\nplugin')
  put('plugins/p/skills/ex/helper.txt', 'hello')
  put('plugins/p/skills/only.md', 'flat')
  put('plugins/p/SKILL.md', 'root')
  assert.equal(countPluginSkills(root), 3)
  const reg = catalog()
  assert.equal(reg.list().length, 4)
  assert.equal(reg.read('example'), null)
  assert.equal(reg.read('p').body, 'root')
  assert.equal(reg.read('only').body, 'flat')
  assert.equal(catalog([], ['plugin-p']).list().length, 1)
  const [plugin, local] = ['plugin', 'local'].map(body => reg.list().find(s => reg.read(s.name).body === body))
  assert.equal(plugin.origin, 'plugin:plugin-p')
  assert.notEqual(plugin.id, local.id)
  assert.deepEqual((await reg.load(plugin.name, '')).files, ['helper.txt'])
  const blocked = catalog(['EXample', plugin.id, 'EX', 'unrelated']).list()
  assert.deepEqual(blocked.find(s => s.id === plugin.id).disabledBy, ['EXample', plugin.id, 'EX'])
  assert.deepEqual(blocked.find(s => s.id === local.id).disabledBy, ['EXample'])
  assert.equal(catalog([plugin.id]).read(plugin.name), null)
  assert.equal(catalog([plugin.id]).read(local.name).body, 'local')
  assert.equal(catalog(['EX']).read(plugin.name), null)
  assert.equal(catalog(['plugin-p']).read('only').body, 'flat')
})

test('metadata cache invalidates by file revision; manual and model permissions are independent', async t => {
  const { put, catalog } = fixture(t)
  const file = put('skills/manual/SKILL.md', '---\nname: Run Me!\ndisable-model-invocation: true\n---\nuser')
  put('skills/model/SKILL.md', '---\nuser-invocable: false\n---\nagent')
  const orig = fs.readFileSync
  let reads = 0
  fs.readFileSync = function (f, ...args) {
    if (f === fs.realpathSync(file)) reads++
    return orig.call(this, f, ...args)
  }
  try {
    assert.deepEqual(catalog().list('model').map(s => s.name), ['model'])
    assert.equal(catalog().list('manual').length, 1)
    assert.equal(reads, 1)
    assert.equal(await catalog().load('manual', ''), null)
    assert.equal(await catalog().load('model', '', 'manual'), null)
    assert.equal((await catalog().load('Run Me!', '', 'manual')).body, 'user')
    assert.equal(await catalog(['manual']).load('manual', '', 'manual'), null)
    put('skills/manual/SKILL.md', '---\nname: renamed\n---\nnew')
    assert.equal(catalog().read('renamed').body, 'new')
    put('skills/new/SKILL.md', 'added')
    assert.equal(catalog().list().length, 3)
    fs.unlinkSync(file)
    assert.equal(catalog().list().length, 2)
  } finally { fs.readFileSync = orig }
})

test('one MCP record per server/prompt; raw and punctuation aliases respect policy', async () => {
  const calls = []
  const p = { server: 'a.b!', serverId: 's1', name: 'try it?', arguments: [{ name: 'value' }] }
  const prompts = [p, p]
  const mcp = { listPrompts: () => prompts, getPrompt: async (...args) => { calls.push(args); return 'response' } }
  const catalog = (disabled = []) => skillRegistry([], [], disabled, mcp)
  const [info] = catalog().list()
  assert.equal(catalog().list().length, 1)
  const aliases = ['mcp__a.b!__try it?', 'mcp__a_b___try_it_', 'mcp__a_b__try_it']
  for (const disabled of [...aliases, info.id]) {
    for (const alias of aliases) assert.equal(await catalog([disabled]).load(alias, ''), null)
    assert.equal(await catalog([disabled]).load(info.name, '', 'manual'), null)
  }
  assert.equal(await skillRegistry([], [], []).load(info.name, '', 'manual'), null)
  assert.equal(calls.length, 0)
  for (const alias of aliases) assert.equal((await catalog().load(alias, 'arg', 'manual')).body, 'response')
  assert.deepEqual(calls[0], [p.server, p.name, { value: 'arg' }, p.serverId])
  prompts.push({ ...p, serverId: 's2' })
  assert.equal(await catalog().load(info.name, ''), null)
  const second = catalog().list().find(s => s.origin === 'mcp:s2')
  await catalog().load(second.name, 'value=arg')
  assert.deepEqual(calls.at(-1), [p.server, p.name, { value: 'arg' }, 's2'])
})

test('legacy hosts cannot fetch disabled, unlisted or MCP-off prompts; compact index defers descriptions', async () => {
  let calls = 0
  const mcp = {
    listPrompts() { calls++; return [{ server: 'srv', name: 'prompt' }] },
    async getPrompt() { calls++; return 'result' }
  }
  const list = [{ name: 'local', description: 'details'.repeat(200) }]
  const skills = { list: () => list, read: () => assert.fail('unexpected read') }
  const inst = { ctx: { req: { tools: { mcp: false } }, deps: { skills, mcp } } }
  const run = () => Skill.run(inst, { skill: '/mcp__srv__prompt' })
  assert.equal((await run()).isError, true)
  list.push({ name: 'mcp__srv__prompt', description: 'remote' })
  assert.equal((await run()).isError, true)
  assert.doesNotMatch(Skill.description(inst), /details|remote|mcp__/)
  assert.match((await ListSkills.run(inst)).output, /details/)
  inst.ctx.req.tools.mcp = true
  list[1].enabled = false
  assert.equal((await run()).isError, true)
  list.pop()
  assert.equal((await run()).isError, true)
  assert.equal(calls, 0)
  list.push({ name: 'mcp__srv__prompt', description: 'remote' })
  assert.match((await run()).output, /result/)
  assert.equal(calls, 2)
})

test('agent host merges MCP sources by ID and rechecks plugin + run settings on every load', async t => {
  const { put } = fixture(t)
  const manifest = put('plugins/p/manifest.json', JSON.stringify({
    name: 'P', mcpServers: { shared: { command: 'plugin' }, extra: { command: 'plugin' } }
  }))
  const userData = path.resolve(manifest, '../../..')
  put('plugins/p/skills/manual/SKILL.md', '---\ndisable-model-invocation: true\n---\nmanual')
  put('plugins/p/skills/item/SKILL.md', 'installed')
  const user = { id: 'p:shared', name: 'extra', enabled: false }
  const capabilities = { mcpServers: [user, user], disabledSkills: [], disabledPlugins: [] }
  const applied = []
  const mocks = {
    electron: { app: { getPath: () => userData } },
    os: { homedir: () => userData },
    '../store': { getConfigSync: () => ({ capabilities }) },
    '../agent/mcp': { McpManager: class {
      async apply(servers) { applied.push(servers) }
      listPrompts() { return [{ server: 'test', name: 'prompt' }] }
      async getPrompt() { return 'remote' }
    } },
    '../agent/host': { AgentHost: class { constructor(deps) { this.deps = deps } } },
    '../agent/scheduler': { Scheduler: class {} },
    './sideSessions': { bindSideSessionHost() {} }
  }
  // Run the actual service with only its Electron/host dependencies stubbed.
  const Module = require('node:module')
  const file = require.resolve('../electron/services/agentHost')
  const mod = new Module(file)
  const local = Module.createRequire(file)
  mod.require = id => ['path', 'fs', '../agent/plugins', '../agent/pluginInstall', '../agent/skillRegistry', '../agent/skills'].includes(id)
    ? local(id) : mocks[id] || {}
  for (const key of ['__nimbusMakeBrowser', '__nimbusShowBrowser']) {
    const original = globalThis[key]
    t.after(() => { if (original === undefined) delete globalThis[key]; else globalThis[key] = original })
  }
  mod.load(file)
  const host = mod.exports
  const { skills, mcp } = host.agentHost.deps
  const servers = host.configuredMcpServers()
  assert.equal(servers.length, host.googleServerConfigs().length + 2)
  assert.equal(servers[0], user)
  assert.ok(servers.some(s => s.id === 'p:extra'))
  assert.equal(host.configuredMcpServers([]).find(s => s.id === 'p:shared').command, 'plugin')
  host.startMcpFromConfig()
  assert.deepEqual(applied[0], servers)
  assert.deepEqual(skills.list(false).map(s => s.name), ['item'])
  assert.equal(await skills.load('manual', '', mcp), null)
  assert.equal((await skills.loadManual('manual', '', undefined)).body, 'manual')
  const prompt = 'mcp__test__prompt'
  assert.equal(await skills.load(prompt, '', undefined), null)
  assert.equal(await skills.loadManual(prompt, '', undefined), null)
  assert.equal((await skills.loadManual(prompt, '', mcp)).body, 'remote')
  capabilities.disabledSkills.push(prompt)
  assert.equal(await skills.loadManual(prompt, '', mcp), null)
  assert.equal(await skills.load(prompt, '', mcp), null)
  capabilities.disabledPlugins.push('p')
  assert.equal(await skills.load('item', '', mcp), null)
  assert.equal(await skills.loadManual('manual', '', undefined), null)
  assert.equal(host.configuredMcpServers([]).some(s => s.id.startsWith('p:')), false)
})
