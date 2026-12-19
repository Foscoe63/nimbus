// Tests for the bundled GitHub MCP server (no external deps, no network: local mock GitHub API).
import http from 'node:http'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const serverPath = path.join(__dirname, 'server.mjs')
const TOKEN = 'test-token-123'

let fails = 0
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name)
  else { fails++; console.log('FAIL ' + name + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')) }
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

const requests = []
const api = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const bodyText = await readBody(req)
  let body = null
  try { body = bodyText ? JSON.parse(bodyText) : null } catch { /* raw */ }
  requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body })
  const json = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
  if (req.method === 'GET' && url.pathname === '/search/repositories') {
    return json(200, {
      total_count: 1,
      incomplete_results: false,
      items: [{ full_name: 'octo/hello', description: 'demo repo', html_url: 'https://github.com/octo/hello', stargazers_count: 42, forks_count: 3, open_issues_count: 1, language: 'TypeScript', private: false, archived: false, updated_at: '2026-01-01T00:00:00Z' }]
    })
  }
  if (req.method === 'GET' && url.pathname === '/user') {
    return json(200, { login: 'octocat', id: 1, name: 'The Octocat', email: null, html_url: 'https://github.com/octocat', avatar_url: 'https://avatars.example/octocat', company: '@github', blog: '', location: 'San Francisco', bio: 'hi', public_repos: 8, followers: 9, following: 10, created_at: '2011-01-25T18:44:36Z', plan: { name: 'pro' } })
  }
  if (req.method === 'POST' && url.pathname === '/repos/octo/hello/issues') {
    return json(201, { number: 7, title: body.title, state: 'open', html_url: 'https://github.com/octo/hello/issues/7', user: { login: 'octocat', html_url: 'https://github.com/octocat' }, labels: (body.labels || []).map((name) => ({ name })), assignees: [], comments: 0, created_at: '2026-02-01T00:00:00Z', updated_at: '2026-02-01T00:00:00Z', closed_at: null, body: body.body || '' })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/contents/docs/read%20me.md') {
    const text = 'hello from file'
    return json(200, { type: 'file', name: 'read me.md', path: 'docs/read me.md', sha: 'abc123', size: Buffer.byteLength(text), html_url: 'https://github.com/octo/hello/blob/main/docs/read%20me.md', download_url: null, encoding: 'base64', content: Buffer.from(text).toString('base64') })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/issues/3') {
    return json(200, { number: 3, title: 'Existing issue', state: 'open', html_url: 'https://github.com/octo/hello/issues/3', user: { login: 'octocat', html_url: 'https://github.com/octocat' }, labels: [{ name: 'bug' }], comments: 2, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-03T00:00:00Z', closed_at: null, body: 'issue body' })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/missing/issues/1') {
    return json(404, { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' })
  }
  return json(404, { message: 'unexpected mock request ' + req.method + ' ' + url.pathname })
})

function startServer(env) {
  const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'], env })
  let buf = ''
  const rawLines = []
  const badLines = []
  const extraMessages = []
  const waiters = new Map()
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8')
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (!line.trim()) continue
      rawLines.push(line)
      let msg
      try { msg = JSON.parse(line) } catch { badLines.push(line); continue }
      if (msg && msg.id !== null && msg.id !== undefined && waiters.has(msg.id)) {
        const w = waiters.get(msg.id)
        waiters.delete(msg.id)
        w(msg)
      } else {
        extraMessages.push(msg)
      }
    }
  })
  let nextId = 1
  function send(obj) { child.stdin.write(JSON.stringify(obj) + '\n') }
  function rpc(method, params) {
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(id); reject(new Error('timeout waiting for ' + method + ' (stderr: ' + stderr.slice(-500) + ')')) }, 8000)
      waiters.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
      send({ jsonrpc: '2.0', id, method, params })
    })
  }
  async function call(name, args) {
    const r = await rpc('tools/call', { name, arguments: args || {} })
    const text = r.result && r.result.content && r.result.content[0] ? r.result.content[0].text : undefined
    let parsed = null
    try { parsed = JSON.parse(text) } catch { /* error text */ }
    return { r, text, parsed, isError: Boolean(r.result && r.result.isError) }
  }
  return {
    child, rpc, call, send, rawLines, badLines, extraMessages,
    get stderr() { return stderr },
    stop() { try { child.kill('SIGTERM') } catch { /* gone */ } }
  }
}

async function main() {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
  const port = api.address().port
  const baseEnv = { ...process.env, GITHUB_API_BASE: 'http://127.0.0.1:' + port, GITHUB_TOKEN: TOKEN, GITHUB_PERSONAL_ACCESS_TOKEN: '', GH_TOKEN: '' }
  const s = startServer(baseEnv)
  try {
    const init = await s.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    check('initialize returns protocolVersion + tools capability', init.result && init.result.protocolVersion === '2024-11-05' && init.result.capabilities && init.result.capabilities.tools && init.result.serverInfo.name === 'nimbus-github', init)

    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    const ping = await s.rpc('ping')
    check('ping replies with empty result', ping.result && Object.keys(ping.result).length === 0, ping)
    check('notifications/initialized produces no response', s.extraMessages.length === 0, s.extraMessages)

    const list = await s.rpc('tools/list')
    const names = (list.result.tools || []).map((t) => t.name)
    const expected = ['search_repositories', 'search_code', 'search_issues', 'get_issue', 'list_issues', 'create_issue', 'comment_issue', 'list_pull_requests', 'get_pull_request', 'list_commits', 'get_file_contents', 'list_branches', 'get_authenticated_user']
    check('tools/list exposes all 13 GitHub tools with object schemas', expected.every((n) => names.includes(n)) && names.length === expected.length && list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object' && t.description), names)
    const getIssueTool = list.result.tools.find((t) => t.name === 'get_issue')
    check('get_issue schema requires owner/repo/issue_number', JSON.stringify(getIssueTool.inputSchema.required) === JSON.stringify(['owner', 'repo', 'issue_number']), getIssueTool.inputSchema)

    requests.length = 0
    const sr = await s.call('search_repositories', { q: 'language:typescript', sort: 'stars', order: 'desc', per_page: 5, page: 2 })
    check('search_repositories returns concise parsed result', !sr.isError && sr.parsed && sr.parsed.total_count === 1 && sr.parsed.items[0].full_name === 'octo/hello' && sr.parsed.items[0].stars === 42, sr.text)
    const req1 = requests[0]
    check('search_repositories forwards pagination + sort query', req1 && req1.path === '/search/repositories' && req1.query.q === 'language:typescript' && req1.query.per_page === '5' && req1.query.page === '2' && req1.query.sort === 'stars' && req1.query.order === 'desc', req1)
    check('GitHub headers include auth + accept + api version', req1 && req1.headers.authorization === 'Bearer ' + TOKEN && req1.headers.accept === 'application/vnd.github+json' && req1.headers['x-github-api-version'] === '2022-11-28', req1 && req1.headers)

    const me = await s.call('get_authenticated_user', {})
    check('get_authenticated_user returns mapped user', !me.isError && me.parsed && me.parsed.login === 'octocat' && me.parsed.plan === 'pro' && me.parsed.public_repos === 8, me.text)

    requests.length = 0
    const created = await s.call('create_issue', { owner: 'octo', repo: 'hello', title: 'New bug', body: 'details', labels: ['bug', 'p1'] })
    check('create_issue posts and returns created issue', !created.isError && created.parsed && created.parsed.number === 7 && created.parsed.title === 'New bug' && created.parsed.labels.includes('bug'), created.text)
    const postReq = requests.find((r) => r.method === 'POST')
    check('create_issue sends JSON body with labels', postReq && postReq.body && postReq.body.title === 'New bug' && JSON.stringify(postReq.body.labels) === JSON.stringify(['bug', 'p1']), postReq)

    requests.length = 0
    const file = await s.call('get_file_contents', { owner: 'octo', repo: 'hello', path: 'docs/read me.md', ref: 'main' })
    check('get_file_contents URL-encodes path and decodes base64', !file.isError && file.parsed && file.parsed.content === 'hello from file' && file.parsed.type === 'file', file.text)
    check('get_file_contents forwards ref query', requests[0] && requests[0].path === '/repos/octo/hello/contents/docs/read%20me.md' && requests[0].query.ref === 'main', requests[0])

    const missing = await s.call('get_issue', { owner: 'octo', repo: 'missing', issue_number: 1 })
    check('HTTP 404 surfaces as isError with helpful message', missing.isError && typeof missing.text === 'string' && missing.text.includes('GitHub API 404') && missing.text.includes('Not Found'), missing.text)

    const before = requests.length
    const invalid = await s.call('get_issue', { owner: '../evil', repo: 'hello', issue_number: 1 })
    check('invalid owner rejected before any request', invalid.isError && /Invalid GitHub owner/.test(invalid.text) && requests.length === before, invalid.text)

    const unknownTool = await s.rpc('tools/call', { name: 'nope', arguments: {} })
    check('unknown tool returns JSON-RPC -32602', unknownTool.error && unknownTool.error.code === -32602, unknownTool)
    const unknownMethod = await s.rpc('bogus/method')
    check('unknown method returns JSON-RPC -32601', unknownMethod.error && unknownMethod.error.code === -32601, unknownMethod)

    s.send({ raw: true }) // placeholder not a string method; sent via raw below
    s.child.stdin.write('{not json\n')
    await new Promise((r) => setTimeout(r, 150))
    const parseErr = s.extraMessages.find((m) => m && m.error && m.error.code === -32700)
    check('malformed JSON returns parse error -32700', Boolean(parseErr), s.extraMessages)
    const invalidReq = s.extraMessages.find((m) => m && m.error && m.error.code === -32600)
    check('missing method returns invalid request -32600', Boolean(invalidReq), s.extraMessages)

    check('no non-JSON output on stdout', s.badLines.length === 0, s.badLines)
    const allStdout = s.rawLines.join('\n')
    check('token never appears on stdout or in errors', !allStdout.includes(TOKEN) && !missing.text.includes(TOKEN) && !invalid.text.includes(TOKEN))
    check('stderr logging does not leak token', !s.stderr.includes(TOKEN))
  } finally {
    s.stop()
  }

  // Missing-token server instance
  const noTokenEnv = { ...process.env, GITHUB_API_BASE: 'http://127.0.0.1:' + port }
  delete noTokenEnv.GITHUB_TOKEN
  delete noTokenEnv.GITHUB_PERSONAL_ACCESS_TOKEN
  delete noTokenEnv.GH_TOKEN
  const s2 = startServer(noTokenEnv)
  try {
    const init = await s2.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    check('missing-token server still initializes', Boolean(init.result && init.result.protocolVersion), init)
    const before = requests.length
    const me = await s2.call('get_authenticated_user', {})
    check('missing token returns isError with setup instructions', me.isError && /GITHUB_TOKEN/.test(me.text) && /token is missing/i.test(me.text), me.text)
    check('missing token makes no API requests', requests.length === before)
  } finally {
    s2.stop()
    api.close()
  }

  if (fails) { console.log('\n' + fails + ' test(s) failed'); process.exit(1) }
  console.log('\nAll GitHub connector tests passed')
}

main().catch((e) => { console.error(e); try { api.close() } catch { /* ignore */ } process.exit(1) })
