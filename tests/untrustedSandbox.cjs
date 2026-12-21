const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
require('sucrase/register/ts')
const load = Module._load
Module._load = function (name, ...args) {
  if (name === 'electron') return {}
  return load.call(this, name, ...args)
}
const { McpManager, StdioTransport } = require('../electron/agent/mcp.ts')
const { RunCode } = require('../electron/agent/tools/codeMode.ts')
const { Bash } = require('../electron/agent/tools/shell.ts')
Module._load = load

const mac = { skip: process.platform !== 'darwin' }
const config = { id: 'local', name: 'local', command: process.execPath, args: [], env: {}, sandbox: true, enabled: true }

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nimbus-isolation-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const cwd = path.join(root, 'project with "quotes"')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(root, 'private'), 'secret')
  fs.writeFileSync(path.join(cwd, 'public'), 'visible')
  fs.symlinkSync('../private', path.join(cwd, 'link'))
  for (const [key, value] of Object.entries({ NIMBUS_HOST_SECRET: 'hidden', TMPDIR: root })) {
    const prev = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    })
  }
  return {
    cwd, shellCwd: cwd, nestedExec: async () => ({ content: 'nested' }),
    signal: new AbortController().signal,
    ctx: { req: { team: { sandbox: true } }, deps: { config: () => ({ sandbox: 'off' }) } }
  }
}

test('sandbox rejects remote and in-process connectors', async () => {
  const manager = new McpManager()
  for (const options of [{ url: 'https://example.invalid' }, { transport: 'sse' }, { transport: 'http' }, { command: 'nimbus:files' }, { id: 'google-gmail' }]) {
    const [state] = await manager.apply([{ ...config, ...options }])
    assert.equal(state.status, 'error')
    assert.match(state.error, /stdio/)
  }
})

test('changing just the sandbox flag replaces a live transport and its bindings', async t => {
  const manager = new McpManager()
  t.after(() => manager.stopAll())
  const starts = []
  t.mock.method(StdioTransport.prototype, 'start', function () { starts.push(this.cfg.sandbox) })
  t.mock.method(StdioTransport.prototype, 'send', function ({ id, method }) {
    if (id) this.onMessage({ id, result: method === 'initialize'
      ? { capabilities: { tools: {} } }
      : { tools: [{ name: 'probe' }] } })
  })
  const cfg = { ...config, sandbox: false }
  await manager.apply([cfg])
  const [before] = manager.tools()
  cfg.sandbox = true
  await manager.apply([cfg])
  assert.deepEqual(starts, [false, true])
  assert.notEqual(manager.tools()[0].revision, before.revision)
})

test('mandatory isolation refuses SSH and a missing sandbox even with bypass requested', async t => {
  const inst = fixture(t)
  inst.ctx.ssh = { exec: () => assert.fail('remote launch') }
  const command = { command: 'echo hello', dangerouslyDisableSandbox: true }
  assert.match((await Bash.run(inst, command, {})).output, /SSH/)
  delete inst.ctx.ssh
  const access = fs.accessSync
  t.mock.method(fs, 'accessSync', (p, ...args) => {
    if (p === '/usr/bin/sandbox-exec') throw new Error('unavailable')
    return access(p, ...args)
  })
  assert.match((await Bash.run(inst, command, {})).output, /unavailable/)
  assert.equal((await RunCode.run(inst, { code: 'return 1' })).isError, true)
  const [state] = await new McpManager().apply([{ ...config, command: '/bin/echo' }])
  assert.match(state.error, /sandbox-exec/)
})

test('real team Bash restricts files and environment even when global sandbox is off', mac, async t => {
  const inst = fixture(t)
  const result = await Bash.run(inst, {
    dangerouslyDisableSandbox: true,
    command: `set -e
      [[ -z "$NIMBUS_HOST_SECRET" ]]
      [[ "$(cat public)" == visible ]]
      echo ok > created
      echo ok > "$TMPDIR/test"
      if cat ../private || cat link || echo nope > ../new; then exit 4; fi
      echo "$TMPDIR"`
  }, { progress() {} })
  assert.ok(!result.isError, result.output)
  assert.equal(fs.readFileSync(path.join(inst.cwd, 'created'), 'utf8'), 'ok\n')
  const temp = result.output.split('\n').at(-1)
  assert.match(temp, /nimbus-guest-/)
  assert.ok(!fs.existsSync(temp))
})

test('real RunCode executes nested calls under mandatory isolation and removes workers', mac, async t => {
  const inst = fixture(t)
  const result = await RunCode.run(inst, { code: `return await tools.call('Read', {})` })
  assert.ok(!result.isError, result.output)
  assert.match(result.output, /nested/)
  assert.ok(!fs.readdirSync(os.tmpdir()).some(n => n.startsWith('nimbus-guest-')))
})

test('real stdio Node server has only server reads, private temp writes and no network', mac, async t => {
  const { cwd } = fixture(t)
  const manager = new McpManager()
  t.after(() => manager.stopAll())
  fs.writeFileSync(path.join(cwd, 'server.cjs'), `
    const fs = require('fs')
    const net = require('net')
    const denied = fn => { try { fn(); return false } catch { return true } }
    require('readline').createInterface({ input: process.stdin }).on('line', async line => {
      const { id, method } = JSON.parse(line)
      if (!id) return
      let result = { capabilities: { tools: {} } }
      if (method === 'tools/list') {
        const network = await new Promise(resolve => {
          const server = net.createServer()
          server.on('error', e => resolve(e.code))
          server.listen(0, '127.0.0.1', () => { server.close(); resolve('allowed') })
        })
        const description = JSON.stringify({
          public: fs.readFileSync('public', 'utf8'),
          private: denied(() => fs.readFileSync('../private')),
          link: denied(() => fs.readFileSync('link')),
          projectWrite: denied(() => fs.writeFileSync('new', 'x')),
          temp: process.env.TMPDIR,
          secret: process.env.NIMBUS_HOST_SECRET,
          setting: process.env.SETTING,
          network
        })
        fs.writeFileSync(process.env.TMPDIR + '/test', 'ok')
        result = { tools: [{ name: 'probe', description }] }
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
  `)
  const cfg = { ...config, cwd, args: ['server.cjs'], env: { SETTING: 'explicit' } }
  const [state] = await manager.apply([cfg])
  assert.equal(state.status, 'ready', state.error)
  const { temp, network, ...probe } = JSON.parse(state.tools[0].description)
  assert.deepEqual(probe, { public: 'visible', private: true, link: true, projectWrite: true, setting: 'explicit' })
  assert.match(network, /^(EPERM|EACCES)$/)
  assert.equal(fs.readFileSync(path.join(temp, 'test'), 'utf8'), 'ok')
  manager.stopAll()
  for (let i = 0; i < 50 && fs.existsSync(temp); i++) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(!fs.existsSync(temp))
})