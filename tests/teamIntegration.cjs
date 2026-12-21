// Exercise the entire worker lifecycle against a disposable checkout, including
// the verifier's actual file reads, permission ceiling and merge acceptance.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const test = require('node:test')
require('sucrase/register/ts')
const Module = require('node:module')
const load = Module._load
Module._load = function (name, ...args) {
  return name === 'electron' ? { app: { getPath: () => os.tmpdir() } } : load.call(this, name, ...args)
}
const llm = require('../electron/agent/llm')
const { AgentHost } = require('../electron/agent/host')
const { McpManager } = require('../electron/agent/mcp')
Module._load = load

for (const pass of [true, false]) test('isolated worker review ' + (pass ? 'accepts unstaged patch' : 'rejects without replaying Write'), async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-integrate-'))
  const cwd = path.join(tmp, 'checkout')
  fs.mkdirSync(cwd)
  t.after(() => fs.rmSync(tmp, {recursive:true, force:true}))
  process.env.HOME = tmp
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8'}).trim()
  git('init','-q')
  git('-c','user.name=Test','-c','user.email=example@example.invalid','commit','-qm','start','--allow-empty')
  const mcp = new McpManager()
  const host = new AgentHost({
    config: () => ({hooks:[], sandbox:'off'}), homeDir:tmp, appDataDir:tmp, userAgentsDir:path.join(tmp,'agents'),
    skills: { list: () => [] }, mcp, listModels: async () => ['local']
  })
  t.after(() => { host.shutdown(); mcp.stopAll() })
  const steps = [], events = []
  const tool = (name, input) => ({id: 'call-' + name, name, input})
  t.mock.method(llm, 'streamOpenAITurn', async ({system,messages,tools}, handlers) => {
    const last = messages.at(-1)
    const reviewer = system.includes('Independently check')
    const worker = messages[0].content.startsWith('Create proof.txt')
    const role = reviewer ? 'review' : worker ? 'write' : 'main'
    steps.push(role)
    let result
    if (reviewer) {
      assert.ok(tools.every(t => ['Read','Glob','Grep'].includes(t.name)))
      if (last.role !== 'tool') result = tool('Read',{file_path:'proof.txt'})
      else {
        assert.match(last.content,/proof-value/)
        result = pass ? 'PASS: read proof.txt' : 'FAIL: wrong value'
      }
    } else if (worker) {
      if (last.role !== 'tool') result = tool('Write',{file_path:'proof.txt',content:'proof-value'})
      else {
        assert.ok(!last.isError,last.content)
        result = 'Result: proof.txt created.'
      }
    } else {
      assert.ok(!tools.some(t=>t.name==='start_session'))
      if (last.role !== 'tool') result = tool('Agent',{description:'Create proof', prompt:'Create proof.txt',isolation:'worktree'})
      else {
        assert.equal(Boolean(last.isError),!pass,last.content)
        assert.match(last.content,pass ? /Applied 1 worktree/ : /verification failed/)
        result = 'complete'
      }
    }
    const text = typeof result === 'string' ? result : ''
    if (text) handlers.onText(text)
    return { text, toolCalls:text ? [] : [result], usage:{inputTokens:40,outputTokens:10} }
  })
  await host.start({runId:'merge',cwd,model:'local',providerId:'custom',tools:{files:true},messages:[{role:'user',content:'Start worker'}],
    permissionMode:'auto', bypassPermissions:true, trustedFolders:[cwd], maxSteps:5,
    team:{ merge:true, verify:true, retry:true, budget:{max_tokens:100000, max_usd:1, model:'local', input_usd_per_million:1,output_usd_per_million:2} }
  }, event => events.push(event))
  assert.equal(events.at(-1)?.reason,'stop',JSON.stringify(events.filter(e => e.type==='error')))
  assert.deepEqual(steps,['main','write','write','review','review','main'])
  const done = events.find(e=>e.type==='subagent_done')
  assert.equal(done.status,pass?'done':'error')
  assert.equal(done.quality,pass?100:0)
  assert.equal(done.inputTokens,160)
  assert.equal(done.outputTokens,40)
  assert.equal(fs.existsSync(path.join(cwd,'proof.txt')),pass)
  assert.equal(git('diff','--cached','--name-only'),'')
  assert.equal(git('status','--porcelain'),pass?'?? proof.txt':'')
})
