// Tests for the bundled GitHub MCP server (no external deps, no network: local mock GitHub API).
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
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
let oauthApproved = false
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
  if (req.method === 'POST' && url.pathname === '/login/device/code') {
    return json(200, { device_code: 'gh-device-1', user_code: 'WXYZ-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 })
  }
  if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
    if (!oauthApproved) return json(200, { error: 'authorization_pending', error_description: 'waiting for user' })
    return json(200, { access_token: 'oauth-access-token-999', token_type: 'bearer', scope: 'repo' })
  }
  if (req.method === 'GET' && url.pathname === '/user') {
    return json(200, { login: 'octocat', id: 1, name: 'The Octocat', email: null, html_url: 'https://github.com/octocat', avatar_url: 'https://avatars.example/octocat', company: '@github', blog: '', location: 'San Francisco', bio: 'hi', public_repos: 8, followers: 9, following: 10, created_at: '2011-01-25T18:44:36Z', plan: { name: 'pro' } })
  }
  if (req.method === 'POST' && url.pathname === '/repos/octo/hello/issues') {
    return json(201, { id: 70, number: 7, title: body.title, state: 'open', html_url: 'https://github.com/octo/hello/issues/7', user: { login: 'octocat', html_url: 'https://github.com/octocat' }, labels: (body.labels || []).map((name) => ({ name })), assignees: [], comments: 0, created_at: '2026-02-01T00:00:00Z', updated_at: '2026-02-01T00:00:00Z', closed_at: null, body: body.body || '' })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/contents/docs/read%20me.md') {
    const text = 'hello from file'
    return json(200, { type: 'file', name: 'read me.md', path: 'docs/read me.md', sha: 'abc123', size: Buffer.byteLength(text), html_url: 'https://github.com/octo/hello/blob/main/docs/read%20me.md', download_url: null, encoding: 'base64', content: Buffer.from(text).toString('base64') })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/issues/3') {
    return json(200, { id: 33, number: 3, title: 'Existing issue', state: 'open', html_url: 'https://github.com/octo/hello/issues/3', user: { login: 'octocat', html_url: 'https://github.com/octocat' }, labels: [{ name: 'bug' }], comments: 2, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-03T00:00:00Z', closed_at: null, body: 'issue body' })
  }
  if (req.method === 'PATCH' && url.pathname === '/repos/octo/hello/issues/3') {
    return json(200, { id: 33, number: 3, title: body.title || 'Existing issue', state: body.state || 'open', html_url: 'https://github.com/octo/hello/issues/3', user: { login: 'octocat', html_url: 'https://github.com/octocat' }, labels: [{ name: 'bug' }], comments: 2, created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-04T00:00:00Z', closed_at: null, body: body.body || 'issue body' })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/issues/3/comments') {
    return json(200, [{ id: 11, html_url: 'https://github.com/octo/hello/issues/3#issuecomment-11', created_at: '2026-01-05T00:00:00Z', user: { login: 'octocat' }, body: 'first comment' }])
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello') {
    return json(200, { id: 1, full_name: 'octo/hello', name: 'hello', owner: { login: 'octo' }, description: 'demo repo', html_url: 'https://github.com/octo/hello', private: false, fork: false, archived: false, default_branch: 'main', stargazers_count: 42, forks_count: 3, open_issues_count: 1, language: 'TypeScript', topics: ['demo'], created_at: '2025-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/unauthorized') {
    return json(401, { message: 'Bad credentials' })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/pulls/5/files') {
    return json(200, [{ filename: 'src/a.ts', status: 'modified', additions: 2, deletions: 1, changes: 3, sha: 'f1', patch: '@@ -1 +1 @@' }])
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/pulls/5/reviews') {
    return json(200, [{ id: 21, user: { login: 'reviewer' }, state: 'APPROVED', body: 'lgtm', submitted_at: '2026-02-02T00:00:00Z', commit_id: 'abc', html_url: 'https://github.com/octo/hello/pull/5#pullrequestreview-21' }])
  }
  if (req.method === 'POST' && url.pathname === '/repos/octo/hello/pulls/5/reviews') {
    return json(200, { id: 22, user: { login: 'octocat' }, state: body.event === 'APPROVE' ? 'APPROVED' : 'COMMENTED', body: body.body || '', submitted_at: '2026-02-03T00:00:00Z', commit_id: null, html_url: 'https://github.com/octo/hello/pull/5#pullrequestreview-22' })
  }
  if (req.method === 'PUT' && url.pathname === '/repos/octo/hello/pulls/5/merge') {
    return json(200, { merged: true, sha: 'merge-sha', message: 'Pull Request successfully merged' })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/commits/main/check-runs') {
    return json(200, { total_count: 1, check_runs: [{ id: 31, name: 'CI', status: 'completed', conclusion: 'success', head_sha: 'abc', html_url: 'https://github.com/octo/hello/commit/abc/checks', started_at: '2026-02-01T00:00:00Z', completed_at: '2026-02-01T00:05:00Z', app: { slug: 'github-actions' }, output: { title: 'ok', summary: 'all good', annotations_count: 0 } }] })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/actions/workflows') {
    return json(200, { total_count: 1, workflows: [{ id: 1, name: 'CI', path: '.github/workflows/ci.yml', state: 'active', html_url: 'https://github.com/octo/hello/actions/workflows/ci.yml' }] })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/actions/runs') {
    return json(200, { total_count: 1, workflow_runs: [{ id: 101, name: 'CI', workflow_id: 1, run_number: 5, run_attempt: 1, event: 'push', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: 'abc', html_url: 'https://github.com/octo/hello/actions/runs/101', created_at: '2026-02-01T00:00:00Z', updated_at: '2026-02-01T00:05:00Z', actor: { login: 'octocat' } }] })
  }
  if (req.method === 'POST' && url.pathname === '/repos/octo/hello/actions/workflows/ci.yml/dispatches') {
    res.writeHead(204); res.end(); return
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/labels') {
    return json(200, [{ name: 'bug', color: 'd73a4a', description: 'Something is broken', default: true }])
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/releases') {
    return json(200, [{ id: 41, tag_name: 'v1.0.0', name: 'v1', draft: false, prerelease: false, html_url: 'https://github.com/octo/hello/releases/tag/v1.0.0', created_at: '2026-01-01T00:00:00Z', published_at: '2026-01-01T00:00:00Z', author: { login: 'octocat' }, body: 'release notes', assets: [] }])
  }
  if (req.method === 'POST' && url.pathname === '/repos/octo/hello/releases') {
    return json(201, { id: 42, tag_name: body.tag_name, name: body.name || null, draft: false, prerelease: false, html_url: 'https://github.com/octo/hello/releases/tag/' + body.tag_name, created_at: '2026-03-01T00:00:00Z', published_at: '2026-03-01T00:00:00Z', author: { login: 'octocat' }, body: body.body || '', assets: [] })
  }
  if (req.method === 'GET' && url.pathname === '/repos/octo/hello/dependabot/alerts') {
    return json(200, [{ number: 1, state: 'open', dependency: { package: { name: 'lodash', ecosystem: 'npm' }, manifest_path: 'package-lock.json', scope: 'runtime' }, security_advisory: { ghsa_id: 'GHSA-xxxx', cve_id: 'CVE-2026-0001', summary: 'Prototype pollution', severity: 'high' }, security_vulnerability: { severity: 'high', package: { name: 'lodash', ecosystem: 'npm' }, vulnerable_version_range: '<4.17.21', first_patched_version: { identifier: '4.17.21' } }, html_url: 'https://github.com/octo/hello/security/dependabot/1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' }])
  }
  if (req.method === 'GET' && url.pathname === '/search/issues') {
    return json(200, { total_count: 0, incomplete_results: false, items: [] })
  }
  if (req.method === 'GET' && url.pathname === '/search/users') {
    return json(200, { total_count: 1, incomplete_results: false, items: [{ login: 'octocat', id: 1, type: 'User', html_url: 'https://github.com/octocat', avatar_url: 'https://avatars.example/octocat', score: 1 }] })
  }
  if (req.method === 'GET' && url.pathname === '/notifications') {
    return json(200, [{ id: 'n1', unread: true, reason: 'subscribed', updated_at: '2026-03-01T00:00:00Z', last_read_at: null, subject: { title: 'Issue', type: 'Issue', url: 'https://api.github.com/repos/octo/hello/issues/3' }, repository: { full_name: 'octo/hello' } }])
  }
  if (req.method === 'POST' && url.pathname === '/graphql') {
    const q = (body && body.query) || ''
    const vars = (body && body.variables) || {}
    if (q.includes('createDiscussion')) return json(200, { data: { createDiscussion: { discussion: { id: 'D2', number: 2, title: vars.title, url: 'https://github.com/octo/hello/discussions/2' } } } })
    if (q.includes('addDiscussionComment')) return json(200, { data: { addDiscussionComment: { comment: { id: 'C9', url: 'https://github.com/octo/hello/discussions/1#C9', createdAt: '2026-03-01T00:00:00Z' } } } })
    if (q.includes('discussionCategories')) return json(200, { data: { repository: { id: 'R1', discussionCategories: { nodes: [{ id: 'CAT1', name: 'General' }, { id: 'CAT2', name: 'Q&A' }] } } } })
    if (q.includes('discussion(number:$number){id}')) return json(200, { data: { repository: { discussion: { id: 'D1' } } } })
    if (q.includes('discussion(number:$number)')) {
      return json(200, { data: { repository: { discussion: { id: 'D1', number: 1, title: 'Welcome', url: 'https://github.com/octo/hello/discussions/1', body: 'Hello discussion', bodyText: 'Hello discussion', isAnswered: true, answerChosenAt: '2026-03-02T00:00:00Z', createdAt: '2026-03-01T00:00:00Z', updatedAt: '2026-03-02T00:00:00Z', author: { login: 'octocat' }, category: { name: 'General' }, answer: { author: { login: 'alice' }, bodyText: 'The answer' }, comments: { totalCount: 1, nodes: [{ id: 'c1', author: { login: 'bob' }, createdAt: '2026-03-01T01:00:00Z', body: 'Nice', replies: { totalCount: 0, nodes: [] } }] } } } } })
    }
    if (q.includes('projectsV2')) {
      const node = { id: 'P1', number: 1, title: 'Roadmap', url: 'https://github.com/orgs/octo/projects/1', shortDescription: 'Plan', public: false, closed: false, updatedAt: '2026-03-01T00:00:00Z', creator: { login: 'octocat' }, items: { totalCount: 3 } }
      if (q.includes('organization(')) return json(200, { data: { organization: { projectsV2: { totalCount: 1, nodes: [node] } } } })
      return json(200, { data: { repository: { projectsV2: { totalCount: 1, nodes: [node] } } } })
    }
    if (q.includes('discussions(')) {
      return json(200, { data: { repository: { discussions: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: 'D1', number: 1, title: 'Welcome', url: 'https://github.com/octo/hello/discussions/1', bodyText: 'Hello discussion', isAnswered: false, answerChosenAt: null, createdAt: '2026-03-01T00:00:00Z', updatedAt: '2026-03-01T00:00:00Z', author: { login: 'octocat' }, category: { name: 'General' }, comments: { totalCount: 2 } }] } } } })
    }
    return json(400, { message: 'unexpected graphql query' })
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

async function initServer(s) {
  await s.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
  s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
}

async function main() {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
  const port = api.address().port
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-github-test-'))
  const emptyBin = path.join(tmp, 'empty-bin')
  fs.mkdirSync(emptyBin, { recursive: true })
  const baseEnv = {
    ...process.env,
    GITHUB_API_BASE: 'http://127.0.0.1:' + port,
    GITHUB_TOKEN: TOKEN,
    GITHUB_PERSONAL_ACCESS_TOKEN: '',
    GH_TOKEN: '',
    GITHUB_OAUTH_TOKEN: '',
    GITHUB_OAUTH_CLIENT_ID: '',
    GITHUB_TOOLSETS: '',
    GITHUB_READ_ONLY: '',
    GITHUB_LOCKDOWN: '',
    GITHUB_DISABLE_GH_CLI: '1',
    NIMBUS_GITHUB_TOKEN_PATH: path.join(tmp, 'github-token.json')
  }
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
    check('tools/list exposes all 13 legacy GitHub tools + expanded toolsets with object schemas', expected.every((n) => names.includes(n)) && names.length === 75 && list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object' && t.description), names.length + ' tools')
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

    const health = await s.call('auth_status', {})
    check('auth_status reports health, toolsets, read-only and lockdown flags', !health.isError && health.parsed && health.parsed.authenticated === true && health.parsed.user.login === 'octocat' && health.parsed.toolsets.includes('repos') && health.parsed.read_only === false && health.parsed.lockdown === null, health.text)

    requests.length = 0
    const created = await s.call('create_issue', { owner: 'octo', repo: 'hello', title: 'New bug', body: 'details', labels: ['bug', 'p1'] })
    check('create_issue posts and returns created issue', !created.isError && created.parsed && created.parsed.number === 7 && created.parsed.title === 'New bug' && created.parsed.labels.includes('bug'), created.text)
    const postReq = requests.find((r) => r.method === 'POST')
    check('create_issue sends JSON body with labels', postReq && postReq.body && postReq.body.title === 'New bug' && JSON.stringify(postReq.body.labels) === JSON.stringify(['bug', 'p1']), postReq)
    const beforeCancelIssue = requests.length
    const cancelledIssue = await s.call('create_issue', { owner: 'octo', repo: 'hello', title: 'Nope', confirm: false })
    check('create_issue confirm:false cancels without writing', !cancelledIssue.isError && cancelledIssue.parsed.cancelled === true && requests.length === beforeCancelIssue, cancelledIssue.text)

    requests.length = 0
    const file = await s.call('get_file_contents', { owner: 'octo', repo: 'hello', path: 'docs/read me.md', ref: 'main' })
    check('get_file_contents URL-encodes path and decodes base64', !file.isError && file.parsed && file.parsed.content === 'hello from file' && file.parsed.type === 'file', file.text)
    check('get_file_contents forwards ref query', requests[0] && requests[0].path === '/repos/octo/hello/contents/docs/read%20me.md' && requests[0].query.ref === 'main', requests[0])

    const missing = await s.call('get_issue', { owner: 'octo', repo: 'missing', issue_number: 1 })
    check('HTTP 404 surfaces as isError with helpful message', missing.isError && typeof missing.text === 'string' && missing.text.includes('GitHub API 404') && missing.text.includes('Not Found'), missing.text)

    const unauthorized = await s.call('get_repository', { owner: 'octo', repo: 'unauthorized' })
    check('HTTP 401 surfaces clear re-auth guidance', unauthorized.isError && /GitHub API 401/.test(unauthorized.text) && /expired or invalid/.test(unauthorized.text) && /GITHUB_TOKEN/.test(unauthorized.text), unauthorized.text)

    const before = requests.length
    const invalid = await s.call('get_issue', { owner: '../evil', repo: 'hello', issue_number: 1 })
    check('invalid owner rejected before any request', invalid.isError && /Invalid GitHub owner/.test(invalid.text) && requests.length === before, invalid.text)

    // ---- expanded tools (mocked)
    const repoRes = await s.call('get_repository', { owner: 'octo', repo: 'hello' })
    check('get_repository returns repo details', !repoRes.isError && repoRes.parsed && repoRes.parsed.full_name === 'octo/hello' && repoRes.parsed.stars === 42 && repoRes.parsed.default_branch === 'main', repoRes.text)

    const comments = await s.call('list_issue_comments', { owner: 'octo', repo: 'hello', issue_number: 3 })
    check('list_issue_comments returns comments', !comments.isError && comments.parsed && comments.parsed.count === 1 && comments.parsed.comments[0].body === 'first comment', comments.text)

    const updatedIssue = await s.call('update_issue', { owner: 'octo', repo: 'hello', issue_number: 3, title: 'Updated', state: 'closed' })
    check('update_issue patches and returns issue', !updatedIssue.isError && updatedIssue.parsed && updatedIssue.parsed.title === 'Updated' && updatedIssue.parsed.state === 'closed', updatedIssue.text)

    const labels = await s.call('list_labels', { owner: 'octo', repo: 'hello' })
    check('list_labels maps labels', !labels.isError && labels.parsed && labels.parsed.labels[0].name === 'bug', labels.text)

    const prFiles = await s.call('list_pull_request_files', { owner: 'octo', repo: 'hello', pull_number: 5 })
    check('list_pull_request_files returns changed files', !prFiles.isError && prFiles.parsed && prFiles.parsed.files[0].filename === 'src/a.ts', prFiles.text)

    const review = await s.call('create_pull_request_review', { owner: 'octo', repo: 'hello', pull_number: 5, event: 'APPROVE', body: 'lgtm' })
    check('create_pull_request_review posts review', !review.isError && review.parsed && review.parsed.state === 'APPROVED', review.text)

    const merge = await s.call('merge_pull_request', { owner: 'octo', repo: 'hello', pull_number: 5 })
    check('merge_pull_request returns merge result', !merge.isError && merge.parsed && merge.parsed.merged === true && merge.parsed.sha === 'merge-sha', merge.text)

    const checks = await s.call('list_check_runs', { owner: 'octo', repo: 'hello', ref: 'main' })
    check('list_check_runs maps check runs', !checks.isError && checks.parsed && checks.parsed.check_runs[0].conclusion === 'success', checks.text)

    const workflows = await s.call('list_workflows', { owner: 'octo', repo: 'hello' })
    check('list_workflows maps workflows', !workflows.isError && workflows.parsed && workflows.parsed.workflows[0].path === '.github/workflows/ci.yml', workflows.text)

    const runs = await s.call('list_workflow_runs', { owner: 'octo', repo: 'hello' })
    check('list_workflow_runs maps runs', !runs.isError && runs.parsed && runs.parsed.workflow_runs[0].conclusion === 'success', runs.text)

    requests.length = 0
    const dispatch = await s.call('dispatch_workflow', { owner: 'octo', repo: 'hello', workflow_id: 'ci.yml', ref: 'main', inputs: { env: 'prod' } })
    check('dispatch_workflow posts dispatch with ref + inputs', !dispatch.isError && dispatch.parsed && dispatch.parsed.dispatched === true && requests.some((r) => r.method === 'POST' && r.path === '/repos/octo/hello/actions/workflows/ci.yml/dispatches' && r.body && r.body.ref === 'main' && r.body.inputs && r.body.inputs.env === 'prod'), dispatch.text)
    const beforeCancelDispatch = requests.length
    const cancelledDispatch = await s.call('dispatch_workflow', { owner: 'octo', repo: 'hello', workflow_id: 'ci.yml', ref: 'main', confirm: false })
    check('dispatch_workflow confirm:false cancels without request', !cancelledDispatch.isError && cancelledDispatch.parsed.cancelled === true && requests.length === beforeCancelDispatch, cancelledDispatch.text)

    const releases = await s.call('list_releases', { owner: 'octo', repo: 'hello' })
    check('list_releases maps releases', !releases.isError && releases.parsed && releases.parsed.releases[0].tag_name === 'v1.0.0', releases.text)

    const newRelease = await s.call('create_release', { owner: 'octo', repo: 'hello', tag_name: 'v2.0.0', name: 'Two', body: 'notes' })
    check('create_release posts and returns release', !newRelease.isError && newRelease.parsed && newRelease.parsed.id === 42 && newRelease.parsed.tag_name === 'v2.0.0', newRelease.text)

    const users = await s.call('search_users', { q: 'octocat' })
    check('search_users returns mapped users', !users.isError && users.parsed && users.parsed.items[0].login === 'octocat', users.text)

    const notifs = await s.call('list_notifications', {})
    check('list_notifications maps notification threads', !notifs.isError && notifs.parsed && notifs.parsed.notifications[0].subject.title === 'Issue', notifs.text)

    const discList = await s.call('list_discussions', { owner: 'octo', repo: 'hello' })
    check('list_discussions uses GraphQL and maps discussions', !discList.isError && discList.parsed && discList.parsed.discussions[0].number === 1 && discList.parsed.discussions[0].category === 'General', discList.text)

    const discGet = await s.call('get_discussion', { owner: 'octo', repo: 'hello', discussion_number: 1 })
    check('get_discussion returns answer + comments', !discGet.isError && discGet.parsed && discGet.parsed.answer.author === 'alice' && discGet.parsed.comment_list[0].body === 'Nice', discGet.text)

    const discNew = await s.call('create_discussion', { owner: 'octo', repo: 'hello', title: 'Question', body: 'Body text', category: 'Q&A' })
    check('create_discussion resolves category and posts mutation', !discNew.isError && discNew.parsed && discNew.parsed.number === 2 && discNew.parsed.category === 'Q&A', discNew.text)

    const discComment = await s.call('comment_discussion', { owner: 'octo', repo: 'hello', discussion_number: 1, body: 'Hello' })
    check('comment_discussion posts comment mutation', !discComment.isError && discComment.parsed && discComment.parsed.comment.id === 'C9', discComment.text)

    const projects = await s.call('list_projects', { owner: 'octo', repo: 'hello' })
    check('list_projects returns repo projects (read-only GraphQL)', !projects.isError && projects.parsed && projects.parsed.scope === 'repo' && projects.parsed.projects[0].title === 'Roadmap', projects.text)

    const orgProjects = await s.call('list_projects', { owner: 'octo' })
    check('list_projects supports organization scope', !orgProjects.isError && orgProjects.parsed && orgProjects.parsed.scope === 'org' && orgProjects.parsed.projects[0].items_count === 3, orgProjects.text)

    const dependabot = await s.call('list_dependabot_alerts', { owner: 'octo', repo: 'hello' })
    check('list_dependabot_alerts maps alerts', !dependabot.isError && dependabot.parsed && dependabot.parsed.alerts[0].package === 'lodash' && dependabot.parsed.alerts[0].severity === 'high', dependabot.text)

    const unknownTool = await s.rpc('tools/call', { name: 'nope', arguments: {} })
    check('unknown tool returns JSON-RPC -32602', unknownTool.error && unknownTool.error.code === -32602, unknownTool)
    const unknownMethod = await s.rpc('bogus/method')
    check('unknown method returns JSON-RPC -32601', unknownMethod.error && unknownMethod.error.code === -32601, unknownMethod)

    s.send({ raw: true })
    s.child.stdin.write('{not json\n')
    await new Promise((r) => setTimeout(r, 150))
    const parseErr = s.extraMessages.find((m) => m && m.error && m.error.code === -32700)
    check('malformed JSON returns parse error -32700', Boolean(parseErr), s.extraMessages)
    const invalidReq = s.extraMessages.find((m) => m && m.error && m.error.code === -32600)
    check('missing method returns invalid request -32600', Boolean(invalidReq), s.extraMessages)

    check('no non-JSON output on stdout', s.badLines.length === 0, s.badLines)
    const allStdout = s.rawLines.join('\n')
    check('token never appears on stdout or in errors', !allStdout.includes(TOKEN) && !missing.text.includes(TOKEN) && !invalid.text.includes(TOKEN) && !unauthorized.text.includes(TOKEN))
    check('stderr logging does not leak token', !s.stderr.includes(TOKEN))
  } finally {
    s.stop()
  }

  // ---- toolsets filter
  const sTs = startServer({ ...baseEnv, GITHUB_TOOLSETS: 'repos,actions' })
  try {
    await initServer(sTs)
    const list = await sTs.rpc('tools/list')
    const names = (list.result.tools || []).map((t) => t.name)
    check('GITHUB_TOOLSETS filters tools/list to selected toolsets + core', names.includes('get_repository') && names.includes('list_workflows') && names.includes('get_authenticated_user') && names.includes('auth_status') && !names.includes('list_issues') && !names.includes('create_gist') && !names.includes('list_discussions'), names)
    const blocked = await sTs.call('list_issues', { owner: 'octo', repo: 'hello' })
    check('tool outside active toolsets is denied with guidance', blocked.isError && /GITHUB_TOOLSETS/.test(blocked.text) && /disabled/.test(blocked.text), blocked.text)
    const allowed = await sTs.call('list_workflows', { owner: 'octo', repo: 'hello' })
    check('tool inside active toolsets still works', !allowed.isError && allowed.parsed && allowed.parsed.workflows.length === 1, allowed.text)
  } finally { sTs.stop() }

  // ---- read-only mode
  const sRo = startServer({ ...baseEnv, GITHUB_READ_ONLY: '1' })
  try {
    await initServer(sRo)
    const list = await sRo.rpc('tools/list')
    const names = (list.result.tools || []).map((t) => t.name)
    check('GITHUB_READ_ONLY hides mutating tools', !names.includes('create_issue') && !names.includes('create_release') && !names.includes('dispatch_workflow') && !names.includes('create_gist') && names.includes('list_issues') && names.includes('get_repository') && names.length === 49, names.length + ' tools')
    const beforeRo = requests.length
    const denied = await sRo.call('create_issue', { owner: 'octo', repo: 'hello', title: 'x' })
    check('read-only denies hidden write tool calls', denied.isError && /GITHUB_READ_ONLY/.test(denied.text) && requests.length === beforeRo, denied.text)
    const readOk = await sRo.call('get_issue', { owner: 'octo', repo: 'hello', issue_number: 3 })
    check('read-only still allows read tools', !readOk.isError && readOk.parsed && readOk.parsed.number === 3, readOk.text)
  } finally { sRo.stop() }

  // ---- lockdown
  const sLock = startServer({ ...baseEnv, GITHUB_LOCKDOWN: 'octo/hello' })
  try {
    await initServer(sLock)
    const allowed = await sLock.call('get_issue', { owner: 'octo', repo: 'hello', issue_number: 3 })
    check('lockdown allows the locked repository', !allowed.isError && allowed.parsed && allowed.parsed.number === 3, allowed.text)
    const beforeLock = requests.length
    const refused = await sLock.call('get_issue', { owner: 'octo', repo: 'other', issue_number: 1 })
    check('lockdown refuses other repositories without API request', refused.isError && /locked down/.test(refused.text) && /octo\/hello/.test(refused.text) && requests.length === beforeLock, refused.text)
    const refusedList = await sLock.call('list_pull_requests', { owner: 'other', repo: 'repo' })
    check('lockdown refuses listing other repositories', refusedList.isError && /locked down/.test(refusedList.text), refusedList.text)
    requests.length = 0
    const lockedSearch = await sLock.call('search_issues', { q: 'bug' })
    const searchReq = requests.find((r) => r.path === '/search/issues')
    check('lockdown appends repo qualifier to searches', !lockedSearch.isError && searchReq && searchReq.query.q === 'bug repo:octo/hello', searchReq && searchReq.query)
    const badSearch = await sLock.call('search_issues', { q: 'bug repo:octo/other' })
    check('lockdown rejects searches referencing other repos', badSearch.isError && /locked down/.test(badSearch.text), badSearch.text)
    const lockedRepos = await sLock.call('search_repositories', { q: 'demo' })
    check('lockdown filters repository search results to the locked repo', !lockedRepos.isError && lockedRepos.parsed && lockedRepos.parsed.items.length === 1 && lockedRepos.parsed.items[0].full_name === 'octo/hello', lockedRepos.text)
    const lockedFork = await sLock.call('fork_repository', { owner: 'octo', repo: 'hello' })
    check('lockdown refuses creating/forking other repos', lockedFork.isError && /locked down/.test(lockedFork.text), lockedFork.text)
  } finally { sLock.stop() }

  // ---- gh CLI token fallback
  const fakeBin = path.join(tmp, 'fake-bin')
  fs.mkdirSync(fakeBin, { recursive: true })
  const fakeGh = path.join(fakeBin, 'gh')
  fs.writeFileSync(fakeGh, '#!/bin/sh\nprintf \'gh-cli-token-xyz\\n\'\n', { mode: 0o755 })
  const ghEnv = {
    ...baseEnv,
    GITHUB_TOKEN: '',
    GITHUB_PERSONAL_ACCESS_TOKEN: '',
    GH_TOKEN: '',
    GITHUB_OAUTH_TOKEN: '',
    GITHUB_DISABLE_GH_CLI: '',
    PATH: fakeBin + ':' + (process.env.PATH || ''),
    NIMBUS_GITHUB_TOKEN_PATH: path.join(tmp, 'no-cache-token.json')
  }
  const sGh = startServer(ghEnv)
  try {
    await initServer(sGh)
    requests.length = 0
    const me = await sGh.call('get_authenticated_user', {})
    check('gh auth token fallback works when env token is absent', !me.isError && me.parsed && me.parsed.login === 'octocat' && requests.some((r) => r.path === '/user' && r.headers.authorization === 'Bearer gh-cli-token-xyz'), me.text)
    const allOut = sGh.rawLines.join('\n')
    check('gh CLI token is redacted from stdout', !allOut.includes('gh-cli-token-xyz'))
    const status = await sGh.call('auth_status', {})
    check('auth_status reports gh_cli token source', !status.isError && status.parsed && status.parsed.token_source === 'gh_cli', status.text)
  } finally { sGh.stop() }

  // ---- optional OAuth device flow
  const oauthTokenPath = path.join(tmp, 'oauth-token.json')
  const sOauth = startServer({
    ...baseEnv,
    GITHUB_TOKEN: '',
    GITHUB_PERSONAL_ACCESS_TOKEN: '',
    GH_TOKEN: '',
    GITHUB_OAUTH_TOKEN: '',
    GITHUB_DISABLE_GH_CLI: '',
    PATH: emptyBin,
    GITHUB_OAUTH_BASE: 'http://127.0.0.1:' + port,
    GITHUB_OAUTH_CLIENT_ID: 'oauth-client-id',
    NIMBUS_GITHUB_TOKEN_PATH: oauthTokenPath
  })
  try {
    await initServer(sOauth)
    const start = await sOauth.call('oauth_sign_in_start', {})
    check('oauth_sign_in_start returns user code without leaking device code', !start.isError && start.parsed && start.parsed.verification_uri === 'https://github.com/login/device' && start.parsed.user_code === 'WXYZ-1234' && !String(start.text).includes('gh-device-1'), start.text)
    oauthApproved = false
    const pending = await sOauth.call('oauth_sign_in_complete', {})
    check('oauth_sign_in_complete reports authorization_pending', !pending.isError && pending.parsed && pending.parsed.status === 'pending_sign_in' && pending.parsed.error === 'authorization_pending' && !fs.existsSync(oauthTokenPath), pending.text)
    oauthApproved = true
    const done = await sOauth.call('oauth_sign_in_complete', {})
    const mode = fs.existsSync(oauthTokenPath) ? (fs.statSync(oauthTokenPath).mode & 0o777) : 0
    check('oauth_sign_in_complete caches token with 0600 permissions', !done.isError && done.parsed && done.parsed.status === 'signed_in' && fs.existsSync(oauthTokenPath) && mode === 0o600 && JSON.parse(fs.readFileSync(oauthTokenPath, 'utf8')).access_token === 'oauth-access-token-999', done.text)
    requests.length = 0
    const me = await sOauth.call('get_authenticated_user', {})
    check('cached OAuth token is used when env token is absent', !me.isError && me.parsed && me.parsed.login === 'octocat' && requests.some((r) => r.path === '/user' && r.headers.authorization === 'Bearer oauth-access-token-999'), me.text)
    check('OAuth token is redacted from stdout', !sOauth.rawLines.join('\n').includes('oauth-access-token-999'))
    const signout = await sOauth.call('oauth_sign_out', {})
    check('oauth_sign_out removes cached token', !signout.isError && signout.parsed && signout.parsed.signed_out === true && !fs.existsSync(oauthTokenPath), signout.text)
  } finally { sOauth.stop() }

  // ---- missing-token server instance
  const noTokenEnv = {
    ...baseEnv,
    GITHUB_TOKEN: '',
    GITHUB_PERSONAL_ACCESS_TOKEN: '',
    GH_TOKEN: '',
    GITHUB_OAUTH_TOKEN: '',
    GITHUB_DISABLE_GH_CLI: '',
    PATH: emptyBin,
    NIMBUS_GITHUB_TOKEN_PATH: path.join(tmp, 'missing-token.json')
  }
  const s2 = startServer(noTokenEnv)
  try {
    const init = await s2.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    check('missing-token server still initializes', Boolean(init.result && init.result.protocolVersion), init)
    const before = requests.length
    const me = await s2.call('get_authenticated_user', {})
    check('missing token returns isError with setup instructions', me.isError && /GITHUB_TOKEN/.test(me.text) && /token is missing/i.test(me.text) && /gh auth login/.test(me.text), me.text)
    check('missing token makes no API requests', requests.length === before)
  } finally {
    s2.stop()
  }

  api.close()
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }

  if (fails) { console.log('\n' + fails + ' test(s) failed'); process.exit(1) }
  console.log('\nAll GitHub connector tests passed')
}

main().catch((e) => { console.error(e); try { api.close() } catch { /* ignore */ } process.exit(1) })
