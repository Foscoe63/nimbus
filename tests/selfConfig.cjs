const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
require('sucrase/register/ts')
const { PermissionPolicy, canRemember } = require('../electron/agent/permissions')
const { applyChanges, describeChanges, parseChanges, readSettings, HIDDEN } = require('../electron/agent/selfConfig')
const { createPluginManager, parsePluginCommand } = require('../electron/agent/pluginInstall')
const { discoverPlugins, discoverPluginDirs, parsePluginHooks, readPluginHooks, pluginMcpConfigsFor } = require('../electron/agent/plugins')
const { skillRegistry } = require('../electron/agent/skillRegistry')
const { runHooks } = require('../electron/agent/hooks')
const { mergeConfig } = require('../shared/defaults')

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-self-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
const userData = path.join(tmp, 'userData')
const bundle = path.join(tmp, 'Applications', 'Nimbus.app')
const repo = path.join(tmp, 'src', 'Nimbus')
for (const d of [userData, path.join(bundle, 'Contents/Resources'), path.join(repo, 'dist')]) fs.mkdirSync(d, { recursive: true })
const policy = (over = {}) => new PermissionPolicy({ mode: 'auto', bypass: false, cwd: repo, trusted: [], allowedSites: () => [], appDirs: [userData], appBundle: bundle, sandbox: 'off', ...over })

test('settings are checked, applied and keep secrets hidden', () => {
  const cfg = mergeConfig({ providers: { anthropic: { apiKey: 'sk-secret' } }, capabilities: { mcpServers: [{ id: 'a', name: 'A', command: 'x', args: [], env: { TOKEN: 'tok-secret' }, enabled: true }] } })
  assert.doesNotMatch(JSON.stringify(readSettings(cfg)), /secret/)
  const servers = readSettings(cfg, 'capabilities.mcpServers').value
  assert.equal(servers[0].env.TOKEN, HIDDEN)
  const r = parseChanges({ appearance: { zoom: 110 }, theme: 'dark', 'capabilities.mcpServers': [...servers, { name: 'New one', url: 'https://example.com/mcp', headers: { Authorization: 'hdr-secret' } }] })
  assert.doesNotMatch(describeChanges(r.changes), /secret/)
  applyChanges(cfg, r.changes)
  assert.equal(cfg.appearance.zoom, 110)
  assert.equal(cfg.theme, 'dark')
  assert.equal(cfg.capabilities.mcpServers[0].env.TOKEN, 'tok-secret')
  assert.equal(cfg.capabilities.mcpServers[1].id, 'new-one')
  for (const bad of [{ nope: 1 }, { theme: 'purple' }, { theme: 1 }, { 'appearance.zoom': 9999 }, { 'providers.anthropic.apiKey': 'x' }, { providers: { anthropic: { apiKey: 'x' } } }, { '__proto__.x': 1 }, { 'constructor.name': 'x' },
    { 'capabilities.mcpToolPolicies.__proto__.x': 'allow' }, { 'code.rememberedPermissions': [] }, { 'code.hooks': [{}] }, { 'capabilities.mcpServers': [{ name: 'x' }] }, { code: true }, { 'code.trustedFolders': [1] }, {}, []]) {
    assert.ok('error' in parseChanges(bad), JSON.stringify(bad))
  }
  assert.deepEqual(parseChanges({ 'capabilities.mcpToolPolicies': { s: { t: 'ask' } } }).changes, [{ path: 'capabilities.mcpToolPolicies.s.t', value: 'ask' }])
})

test('everyday settings apply directly; settings that widen access need the user', () => {
  const set = (changes, over) => policy(over).evaluate('NimbusSettings', { action: 'set', changes })
  assert.equal(policy({ mode: 'manual' }).evaluate('NimbusSettings', { action: 'get' }).decision, 'allow')
  assert.equal(set({ theme: 'dark' }).decision, 'allow')
  assert.equal(set({ theme: 'dark' }, { mode: 'manual', acceptEdits: true }).decision, 'allow')
  assert.equal(set({ theme: 'dark' }, { mode: 'manual' }).decision, 'ask')
  for (const c of [{ 'code.bypassPermissions': true }, { 'code.sandbox': 'off' }, { 'code.hooks': [{ event: 'Stop', command: 'x' }] }, { 'code.trustedFolders': ['/'] }, { 'defaults.permissionMode': 'auto' },
    { 'capabilities.mcpServers': [{ name: 'x', command: 'x' }] }, { 'capabilities.mcpToolPolicies': { a: { b: 'allow' } } }, { 'providers.anthropic.baseURL': 'https://example.com' }, { theme: 'dark', 'desktop.updateFeedUrl': 'https://example.com' }]) {
    const v = set(c)
    assert.equal(v.decision, 'ask', JSON.stringify(c))
    assert.equal(v.userOnly, true)
    assert.equal(v.memo.risky, true)
  }
  assert.equal(policy().evaluate('NimbusPlugins', { action: 'install', name: 'x' }).userOnly, true)
  assert.equal(policy().evaluate('NimbusPlugins', { action: 'list' }).decision, 'allow')
  assert.equal(policy({ dontAsk: true }).evaluate('NimbusPlugins', { action: 'install', name: 'x' }).decision, 'deny')
  // a name that cannot be installed is refused by the tool itself, without a prompt
  assert.equal(policy().evaluate('NimbusPlugins', { action: 'install', name: 'obra/superpowers' }).decision, 'allow')
  assert.equal(policy().evaluate('NimbusPlugins', { action: 'install', name: 'x@local' }).decision, 'ask')
  // prompts that "Always allow" cannot save say so, and nothing is saved for them
  const saved = []
  const p = policy({ mode: 'manual', onRemember: (m) => saved.push(m) })
  const install = p.evaluate('NimbusPlugins', { action: 'install', name: 'x' })
  const fetch = p.evaluate('WebFetch', { url: 'https://example.com/a' })
  assert.deepEqual([canRemember(install.memo), canRemember(fetch.memo)], [false, true])
  p.remember(install.memo); p.remember(fetch.memo)
  assert.deepEqual(saved, [fetch.memo])
})

test('the installed app is off limits in every mode; its source in a local repo is not', () => {
  const asar = path.join(bundle, 'Contents/Resources/app.asar')
  fs.symlinkSync(bundle, path.join(repo, 'link.app'))
  for (const over of [{}, { bypass: true }, { trusted: [tmp] }]) {
    const p = policy(over)
    for (const f of [asar, asar.replace('Nimbus.app', 'nimbus.APP'), 'link.app/Contents/x', path.join(userData, 'nimbus-config.json')]) assert.equal(p.evaluate('Write', { file_path: f }).decision, 'deny', f)
    for (const c of [`echo x > ${asar}`, `rm -rf ${bundle}`, `cp a ${asar}`, `cp -R dist/Nimbus.app ${path.dirname(bundle)}/`, `mv ${bundle} ./old.app`, `cd ${bundle}/Contents && touch x`, `sed -i '' s/a/b/ ${asar}`, `bash -c "rm ${asar}"`]) {
      assert.equal(p.evaluate('Bash', { command: c }).decision, 'deny', c)
    }
  }
  assert.equal(policy({ trusted: [tmp] }).evaluate('Bash', { command: `python3 patch.py ${asar}` }).userOnly, true)
  assert.notEqual(policy().evaluate('Bash', { command: `cp ${asar} ./copy.asar` }).decision, 'deny')
  assert.equal(policy().evaluate('Edit', { file_path: 'electron/agent/permissions.ts' }).decision, 'allow')
  assert.equal(policy().evaluate('Bash', { command: 'npm run build && git commit -am "x"' }).decision, 'allow')
  assert.equal(policy().evaluate('Write', { file_path: 'dist/Nimbus.app/Contents/x' }).decision, 'allow')
})

test('/plugin arguments', () => {
  assert.deepEqual(parsePluginCommand('install superpowers'), { action: 'install', name: 'superpowers' })
  assert.deepEqual(parsePluginCommand('install superpowers@claude-plugins-official'), { action: 'install', name: 'superpowers', marketplace: 'claude-plugins-official' })
  assert.deepEqual(parsePluginCommand('marketplace add obra/superpowers-marketplace'), { action: 'add_marketplace', name: 'obra/superpowers-marketplace' })
  assert.ok('error' in parsePluginCommand('install'))
  assert.ok('error' in parsePluginCommand('frobnicate x'))
})

test('plugins install from a marketplace, load, update and uninstall', async () => {
  const market = path.join(tmp, 'market')
  const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(market, f)), { recursive: true }); fs.writeFileSync(path.join(market, f), s) }
  const src = (source) => ({ name: 'x', source })
  write('.claude-plugin/marketplace.json', JSON.stringify({ name: 'local', plugins: [
    { name: 'demo', description: 'Demo plugin', source: './plugins/demo' }, { ...src('../../etc'), name: 'escape' }, { ...src({ source: 'command', command: 'touch /tmp/x' }), name: 'cmd' },
    { ...src({ source: 'url', url: 'ext::sh -c x' }), name: 'ext' }, { ...src({ source: 'url', url: 'file:///etc' }), name: 'file' }, { ...src({ source: 'url', url: 'https://example.com/a.git', ref: '--upload-pack=x' }), name: 'flag' }
  ] }))
  write('plugins/demo/skills/hello/SKILL.md', '---\nname: hello\ndescription: hi\n---\nBody')
  write('plugins/demo/tests/fixture/.claude-plugin/plugin.json', '{"name":"not-a-plugin"}')
  write('plugins/demo/hooks/hooks.json', JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|clear', hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/hooks/start"' }] }], TeammateIdle: [] } }))
  write('plugins/demo/hooks/start', '#!/bin/bash\nprintf \'{"hookSpecificOutput":{"additionalContext":"from %s"}}\' "$(basename "$CLAUDE_PLUGIN_ROOT")"\n')
  fs.chmodSync(path.join(market, 'plugins/demo/hooks/start'), 0o755)
  fs.symlinkSync('/etc/hosts', path.join(market, 'plugins/demo/evil'))
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: market })
  git('init', '-q'); git('config', 'uploadpack.allowFilter', 'true'); git('add', '-A'); git('commit', '-qm', 'x')
  const url = 'file://' + market
  const pluginsDir = path.join(userData, 'plugins')
  const off = new Set()
  const trashed = []
  const list = () => discoverPlugins([pluginsDir], [...off])
  const m = createPluginManager({
    pluginsDir, stagingDir: path.join(userData, 'plugin-staging'), marketplacesFile: path.join(userData, 'plugin-marketplaces.json'), list,
    setEnabled: async (id, on) => { if (on) off.delete(id); else off.add(id) },
    trash: async (d) => { trashed.push(d); fs.rmSync(d, { recursive: true }) }, allowUrl: (u) => u === url
  })
  const run = (t) => m.run(parsePluginCommand(t))
  assert.match(await run('marketplace add ' + url), /Added marketplace local with 6/)
  assert.match(await run('install demo@local'), /Installed demo from local .* 1 skill, 1 hook.*Hooks not supported, or only partly: TeammateIdle\./)
  assert.deepEqual(list().map((p) => [p.id, p.enabled]), [['demo', true]])
  assert.equal((await skillRegistry([], discoverPluginDirs([pluginsDir]), []).load('demo:hello')).body.includes('Body'), true)
  const dir = path.join(pluginsDir, 'installed', 'demo')
  assert.equal(fs.existsSync(path.join(dir, 'evil')), false)
  assert.equal(fs.existsSync(path.join(dir, '.git')), false)
  const out = await runHooks(parsePluginHooks(discoverPluginDirs([pluginsDir])[0]), 'SessionStart', { cwd: tmp, session_id: 's' })
  assert.deepEqual([out.context, out.warnings], [['from demo'], []])
  for (const n of ['escape', 'cmd', 'ext', 'file', 'flag']) await assert.rejects(run(`install ${n}@local`), undefined, n)
  await assert.rejects(run('install missing@local'), /No plugin called missing/)
  await assert.rejects(run('install obra/superpowers'), /such as superpowers.*add_marketplace/)
  await assert.rejects(run('install https://github.com/obra/superpowers'), /such as superpowers/)
  assert.match(await run('search zzz demo'), /No plugin matches all of those words\. Closest:\ndemo@local/)
  assert.equal(await run('search zzzz qqqq'), 'No plugin matches.')
  await assert.rejects(run('install demo@http://example.com/x'), /https/)
  await run('disable demo'); assert.equal(list()[0].enabled, false)
  assert.match(await run('update demo'), /Updated demo/)
  assert.equal(list()[0].enabled, true)
  await run('remove demo')
  assert.deepEqual([list().length, trashed], [0, [dir]])
  assert.deepEqual(fs.readdirSync(path.join(userData, 'plugin-staging')), [])
})

test('Claude hooks can block or question a tool call in every documented way', async () => {
  const run = (command, event = 'PreToolUse', extra = []) => runHooks([{ event, command }, ...extra], event, { cwd: tmp, session_id: 's', tool_name: 'Bash', tool_input: {} })
  const say = (o) => `echo '${JSON.stringify(o)}'`
  const own = (o) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } })
  assert.equal((await run(say(own({ permissionDecision: 'deny', permissionDecisionReason: 'new' })))).deny, 'new')
  assert.equal((await run(say({ decision: 'block', reason: 'old' }))).deny, 'old')
  assert.equal((await run(say({ decision: 'deny', reason: 'nimbus' }))).deny, 'nimbus')
  assert.equal((await run('echo why >&2; exit 2')).deny, 'why')
  assert.equal((await run('exit 2')).deny, 'denied by hook')
  const ask = own({ permissionDecision: 'ask', permissionDecisionReason: 'sure?' })
  const asked = await run(say(ask))
  assert.deepEqual([asked.ask, asked.deny], ['sure?', undefined])
  assert.equal((await run(say(ask), 'PreToolUse', [{ event: 'PreToolUse', command: 'exit 2' }])).deny, 'denied by hook')
  assert.deepEqual((await run(say(own({ permissionDecision: 'allow', updatedInput: { command: 'ls' } })))).updatedInput, { command: 'ls' })
  const allowed = await run(say(own({ permissionDecision: 'allow' })))
  assert.deepEqual([allowed.deny, allowed.ask], [undefined, undefined])
  assert.equal((await run(say(own({ permissionDecision: 'deny' })), 'PostToolUse')).deny, undefined)
})

test('a hook question reaches the user even when the mode would allow the call', () => {
  const input = { command: 'git status' }
  for (const over of [{}, { bypass: true }]) {
    const p = policy(over)
    const v = p.confirm(p.evaluate('Bash', input), 'Bash', input, 'sure?')
    assert.deepEqual([v.decision, v.userOnly, v.kind], ['ask', true, 'bash'])
    assert.match(v.summary, /git status.*sure\?/)
    p.remember(v.memo)
    assert.equal(p.confirm(p.evaluate('Bash', input), 'Bash', input, 'sure?').decision, 'ask')
  }
  assert.equal(policy({ dontAsk: true }).confirm({ decision: 'allow' }, 'Bash', input, 'x').decision, 'deny')
  assert.equal(policy().confirm({ decision: 'deny', reason: 'r' }, 'Bash', input, 'x').decision, 'deny')
})

test('plugin tool servers load with or without the wrapper; unusable hooks are reported', () => {
  const make = (name, files) => {
    const dir = path.join(tmp, 'compat', name)
    for (const [f, v] of Object.entries({ '.claude-plugin/plugin.json': { name }, ...files })) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v)) }
    return discoverPluginDirs([dir])[0]
  }
  const server = { github: { type: 'http', url: 'https://example.com/mcp' } }
  assert.deepEqual(pluginMcpConfigsFor(make('flat', { '.mcp.json': { $schema: 'x', ...server } })).map((s) => [s.id, s.url]), [['flat:github', server.github.url]])
  assert.equal(pluginMcpConfigsFor(make('wrapped', { '.mcp.json': { mcpServers: server } })).length, 1)
  assert.equal(pluginMcpConfigsFor(make('empty', { '.mcp.json': { mcpServers: {} } })).length, 0)
  const cmd = { type: 'command', command: 'true' }
  const p = make('hooks', { '.claude-plugin/plugin.json': { name: 'hooks', hooks: './more.json' }, 'hooks/hooks.json': { description: 'x', hooks: {
    PreToolUse: [{ hooks: [cmd, { type: 'prompt', prompt: 'x' }, { ...cmd, args: ['a'] }, { ...cmd, if: 'Bash(git *)' }] }], PostToolUseFailure: [{ hooks: [cmd] }]
  } } })
  const r = readPluginHooks(p)
  assert.equal(r.hooks.length, 2)
  assert.deepEqual(r.unsupported, ['plugin.json (hooks)', 'PreToolUse (prompt)', 'PreToolUse (args)', 'PreToolUse (if)', 'PostToolUseFailure'])
  assert.deepEqual(discoverPlugins([p.path], [])[0].unsupportedHooks, r.unsupported)
  assert.deepEqual(readPluginHooks(make('bad', { 'hooks/hooks.json': '{oops' })).unsupported, ['hooks.json (invalid)'])
  assert.deepEqual(readPluginHooks(make('same', { '.claude-plugin/plugin.json': { name: 'same', hooks: './hooks/hooks.json' }, 'hooks/hooks.json': { hooks: { Stop: [{ hooks: [cmd] }] } } })).unsupported, [])
})
