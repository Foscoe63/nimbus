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

function makeZip(files) {
  const chunks = []
  const central = []
  let offset = 0
  const names = Object.keys(files)
  for (const name of names) {
    const nameBuf = Buffer.from(name)
    const data = Buffer.from(files[name])
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4)
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    chunks.push(local, nameBuf, data)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6)
    cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24)
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42)
    central.push(cen, nameBuf)
    offset += local.length + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(names.length, 8); eocd.writeUInt16LE(names.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, centralBuf, eocd])
}

const docxBuf = makeZip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Hello Word</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:body></w:document>' })
const pptxBuf = makeZip({
  'ppt/slides/slide1.xml': '<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Slide one title</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Slide two text</a:t></a:r></a:p></p:sld>'
})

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
    state.graphRequests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: jsonBody, rawBody })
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
        isRead: true, hasAttachments: true,
        attachments: [{ id: 'a1', name: 'report.txt', contentType: 'text/plain', size: 10, isInline: false }],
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
    if (req.method === 'GET' && url.pathname === '/v1.0/me/mailFolders/expired/messages') {
      return sendJson(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired' } })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/mailFolders/forbidden/messages') {
      return sendJson(403, { error: { code: 'ErrorAccessDenied', message: 'Access is denied. Check credentials and try again.' } })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/mailFolders') {
      return sendJson(200, { value: [{ id: 'inbox', displayName: 'Inbox', parentFolderId: null, childFolderCount: 0, totalItemCount: 3, unreadItemCount: 1, isHidden: false }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/messages') {
      return sendJson(200, { value: [{ id: 'm9', subject: 'Found mail', from: { emailAddress: { name: 'Alice', address: 'alice@example.com' } }, receivedDateTime: '2026-03-01T10:00:00Z', isRead: false, hasAttachments: false, bodyPreview: 'match', webLink: 'https://outlook.example/m9' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/messages/m1/attachments') {
      return sendJson(200, { value: [{ id: 'a1', name: 'report.txt', contentType: 'text/plain', size: 10, isInline: false }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/messages/m1/attachments/a1') {
      return sendJson(200, { '@odata.type': '#microsoft.graph.fileAttachment', id: 'a1', name: 'report.txt', contentType: 'text/plain', size: 10, contentBytes: Buffer.from('hello file', 'utf8').toString('base64') })
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/me/messages') {
      return sendJson(201, { id: 'd1', subject: jsonBody.subject, webLink: 'https://outlook.example/draft/d1' })
    }
    if (req.method === 'POST' && (url.pathname === '/v1.0/me/messages/m1/reply' || url.pathname === '/v1.0/me/messages/m1/replyAll' || url.pathname === '/v1.0/me/messages/m1/forward')) {
      res.writeHead(202); res.end(); return
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/me/messages/m1/move') {
      return sendJson(201, { id: 'm-moved', subject: 'Welcome', from: { emailAddress: { name: 'Alice', address: 'alice@example.com' } }, receivedDateTime: '2026-03-01T10:00:00Z', isRead: true, hasAttachments: false, bodyPreview: 'moved', webLink: 'https://outlook.example/m-moved' })
    }
    if (req.method === 'PATCH' && url.pathname === '/v1.0/me/messages/m1') {
      return sendJson(200, { id: 'm1', isRead: jsonBody.isRead })
    }
    if (req.method === 'DELETE' && url.pathname === '/v1.0/me/messages/m1') {
      res.writeHead(204); res.end(); return
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/calendars') {
      return sendJson(200, { value: [{ id: 'cal1', name: 'Calendar', color: 'auto', hexColor: '#0078D4', isDefaultCalendar: true, canEdit: true, owner: { name: 'Test User', address: 'user@example.com' } }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/events/e1') {
      return sendJson(200, { id: 'e1', subject: 'Standup', start: { dateTime: '2026-03-02T09:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-03-02T09:15:00.0000000', timeZone: 'UTC' }, isAllDay: false, location: { displayName: 'Room 1' }, organizer: { emailAddress: { name: 'Alice', address: 'alice@example.com' } }, attendees: [{ emailAddress: { name: 'Bob', address: 'bob@example.com' }, type: 'required', status: { response: 'accepted' } }], bodyPreview: 'Daily sync', body: { contentType: 'html', content: '<p>Agenda <b>items</b></p>' }, webLink: 'https://outlook.example/e1', isOnlineMeeting: true, onlineMeetingUrl: 'https://teams.example/meet/1' })
    }
    if (req.method === 'PATCH' && url.pathname === '/v1.0/me/events/e1') {
      return sendJson(200, { id: 'e1', subject: jsonBody.subject || 'Standup', start: jsonBody.start || { dateTime: '2026-03-02T09:00:00.0000000', timeZone: 'UTC' }, end: jsonBody.end || { dateTime: '2026-03-02T09:15:00.0000000', timeZone: 'UTC' }, isAllDay: false, location: jsonBody.location, organizer: { emailAddress: { name: 'Alice', address: 'alice@example.com' } }, attendees: jsonBody.attendees || [], webLink: 'https://outlook.example/e1' })
    }
    if (req.method === 'DELETE' && url.pathname === '/v1.0/me/events/e1') {
      res.writeHead(204); res.end(); return
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/me/findMeetingTimes') {
      return sendJson(200, { emptySuggestionsReason: '', meetingTimeSuggestions: [{ confidence: 100, meetingTimeSlot: { start: { dateTime: '2026-03-02T10:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-03-02T10:30:00.0000000', timeZone: 'UTC' } }, locations: [{ displayName: 'Room 2' }], organizerAvailability: 'busy', attendeeAvailability: [{ attendee: { emailAddress: { address: 'bob@example.com' } }, availability: 'free' }] }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/contacts') {
      return sendJson(200, { value: [{ id: 'ct1', displayName: 'Bob Builder', givenName: 'Bob', surname: 'Builder', companyName: 'ACME', jobTitle: 'Engineer', emailAddresses: [{ name: 'Bob', address: 'bob@example.com' }], mobilePhone: '+1555', businessPhones: ['+1666'], officeLocation: 'NYC' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/people') {
      return sendJson(200, { value: [{ id: 'p1', displayName: 'Bob Builder', companyName: 'ACME', jobTitle: 'Engineer', emailAddresses: [{ name: 'Bob', address: 'bob@example.com' }] }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/chats') {
      return sendJson(200, { value: [{ id: 'ch1', topic: 'Project chat', chatType: 'group', lastUpdatedDateTime: '2026-03-01T10:00:00Z', webUrl: 'https://teams.example/ch1' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/joinedTeams') {
      return sendJson(200, { value: [{ id: 't1', displayName: 'Team One', description: 'desc', visibility: 'private' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/teams/t1/channels') {
      return sendJson(200, { value: [{ id: 'c1', displayName: 'General', description: '', membershipType: 'standard', webUrl: 'https://teams.example/c1' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/teams/t1/channels/c1/messages') {
      return sendJson(200, { value: [{ id: 'msg1', messageType: 'message', from: { user: { displayName: 'Alice', id: 'u1' } }, createdDateTime: '2026-03-01T10:00:00Z', body: { contentType: 'html', content: '<p>Hello team</p>' } }] })
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/teams/t1/channels/c1/messages') {
      return sendJson(201, { id: 'msg2', createdDateTime: '2026-03-01T11:00:00Z' })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/chats/ch1/messages') {
      return sendJson(200, { value: [{ id: 'cm1', from: { user: { displayName: 'Bob' } }, createdDateTime: '2026-03-01T12:00:00Z', body: { contentType: 'text', content: 'Hi chat' } }] })
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/chats/ch1/messages') {
      return sendJson(201, { id: 'cm2', createdDateTime: '2026-03-01T12:05:00Z' })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/sites') {
      return sendJson(200, { value: [{ id: 's1', displayName: 'Sales', name: 'sales', webUrl: 'https://contoso.sharepoint.com/sites/sales', siteCollection: { hostname: 'contoso.sharepoint.com' }, root: { webUrl: 'https://contoso.sharepoint.com/sites/sales' } }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drives') {
      return sendJson(200, { value: [{ id: 'd1', name: 'OneDrive', driveType: 'business', webUrl: 'https://contoso-my.sharepoint.com/personal/user', owner: { user: { displayName: 'Test User', email: 'user@example.com' } }, quota: { total: 1000, used: 100, remaining: 900 } }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/sites/s1/drives') {
      return sendJson(200, { value: [{ id: 'd2', name: 'Documents', driveType: 'documentLibrary', webUrl: 'https://contoso.sharepoint.com/sites/sales/Shared%20Documents' }] })
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v1.0/me/drive/root/search(')) {
      return sendJson(200, { value: [{ id: 'item1', name: 'notes.txt', size: 19, file: { mimeType: 'text/plain' }, webUrl: 'https://onedrive.example/notes', lastModifiedDateTime: '2026-03-01T00:00:00Z' }] })
    }
    if (req.method === 'PUT' && url.pathname === '/v1.0/me/drive/root:/docs/new.txt:/content') {
      return sendJson(201, { id: 'new1', name: 'new.txt', size: Buffer.byteLength(rawBody || ''), webUrl: 'https://onedrive.example/new', lastModifiedDateTime: '2026-03-01T00:00:00Z' })
    }
    if (url.pathname.startsWith('/v1.0/me/drive/root:/docs/book.xlsx:/workbook')) {
      if (req.method === 'GET' && url.pathname.endsWith('/worksheets')) {
        return sendJson(200, { value: [{ id: 'ws1', name: 'Sheet1', position: 0, visibility: 'Visible' }] })
      }
      if (req.method === 'GET' && url.pathname.includes('/range')) {
        return sendJson(200, { address: "Sheet1!A1:B2", values: [['A', 'B'], ['1', '2']], rowCount: 2, columnCount: 2 })
      }
      if (req.method === 'PATCH' && url.pathname.includes('/range')) {
        return sendJson(200, { address: "Sheet1!A1:B2", values: jsonBody.values, rowCount: jsonBody.values.length, columnCount: jsonBody.values[0].length })
      }
      if (req.method === 'POST' && url.pathname.endsWith('/tables/add')) {
        return sendJson(201, { id: 'tbl1', name: 'Table1', address: jsonBody.address, showHeaders: jsonBody.hasHeaders })
      }
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/word.docx') {
      return sendJson(200, { id: 'doc1', name: 'word.docx', size: docxBuf.length, file: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, webUrl: 'https://onedrive.example/word', lastModifiedDateTime: '2026-03-01T00:00:00Z' })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/word.docx:/content') {
      res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'content-length': String(docxBuf.length) }); res.end(docxBuf); return
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/slides.pptx') {
      return sendJson(200, { id: 'ppt1', name: 'slides.pptx', size: pptxBuf.length, file: { mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }, webUrl: 'https://onedrive.example/ppt', lastModifiedDateTime: '2026-03-01T00:00:00Z' })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/drive/root:/docs/slides.pptx:/content') {
      res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'content-length': String(pptxBuf.length) }); res.end(pptxBuf); return
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/onenote/notebooks') {
      return sendJson(200, { value: [{ id: 'nb1', displayName: 'Work Notes', isDefault: true, isShared: false, links: { oneNoteWebUrl: { href: 'https://onenote.example/nb1' } } }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/onenote/pages') {
      return sendJson(200, { value: [{ id: 'page1', title: 'Meeting notes', createdDateTime: '2026-03-01T00:00:00Z', lastModifiedDateTime: '2026-03-02T00:00:00Z', links: { oneNoteWebUrl: { href: 'https://onenote.example/page1' } } }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/onenote/pages/page1/content') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<html><body><p>Note <b>body</b></p></body></html>'); return
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/planner/plans') {
      return sendJson(200, { value: [{ id: 'plan1', title: 'Launch plan', owner: 'group1', createdDateTime: '2026-03-01T00:00:00Z' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/planner/plans/plan1/buckets') {
      return sendJson(200, { value: [{ id: 'b1', name: 'To do', planId: 'plan1' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/planner/plans/plan1/tasks') {
      return sendJson(200, { value: [{ id: 'task1', title: 'Existing task', planId: 'plan1', bucketId: 'b1', percentComplete: 0, priority: 5, assignments: { u1: {} }, '@odata.etag': 'W/"1"' }] })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/me/planner/tasks') {
      return sendJson(200, { value: [{ id: 'task1', title: 'Existing task', planId: 'plan1', bucketId: 'b1', percentComplete: 0, priority: 5, assignments: {} }] })
    }
    if (req.method === 'POST' && url.pathname === '/v1.0/planner/tasks') {
      return sendJson(201, { id: 'task2', title: jsonBody.title, planId: jsonBody.planId, bucketId: jsonBody.bucketId || null, percentComplete: 0, priority: jsonBody.priority === undefined ? 5 : jsonBody.priority, '@odata.etag': 'W/"new"' })
    }
    if (req.method === 'GET' && url.pathname === '/v1.0/planner/tasks/task1') {
      return sendJson(200, { id: 'task1', title: 'Existing task', planId: 'plan1', bucketId: 'b1', percentComplete: 0, priority: 5, assignments: {}, '@odata.etag': 'W/"1"' })
    }
    if (req.method === 'PATCH' && url.pathname === '/v1.0/planner/tasks/task1') {
      return sendJson(200, { id: 'task1', title: jsonBody.title || 'Existing task', planId: 'plan1', bucketId: 'b1', percentComplete: jsonBody.percentComplete === undefined ? 0 : jsonBody.percentComplete, priority: jsonBody.priority === undefined ? 5 : jsonBody.priority, assignments: {}, '@odata.etag': 'W/"2"' })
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
    const expanded = ['list_mail_folders', 'search_mail', 'download_attachment', 'create_draft', 'reply_mail', 'reply_all_mail', 'forward_mail', 'move_mail', 'delete_mail', 'mark_mail_read', 'list_calendars', 'get_event', 'find_meeting_times', 'update_event', 'delete_event', 'list_contacts', 'search_contacts', 'list_chats', 'list_teams', 'list_channels', 'list_channel_messages', 'send_channel_message', 'list_chat_messages', 'send_chat_message', 'list_sites', 'list_drives', 'search_drive_items', 'upload_drive_text', 'list_excel_worksheets', 'read_excel_range', 'update_excel_range', 'add_excel_table', 'read_office_document_text', 'list_onenote_notebooks', 'list_onenote_pages', 'read_onenote_page', 'list_planner_plans', 'list_planner_buckets', 'list_planner_tasks', 'create_planner_task', 'update_planner_task']
    check('tools/list exposes all 11 legacy Office 365 tools + expanded tools with schemas', expected.every((n) => names.includes(n)) && expanded.every((n) => names.includes(n)) && names.length === 53 && list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object' && t.description), names.length + ' tools')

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

    // ---- expanded domains
    const folders = await s.call('list_mail_folders', {})
    check('list_mail_folders maps folders', !folders.isError && folders.parsed && folders.parsed.folders[0].displayName === 'Inbox', folders.text)
    const searched = await s.call('search_mail', { search: 'subject:invoice' })
    check('search_mail queries /me/messages with $search', !searched.isError && searched.parsed && searched.parsed.count === 1 && searched.parsed.messages[0].subject === 'Found mail', searched.text)
    const read2 = await s.call('read_mail', { id: 'm1' })
    check('read_mail returns bodyHtml and attachments metadata', !read2.isError && read2.parsed && read2.parsed.bodyHtml && read2.parsed.bodyHtml.includes('<b>World</b>') && read2.parsed.attachments[0].name === 'report.txt', read2.text)
    const atts = await s.call('list_attachments', { id: 'm1' })
    check('list_attachments lists attachment metadata', !atts.isError && atts.parsed && atts.parsed.count === 1 && atts.parsed.attachments[0].id === 'a1', atts.text)
    const dlAtt = await s.call('download_attachment', { message_id: 'm1', attachment_id: 'a1' })
    check('download_attachment decodes text attachment', !dlAtt.isError && dlAtt.parsed && dlAtt.parsed.content === 'hello file' && dlAtt.parsed.encoding === 'utf8', dlAtt.text)
    state.graphRequests.length = 0
    const draft = await s.call('create_draft', { to: 'bob@example.com', subject: 'Draft', body: 'Draft body' })
    check('create_draft posts a draft message', !draft.isError && draft.parsed && draft.parsed.created === true && draft.parsed.id === 'd1' && state.graphRequests.some((r) => r.method === 'POST' && r.path === '/v1.0/me/messages' && r.body.subject === 'Draft'), draft.text)
    const beforeDraftCancel = state.graphRequests.length
    const draftCancel = await s.call('create_draft', { subject: 'Nope', confirm: false })
    check('create_draft confirm:false cancels without request', !draftCancel.isError && draftCancel.parsed.cancelled === true && state.graphRequests.length === beforeDraftCancel, draftCancel.text)
    state.graphRequests.length = 0
    const replied = await s.call('reply_mail', { id: 'm1', body: 'Thanks' })
    check('reply_mail posts to /reply', !replied.isError && replied.parsed && replied.parsed.sent === true && state.graphRequests.some((r) => r.path === '/v1.0/me/messages/m1/reply' && r.body.comment === 'Thanks'), replied.text)
    const repliedAll = await s.call('reply_all_mail', { id: 'm1', body: 'Thanks all' })
    check('reply_all_mail posts to /replyAll', !repliedAll.isError && repliedAll.parsed && repliedAll.parsed.sent === true && state.graphRequests.some((r) => r.path === '/v1.0/me/messages/m1/replyAll'), repliedAll.text)
    const fwd = await s.call('forward_mail', { id: 'm1', to: 'carol@example.com', body: 'FYI' })
    check('forward_mail posts to /forward with recipients', !fwd.isError && fwd.parsed && fwd.parsed.sent === true && state.graphRequests.some((r) => r.path === '/v1.0/me/messages/m1/forward' && r.body.toRecipients[0].emailAddress.address === 'carol@example.com'), fwd.text)
    const beforeFwdCancel = state.graphRequests.length
    const fwdCancel = await s.call('forward_mail', { id: 'm1', to: 'carol@example.com', confirm: false })
    check('forward_mail confirm:false cancels without request', !fwdCancel.isError && fwdCancel.parsed.sent === false && fwdCancel.parsed.cancelled === true && state.graphRequests.length === beforeFwdCancel, fwdCancel.text)
    const moved = await s.call('move_mail', { id: 'm1', destination: 'archive' })
    check('move_mail posts destination and returns moved message', !moved.isError && moved.parsed && moved.parsed.moved === true && moved.parsed.message.id === 'm-moved' && state.graphRequests.some((r) => r.path === '/v1.0/me/messages/m1/move' && r.body.destinationId === 'archive'), moved.text)
    const marked = await s.call('mark_mail_read', { id: 'm1' })
    check('mark_mail_read patches isRead', !marked.isError && marked.parsed && marked.parsed.updated === true && marked.parsed.isRead === true && state.graphRequests.some((r) => r.method === 'PATCH' && r.path === '/v1.0/me/messages/m1' && r.body.isRead === true), marked.text)
    const deletedMail = await s.call('delete_mail', { id: 'm1' })
    check('delete_mail sends DELETE', !deletedMail.isError && deletedMail.parsed && deletedMail.parsed.deleted === true && state.graphRequests.some((r) => r.method === 'DELETE' && r.path === '/v1.0/me/messages/m1'), deletedMail.text)
    const beforeDelCancel = state.graphRequests.length
    const delCancel = await s.call('delete_mail', { id: 'm1', confirm: false })
    check('delete_mail confirm:false cancels without request', !delCancel.isError && delCancel.parsed.cancelled === true && state.graphRequests.length === beforeDelCancel, delCancel.text)

    // calendar
    const cals = await s.call('list_calendars', {})
    check('list_calendars maps calendars', !cals.isError && cals.parsed && cals.parsed.calendars[0].name === 'Calendar' && cals.parsed.calendars[0].isDefaultCalendar === true, cals.text)
    const ev = await s.call('get_event', { id: 'e1' })
    check('get_event returns body text, attendees and online meeting', !ev.isError && ev.parsed && ev.parsed.subject === 'Standup' && /Agenda items/.test(ev.parsed.body) && ev.parsed.attendee_list[0].response === 'accepted' && ev.parsed.onlineMeetingUrl === 'https://teams.example/meet/1', ev.text)
    const meet = await s.call('find_meeting_times', { attendees: ['bob@example.com'], start: '2026-03-02T00:00:00Z', end: '2026-03-03T00:00:00Z', durationMinutes: 30 })
    check('find_meeting_times posts constraints and maps suggestions', !meet.isError && meet.parsed && meet.parsed.suggestions[0].confidence === 100 && meet.parsed.suggestions[0].locations[0] === 'Room 2' && state.graphRequests.some((r) => r.path === '/v1.0/me/findMeetingTimes' && r.body.meetingDuration === 'PT30M'), meet.text)
    const evUpd = await s.call('update_event', { id: 'e1', subject: 'Standup updated' })
    check('update_event patches fields', !evUpd.isError && evUpd.parsed && evUpd.parsed.subject === 'Standup updated' && state.graphRequests.some((r) => r.method === 'PATCH' && r.path === '/v1.0/me/events/e1'), evUpd.text)
    const evDel = await s.call('delete_event', { id: 'e1' })
    check('delete_event sends DELETE', !evDel.isError && evDel.parsed && evDel.parsed.deleted === true && state.graphRequests.some((r) => r.method === 'DELETE' && r.path === '/v1.0/me/events/e1'), evDel.text)
    const beforeEvCancel = state.graphRequests.length
    const evCancel = await s.call('create_event', { subject: 'Nope', start: '2026-03-02T15:00:00Z', end: '2026-03-02T16:00:00Z', confirm: false })
    check('create_event confirm:false cancels without request', !evCancel.isError && evCancel.parsed.cancelled === true && state.graphRequests.length === beforeEvCancel, evCancel.text)

    // contacts
    const contacts = await s.call('list_contacts', {})
    check('list_contacts maps contacts', !contacts.isError && contacts.parsed && contacts.parsed.contacts[0].displayName === 'Bob Builder' && contacts.parsed.contacts[0].emailAddresses[0].address === 'bob@example.com', contacts.text)
    const foundContacts = await s.call('search_contacts', { query: 'Bob' })
    check('search_contacts queries /me/people with $search', !foundContacts.isError && foundContacts.parsed && foundContacts.parsed.count === 1 && state.graphRequests.some((r) => r.path === '/v1.0/me/people' && r.query['$search'] === '"Bob"'), foundContacts.text)

    // Teams
    const chats = await s.call('list_chats', {})
    check('list_chats maps chats', !chats.isError && chats.parsed && chats.parsed.chats[0].id === 'ch1', chats.text)
    const teams = await s.call('list_teams', {})
    check('list_teams maps joined teams', !teams.isError && teams.parsed && teams.parsed.teams[0].displayName === 'Team One', teams.text)
    const channels = await s.call('list_channels', { team_id: 't1' })
    check('list_channels maps channels', !channels.isError && channels.parsed && channels.parsed.channels[0].id === 'c1', channels.text)
    const chanMsgs = await s.call('list_channel_messages', { team_id: 't1', channel_id: 'c1' })
    check('list_channel_messages converts HTML body to text', !chanMsgs.isError && chanMsgs.parsed && chanMsgs.parsed.messages[0].body === 'Hello team' && chanMsgs.parsed.messages[0].from.name === 'Alice', chanMsgs.text)
    const sentChan = await s.call('send_channel_message', { team_id: 't1', channel_id: 'c1', body: 'Update' })
    check('send_channel_message posts message', !sentChan.isError && sentChan.parsed && sentChan.parsed.sent === true && sentChan.parsed.message_id === 'msg2' && state.graphRequests.some((r) => r.method === 'POST' && r.path === '/v1.0/teams/t1/channels/c1/messages' && r.body.body.content === 'Update'), sentChan.text)
    const chatMsgs = await s.call('list_chat_messages', { chat_id: 'ch1' })
    check('list_chat_messages maps chat messages', !chatMsgs.isError && chatMsgs.parsed && chatMsgs.parsed.messages[0].body === 'Hi chat', chatMsgs.text)
    const sentChat = await s.call('send_chat_message', { chat_id: 'ch1', body: 'Hello chat' })
    check('send_chat_message posts message', !sentChat.isError && sentChat.parsed && sentChat.parsed.sent === true && sentChat.parsed.message_id === 'cm2', sentChat.text)
    const beforeMsgCancel = state.graphRequests.length
    const msgCancel = await s.call('send_chat_message', { chat_id: 'ch1', body: 'Nope', confirm: false })
    check('send_chat_message confirm:false cancels without request', !msgCancel.isError && msgCancel.parsed.cancelled === true && state.graphRequests.length === beforeMsgCancel, msgCancel.text)

    // SharePoint / OneDrive
    const sites = await s.call('list_sites', { search: 'sales' })
    check('list_sites maps SharePoint sites', !sites.isError && sites.parsed && sites.parsed.sites[0].displayName === 'Sales' && sites.parsed.sites[0].hostname === 'contoso.sharepoint.com', sites.text)
    const drives = await s.call('list_drives', {})
    check('list_drives maps OneDrive drives', !drives.isError && drives.parsed && drives.parsed.drives[0].driveType === 'business', drives.text)
    const siteDrives = await s.call('list_drives', { site_id: 's1' })
    check('list_drives supports SharePoint site drives', !siteDrives.isError && siteDrives.parsed && siteDrives.parsed.drives[0].name === 'Documents' && state.graphRequests.some((r) => r.path === '/v1.0/sites/s1/drives'), siteDrives.text)
    const foundDrive = await s.call('search_drive_items', { q: 'notes' })
    check('search_drive_items maps search results', !foundDrive.isError && foundDrive.parsed && foundDrive.parsed.items[0].name === 'notes.txt', foundDrive.text)
    const upload = await s.call('upload_drive_text', { path: 'docs/new.txt', content: 'uploaded text' })
    check('upload_drive_text PUTs raw text content', !upload.isError && upload.parsed && upload.parsed.uploaded === true && upload.parsed.id === 'new1' && state.graphRequests.some((r) => r.method === 'PUT' && r.path === '/v1.0/me/drive/root:/docs/new.txt:/content' && r.rawBody === 'uploaded text'), upload.text)
    const beforeUploadCancel = state.graphRequests.length
    const uploadCancel = await s.call('upload_drive_text', { path: 'docs/new.txt', content: 'x', confirm: false })
    check('upload_drive_text confirm:false cancels without request', !uploadCancel.isError && uploadCancel.parsed.cancelled === true && state.graphRequests.length === beforeUploadCancel, uploadCancel.text)

    // Excel
    const sheets = await s.call('list_excel_worksheets', { path: 'docs/book.xlsx' })
    check('list_excel_worksheets maps worksheets', !sheets.isError && sheets.parsed && sheets.parsed.worksheets[0].name === 'Sheet1', sheets.text)
    const range = await s.call('read_excel_range', { path: 'docs/book.xlsx', worksheet: 'Sheet1', address: 'A1:B2' })
    check('read_excel_range returns values', !range.isError && range.parsed && range.parsed.values[0][0] === 'A' && range.parsed.rowCount === 2, range.text)
    const rangeUpd = await s.call('update_excel_range', { path: 'docs/book.xlsx', worksheet: 'Sheet1', address: 'A1:B2', values: [['X', 'Y'], ['3', '4']] })
    check('update_excel_range PATCHes values', !rangeUpd.isError && rangeUpd.parsed && rangeUpd.parsed.updated === true && state.graphRequests.some((r) => r.method === 'PATCH' && r.body && r.body.values && r.body.values[0] && r.body.values[0][0] === 'X'), rangeUpd.text)
    const table = await s.call('add_excel_table', { path: 'docs/book.xlsx', worksheet: 'Sheet1', address: 'A1:B2' })
    check('add_excel_table posts table definition', !table.isError && table.parsed && table.parsed.added === true && table.parsed.name === 'Table1', table.text)

    // Word / PowerPoint / OneNote
    const word = await s.call('read_office_document_text', { path: 'docs/word.docx' })
    check('read_office_document_text extracts Word text', !word.isError && word.parsed && word.parsed.kind === 'word' && /Hello Word/.test(word.parsed.text) && /Second paragraph/.test(word.parsed.text), word.text)
    const ppt = await s.call('read_office_document_text', { path: 'docs/slides.pptx' })
    check('read_office_document_text extracts PowerPoint slide text', !ppt.isError && ppt.parsed && ppt.parsed.kind === 'powerpoint' && ppt.parsed.slide_count === 2 && /Slide two text/.test(ppt.parsed.text), ppt.text)
    const nbs = await s.call('list_onenote_notebooks', {})
    check('list_onenote_notebooks maps notebooks', !nbs.isError && nbs.parsed && nbs.parsed.notebooks[0].displayName === 'Work Notes', nbs.text)
    const pages = await s.call('list_onenote_pages', {})
    check('list_onenote_pages maps pages', !pages.isError && pages.parsed && pages.parsed.pages[0].title === 'Meeting notes', pages.text)
    const page = await s.call('read_onenote_page', { id: 'page1' })
    check('read_onenote_page downloads HTML and converts to text', !page.isError && page.parsed && /Note body/.test(page.parsed.text), page.text)

    // Planner
    const plans = await s.call('list_planner_plans', {})
    check('list_planner_plans maps plans', !plans.isError && plans.parsed && plans.parsed.plans[0].title === 'Launch plan', plans.text)
    const buckets = await s.call('list_planner_buckets', { plan_id: 'plan1' })
    check('list_planner_buckets maps buckets', !buckets.isError && buckets.parsed && buckets.parsed.buckets[0].name === 'To do', buckets.text)
    const planTasks = await s.call('list_planner_tasks', { plan_id: 'plan1' })
    check('list_planner_tasks maps tasks', !planTasks.isError && planTasks.parsed && planTasks.parsed.tasks[0].title === 'Existing task', planTasks.text)
    const myTasks = await s.call('list_planner_tasks', {})
    check('list_planner_tasks lists my tasks without plan_id', !myTasks.isError && myTasks.parsed && myTasks.parsed.count === 1 && state.graphRequests.some((r) => r.path === '/v1.0/me/planner/tasks'), myTasks.text)
    const newTask = await s.call('create_planner_task', { plan_id: 'plan1', title: 'New task', bucket_id: 'b1' })
    check('create_planner_task posts task', !newTask.isError && newTask.parsed && newTask.parsed.created === true && newTask.parsed.task.id === 'task2', newTask.text)
    const updatedTask = await s.call('update_planner_task', { task_id: 'task1', title: 'Renamed task', percentComplete: 50 })
    check('update_planner_task sends If-Match ETag and patches task', !updatedTask.isError && updatedTask.parsed && updatedTask.parsed.updated === true && updatedTask.parsed.task.title === 'Renamed task' && state.graphRequests.some((r) => r.method === 'PATCH' && r.path === '/v1.0/planner/tasks/task1' && r.headers['if-match'] === 'W/"1"' && r.body.percentComplete === 50), updatedTask.text)

    // error guidance + health
    const expired = await s.call('list_mail', { folder: 'expired' })
    check('Graph 401 surfaces reconnect guidance', expired.isError && /401/.test(expired.text) && /sign_in_start/.test(expired.text) && /sign_in_complete/.test(expired.text), expired.text)
    const forbidden = await s.call('list_mail', { folder: 'forbidden' })
    check('Graph 403 surfaces permissions + admin consent guidance', forbidden.isError && /403/.test(forbidden.text) && /permission denied/i.test(forbidden.text) && /admin consent/i.test(forbidden.text), forbidden.text)
    const statusHealth = await s.call('auth_status', {})
    check('auth_status includes health + reconnect steps', !statusHealth.isError && statusHealth.parsed && statusHealth.parsed.health && statusHealth.parsed.health.ok === true && Array.isArray(statusHealth.parsed.reconnect_steps) && statusHealth.parsed.reconnect_steps.includes('sign_in_start'), statusHealth.text)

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
