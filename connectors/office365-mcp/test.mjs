// Tests for the bundled Office 365 MCP server (local mock OAuth + Microsoft Graph, no network).
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const serverPath = path.join(__dirname, 'server.mjs')
const CLIENT_ID = 'client-id-123'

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

function b64url(obj) { return Buffer.from(JSON.stringify(obj)).toString('base64url') }
function fakeJwt(payload) { return b64url({ alg: 'none', typ: 'JWT' }) + '.' + b64url(payload) + '.sig' }

const state = {
  deviceApproved: false,
  accessToken: null,
  tokenRequests: [],
  graphRequests: [],
  authRequests: []
}

const mock = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const rawBody = await readBody(req)
  let jsonBody = null
  try { jsonBody = rawBody ? JSON.parse(rawBody) : null } catch { /* not json */ }
  const sendJson = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }

  if (req.method === 'POST' && url.pathname === '/test-tenant/oauth2/v2.0/devicecode') {
    const form = Object.fromEntries(new URLSearchParams(rawBody))
    state.authRequests.push({ path: url.pathname, form })
    if (form.client_id !== CLIENT_ID) return sendJson(400, { error: 'invalid_client', error_description: 'bad client id' })
    return sendJson(200, { device_code: 'device-code-123', user_code: 'ABCD-EFGH', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5, message: 'To sign in, open https://microsoft.com/devicelogin and enter ABCD-EFGH.' })
  }
  if (req.method === 'POST' && url.pathname === '/test-tenant/oauth2/v2.0/token') {
    const form = Object.fromEntries(new URLSearchParams(rawBody))
    state.tokenRequests.push(form)
    if (form.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
      if (form.device_code !== 'device-code-123' || form.client_id !== CLIENT_ID) return sendJson(400, { error: 'invalid_grant', error_description: 'bad device code' })
      if (!state.deviceApproved) return sendJson(400, { error: 'authorization_pending', error_description: 'AADSTS70016: waiting for user' })
      const nowSec = Math.floor(Date.now() / 1000)
      state.accessToken = fakeJwt({ exp: nowSec + 3600, preferred_username: 'user@example.com', name: 'Test User', aud: 'graph' })
      return sendJson(200, { access_token: state.accessToken, refresh_token: 'refresh-token-1', token_type: 'Bearer', expires_in: 3600, scope: 'offline_access User.Read Mail.ReadWrite' })
    }
    if (form.grant_type === 'refresh_token') {
      if (form.refresh_token !== 'refresh-token-1') return sendJson(400, { error: 'invalid_grant', error_description: 'bad refresh token' })
      state.accessToken = 'refreshed-access-token'
      return sendJson(200, { access_token: 'refreshed-access-token', refresh_token: 'refresh-token-2', token_type: 'Bearer', expires_in: 3600, scope: 'offline_access User.Read Mail.ReadWrite' })
    }
    return sendJson(400, { error: 'unsupported_grant_type' })
  }

  if (url.pathname.startsWith('/v1.0/')) {
    state.graphRequests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: jsonBody })
    const authOk = req.headers.authorization === 'Bearer ' + state.accessToken
    if (!authOk) return sendJson(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token is invalid' } })
    if (req.method === 'GET' && url.pathname === '/v1.0/me/mailFolders/inbox/messages') {
      return sendJson(200, { value: [{ id: 'm1', subject: 'Welcome', from: { emailAddress: { name: 'Alice', address: 'alice@example.com' } }, toRecipients: [{ emailAddress: { name: 'Me', address: 'user@example.com' } }], receivedDateTime: '2026-03-01T10:00:00Z', isRead: false, hasAttachments: false, bodyPreview: 'Hello preview', webLink: 'https://outlook.example/m1' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/messages/m1') {
      return sendJson(200, {
        id: 'm1', subject: 'Welcome',
        from: { emailAddress: { name: 'Alice', address: 'alice@example.com' } },
        toRecipients: [{ emailAddress: { name: 'Me', address: 'user@example.com' } }],
        ccRecipients: [{ emailAddress: { name: 'Bob', address: 'bob@example.com' } }],
        receivedDateTime: '2026-03-01T10:00:00Z', sentDateTime: '2026-03-01T09:59:00Z',
        isRead: true, hasAttachments: false,
        body: { contentType: 'html', content: '<html><body><p>Hello <b>World</b></p><p>Line two</p></body></html>' },
        bodyPreview: 'Hello World Line two', webLink: 'https://outlook.example/m1'
      })
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/me/sendMail') {
      res.writeHead(202); res.end(); return
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/calendarView') {
      return sendJson(200, { value: [{ id: 'e1', subject: 'Standup', start: { dateTime: '2026-03-02T09:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-03-02T09:15:00.0000000', timeZone: 'UTC' }, isAllDay: false, location: { displayName: 'Room 1' }, organizer: { emailAddress: { name: 'Alice', address: 'alice@example.com' } }, attendees: [{ emailAddress: { address: 'bob@example.com' } }], bodyPreview: 'Daily sync', webLink: 'https://outlook.example/e1' }] })
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/me/events') {
      return sendJson(201, { id: 'e2', subject: jsonBody.subject, start: jsonBody.start, end: jsonBody.end, location: jsonBody.location, isAllDay: false, organizer: { emailAddress: { name: 'Me', address: 'user@example.com' } }, attendees: jsonBody.attendees || [], webLink: 'https://outlook.example/e2' })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root/children') {
      return sendJson(200, { value: [{ id: 'item1', name: 'notes.txt', size: 19, file: { mimeType: 'text/plain' }, webUrl: 'https://onedrive.example/notes', lastModifiedDateTime: '2026-03-01T00:00:00Z' }, { id: 'folder1', name: 'Docs', size: 0, folder: { childCount: 2 }, webUrl: 'https://onedrive.example/docs', lastModifiedDateTime: '2026-03-01T00:00:00Z' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/Docs:/children') {
      return sendJson(200, { value: [{ id: 'item1', name: 'notes.txt', size: 19, file: { mimeType: 'text/plain' }, webUrl: 'https://onedrive.example/notes', lastModifiedDateTime: '2026-03-01T00:00:00Z' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/notes.txt') {
      return sendJson(200, { id: 'item1', name: 'notes.txt', size: 19, file: { mimeType: 'text/plain' }, webUrl: 'https://onedrive.example/notes', lastModifiedDateTime: '2026-03-01T00:00:00Z' })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/notes.txt:/content') {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(Buffer.byteLength('line one\nline two')) })
      res.end('line one\nline two'); return
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/big.txt') {
      return sendJson(200, { id: 'big', name: 'big.txt', size: 999999, file: { mimeType: 'text/plain' } })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/image.png') {
      return sendJson(200, { id: 'img', name: 'image.png', size: 10, file: { mimeType: 'image/png' } })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/folder') {
      return sendJson(200, { id: 'fld', name: 'folder', size: 0, folder: { childCount: 0 } })
    }
  }
  return sendJson(404, { error: { code: 'itemNotFound', message: 'unexpected mock request ' + req.method + ' ' + url.pathname } })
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
      const timer = setTimeout(() => { waiters.delete(id); reject(new Error('timeout waiting for ' + method + ' (stderr: ' + stderr.slice(-500) + ')')) }, 10000)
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
  return { child, rpc, call, send, rawLines, badLines, extraMessages, get stderr() { return stderr }, stop() { try { child.kill('SIGTERM') } catch { /* gone */ } } }
}

async function main() {
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  const port = mock.address().port
  const base = 'http://127.0.0.1:' + port
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-o365-test-'))
  const tokenPath = path.join(tmpDir, 'connectors', 'office365-token.json')

  const baseEnv = {
    ...process.env,
    OFFICE365_TENANT_ID: 'test-tenant',
    OFFICE365_CLIENT_ID: CLIENT_ID,
    OFFICE365_GRAPH_BASE: base + '/v1.0',
    OFFICE365_AUTH_BASE: base,
    NIMBUS_OFFICE365_TOKEN_PATH: tokenPath
  }
  delete baseEnv.OFFICE365_CLIENT_SECRET

  const s = startServer(baseEnv)
  try {
    const init = await s.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    check('initialize returns server info + tools capability', init.result && init.result.protocolVersion === '2024-11-05' && init.result.capabilities && init.result.capabilities.tools && init.result.serverInfo.name === 'nimbus-office365', init)

    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    const ping = await s.rpc('ping')
    check('ping replies and notification is silent', ping.result && Object.keys(ping.result).length === 0 && s.extraMessages.length === 0, s.extraMessages)

    const list = await s.rpc('tools/list')
    const names = (list.result.tools || []).map((t) => t.name)
    const expected = ['auth_status', 'sign_in_start', 'sign_in_complete', 'sign_out', 'list_mail', 'read_mail', 'send_mail', 'list_events', 'create_event', 'list_drive_items', 'read_drive_text']
    check('tools/list exposes all 11 Office 365 tools with schemas', expected.every((n) => names.includes(n)) && names.length === expected.length && list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object' && t.description), names)

    const status0 = await s.call('auth_status', {})
    check('auth_status before sign-in reports configured but not signed in', !status0.isError && status0.parsed && status0.parsed.configured === true && status0.parsed.signed_in === false && status0.parsed.token_path === tokenPath, status0.text)
    check('auth_status does not expose raw client id or secrets', status0.parsed && !String(status0.text).includes('"client_id":"' + CLIENT_ID + '"'), status0.text)

    const mailBefore = await s.call('list_mail', {})
    check('list_mail before sign-in gives clear not-signed-in error', mailBefore.isError && /Not signed in to Office 365/.test(mailBefore.text) && /sign_in_start/.test(mailBefore.text), mailBefore.text)

    state.authRequests.length = 0
    const t0 = Date.now()
    const start = await s.call('sign_in_start', {})
    const elapsed = Date.now() - t0
    check('sign_in_start returns device code details without blocking', !start.isError && start.parsed && start.parsed.verification_uri === 'https://microsoft.com/devicelogin' && start.parsed.user_code === 'ABCD-EFGH' && start.parsed.expires_in === 900 && elapsed < 3000, start.text)
    check('sign_in_start does not leak device_code', start.parsed && !('device_code' in start.parsed) && !String(start.text).includes('device-code-123'), start.text)
    check('devicecode request includes client_id + delegated scopes', state.authRequests[0] && state.authRequests[0].form.client_id === CLIENT_ID && /offline_access/.test(state.authRequests[0].form.scope) && /Mail\.ReadWrite/.test(state.authRequests[0].form.scope), state.authRequests[0])

    const pending = await s.call('sign_in_complete', {})
    check('sign_in_complete polls once and reports pending', !pending.isError && pending.parsed && pending.parsed.status === 'pending_sign_in' && pending.parsed.error === 'authorization_pending', pending.text)
    check('token cache not written while pending', !fs.existsSync(tokenPath))

    state.deviceApproved = true
    const done = await s.call('sign_in_complete', {})
    check('sign_in_complete saves tokens after approval', !done.isError && done.parsed && done.parsed.status === 'signed_in' && done.parsed.account === 'user@example.com' && done.parsed.refresh_token_stored === true, done.text)
    check('token cache file exists with 0600 permissions', fs.existsSync(tokenPath) && (fs.statSync(tokenPath).mode & 0o777) === 0o600, fs.existsSync(tokenPath) ? (fs.statSync(tokenPath).mode & 0o777).toString(8) : 'missing')
    const saved = JSON.parse(fs.readFileSync(tokenPath, 'utf8'))
    check('token cache stores access/refresh tokens and JWT-derived expiry', saved.access_token === state.accessToken && saved.refresh_token === 'refresh-token-1' && Math.abs(saved.expires_at - (Math.floor(Date.now() / 1000) + 3600) * 1000) < 10000, saved)
    check('sign-in output does not leak access token', !String(done.text).includes(state.accessToken))

    const status1 = await s.call('auth_status', {})
    check('auth_status after sign-in reports signed in + expiry', !status1.isError && status1.parsed && status1.parsed.signed_in === true && status1.parsed.account === 'user@example.com' && status1.parsed.refresh_token_stored === true && typeof status1.parsed.token_expires_at === 'string', status1.text)

    state.graphRequests.length = 0
    const mail = await s.call('list_mail', { folder: 'inbox', top: 5 })
    check('list_mail returns concise messages', !mail.isError && mail.parsed && mail.parsed.count === 1 && mail.parsed.messages[0].subject === 'Welcome' && mail.parsed.messages[0].from.address === 'alice@example.com', mail.text)
    const mailReq = state.graphRequests[0]
    check('list_mail sends Graph query params + bearer token', mailReq && mailReq.path === '/v1.0/me/mailFolders/inbox/messages' && mailReq.query['$top'] === '5' && mailReq.query['$orderby'] === 'receivedDateTime desc' && mailReq.headers.authorization === 'Bearer ' + state.accessToken, mailReq)

    const both = await s.call('list_mail', { search: 'invoice', filter: 'isRead eq false' })
    check('list_mail rejects search+filter combination', both.isError && /not both/.test(both.text), both.text)

    const read = await s.call('read_mail', { id: 'm1' })
    check('read_mail returns header fields and HTML converted to text', !read.isError && read.parsed && read.parsed.subject === 'Welcome' && read.parsed.from.address === 'alice@example.com' && read.parsed.to[0].address === 'user@example.com' && read.parsed.preview === 'Hello World Line two' && /Hello World/.test(read.parsed.content) && /Line two/.test(read.parsed.content) && !/<b>/.test(read.parsed.content), read.text)

    state.graphRequests.length = 0
    const sent = await s.call('send_mail', { to: 'bob@example.com', cc: ['carol@example.com'], subject: 'Hi', body: 'Body text' })
    check('send_mail posts message and returns sent summary', !sent.isError && sent.parsed && sent.parsed.sent === true && sent.parsed.to[0] === 'bob@example.com', sent.text)
    const sendReq = state.graphRequests.find((r) => r.method === 'POST' && r.path === '/v1.0/me/sendMail')
    check('sendMail body has recipients, subject, body, saveToSentItems', sendReq && sendReq.body && sendReq.body.message.subject === 'Hi' && sendReq.body.message.toRecipients[0].emailAddress.address === 'bob@example.com' && sendReq.body.message.ccRecipients[0].emailAddress.address === 'carol@example.com' && sendReq.body.message.body.content === 'Body text' && sendReq.body.saveToSentItems === true, sendReq && sendReq.body)

    const beforeCancel = state.graphRequests.length
    const cancelled = await s.call('send_mail', { to: 'bob@example.com', subject: 'Hi', body: 'x', confirm: false })
    check('send_mail confirm:false cancels without calling Graph', !cancelled.isError && cancelled.parsed && cancelled.parsed.sent === false && cancelled.parsed.cancelled === true && state.graphRequests.length === beforeCancel, cancelled.text)

    state.graphRequests.length = 0
    const events = await s.call('list_events', { start: '2026-03-02T00:00:00Z', end: '2026-03-03T00:00:00Z', top: 5 })
    check('list_events maps events', !events.isError && events.parsed && events.parsed.count === 1 && events.parsed.events[0].subject === 'Standup' && events.parsed.events[0].location === 'Room 1', events.text)
    const calReq = state.graphRequests.find((r) => r.path === '/v1.0/me/calendarView')
    check('calendarView sends ISO range + top', calReq && calReq.query.startDateTime === '2026-03-02T00:00:00.000Z' && calReq.query.endDateTime === '2026-03-03T00:00:00.000Z' && calReq.query['$top'] === '5', calReq)

    state.graphRequests.length = 0
    const created = await s.call('create_event', { subject: 'Meet', start: '2026-03-02T15:00:00Z', end: '2026-03-02T16:00:00Z', location: 'Zoom', attendees: 'bob@example.com' })
    check('create_event posts event and returns it', !created.isError && created.parsed && created.parsed.id === 'e2' && created.parsed.subject === 'Meet', created.text)
    const evReq = state.graphRequests.find((r) => r.method === 'POST' && r.path === '/v1.0/me/events')
    check('create_event body has UTC times, location, attendee', evReq && evReq.body.subject === 'Meet' && evReq.body.start.dateTime === '2026-03-02T15:00:00.000Z' && evReq.body.start.timeZone === 'UTC' && evReq.body.location.displayName === 'Zoom' && evReq.body.attendees[0].emailAddress.address === 'bob@example.com', evReq && evReq.body)

    state.graphRequests.length = 0
    const drive = await s.call('list_drive_items', {})
    check('list_drive_items lists root items with types', !drive.isError && drive.parsed && drive.parsed.count === 2 && drive.parsed.items[0].type === 'file' && drive.parsed.items[1].type === 'folder', drive.text)
    const docs = await s.call('list_drive_items', { folder: 'Docs', top: 10 })
    check('list_drive_items browses a folder path', !docs.isError && docs.parsed && docs.parsed.folder === '/Docs' && state.graphRequests.some((r) => r.path === '/v1.0/me/drive/root:/Docs:/children' && r.query['$top'] === '10'), docs.text)

    state.graphRequests.length = 0
    const textFile = await s.call('read_drive_text', { path: 'docs/notes.txt' })
    check('read_drive_text downloads and returns text content', !textFile.isError && textFile.parsed && textFile.parsed.name === 'notes.txt' && textFile.parsed.content === 'line one\nline two' && textFile.parsed.truncated === false, textFile.text)
    check('read_drive_text sends bearer auth for metadata + content', state.graphRequests.length === 2 && state.graphRequests.every((r) => r.headers.authorization === 'Bearer ' + state.accessToken), state.graphRequests)

    const tooBig = await s.call('read_drive_text', { path: 'docs/big.txt' })
    check('read_drive_text enforces size cap before download', tooBig.isError && /too large/.test(tooBig.text), tooBig.text)
    const wrongType = await s.call('read_drive_text', { path: 'docs/image.png' })
    check('read_drive_text rejects binary file types', wrongType.isError && /Unsupported file type/.test(wrongType.text), wrongType.text)
    const folderErr = await s.call('read_drive_text', { path: 'docs/folder' })
    check('read_drive_text rejects folders', folderErr.isError && /is a folder/.test(folderErr.text), folderErr.text)

    // Refresh flow: force expiry, stale access token, keep refresh token
    fs.writeFileSync(tokenPath, JSON.stringify({ access_token: 'expired-access-token', refresh_token: 'refresh-token-1', expires_at: Date.now() - 5000, account: 'user@example.com' }), { mode: 0o600 })
    state.tokenRequests.length = 0
    state.graphRequests.length = 0
    const afterRefresh = await s.call('list_mail', { top: 1 })
    check('expired access token is refreshed automatically', !afterRefresh.isError && afterRefresh.parsed && afterRefresh.parsed.count === 1, afterRefresh.text)
    check('refresh_token grant sent to token endpoint', state.tokenRequests.some((t) => t.grant_type === 'refresh_token' && t.refresh_token === 'refresh-token-1' && t.client_id === CLIENT_ID), state.tokenRequests)
    check('Graph call uses refreshed access token', state.graphRequests[0] && state.graphRequests[0].headers.authorization === 'Bearer refreshed-access-token', state.graphRequests[0] && state.graphRequests[0].headers)
    const refreshed = JSON.parse(fs.readFileSync(tokenPath, 'utf8'))
    check('rotated refresh token persisted with 0600 perms', refreshed.access_token === 'refreshed-access-token' && refreshed.refresh_token === 'refresh-token-2' && (fs.statSync(tokenPath).mode & 0o777) === 0o600, refreshed)

    const out = await s.call('sign_out', {})
    check('sign_out removes token cache', !out.isError && out.parsed && out.parsed.signed_out === true && out.parsed.removed_token_cache === true && !fs.existsSync(tokenPath), out.text)
    const status2 = await s.call('auth_status', {})
    check('auth_status after sign_out reports signed out', !status2.isError && status2.parsed && status2.parsed.signed_in === false, status2.text)

    check('no non-JSON output on stdout', s.badLines.length === 0, s.badLines)
    const allStdout = s.rawLines.join('\n')
    check('tokens never appear on stdout/stderr', !allStdout.includes('refresh-token-1') && !allStdout.includes('refresh-token-2') && !allStdout.includes('refreshed-access-token') && !allStdout.includes(state.accessToken) && !s.stderr.includes('refresh-token-1'))
  } finally {
    s.stop()
  }

  // Configured but never signed in (fresh cache path)
  const tokenPath2 = path.join(tmpDir, 'fresh-token.json')
  const s2 = startServer({ ...baseEnv, NIMBUS_OFFICE365_TOKEN_PATH: tokenPath2 })
  try {
    const init = await s2.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    check('fresh server initializes', Boolean(init.result && init.result.protocolVersion), init)
    const mail = await s2.call('list_mail', {})
    check('missing token cache gives clear not-signed-in error', mail.isError && /Not signed in to Office 365/.test(mail.text), mail.text)
    const complete = await s2.call('sign_in_complete', {})
    check('sign_in_complete without sign_in_start returns clear error', complete.isError && /No Office 365 sign-in is in progress/.test(complete.text), complete.text)
  } finally {
    s2.stop()
  }

  // Unconfigured (no client id)
  const s3env = { ...baseEnv, NIMBUS_OFFICE365_TOKEN_PATH: tokenPath2 }
  delete s3env.OFFICE365_CLIENT_ID
  const s3 = startServer(s3env)
  try {
    const init = await s3.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    check('unconfigured server still initializes', Boolean(init.result && init.result.protocolVersion), init)
    const status = await s3.call('auth_status', {})
    check('auth_status reports unconfigured with hint', !status.isError && status.parsed && status.parsed.configured === false && /OFFICE365_CLIENT_ID/.test(status.parsed.hint || ''), status.text)
    const start = await s3.call('sign_in_start', {})
    check('sign_in_start without client id gives clear error', start.isError && /OFFICE365_CLIENT_ID/.test(start.text) && /not configured/i.test(start.text), start.text)
    const mail = await s3.call('list_mail', {})
    check('list_mail without config gives clear error', mail.isError && /OFFICE365_CLIENT_ID/.test(mail.text), mail.text)
  } finally {
    s3.stop()
    mock.close()
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  if (fails) { console.log('\n' + fails + ' test(s) failed'); process.exit(1) }
  console.log('\nAll Office 365 connector tests passed')
}

main().catch((e) => { console.error(e); try { mock.close() } catch { /* ignore */ } process.exit(1) })
