#!/usr/bin/env node
// Nimbus bundled Office 365 MCP server.
// Dependency-free Node stdio MCP server speaking newline-delimited JSON-RPC 2.0 to Microsoft Graph.
// Auth: OAuth 2.0 device code flow; tokens cached with 0600 permissions and refreshed automatically.
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SERVER_NAME = 'nimbus-office365'
const SERVER_VERSION = '1.0.0'
const PROTOCOL_VERSION = '2024-11-05'
const SCOPES = 'offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Files.Read'
const DEFAULT_GRAPH_BASE = 'https://graph.microsoft.com/v1.0'
const DEFAULT_AUTH_BASE = 'https://login.microsoftonline.com'
const REQUEST_TIMEOUT_MS = 45000
const REFRESH_SKEW_MS = 60000
const TEXT_MAX_CHARS = 30000
const DRIVE_TEXT_DEFAULT_CAP = 200000
const DRIVE_TEXT_MAX_CAP = 1048576

function log(...parts) {
  try { process.stderr.write('[office365-mcp] ' + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ') + '\n') } catch { /* ignore */ }
}

function cfg() {
  const rawTenant = (process.env.OFFICE365_TENANT_ID || '').trim() || 'common'
  const clientId = (process.env.OFFICE365_CLIENT_ID || '').trim()
  const clientSecret = (process.env.OFFICE365_CLIENT_SECRET || '').trim()
  const graphBase = ((process.env.OFFICE365_GRAPH_BASE || '').trim() || DEFAULT_GRAPH_BASE).replace(/\/+$/, '')
  const authBase = ((process.env.OFFICE365_AUTH_BASE || '').trim() || DEFAULT_AUTH_BASE).replace(/\/+$/, '')
  const tokenPath = (process.env.NIMBUS_OFFICE365_TOKEN_PATH || '').trim() || path.join(os.homedir(), '.nimbus', 'connectors', 'office365-token.json')
  return { rawTenant, tenant: encodeURIComponent(rawTenant), clientId, clientSecret, graphBase, authBase, tokenPath, scopes: SCOPES }
}

const MISSING_CLIENT_MSG =
  'Office 365 is not configured: set OFFICE365_CLIENT_ID (and optionally OFFICE365_TENANT_ID, default "common", and OFFICE365_CLIENT_SECRET) in the connector environment variables, then reconnect. ' +
  'The app registration in Microsoft Entra ID needs "Allow public client flows" enabled for device code sign-in, plus delegated permissions User.Read, Mail.ReadWrite, Mail.Send, Calendars.ReadWrite, Files.Read.'
const NOT_SIGNED_IN_MSG =
  'Not signed in to Office 365. Call sign_in_start, open the verification_uri in a browser, enter the user_code, then call sign_in_complete.'

let pendingSignIn = null

function redact(text) {
  let s = String(text ?? '')
  const c = cfg()
  const secrets = [c.clientSecret, pendingSignIn && pendingSignIn.deviceCode]
  try {
    const t = readTokens(c)
    if (t) { secrets.push(t.access_token, t.refresh_token) }
  } catch { /* ignore */ }
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) s = s.split(secret).join('[redacted]')
  }
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [redacted]')
  return s
}

// ------------------------------------------------------------------ token store
function readTokens(c) {
  try {
    const raw = fs.readFileSync(c.tokenPath, 'utf8')
    const j = JSON.parse(raw)
    return j && typeof j === 'object' ? j : null
  } catch { return null }
}

function saveTokens(c, tokens) {
  const dir = path.dirname(c.tokenPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(c.tokenPath, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 })
  try { fs.chmodSync(c.tokenPath, 0o600) } catch { /* best effort */ }
}

function clearTokens(c) {
  try { fs.rmSync(c.tokenPath, { force: true }) } catch { /* ignore */ }
}

// ------------------------------------------------------------------ JWT / base64 helpers
function b64urlDecode(s) {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8')
}

function parseJwt(token) {
  try {
    const parts = String(token || '').split('.')
    if (parts.length < 2) return null
    const payload = JSON.parse(b64urlDecode(parts[1]))
    return payload && typeof payload === 'object' ? payload : null
  } catch { return null }
}

function jwtExpiryMs(token) {
  const p = parseJwt(token)
  if (!p) return null
  const exp = Number(p.exp)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null
}

function accountFromJwt(token) {
  const p = parseJwt(token)
  if (!p) return null
  return p.preferred_username || p.upn || p.email || p.unique_name || p.name || p.sub || null
}

function truncate(s, max) {
  if (typeof s !== 'string') return s === undefined || s === null ? null : s
  if (s.length <= max) return s
  return s.slice(0, max) + '\n… [truncated ' + (s.length - max) + ' chars]'
}

// ------------------------------------------------------------------ validation helpers
function needString(args, key) {
  const v = args ? args[key] : undefined
  if (typeof v !== 'string' || !v.trim()) throw new Error('Missing required string argument "' + key + '".')
  return v.trim()
}

function optString(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new Error('Argument "' + key + '" must be a string.')
  const t = v.trim()
  return t || undefined
}

function optInt(args, key, def, min, max) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return def
  let n = NaN
  if (typeof v === 'number') n = v
  else if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) n = Number(v.trim())
  if (!Number.isInteger(n)) throw new Error('Argument "' + key + '" must be an integer.')
  if (n < min || n > max) throw new Error('Argument "' + key + '" must be between ' + min + ' and ' + max + '.')
  return n
}

function optBool(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'boolean') return v
  if (v === 'true') return true
  if (v === 'false') return false
  throw new Error('Argument "' + key + '" must be a boolean.')
}

function optEnum(args, key, values) {
  const v = optString(args, key)
  if (v === undefined) return undefined
  const low = v.toLowerCase()
  if (!values.includes(low)) throw new Error('Argument "' + key + '" must be one of: ' + values.join(', ') + '.')
  return low
}

function encodeGraphPath(p) {
  const clean = String(p).replace(/^\/+|\/+$/g, '')
  if (!clean) throw new Error('Path must not be empty.')
  const segs = clean.split('/')
  for (const s of segs) {
    if (!s || s === '.' || s === '..') throw new Error('Invalid path: segments cannot be empty, "." or "..".')
  }
  return segs.map((s) => encodeURIComponent(s)).join('/')
}

function buildQuery(query) {
  if (!query) return ''
  const usp = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue
    usp.set(k, String(v))
  }
  const s = usp.toString()
  return s ? '?' + s : ''
}

function parseAddresses(v, key) {
  if (v === undefined || v === null || v === '') return []
  let arr
  if (typeof v === 'string') arr = v.split(/[,;]/).map((s) => s.trim()).filter(Boolean)
  else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) arr = v.map((s) => s.trim()).filter(Boolean)
  else throw new Error('Argument "' + key + '" must be an email address string or an array of email addresses.')
  for (const e of arr) {
    if (!/^[^\s@,;]+@[^\s@,;]+$/.test(e)) throw new Error('Invalid email address in "' + key + '": ' + e)
  }
  return arr
}

function toRecipients(list) {
  return list.map((address) => ({ emailAddress: { address } }))
}

function emailsOf(list) {
  if (!Array.isArray(list)) return []
  return list.map((r) => (r && r.emailAddress ? { name: r.emailAddress.name || null, address: r.emailAddress.address || null } : null)).filter(Boolean)
}

function emailOf(rec) {
  return rec && rec.emailAddress ? { name: rec.emailAddress.name || null, address: rec.emailAddress.address || null } : null
}

function htmlToText(html) {
  if (typeof html !== 'string' || !html) return ''
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|table|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ------------------------------------------------------------------ OAuth
async function httpFetch(url, init, label) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
  if (timer.unref) timer.unref()
  try {
    return await fetch(url, { ...init, signal: ac.signal })
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'request timed out after ' + REQUEST_TIMEOUT_MS + 'ms' : (e && e.message) || String(e)
    throw new Error(label + ' failed: ' + msg)
  } finally {
    clearTimeout(timer)
  }
}

async function tokenRequest(c, form) {
  const url = c.authBase + '/' + c.tenant + '/oauth2/v2.0/token'
  const body = new URLSearchParams({ client_id: c.clientId, ...form })
  if (c.clientSecret) body.set('client_secret', c.clientSecret)
  const res = await httpFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString()
  }, 'Microsoft sign-in request')
  const text = await res.text().catch(() => '')
  let data = null
  try { data = JSON.parse(text) } catch { /* non-json */ }
  return { ok: res.ok, status: res.status, statusText: res.statusText, data, text }
}

function tokensFromResponse(c, data, previous) {
  const now = Date.now()
  const expiresIn = Number(data.expires_in)
  const jwtExp = jwtExpiryMs(data.access_token)
  let expiresAt
  if (jwtExp) expiresAt = jwtExp
  else if (Number.isFinite(expiresIn) && expiresIn > 0) expiresAt = now + expiresIn * 1000
  else expiresAt = now + 3600 * 1000
  const account = accountFromJwt(data.id_token) || accountFromJwt(data.access_token) || (previous && previous.account) || null
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || (previous && previous.refresh_token) || null,
    token_type: data.token_type || 'Bearer',
    scope: data.scope || (previous && previous.scope) || c.scopes,
    expires_at: expiresAt,
    obtained_at: now,
    account
  }
}

async function getAccessToken(c) {
  if (!c.clientId) throw new Error(MISSING_CLIENT_MSG)
  const stored = readTokens(c)
  if (!stored || (!stored.access_token && !stored.refresh_token)) throw new Error(NOT_SIGNED_IN_MSG)
  const now = Date.now()
  const exp = Number(stored.expires_at)
  if (stored.access_token && (!Number.isFinite(exp) || exp - REFRESH_SKEW_MS > now)) return stored.access_token
  if (!stored.refresh_token) {
    if (stored.access_token && Number.isFinite(exp) && exp > now) return stored.access_token
    throw new Error('Office 365 access token has expired and no refresh token is stored. Sign in again: call sign_in_start, then sign_in_complete.')
  }
  const r = await tokenRequest(c, { grant_type: 'refresh_token', refresh_token: stored.refresh_token, scope: c.scopes })
  if (!r.ok || !r.data || !r.data.access_token) {
    const code = (r.data && r.data.error) || ('http_' + r.status)
    const desc = (r.data && r.data.error_description) || truncate(r.text, 300)
    if (code === 'invalid_grant' || code === 'interaction_required' || code === 'consent_required') {
      throw new Error('Office 365 session expired (' + code + '). Sign in again: call sign_in_start, then sign_in_complete.' + (desc ? ' — ' + truncate(desc, 300) : ''))
    }
    throw new Error('Office 365 token refresh failed (' + code + '): ' + (truncate(desc, 300) || 'unknown error'))
  }
  const next = tokensFromResponse(c, r.data, stored)
  saveTokens(c, next)
  return next.access_token
}

// ------------------------------------------------------------------ Graph
async function graphRequest(c, method, pathname, opts) {
  const options = opts || {}
  const token = await getAccessToken(c)
  const url = c.graphBase + pathname + buildQuery(options.query)
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/json' }
  let body
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const res = await httpFetch(url, { method: method || 'GET', headers, body }, 'Microsoft Graph request')
  const text = await res.text().catch(() => '')
  if (!res.ok) {
    let detail = text
    try {
      const j = JSON.parse(text)
      if (j && j.error) detail = j.error.message || j.error.code || text
    } catch { /* keep raw */ }
    detail = truncate(String(detail || res.statusText || 'request failed'), 600)
    throw new Error('Microsoft Graph ' + res.status + ' ' + (res.statusText || '') + ': ' + detail)
  }
  if (res.status === 204 || !text.trim()) return null
  try { return JSON.parse(text) } catch { return text }
}

async function graphDownloadText(c, pathname, capBytes) {
  const token = await getAccessToken(c)
  const url = c.graphBase + pathname
  const res = await httpFetch(url, { method: 'GET', headers: { Authorization: 'Bearer ' + token } }, 'Microsoft Graph download')
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let detail = text
    try { const j = JSON.parse(text); if (j && j.error) detail = j.error.message || j.error.code || text } catch { /* raw */ }
    throw new Error('Microsoft Graph ' + res.status + ' ' + (res.statusText || '') + ': ' + truncate(String(detail || 'download failed'), 600))
  }
  const len = Number(res.headers.get('content-length'))
  if (Number.isFinite(len) && len > capBytes) throw new Error('File is too large to read (' + len + ' bytes exceeds the ' + capBytes + '-byte cap).')
  const buf = Buffer.from(await res.arrayBuffer())
  const truncated = buf.length > capBytes
  const text = buf.subarray(0, Math.min(buf.length, capBytes)).toString('utf8')
  return { text, bytes: buf.length, truncated }
}

function maskClientId(id) {
  if (!id) return null
  if (id.length <= 8) return id.slice(0, 2) + '…'
  return id.slice(0, 4) + '…' + id.slice(-4)
}

// ------------------------------------------------------------------ tools
async function authStatus() {
  const c = cfg()
  const tokens = readTokens(c)
  const exp = tokens ? Number(tokens.expires_at) : NaN
  const now = Date.now()
  const signedIn = Boolean(tokens && tokens.access_token)
  const expired = signedIn ? (Number.isFinite(exp) ? exp <= now : false) : false
  const pending = pendingSignIn && pendingSignIn.expiresAt > now ? { user_code: pendingSignIn.userCode, verification_uri: pendingSignIn.verificationUri, expires_at: new Date(pendingSignIn.expiresAt).toISOString() } : null
  return {
    configured: Boolean(c.clientId),
    tenant: c.rawTenant,
    client_id: maskClientId(c.clientId),
    client_secret_configured: Boolean(c.clientSecret),
    scopes: c.scopes,
    signed_in: signedIn,
    account: tokens ? tokens.account || null : null,
    token_expires_at: Number.isFinite(exp) ? new Date(exp).toISOString() : null,
    token_expired: expired,
    refresh_token_stored: Boolean(tokens && tokens.refresh_token),
    token_path: c.tokenPath,
    pending_sign_in: pending,
    hint: !c.clientId ? MISSING_CLIENT_MSG : !signedIn ? NOT_SIGNED_IN_MSG : 'Signed in. Tokens refresh automatically when they expire.'
  }
}

async function signInStart() {
  const c = cfg()
  if (!c.clientId) throw new Error(MISSING_CLIENT_MSG)
  const url = c.authBase + '/' + c.tenant + '/oauth2/v2.0/devicecode'
  const body = new URLSearchParams({ client_id: c.clientId, scope: c.scopes })
  if (c.clientSecret) body.set('client_secret', c.clientSecret)
  const res = await httpFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString()
  }, 'Microsoft device code request')
  const text = await res.text().catch(() => '')
  let data = null
  try { data = JSON.parse(text) } catch { /* raw */ }
  if (!res.ok || !data || !data.device_code || !data.user_code) {
    const code = data && data.error
    const desc = data && data.error_description
    throw new Error('Could not start Office 365 sign-in' + (code ? ' (' + code + ')' : ' (HTTP ' + res.status + ')') + (desc ? ': ' + truncate(desc, 400) : ''))
  }
  const expiresIn = Number(data.expires_in) || 900
  const interval = Number(data.interval) || 5
  pendingSignIn = {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri || data.verification_url || 'https://microsoft.com/devicelogin',
    expiresAt: Date.now() + expiresIn * 1000,
    interval
  }
  return {
    status: 'pending_sign_in',
    verification_uri: pendingSignIn.verificationUri,
    user_code: pendingSignIn.userCode,
    expires_in: expiresIn,
    interval,
    message: data.message || ('Open ' + pendingSignIn.verificationUri + ' in a browser and enter the code ' + pendingSignIn.userCode + '.'),
    next_step: 'After approving in the browser, call sign_in_complete (repeat every ' + interval + 's while it reports pending).'
  }
}

async function signInComplete() {
  const c = cfg()
  if (!c.clientId) throw new Error(MISSING_CLIENT_MSG)
  if (!pendingSignIn) throw new Error('No Office 365 sign-in is in progress. Call sign_in_start first.')
  if (Date.now() > pendingSignIn.expiresAt) {
    pendingSignIn = null
    throw new Error('The Office 365 sign-in code expired. Call sign_in_start to get a new code.')
  }
  const r = await tokenRequest(c, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: pendingSignIn.deviceCode })
  if (r.ok && r.data && r.data.access_token) {
    const tokens = tokensFromResponse(c, r.data, null)
    saveTokens(c, tokens)
    pendingSignIn = null
    return {
      status: 'signed_in',
      account: tokens.account,
      scope: tokens.scope,
      expires_at: new Date(tokens.expires_at).toISOString(),
      refresh_token_stored: Boolean(tokens.refresh_token),
      token_path: c.tokenPath
    }
  }
  const code = r.data && r.data.error
  const desc = r.data && r.data.error_description
  if (code === 'authorization_pending' || code === 'slow_down') {
    return {
      status: 'pending_sign_in',
      error: code,
      message: code === 'slow_down'
        ? 'Microsoft asked to slow down polling; wait a little longer before calling sign_in_complete again.'
        : 'The user has not finished signing in yet. Approve the code in the browser, then call sign_in_complete again.',
      verification_uri: pendingSignIn.verificationUri,
      user_code: pendingSignIn.userCode
    }
  }
  if (code === 'expired_token') {
    pendingSignIn = null
    throw new Error('The Office 365 device code expired. Call sign_in_start to get a new code.')
  }
  if (code === 'authorization_declined') {
    pendingSignIn = null
    throw new Error('The Office 365 sign-in was declined. Call sign_in_start to try again.')
  }
  throw new Error('Office 365 sign-in failed' + (code ? ' (' + code + ')' : ' (HTTP ' + r.status + ')') + (desc ? ': ' + truncate(desc, 400) : ''))
}

async function signOut() {
  const c = cfg()
  pendingSignIn = null
  const existed = fs.existsSync(c.tokenPath)
  clearTokens(c)
  return { signed_out: true, removed_token_cache: existed, token_path: c.tokenPath }
}

const MESSAGE_SELECT = 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,hasAttachments,bodyPreview,webLink'

function mapMessageSummary(m) {
  return {
    id: m.id,
    subject: m.subject || '(no subject)',
    from: emailOf(m.from),
    to: emailsOf(m.toRecipients),
    receivedDateTime: m.receivedDateTime || null,
    isRead: m.isRead === undefined ? null : Boolean(m.isRead),
    hasAttachments: m.hasAttachments === undefined ? null : Boolean(m.hasAttachments),
    bodyPreview: typeof m.bodyPreview === 'string' ? truncate(m.bodyPreview, 300) : null,
    webLink: m.webLink || null
  }
}

async function listMail(a) {
  const c = cfg()
  const folder = optString(a, 'folder') || 'inbox'
  const top = optInt(a, 'top', 10, 1, 100)
  const search = optString(a, 'search')
  const filter = optString(a, 'filter')
  if (search && filter) throw new Error('Use either "search" or "filter", not both (Microsoft Graph does not combine $search and $filter).')
  const data = await graphRequest(c, 'GET', '/me/mailFolders/' + encodeURIComponent(folder) + '/messages', {
    query: {
      $top: top,
      $select: MESSAGE_SELECT,
      $search: search,
      $filter: filter,
      $orderby: search ? undefined : 'receivedDateTime desc'
    }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  const result = { folder, count: list.length, messages: list.map(mapMessageSummary) }
  if (data && data['@odata.nextLink']) result.next_link = data['@odata.nextLink']
  return result
}

async function readMail(a) {
  const c = cfg()
  const id = needString(a, 'id')
  const m = await graphRequest(c, 'GET', '/me/messages/' + encodeURIComponent(id), {
    query: { $select: 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,hasAttachments,body,bodyPreview,webLink' }
  })
  const raw = m && m.body && typeof m.body.content === 'string' ? m.body.content : ''
  const contentType = (m && m.body && m.body.contentType) || 'text'
  const text = contentType.toLowerCase() === 'html' ? htmlToText(raw) : raw
  const preview = m && typeof m.bodyPreview === 'string' ? m.bodyPreview : text.slice(0, 300)
  return {
    id: m.id,
    subject: m.subject || '(no subject)',
    from: emailOf(m.from),
    to: emailsOf(m.toRecipients),
    cc: emailsOf(m.ccRecipients),
    date: m.receivedDateTime || m.sentDateTime || null,
    receivedDateTime: m.receivedDateTime || null,
    sentDateTime: m.sentDateTime || null,
    isRead: m.isRead === undefined ? null : Boolean(m.isRead),
    hasAttachments: m.hasAttachments === undefined ? null : Boolean(m.hasAttachments),
    preview,
    contentType,
    content: truncate(text, TEXT_MAX_CHARS),
    truncated: text.length > TEXT_MAX_CHARS,
    webLink: m.webLink || null
  }
}

async function sendMail(a) {
  const c = cfg()
  if (a.confirm === false) return { sent: false, cancelled: true, reason: 'confirm was false; nothing was sent.' }
  const to = parseAddresses(a.to, 'to')
  const cc = parseAddresses(a.cc, 'cc')
  const bcc = parseAddresses(a.bcc, 'bcc')
  if (!to.length && !cc.length && !bcc.length) throw new Error('At least one recipient is required (to, cc or bcc).')
  const subject = needString(a, 'subject')
  const bodyText = typeof a.body === 'string' ? a.body : undefined
  if (bodyText === undefined || !bodyText.trim()) throw new Error('Missing required string argument "body".')
  const contentType = a.bodyContentType === undefined ? 'Text' : (optEnum(a, 'bodyContentType', ['text', 'html']) === 'html' ? 'HTML' : 'Text')
  const message = {
    subject,
    body: { contentType, content: bodyText },
    toRecipients: toRecipients(to)
  }
  if (cc.length) message.ccRecipients = toRecipients(cc)
  if (bcc.length) message.bccRecipients = toRecipients(bcc)
  await graphRequest(c, 'POST', '/me/sendMail', { body: { message, saveToSentItems: true } })
  return { sent: true, to, cc, bcc, subject, contentType }
}

function mapEvent(e) {
  return {
    id: e.id,
    subject: e.subject || '(no subject)',
    start: e.start ? { dateTime: e.start.dateTime || null, timeZone: e.start.timeZone || null } : null,
    end: e.end ? { dateTime: e.end.dateTime || null, timeZone: e.end.timeZone || null } : null,
    isAllDay: Boolean(e.isAllDay),
    location: e.location && e.location.displayName ? e.location.displayName : null,
    organizer: emailOf(e.organizer),
    attendees: Array.isArray(e.attendees) ? e.attendees.length : 0,
    bodyPreview: typeof e.bodyPreview === 'string' ? truncate(e.bodyPreview, 300) : null,
    webLink: e.webLink || null
  }
}

function parseTimeArg(v, key) {
  if (typeof v === 'string' && v.trim()) {
    const d = new Date(v.trim())
    if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date/time for "' + key + '": ' + v)
    return d
  }
  if (v && typeof v === 'object' && typeof v.dateTime === 'string') {
    const d = new Date(v.dateTime)
    if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date/time for "' + key + '": ' + v.dateTime)
    return d
  }
  throw new Error('Missing required date/time argument "' + key + '" (use ISO 8601, e.g. 2026-01-15T09:00:00Z).')
}

function eventTime(v, tzDefault) {
  if (v && typeof v === 'object' && typeof v.dateTime === 'string' && v.dateTime.trim()) {
    return { dateTime: v.dateTime.trim(), timeZone: (typeof v.timeZone === 'string' && v.timeZone) || tzDefault || 'UTC' }
  }
  if (typeof v !== 'string' || !v.trim()) throw new Error('Missing required date/time (ISO 8601).')
  const s = v.trim()
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) throw new Error('Invalid ISO 8601 date/time "' + s + '".')
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) return { dateTime: d.toISOString(), timeZone: 'UTC' }
  return { dateTime: s.replace(/\s+/, 'T'), timeZone: tzDefault || 'UTC' }
}

async function listEvents(a) {
  const c = cfg()
  const startRaw = a.start !== undefined ? a.start : (a.startDateTime !== undefined ? a.startDateTime : a.from)
  const endRaw = a.end !== undefined ? a.end : (a.endDateTime !== undefined ? a.endDateTime : a.to)
  const now = new Date()
  const start = startRaw === undefined ? now : parseTimeArg(startRaw, 'start')
  const end = endRaw === undefined ? new Date(start.getTime() + 7 * 24 * 3600 * 1000) : parseTimeArg(endRaw, 'end')
  if (end.getTime() <= start.getTime()) throw new Error('"end" must be after "start".')
  const top = optInt(a, 'top', 20, 1, 100)
  const data = await graphRequest(c, 'GET', '/me/calendarView', {
    query: {
      startDateTime: start.toISOString(),
      endDateTime: end.toISOString(),
      $top: top,
      $select: 'id,subject,start,end,isAllDay,location,organizer,attendees,bodyPreview,webLink',
      $orderby: 'start/dateTime asc'
    }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  const result = { start: start.toISOString(), end: end.toISOString(), count: list.length, events: list.map(mapEvent) }
  if (data && data['@odata.nextLink']) result.next_link = data['@odata.nextLink']
  return result
}

async function createEvent(a) {
  const c = cfg()
  const subject = needString(a, 'subject')
  const tzDefault = optString(a, 'timeZone')
  const start = eventTime(a.start, tzDefault)
  const end = eventTime(a.end, tzDefault)
  const message = { subject, start, end }
  const location = optString(a, 'location')
  if (location) message.location = { displayName: location }
  const bodyText = optString(a, 'body')
  if (bodyText !== undefined) message.body = { contentType: 'Text', content: bodyText }
  const attendees = parseAddresses(a.attendees, 'attendees')
  if (attendees.length) message.attendees = attendees.map((address) => ({ emailAddress: { address }, type: 'required' }))
  const online = optBool(a, 'isOnlineMeeting')
  if (online !== undefined) message.isOnlineMeeting = online
  const created = await graphRequest(c, 'POST', '/me/events', { body: message })
  const out = mapEvent(created)
  if (created && created.onlineMeetingUrl) out.onlineMeetingUrl = created.onlineMeetingUrl
  return out
}

function mapDriveItem(i) {
  const kind = i.folder ? 'folder' : i.file ? 'file' : 'other'
  return {
    id: i.id,
    name: i.name,
    type: kind,
    mimeType: i.file && i.file.mimeType ? i.file.mimeType : null,
    size: i.size,
    childCount: i.folder && i.folder.childCount !== undefined ? i.folder.childCount : undefined,
    webUrl: i.webUrl || null,
    lastModifiedDateTime: i.lastModifiedDateTime || null
  }
}

async function listDriveItems(a) {
  const c = cfg()
  const folderRaw = optString(a, 'folder') || optString(a, 'path') || ''
  const top = optInt(a, 'top', 25, 1, 200)
  let endpoint
  let folderLabel = '/'
  if (!folderRaw || folderRaw === '/') {
    endpoint = '/me/drive/root/children'
  } else {
    const enc = encodeGraphPath(folderRaw)
    endpoint = '/me/drive/root:/' + enc + ':/children'
    folderLabel = '/' + folderRaw.replace(/^\/+|\/+$/g, '')
  }
  const data = await graphRequest(c, 'GET', endpoint, {
    query: { $top: top, $select: 'id,name,size,folder,file,webUrl,lastModifiedDateTime' }
  })
  const list = data && Array.isArray(data.value) ? data.value : []
  const result = { folder: folderLabel, count: list.length, items: list.map(mapDriveItem) }
  if (data && data['@odata.nextLink']) result.next_link = data['@odata.nextLink']
  return result
}

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.log', '.ini', '.cfg', '.conf', '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java', '.sh', '.sql'])
const TEXT_MIME_RE = /^(text\/|[^;]*(json|xml|x-csv|csv|javascript|yaml))/i

async function readDriveText(a) {
  const c = cfg()
  const idArg = optString(a, 'id')
  const pathArg = optString(a, 'path')
  if (!idArg && !pathArg) throw new Error('Provide either "path" (file path in OneDrive) or "id" (drive item id).')
  if (idArg && pathArg) throw new Error('Provide either "path" or "id", not both.')
  const cap = optInt(a, 'maxBytes', DRIVE_TEXT_DEFAULT_CAP, 1024, DRIVE_TEXT_MAX_CAP)
  let metaEndpoint, contentEndpoint, label
  if (idArg) {
    const enc = encodeURIComponent(idArg)
    metaEndpoint = '/me/drive/items/' + enc
    contentEndpoint = '/me/drive/items/' + enc + '/content'
    label = idArg
  } else {
    const enc = encodeGraphPath(pathArg)
    metaEndpoint = '/me/drive/root:/' + enc
    contentEndpoint = '/me/drive/root:/' + enc + ':/content'
    label = pathArg
  }
  const meta = await graphRequest(c, 'GET', metaEndpoint, { query: { $select: 'id,name,size,file,folder,webUrl,lastModifiedDateTime' } })
  if (!meta || typeof meta !== 'object') throw new Error('Unexpected metadata response for ' + label + '.')
  if (meta.folder) throw new Error('"' + (meta.name || label) + '" is a folder, not a text file. Use list_drive_items to browse it.')
  if (!meta.file) throw new Error('"' + (meta.name || label) + '" is not a file.')
  const name = meta.name || path.basename(label)
  const mime = meta.file.mimeType || ''
  const ext = path.extname(name).toLowerCase()
  if (!TEXT_EXTENSIONS.has(ext) && !TEXT_MIME_RE.test(mime)) {
    throw new Error('Unsupported file type for read_drive_text: ' + (mime || ext || 'unknown') + '. Only text, CSV, JSON, XML, Markdown and similar text files can be read.')
  }
  const size = Number(meta.size)
  if (Number.isFinite(size) && size > cap) throw new Error('File "' + name + '" is too large (' + size + ' bytes; cap is ' + cap + ' bytes).')
  const dl = await graphDownloadText(c, contentEndpoint, cap)
  return {
    id: meta.id,
    name,
    path: pathArg ? '/' + pathArg.replace(/^\/+|\/+$/g, '') : name,
    mimeType: mime || null,
    size: Number.isFinite(size) ? size : dl.bytes,
    webUrl: meta.webUrl || null,
    lastModifiedDateTime: meta.lastModifiedDateTime || null,
    content: dl.text,
    truncated: dl.truncated
  }
}

// ------------------------------------------------------------------ schemas
const topSchema = (def, max, desc) => ({ type: 'integer', minimum: 1, maximum: max || 100, description: (desc || 'Maximum number of items to return.') + ' (default ' + def + ').' })

const TOOLS = [
  {
    name: 'auth_status',
    description: 'Check whether Office 365 is configured, whether a cached sign-in exists, and when the access token expires.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sign_in_start',
    description: 'Start Microsoft device-code sign-in. Returns a verification URL and user code; approve it in a browser, then call sign_in_complete. Does not wait for approval.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sign_in_complete',
    description: 'Check the pending Microsoft device-code sign-in once. Saves tokens when approved; returns pending_sign_in while waiting (call again after a few seconds).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'sign_out',
    description: 'Sign out of Office 365 by deleting the cached token file on this Mac.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'list_mail',
    description: 'List recent messages in a mail folder (newest first). Supports OData search or filter.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Well-known folder name (inbox, drafts, sentitems, deleteditems, archive) or folder id. Default inbox.' },
        top: topSchema(10, 100, 'Maximum number of messages to return.'),
        search: { type: 'string', description: 'OData $search query (e.g. "from:alice@example.com invoice"). Cannot be combined with filter.' },
        filter: { type: 'string', description: 'OData $filter expression (e.g. "isRead eq false"). Cannot be combined with search.' }
      }
    }
  },
  {
    name: 'read_mail',
    description: 'Read a single mail message by id. Returns subject, sender, recipients, date, body preview and body text.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Message id from list_mail.' }
      },
      required: ['id']
    }
  },
  {
    name: 'send_mail',
    description: 'Send an email as the signed-in user. SIDE EFFECT: this actually sends mail and saves a copy to Sent Items. Convert HTML bodyContentType only when you intend to send HTML.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Recipient email address(es). Comma-separated string or array.' },
        cc: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional CC email address(es).' },
        bcc: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional BCC email address(es).' },
        subject: { type: 'string', description: 'Subject line.' },
        body: { type: 'string', description: 'Message body.' },
        bodyContentType: { type: 'string', enum: ['Text', 'HTML'], description: 'Body content type (default Text).' },
        confirm: { type: 'boolean', description: 'Optional safety switch; set false to cancel without sending.' }
      },
      required: ['to', 'subject', 'body']
    }
  },
  {
    name: 'list_events',
    description: 'List calendar events in a time range from the signed-in user\'s calendar.',
    inputSchema: {
      type: 'object',
      properties: {
        start: { type: 'string', description: 'Start of the range (ISO 8601, e.g. 2026-01-15T00:00:00Z). Default now.' },
        end: { type: 'string', description: 'End of the range (ISO 8601). Default start + 7 days.' },
        top: topSchema(20, 100, 'Maximum number of events to return.')
      }
    }
  },
  {
    name: 'create_event',
    description: 'Create a calendar event on the signed-in user\'s calendar. Side effect: adds an event to the calendar.',
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'Event title.' },
        start: { type: 'string', description: 'Start time (ISO 8601).' },
        end: { type: 'string', description: 'End time (ISO 8601).' },
        timeZone: { type: 'string', description: 'Time zone for naive start/end values (default UTC).' },
        location: { type: 'string', description: 'Optional location name.' },
        body: { type: 'string', description: 'Optional event description (plain text).' },
        attendees: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], description: 'Optional attendee email addresses.' },
        isOnlineMeeting: { type: 'boolean', description: 'Create as a Teams online meeting.' }
      },
      required: ['subject', 'start', 'end']
    }
  },
  {
    name: 'list_drive_items',
    description: 'List files and folders in OneDrive, optionally inside a folder path.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Folder path relative to OneDrive root (default root).' },
        path: { type: 'string', description: 'Alias for folder.' },
        top: topSchema(25, 200, 'Maximum number of items to return.')
      }
    }
  },
  {
    name: 'read_drive_text',
    description: 'Download and return a text-like OneDrive file (text, CSV, JSON, XML, Markdown, logs, source code) up to a size cap.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to OneDrive root (e.g. "Documents/notes.txt").' },
        id: { type: 'string', description: 'Drive item id (alternative to path).' },
        maxBytes: { type: 'integer', minimum: 1024, maximum: DRIVE_TEXT_MAX_CAP, description: 'Size cap in bytes (default ' + DRIVE_TEXT_DEFAULT_CAP + ', max ' + DRIVE_TEXT_MAX_CAP + ').' }
      }
    }
  }
]

const HANDLERS = {
  auth_status: authStatus,
  sign_in_start: signInStart,
  sign_in_complete: signInComplete,
  sign_out: signOut,
  list_mail: listMail,
  read_mail: readMail,
  send_mail: sendMail,
  list_events: listEvents,
  create_event: createEvent,
  list_drive_items: listDriveItems,
  read_drive_text: readDriveText
}

// ------------------------------------------------------------------ JSON-RPC
function ok(id, result) { return { jsonrpc: '2.0', id, result } }
function err(id, code, message) { return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } } }
function send(obj) {
  try { process.stdout.write(JSON.stringify(obj) + '\n') } catch (e) { log('stdout write failed:', (e && e.message) || String(e)) }
}

async function handleMessage(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return err(null, -32600, 'Invalid Request')
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined
  const id = hasId ? msg.id : null
  const method = msg.method
  if (typeof method !== 'string') return err(hasId ? id : null, -32600, 'Invalid Request: method must be a string')
  if (!hasId) return null
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {}
  try {
    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : PROTOCOL_VERSION
      return ok(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: 'Office 365 connector tools (Microsoft Graph: mail, calendar, OneDrive). Run auth_status, then sign_in_start and sign_in_complete to sign in. send_mail and create_event have real side effects.'
      })
    }
    if (method === 'ping') return ok(id, {})
    if (method === 'tools/list') return ok(id, { tools: TOOLS })
    if (method === 'tools/call') {
      const name = params.name
      if (typeof name !== 'string' || !name) return err(id, -32602, 'Invalid params: tool name is required')
      const handler = Object.prototype.hasOwnProperty.call(HANDLERS, name) ? HANDLERS[name] : null
      if (!handler) return err(id, -32602, 'Unknown tool: ' + name)
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      try {
        const result = await handler(args)
        return ok(id, { content: [{ type: 'text', text: redact(JSON.stringify(result)) }] })
      } catch (e) {
        const msgText = redact((e && e.message) || String(e))
        return ok(id, { content: [{ type: 'text', text: msgText }], isError: true })
      }
    }
    return err(id, -32601, 'Method not found: ' + method)
  } catch (e) {
    return err(id, -32603, 'Internal error: ' + redact((e && e.message) || String(e)))
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let msg
  try {
    msg = JSON.parse(t)
  } catch {
    send(err(null, -32700, 'Parse error: invalid JSON'))
    return
  }
  handleMessage(msg).then(
    (res) => { if (res) send(res) },
    (e) => { send(err(msg && msg.id !== undefined ? msg.id : null, -32603, 'Internal error: ' + redact((e && e.message) || String(e)))) }
  )
})
rl.on('close', () => { /* in-flight responses still flush before the event loop empties */ })
process.on('uncaughtException', (e) => { log('uncaught exception:', (e && e.stack) || String(e)) })
process.on('unhandledRejection', (e) => { log('unhandled rejection:', (e && e.stack) || String(e)) })
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
