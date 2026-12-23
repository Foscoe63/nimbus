// Standalone macOS UI smoke test: node tests/agentDesktop.cjs (Node 22.4+).
// Set NIMBUS_LIVE_PLUGIN=superpowers to also install that plugin from the official marketplace (network).
// Set NIMBUS_EXECUTABLE to the packaged Nimbus executable to test a release.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const root = path.resolve(__dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-desktop-'))
const profile = path.join(home, 'profile')
const workspace = path.join(home, 'workspace')
const temp = path.join(home, 'tmp')
const skill = path.join(profile, 'skills', 'desktopcheck')
for (const dir of [workspace, temp, skill]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(skill, 'SKILL.md'), `---
name: desktopcheck
description: Synthetic desktop smoke test
disable-model-invocation: true
---
ManualFixtureBody
`)
const model = 'desktop-fixture'
const errors = []
const children = new Set()
let toolSeq = 0
let mcpCalls = 0
let interruptions = 0
let heldWorkers = 0
let continuations = 0
let continueClicked = false
let app, socket, evaluate, debugPort, failure

function rpc({ id, method, params }) {
  let result
  if (method === 'initialize') {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
  } else if (method === 'tools/list') {
    result = { tools: [{ name: 'probe', description: 'Desktop test probe', inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }] }
  } else if (method === 'tools/call') {
    assert.equal(params.name, 'probe')
    assert.equal(params.arguments.value, 'ping')
    mcpCalls++
    result = { content: [{ type: 'text', text: 'DesktopPong' }] }
  } else if (id == null) return
  else return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }
  return { jsonrpc: '2.0', id, result }
}

// Hold the corrective reply and the dependent reply until the renderer has
// actually painted each stage. Even a fast local stream can't skip the checks.
const correction = Promise.withResolvers()
const dependent = Promise.withResolvers()
let teamStep = 0
function teamReply(messages, names) {
  const { role, content } = messages.at(-1)
  function review(report, verdict) {
    assert.equal(role, 'user')
    assert(!names.includes('TaskRun') && !names.includes('Write'))
    assert.equal(JSON.parse(content).report, report)
    return verdict
  }
  switch (++teamStep) {
    case 1:
      assert(names.includes('TaskRun'))
      return ['TaskCreate', { subject: 'Collect evidence', description: 'Return the fixture count.' }]
    case 2:
      assert.match(content, /Created task #1: Collect evidence/)
      return ['TaskCreate', { subject: 'Publish count', description: 'Use the accepted count.' }]
    case 3:
      assert.match(content, /Created task #2: Publish count/)
      return ['TaskUpdate', { taskId: '2', addBlockedBy: ['1'] }]
    case 4:
      assert.match(content, /Task #2 is now pending/)
      return ['TaskRun', { taskIds: ['2', '1'] }] // deliberately reverse dependency order
    case 5:
      assert.match(content, /Complete only task #1: Collect evidence/)
      return 'Count unknown'
    case 6:
      return review('Count unknown', 'FAIL: missing fixture count')
    case 7:
      assert.match(content, /One corrective retry.*FAIL: missing fixture count/)
      assert(messages.some(m => m.role === 'assistant' && m.content === 'Count unknown'))
      return correction.promise
    case 8:
      return review('Count is 7', 'PASS: count confirmed')
    case 9:
      assert.match(content, /Complete only task #2: Publish count/)
      assert.match(content, /#1: Count is 7\s+\[Verified\] PASS: count confirmed/)
      assert.doesNotMatch(content, /Count unknown/)
      return dependent.promise
    case 10:
      return review('Published 7', 'PASS: publication confirmed')
    case 11:
      assert.equal(role, 'tool')
      assert.match(content, /#1 completed .*Count is 7\s+\[Verified\] PASS: count confirmed/)
      assert.match(content, /#2 completed .*Published 7\s+\[Verified\] PASS: publication confirmed/)
      return 'TeamFixtureVerified'
    default:
      throw Error('Unexpected extra team turn')
  }
}

function reply({ messages, tools = [] }) {
  const names = tools.map(t => t.function.name)
  const last = messages.at(-1)
  const content = JSON.stringify(last.content)
  if (!names.length) return 'Desktop smoke test'
  if (teamStep || content.includes('TeamFixture')) return teamReply(messages, names)
  assert(!names.includes('TaskRun'), 'TaskRun advertised before opting in')
  if (content.includes('Continue the interrupted request.')) {
    assert(continueClicked, 'Recovery must wait for explicit Continue')
    assert.equal(++continuations, 1)
    assert.match(content, /Do not repeat completed actions/)
    assert.match(content, /Unfinished workers.*Checkpoint worker/)
    for (const marker of ['DelegationVerified', 'WorkflowVerified', 'ConnectorVerified', 'SettingsVerified', 'ManualSkillVerified', 'InterruptFixture']) {
      assert(messages.some(m => JSON.stringify(m.content).includes(marker)), 'Missing recovery history: ' + marker)
    }
    return 'RecoveryVerified'
  }
  if (content.includes('HoldCheckpointTask')) {
    assert.equal(++heldWorkers, 1, 'Interrupted worker replayed')
    return null // Leave the child stream open until the first Electron process exits.
  }
  if (content.includes('InterruptFixture')) {
    assert.equal(++interruptions, 1, 'Interrupted request replayed')
    return ['Agent', { description: 'Checkpoint worker', prompt: 'HoldCheckpointTask', subagent_type: 'general-purpose' }]
  }
  if (last.role === 'tool') {
    if (content.includes('WorkerReport')) return 'DelegationVerified'
    if (content.includes('FlowResult:FlowReport')) return 'WorkflowVerified'
    if (content.includes('Saved and applied')) return 'SettingsVerified'
    if (content.includes('DesktopPong')) return 'ConnectorVerified'
    throw Error('Unexpected tool output: ' + content.slice(-500))
  }
  if (content.includes('ManualFixtureBody')) {
    assert.match(content, /User arguments: testarg/)
    return 'ManualSkillVerified'
  }
  if (content.includes('WorkerTask') || content.includes('FlowTask')) {
    assert(!names.includes('Workflow'), 'expected a child agent')
    const task = content.includes('WorkerTask') ? 'Worker' : 'Flow'
    children.add(task)
    return task + 'Report'
  }
  if (content.includes('DelegateFixture')) return ['Agent', { description: 'Desktop worker', prompt: 'WorkerTask', subagent_type: 'general-purpose' }]
  if (content.includes('WorkflowFixture')) return ['Workflow', { description: 'Desktop workflow', script: "phase('Check'); return 'FlowResult:' + await agent('FlowTask')" }]
  if (content.includes('SettingsFixture')) return ['NimbusSettings', { action: 'set', changes: { 'appearance.zoom': 110 } }]
  if (content.includes('ConnectorFixture')) return [names.find(n => n.startsWith('mcp__') && n.includes('probe')), { value: 'ping' }]
  throw Error('Unexpected prompt: ' + content.slice(-200))
}

const server = http.createServer(async (req, res) => {
  try {
    const json = data => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (req.url === '/v1/models') return json({ data: [{ id: model, object: 'model' }] })
    if (req.method !== 'POST') return res.writeHead(405).end()
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    if (req.url === '/mcp') {
      const response = rpc(body)
      return response ? json(response) : res.writeHead(202).end()
    }
    assert.equal(req.url, '/v1/chat/completions')
    const answer = await reply(body)
    if (answer === null) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(': waiting for interruption\n\n')
      return
    }
    if (!body.stream) return json({ choices: [{ message: { role: 'assistant', content: answer } }] })
    const tool = Array.isArray(answer)
    if (tool) assert(body.tools.some(t => t.function.name === answer[0]), `Tool not advertised: ${answer[0]}`)
    console.log('Provider:', tool ? answer[0] : answer)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta, finish_reason) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
    if (tool) {
      const [name, args] = answer
      send({ role: 'assistant', tool_calls: [{ index: 0, id: 'fixture_' + ++toolSeq, type: 'function', function: { name, arguments: '' } }] })
      send({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] })
    } else send({ role: 'assistant', content: answer })
    send({}, tool ? 'tool_calls' : 'stop')
    if (teamStep) res.write('data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5}}\n\n')
    res.end('data: [DONE]\n\n')
  } catch (e) {
    failure = e
    res.writeHead(500).end()
  }
})

async function wait(label, check) {
  const end = Date.now() + 20000
  while (Date.now() < end) {
    if (failure) throw failure
    const value = await check()
    if (value) return value
    await delay(100)
  }
  throw Error('Timed out waiting for ' + label)
}

async function connect() {
  await wait('debug port', () => debugPort)
  const page = await wait('main page', async () => {
    const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(3000) })).json()
    return pages.find(p => p.type === 'page' && /^(nimbus-ui:\/\/app\/|file:.*\/renderer\/index\.html)/.test(p.url))
  })
  socket = new WebSocket(page.webSocketDebuggerUrl)
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
  const pending = new Map()
  let seq = 0
  socket.onmessage = ({ data }) => {
    const { id, method, params, error, result } = JSON.parse(data)
    if (id) {
      pending.get(id)?.(error, result)
      pending.delete(id)
    } else if (method === 'Runtime.exceptionThrown') {
      errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text)
    } else if (method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(params.type)) {
      const message = params.args.map(a => a.value ?? a.description).join(' ')
      console.log('Renderer', params.type, message)
      if (params.type !== 'warning') errors.push(message)
    }
  }
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq
      const timeout = setTimeout(() => reject(Error('CDP timeout: ' + method)), 5000)
      pending.set(id, (error, result) => {
        clearTimeout(timeout)
        if (error) reject(Error(error.message))
        else resolve(result)
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  await call('Runtime.enable')
  evaluate = async expression => {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text)
    return result.value
  }
  return call
}

async function run() {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const providers = Object.fromEntries(['lmstudio','ollama','openrouter','omlx','opencode','anthropic','localmlx'].map(id => [id, { enabled: false }]))
  providers.custom = { enabled: true, baseURL: base + '/v1', model }
  const config = {
    providers, defaultProviderId: 'custom', defaults: { providerId: 'custom', model, permissionMode: 'auto' },
    ui: { mode: 'code' },
    desktop: { autoCheckUpdates: false, menuBar: false, spotlightIndexing: false, quickShortcut: 'none' },
    notifications: { sound: false, desktop: false },
    code: { pinnedFolders: [workspace], trustedFolders: [workspace], autoMemory: false, promptSuggestions: false, summaryAndNextSteps: false, labelSessions: false, unrelatedTask: 'ignore' },
    capabilities: {
      mcpServers: [{ id: 'fixture', name: 'fixture', enabled: true, command: '', args: [], env: {}, transport: 'http', url: base + '/mcp' }],
      mcpToolPolicies: { fixture: { probe: 'allow' } }
    }
  }
  fs.writeFileSync(path.join(profile, 'nimbus-config.json'), JSON.stringify(config))
  let call = await launch()
  const visible = expr => wait(expr, () => evaluate(expr))
  await visible(`!!document.querySelector('.cd-textarea')`)
  assert.equal(await evaluate('(async () => (await window.nimbus.getConfig()).code.pinnedFolders[0])()'), workspace)
  await visible(`window.nimbus.mcpList().then(rows => rows.some(r => r.id === 'fixture' && r.status === 'ready'))`)
  async function submit(prompt) {
    await evaluate(`document.querySelector('.cd-textarea').focus()`)
    await call('Input.insertText', { text: prompt })
    await visible(`!!document.querySelector('.cd-send:not(.is-stop):enabled')`)
    await evaluate(`document.querySelector('.cd-send:not(.is-stop):enabled').click()`)
  }
  const cases = [
    ['DelegateFixture', 'DelegationVerified'],
    ['WorkflowFixture', 'WorkflowVerified'],
    ['ConnectorFixture', 'ConnectorVerified'],
    ['SettingsFixture', 'SettingsVerified'],
    ['/desktopcheck testarg', 'ManualSkillVerified']
  ]
  for (const [prompt, expected] of cases) {
    await submit(prompt)
    if (prompt === 'WorkflowFixture') {
      const card = `document.querySelector('.cd-perm[role=alertdialog]')`
      await visible(`${card}?.innerText.includes('Run a dynamic workflow: Desktop workflow') || document.querySelector('.cd-session')?.innerText.includes('WorkflowVerified')`)
      await evaluate(`[...(${card}?.querySelectorAll('button') || [])].find(b => b.innerText === 'Allow once')?.click()`)
    }
    await visible(`document.querySelector('.cd-session')?.innerText.includes('${expected}') && !document.querySelector('.cd-send.is-stop')`)
    console.log('PASS composer →', expected)
  }

  assert.equal(await evaluate('(async () => (await window.nimbus.getConfig()).appearance.zoom)()'), 110)
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile, 'nimbus-config.json'), 'utf8')).appearance.zoom, 110)
  const plugin = process.env.NIMBUS_LIVE_PLUGIN
  await submit('/plugin ' + (plugin ? 'install ' + plugin : 'marketplace list'))
  await visible(`document.body.innerText.includes('${plugin ? 'Installed ' + plugin : 'anthropics/claude-plugins-official'}')`)
  if (plugin) console.log('Plugin:', await evaluate(`window.nimbus.pluginsList().then(l => JSON.stringify(l.filter(p => p.path.includes('/installed/')).map(p => [p.id, p.skills, p.enabled])))`))
  console.log('PASS live settings change and /plugin command')

  await submit('InterruptFixture')
  await wait('in-flight worker', () => heldWorkers === 1)
  const checkpoint = await wait('saved worker checkpoint', () => {
    const dir = path.join(profile, 'conversations')
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const c = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      if (c.recovery?.workers.some(w => w.description === 'Checkpoint worker')) return c
    }
  })
  const history = checkpoint.messages.map(({ id, role, content }) => ({ id, role, content }))
  await stopApp()
  call = await launch()
  const banner = `document.querySelector('.cd-session .cd-cowork-banner[role=status]')`
  await visible(`${banner}?.innerText.includes('No action will repeat automatically.')`)
  assert.match(await evaluate(`${banner}.innerText`), /Interrupted actions: 1/)
  const saved = () => evaluate(`window.nimbus.getConversations().then(cs => cs.find(c => c.id === ${JSON.stringify(checkpoint.id)}))`)
  const assertHistory = c => assert.deepEqual(c.messages.slice(0, history.length).map(({ id, role, content }) => ({ id, role, content })), history)
  const recovered = await wait('interrupted tool marked as error', async () => {
    const c = await saved()
    return c?.messages.some(m => m.toolCalls?.some(t => t.status === 'error' && t.output?.includes('Interrupted'))) && c
  })
  assertHistory(recovered)
  assert.equal(recovered.messages.length, history.length)
  for (const [, expected] of cases) await visible(`document.querySelector('.cd-session').innerText.includes('${expected}')`)
  assert.equal(continuations, 0)
  assert.equal(mcpCalls, 1)
  console.log('PASS restart → interruption banner, preserved transcript, no automatic replay')
  continueClicked = true
  await evaluate(`[...${banner}.querySelectorAll('button')].find(b => b.innerText.trim() === 'Continue').click()`)
  await visible(`document.querySelector('.cd-session')?.innerText.includes('RecoveryVerified') && !document.querySelector('.cd-send.is-stop') && !${banner}`)
  const finished = await wait('cleared persisted checkpoint', async () => {
    const c = await saved()
    return !c?.recovery && c?.messages.at(-1)?.content.includes('RecoveryVerified') && c
  })
  assertHistory(finished)
  assert.deepEqual([interruptions, heldWorkers, continuations], [1, 1, 1])
  console.log('PASS Continue → RecoveryVerified, checkpoint cleared, no retried actions')

  await visible(`!!document.querySelector('.cd-session .cd-team-trigger:not(.is-on)')`)
  await evaluate(`document.querySelector('.cd-session .cd-team-trigger').click()`)
  await visible(`!!document.querySelector('.cd-team-pop form button[type=submit]')`)
  await evaluate(`document.querySelector('.cd-team-advanced summary').click()`)
  for (const label of ['Enable TaskRun for tasks with dependencies', 'Verify results', 'Retry failed tasks',
    'Split complex requests into dependent tasks', 'Adjust parallelism to available resources',
    'Detect deadlocks and stalled agents', 'Resume agents from checkpoints',
    'Choose models by performance and cost', 'Balance context across inputs', 'Require passing verification commands']) {
    const box = `[...document.querySelectorAll('.cd-team-pop label')].find(l => l.innerText.trim() === ${JSON.stringify(label)})?.querySelector('input[type=checkbox]')`
    await visible(`${box}?.checked === false`)
    await evaluate(`${box}.click()`)
    await visible(`${box}?.checked`)
  }
  await visible(`document.querySelector('.cd-team-pop textarea')?.validity.valueMissing`)
  await evaluate(`[...document.querySelectorAll('.cd-team-pop label')].find(l => l.innerText.trim() === 'Require passing verification commands').querySelector('input').click()`)
  await visible(`!document.querySelector('.cd-team-pop textarea')`)
  await evaluate(`document.querySelector('.cd-team-pop form button[type=submit]').click()`)
  await visible(`!!document.querySelector('.cd-session .cd-team-trigger.is-on') && !document.querySelector('.cd-team-pop form')`)
  const options = await wait('saved session team options', async () => (await saved())?.team)
  assert.deepEqual(options, { schedule: true, verify: true, retry: true, decompose: true,
    concurrency: true, watchdog: true, checkpoints: true, routing: true, context: true })

  await submit('TeamFixture')
  const graph = `document.querySelector('.cd-session .cd-team-graph')`
  const running = `${graph}?.querySelector('[data-agent-id][data-stage=running]')`
  const edge = `${graph}?.querySelector('.cd-team-edges button[title="Collect evidence"]')`
  await wait('corrective retry', () => teamStep === 7)
  await visible(`${running}?.innerText.includes('#1: Collect evidence') && ${graph}?.innerText.includes('Tasks 0/2') && ${edge}?.innerText === '#1'`)
  await evaluate(`${edge}.click()`)
  await visible(`document.activeElement.matches('.cd-team-node') && document.activeElement.innerText.includes('Collect evidence')`)
  correction.resolve('Count is 7')
  await wait('dependent after verified correction', () => teamStep === 9)
  await visible(`${running}?.innerText.includes('#2: Publish count') && ${graph}?.innerText.includes('Tasks 1/2')`)
  dependent.resolve('Published 7')
  await visible(`document.querySelector('.cd-session')?.innerText.includes('TeamFixtureVerified') && !document.querySelector('.cd-send.is-stop')`)
  const summary = `${graph}?.querySelector('.cd-tasks-head')`
  await visible(`${summary}?.innerText.includes('Agents 2/2') && ${summary}?.innerText.includes('Tasks 2/2')`)
  await evaluate(`if (${summary}.getAttribute('aria-expanded') === 'false') ${summary}.click()`)
  // Each attempt AND its independent review contribute 25 tokens.
  for (const [subject, tokens, quality] of [['Collect evidence', 100, 90], ['Publish count', 50, 100]]) {
    const worker = `${graph}?.querySelector('.cd-team-desc[title="${subject}"]')?.closest('[data-agent-id]')`
    const meta = `${worker}?.querySelector('.cd-team-meta')?.innerText`
    await visible(`${worker}?.querySelector('.cd-team-node .cd-st-ok') && ${meta}?.includes('${tokens} tokens') && ${meta}?.includes('Quality ${quality}/100')`)
  }
  assert.equal(teamStep, 11)
  console.log('PASS session Team → TaskRun dependency graph, verified retry, accepted reports and worker usage')

  // an OpenCode project with a space in its path, checked and migrated through the window
  const oc = path.join(home, 'open code')
  for (const [file, text] of Object.entries({
    'opencode.json': JSON.stringify({ mcp: { offline: { type: 'local', command: ['true'], enabled: false } } }),
    '.opencode/commands/shipit.md': '---\ndescription: Ship the change\n---\nShip $ARGUMENTS',
    '.opencode/agents/checker.md': '---\ndescription: Checks\npermission:\n  bash:\n    "*": deny\n    "git *": allow\n---\nCheck',
    '.opencode/plugins/extra.ts': 'throw new Error("must never run")'
  })) { fs.mkdirSync(path.dirname(path.join(oc, file)), { recursive: true }); fs.writeFileSync(path.join(oc, file), text) }
  const shot = async name => {
    if (!process.env.NIMBUS_SHOTS) return
    await delay(400)
    fs.writeFileSync(path.join(process.env.NIMBUS_SHOTS, name + '.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  const press = label => evaluate(`[...document.querySelectorAll('.st-mig button')].find(b => b.innerText.trim() === '${label}' && !b.disabled).click()`)
  const text = `document.querySelector('.st-mig')?.innerText`
  await submit('/plugin migrate ' + oc)
  await visible(`${text}?.includes('/shipit') && ${text}.includes('plugins/extra.ts') && ${text}.includes('shell git *: allow')`)
  await shot('check')
  await press('Migrate to Nimbus')
  await visible(`${text}?.includes('skills/shipit/SKILL.md')`)
  await shot('migrated')
  const migrated = () => evaluate(`window.nimbus.pluginsList().then(l => l.find(p => p.id === 'open-code-opencode')?.enabled)`)
  assert.equal(await migrated(), false)
  await press('Turn on')
  await visible(`!document.querySelector('.st-mig')`)
  await wait('migrated plugin turned on', migrated)
  await delay(1500) // outlast the settings page's own delayed save
  assert.equal(await migrated(), true)
  assert.equal(await evaluate(`window.nimbus.getConfig().then(c => c.capabilities.disabledPlugins.includes('open-code-opencode'))`), false)
  await shot('plugins')
  console.log('PASS /plugin migrate → report, converted copy left off, turned on')
  assert.deepEqual([...children], ['Worker', 'Flow'])
  assert.equal(mcpCalls, 1)
  assert.deepEqual(errors, [])
  console.log('PASS renderer console and child/MCP calls')
}

async function launch() {
  debugPort = undefined
  const packaged = process.env.NIMBUS_EXECUTABLE
  const executable = packaged ? path.resolve(packaged) : path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  console.log('Launching', executable, 'isolated in', home)
  const args = ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--disable-background-networking']
  if (!packaged) args.push(root)
  app = spawn(executable, args, {
    cwd: workspace, stdio: ['ignore', 'ignore', 'pipe'],
    env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: temp + '/', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' }
  })
  app.on('error', e => { failure = e })
  app.on('exit', (code, signal) => { if (!app.killed) failure = Error(`Electron exited ${code ?? signal}`) })
  app.stderr.on('data', chunk => {
    process.stderr.write(chunk)
    debugPort ||= /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(chunk)?.[1]
  })
  return connect()
}

async function stopApp() {
  socket?.close()
  if (app?.pid && app.exitCode === null && !app.signalCode) {
    const exited = once(app, 'exit')
    app.kill('SIGTERM')
    const kill = setTimeout(() => app.kill('SIGKILL'), 4000)
    await exited
    clearTimeout(kill)
  }
}

async function close() {
  await stopApp()
  server.close()
  server.closeAllConnections()
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    failure = Error('Interrupted by ' + signal)
    app?.kill('SIGTERM')
  })
}
run().catch(async e => {
  process.exitCode = 1
  console.error(e, errors)
  if (evaluate && socket.readyState === WebSocket.OPEN) console.error(await evaluate('document.body.innerText.slice(-1500)').catch(String))
}).finally(close)
