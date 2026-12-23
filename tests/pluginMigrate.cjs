const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createHash } = require('crypto')
require('sucrase/register/ts')
const { parseYaml, parseJsonc, splitHeader } = require('../electron/agent/miniYaml')
const { planMigration, describeCheck } = require('../electron/agent/pluginMigrate')
const { createPluginManager, parsePluginCommand } = require('../electron/agent/pluginInstall')
const { discoverPlugins, discoverPluginDirs, parsePluginHooks, pluginMcpConfigsFor } = require('../electron/agent/plugins')
const { skillRegistry } = require('../electron/agent/skillRegistry')
const { loadAgents } = require('../electron/agent/agents')
const { runHooks } = require('../electron/agent/hooks')
const { PermissionPolicy } = require('../electron/agent/permissions')

// the space matters: Nimbus keeps plugins under "Application Support"
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus migrate-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
const make = (name, files) => {
  const dir = path.join(tmp, name)
  for (const [f, v] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v)) }
  return dir
}
const digest = (dir) => {
  const h = createHash('sha256')
  for (const f of fs.readdirSync(dir, { recursive: true }).sort()) { const p = path.join(dir, f); h.update(f); if (fs.lstatSync(p).isFile()) h.update(fs.readFileSync(p)) }
  return h.digest('hex')
}
const pluginsDir = path.join(tmp, 'plugins')
const off = new Set(), trashed = []
const list = () => discoverPlugins([pluginsDir], [...off])
const manager = createPluginManager({
  pluginsDir, stagingDir: path.join(tmp, 'staging'), marketplacesFile: path.join(tmp, 'markets.json'), list,
  setEnabled: async (id, on) => { if (on) off.delete(id); else off.add(id) },
  trash: async (d) => { trashed.push(d); fs.rmSync(d, { recursive: true }) }, skillDirs: () => [path.join(tmp, 'known')]
})
const status = (check) => Object.fromEntries(check.items.map((i) => [i.kind + ':' + i.name, [i.status, ...i.notes.map((n) => n.code + (n.arg ? '=' + n.arg : ''))].join(' ')]))

test('headers and commented JSON are read', () => {
  assert.deepEqual(parseYaml('description: Reviews: all changes\nmode: subagent # note\npermissions:\n  - action: edit\n    resource: "*"\n    effect: deny\n  - action: shell\n    resource: "git *"\n    effect: allow\npermission:\n  bash:\n    "*": deny\n    git status: allow\ntools:\n- Read\n- Bash(git *)\ntext: |\n  one\n    two\nflow: [a, "b, c"]\nurl: http://x.test/a\nn: 3'), {
    description: 'Reviews: all changes', mode: 'subagent', permissions: [{ action: 'edit', resource: '*', effect: 'deny' }, { action: 'shell', resource: 'git *', effect: 'allow' }],
    permission: { bash: { '*': 'deny', 'git status': 'allow' } }, tools: ['Read', 'Bash(git *)'], text: 'one\n  two', flow: ['a', 'b, c'], url: 'http://x.test/a', n: 3
  })
  assert.deepEqual(splitHeader('no header'), { meta: {}, body: 'no header', header: '' })
  assert.deepEqual(parseJsonc('{ // c\n "a": "http://x//y", /* b */ "b": [1, 2, ], // d\n}'), { a: 'http://x//y', b: [1, 2] })
  assert.equal(({}).polluted, undefined)
})

test('a Claude plugin is checked without changes, migrated turned off, and works', async () => {
  const src = make('src/demo', {
    '.claude-plugin/plugin.json': { name: 'demo', version: '1.0.0', hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'true' }] }] }, mcpServers: './servers.json', userConfig: { region: { default: 'e"u' } }, lspServers: { x: {} } },
    'skills/plain/SKILL.md': '---\nname: plain\ndescription: d\n---\nPlain',
    'skills/paths/SKILL.md': '---\nname: paths\ndescription: d\n---\nRun "${CLAUDE_PLUGIN_ROOT}/run.sh" with $ARGUMENTS',
    'commands/review.md': '---\ndescription: Review a file\nallowed-tools: Bash(git diff:*)\n---\nDiff: !`git diff $1`',
    'commands/plan.md': 'Make a plan',
    'commands/plain.md': 'Same name as the skill',
    'commands/team/ship.md': 'Ship it',
    'agents/fixer.md': '---\nname: fixer\ndescription: "Fixes: things"\ntools:\n  - Read\n  - MultiEdit\ndisallowedTools: WebFetch\nmaxTurns: 4\n---\nFix it',
    'agents/gitter.md': '---\nname: gitter\ndescription: g\ntools: Read, Bash(git *)\n---\nGit',
    'agents/same.md': '---\nname: same\ndescription: g\ntools: Read, Grep\n---\nSame',
    '.mcp.json': { github: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${NIMBUS_TEST_MISSING}' } } },
    'servers.json': { mcpServers: { files: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/s.js', '${user_config.region}'] } } },
    'hooks/hooks.json': { hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/deny me.sh', args: ['a b', '$HOME'] }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: 'echo "$CLAUDE_PROJECT_DIR"' }] }], TeammateIdle: [{ hooks: [{ type: 'command', command: 'true' }] }]
    } },
    'deny me.sh': '#!/bin/bash\necho "$# $1 $2" >&2\nexit 2\n'
  })
  fs.chmodSync(path.join(src, 'deny me.sh'), 0o755)
  fs.symlinkSync('/etc/hosts', path.join(src, 'evil'))
  const before = digest(src)
  const check = await manager.check(src)
  assert.deepEqual(status(check), {
    'skill:paths': 'converts adapted', 'skill:plain': 'works', 'command:/plain': 'works exists', 'command:/plan': 'converts command=/demo-plan', 'command:/review': 'converts command=/review', 'command:/team/ship': 'converts command=/team-ship',
    'agent:fixer': 'converts adapted', 'agent:gitter': 'partial limits=Bash(git *)', 'agent:same': 'works', 'mcp:github': 'works env=NIMBUS_TEST_MISSING', 'mcp:files': 'converts adapted',
    'hook:PreToolUse (Bash)': 'converts adapted', 'hook:SessionStart': 'works', 'hook:TeammateIdle': 'no none', 'hook:PostToolUse (Write)': 'partial reply', 'other:lspServers': 'no none'
  })
  assert.equal(fs.existsSync(pluginsDir), false)
  const m = await manager.migrate(src)
  assert.equal(digest(src), before)
  assert.deepEqual([list().map((p) => [p.id, p.enabled]), m.id], [[['demo', false]], 'demo'])
  assert.ok(m.changes.includes('commands/review.md → skills/review/SKILL.md'))
  assert.equal(fs.existsSync(path.join(m.path, 'evil')), false)
  const [p] = discoverPluginDirs([pluginsDir])
  const skills = skillRegistry([], [p], [])
  const review = await skills.load('review', '', 'manual')
  assert.match(review.body, /User arguments[\s\S]*git diff \$1/)
  assert.ok((await skills.load('paths', '')).body.includes('"' + m.path + '/run.sh"'))
  const agents = loadAgents(undefined, path.join(m.path, 'agents'))
  const fixer = agents.find((a) => a.name === 'fixer')
  assert.deepEqual([fixer.tools, fixer.disallowedTools, fixer.maxTurns, fixer.description], [['Read', 'Edit'], ['WebFetch'], 4, 'Fixes: things'])
  assert.deepEqual(agents.find((a) => a.name === 'gitter').tools, ['Read', 'Bash'])
  assert.deepEqual(pluginMcpConfigsFor(p).map((s) => [s.name, s.args]), [['github', []], ['files', [m.path + '/s.js', 'e"u']]])
  const hooks = parsePluginHooks(p)
  assert.equal((await runHooks(hooks, 'PreToolUse', { cwd: tmp, session_id: 's', tool_name: 'Bash', tool_input: {} })).deny, '2 a b $HOME')
  assert.deepEqual((await runHooks(hooks, 'SessionStart', { cwd: tmp, session_id: 's' })).context, [tmp])
  assert.equal(hooks.some((h) => h.event === 'PostToolUse'), true)
  // a second check finds nothing left to convert
  assert.deepEqual((await manager.check(m.path)).items.filter((i) => i.status === 'converts'), [])
  // updating migrates again and keeps the switch as it was
  await manager.run(parsePluginCommand('enable demo'))
  fs.writeFileSync(path.join(src, 'commands/extra.md'), 'Extra')
  assert.match(await manager.run(parsePluginCommand('update demo')), /It is on/)
  assert.deepEqual([list()[0].enabled, list()[0].skills, trashed], [true, 6, [m.path]])
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'staging')), [])
})

test('an OpenCode project is migrated; its programs are reported', async () => {
  const src = make('src/My App', {
    'opencode.jsonc': `{
      // version 2
      "mcp": { "servers": {
        "local": { "type": "local", "command": ["node", "./srv.js"], "environment": { "KEY": "{env:NIMBUS_TEST_MISSING}" } },
        "remote": { "type": "remote", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer abcdefgh12345" } },
        "off": { "type": "local", "command": ["x"], "disabled": true },
      }, "old": { "type": "local", "command": ["y"], "enabled": true } },
      "commands": { "audit": { "template": "Audit $ARGUMENTS", "description": "Audit" } },
      "agents": { "build": { "model": "a/b" }, "helper": { "system": "Help", "steps": 5 } },
      "plugins": ["opencode-acme@1.0.0", "-opencode.x"],
      "permissions": [],
    }`,
    'srv.js': '',
    '.opencode/skills/group/deep/SKILL.md': '---\nname: Deep\ndescription: d\nmetadata:\n  opencode/autoinvoke: false\n---\nDeep',
    '.opencode/skills/group/deep/ref.md': 'ref',
    '.opencode/skills/flat.md': 'Flat skill',
    '.opencode/command/team/check.md': '---\ndescription: Check\nagent: plan\n---\nCheck $1',
    '.opencode/agents/reviewer.md': '---\ndescription: Reviews\nmodel: x/y#high\npermissions:\n  - action: "*"\n    resource: "*"\n    effect: deny\n  - action: read\n    resource: "*"\n    effect: allow\n  - action: shell\n    resource: "git *"\n    effect: allow\n---\nReview',
    '.opencode/agent/explore.md': '---\ndescription: Old\ntools:\n  write: false\npermission:\n  bash:\n    "rm *": deny\n---\nLook',
    '.opencode/plugins/thing.ts': 'throw new Error("must never run")'
  })
  const before = digest(src)
  const m = await manager.migrate(src)
  assert.equal(digest(src), before)
  const lost = m.check.items.find((i) => i.name === 'reviewer').notes[0]
  assert.deepEqual([lost.code, lost.arg], ['limits', 'shell git *: allow'])
  assert.deepEqual(status(m.check), {
    'skill:flat': 'converts adapted', 'skill:deep': 'converts adapted', 'command:/audit': 'converts command=/audit', 'command:/team/check': 'converts command=/team-check',
    'agent:build': 'no none', 'agent:helper': 'converts adapted', 'agent:explore': 'partial limits=shell rm *: deny', 'agent:reviewer': 'partial limits=shell git *: allow',
    'mcp:old': 'converts adapted', 'mcp:local': 'converts adapted original env=NIMBUS_TEST_MISSING', 'mcp:remote': 'converts adapted secret', 'mcp:off': 'no off',
    'code:plugins/thing.ts': 'no code=OpenCode', 'code:opencode-acme@1.0.0': 'no code=OpenCode', 'other:permissions': 'no none'
  })
  const p = discoverPluginDirs([pluginsDir]).find((x) => x.path === m.path)
  assert.equal(p.name, 'My App-opencode')
  const skills = skillRegistry([], [p], [])
  assert.equal(await skills.load('audit', ''), null, 'only the user runs OpenCode commands')
  assert.match((await skills.load('audit', '', 'manual')).body, /Audit \$ARGUMENTS/)
  assert.deepEqual((await skills.load('deep', '', 'manual')).files, ['ref.md'])
  assert.equal(await skills.load('deep', ''), null)
  const agents = loadAgents(undefined, path.join(m.path, 'agents'))
  const banned = agents.find((a) => a.name === 'reviewer').disallowedTools
  assert.deepEqual([banned.includes('Bash'), banned.includes('Write'), banned.includes('mcp'), banned.includes('Read')], [true, true, true, false])
  assert.equal(agents.find((a) => a.name === 'Explore').source, 'builtin')
  assert.deepEqual(agents.find((a) => a.name === 'my-app-opencode-explore').disallowedTools, ['Write', 'Edit', 'NotebookEdit'])
  const servers = pluginMcpConfigsFor(p)
  assert.deepEqual(servers.map((s) => s.name).sort(), ['local', 'old', 'remote'])
  assert.deepEqual(servers.find((s) => s.name === 'local').args, [path.join(src, 'srv.js')])
  assert.equal(fs.statSync(path.join(m.path, '.mcp.json')).mode & 0o777, 0o600)
  assert.equal(fs.existsSync(path.join(m.path, 'plugins')), false)
  assert.ok(!describeCheck(m.check).includes('abcdefgh'), 'reports never show keys')
})

test('unsuitable folders and unsafe plugins are refused or contained', async () => {
  await assert.rejects(manager.check(make('src/empty', { 'readme.txt': 'x' })), /Nothing here looks like/)
  await assert.rejects(manager.check(path.join(tmp, 'missing')), /No folder/)
  await assert.rejects(manager.check(make('src/market', { '.claude-plugin/marketplace.json': {} })), /marketplace/)
  await assert.rejects(manager.migrate(make('src/code', { '.opencode/plugins/a.ts': '' })), /nothing Nimbus can use/)
  // a known skill stays where it is
  fs.mkdirSync(path.join(tmp, 'known'), { recursive: true })
  const known = make('known/shared', { 'SKILL.md': 'x' })
  make('src/link/.opencode', { 'commands/a.md': 'x', 'skills/keep.txt': '' })
  fs.symlinkSync(known, path.join(tmp, 'src/link/.opencode/skills/shared'))
  assert.equal(status(await manager.check(path.join(tmp, 'src/link')))['skill:shared'], 'works exists')
  // paths and links that leave the plugin are not followed
  const outside = make('outside', { 'x.md': 'secret text' })
  const bad = make('src/bad', { '.claude-plugin/plugin.json': { name: 'bad', commands: ['../../outside/x.md', './ok.md'], agents: '../../outside' }, 'ok.md': 'ok' })
  fs.symlinkSync(outside, path.join(bad, 'skills'))
  const m = await manager.migrate(bad).catch((e) => e)
  if (m instanceof Error) assert.match(m.message, /leaves its folder/)
  assert.equal(fs.readFileSync(path.join(outside, 'x.md'), 'utf8'), 'secret text')
  assert.deepEqual(fs.readdirSync(outside), ['x.md'])
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'staging')), [])
})

test('migrating never replaces or switches another plugin', async () => {
  const text = { '.opencode/commands/a.md': 'x' }
  const first = await manager.migrate(make('one/app', text))
  fs.writeFileSync(path.join(first.path, '.data', 'saved'), '1')
  await assert.rejects(manager.migrate(make('two/app', text)), /already installed, from .*one\/app/)
  await manager.migrate(path.join(tmp, 'one/app'))
  assert.equal(fs.readFileSync(path.join(first.path, '.data', 'saved'), 'utf8'), '1')
  // a plugin that is off stays off when its copy takes over its id
  const mine = make('plugins/zz/mine', { '.claude-plugin/plugin.json': { name: 'mine' }, 'commands/a.md': 'x' })
  off.add('mine')
  const copy = await manager.migrate(mine)
  assert.equal(copy.id, 'mine')
  assert.deepEqual(list().filter((p) => p.name === 'mine').map((p) => p.enabled), [false, false])
  // converting an installed plugin in place keeps its source
  fs.writeFileSync(path.join(copy.path, '.nimbus-install.json'), JSON.stringify({ plugin: 'mine', marketplace: 'market' }))
  await manager.migrate(copy.path)
  const rec = JSON.parse(fs.readFileSync(path.join(copy.path, '.nimbus-install.json'), 'utf8'))
  assert.deepEqual([rec.plugin, rec.marketplace, rec.folder, rec.migrated], ['mine', 'market', undefined, true])
})

test('chat commands and approval', () => {
  assert.deepEqual(parsePluginCommand('check "/a b/c@d"'), { action: 'check', name: '/a b/c@d' })
  assert.deepEqual(parsePluginCommand('migrate demo@market'), { action: 'migrate', name: 'demo', marketplace: 'market' })
  const p = new PermissionPolicy({ mode: 'auto', bypass: false, cwd: tmp, trusted: [], allowedSites: () => [], appDirs: [], sandbox: 'off' })
  assert.equal(p.evaluate('NimbusPlugins', { action: 'check', name: 'x' }).decision, 'allow')
  const v = p.evaluate('NimbusPlugins', { action: 'migrate', name: '/x' })
  assert.deepEqual([v.decision, v.userOnly], ['ask', true])
})
