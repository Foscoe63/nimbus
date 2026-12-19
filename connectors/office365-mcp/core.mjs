// Shared core for the bundled Office 365 MCP server: config, token cache, OAuth device flow, Graph client.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SERVER_NAME = 'nimbus-office365'
export const SERVER_VERSION = '2.0.0'
export const PROTOCOL_VERSION = '2024-11-05'
export const SCOPES = 'offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Contacts.Read Files.Read Files.ReadWrite Files.ReadWrite.All Sites.Read.All Chat.ReadWrite Chat.ReadBasic Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Send Notes.Read.All Tasks.ReadWrite'
export const DEFAULT_GRAPH_BASE = 'https://graph.microsoft.com/v1.0'
export const DEFAULT_AUTH_BASE = 'https://login.microsoftonline.com'
export const REQUEST_TIMEOUT_MS = 45000
export const REFRESH_SKEW_MS = 60000
export const TEXT_MAX_CHARS = 30000
export const DRIVE_TEXT_DEFAULT_CAP = 200000
export const DRIVE_TEXT_MAX_CAP = 1048576

export function log(...parts) {
  try { process.stderr.write('[office365-mcp] ' + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ') + '\n') } catch { /* ignore */ }
}

export function cfg() {
  const rawTenant = (process.env.OFFICE365_TENANT_ID || '').trim() || 'common'
  const clientId = (process.env.OFFICE365_CLIENT_ID || '').trim()
  const clientSecret = (process.env.OFFICE365_CLIENT_SECRET || '').trim()
  const graphBase = ((process.env.OFFICE365_GRAPH_BASE || '').trim() || DEFAULT_GRAPH_BASE).replace(/\/+$/, '')
  const authBase = ((process.env.OFFICE365_AUTH_BASE || '').trim() || DEFAULT_AUTH_BASE).replace(/\/+$/, '')
  const tokenPath = (process.env.NIMBUS_OFFICE365_TOKEN_PATH || '').trim() || path.join(os.homedir(), '.nimbus', 'connectors', 'office365-token.json')
  return { rawTenant, tenant: encodeURIComponent(rawTenant), clientId, clientSecret, graphBase, authBase, tokenPath, scopes: SCOPES }
}

export const MISSING_CLIENT_MSG =
  'Office 365 is not configured: set OFFICE365_CLIENT_ID (and optionally OFFICE365_TENANT_ID, default "common", and OFFICE365_CLIENT_SECRET) in the connector environment variables, then reconnect. ' +
  'The app registration in Microsoft Entra ID needs "Allow public client flows" enabled for device code sign-in, plus delegated permissions: ' + SCOPES + '.'
export const NOT_SIGNED_IN_MSG =
  'Not signed in to Office 365. Call sign_in_start, open the verification_uri in a browser, enter the user_code, then call sign_in_complete.'
export const RECONNECT_MSG =
  'To reconnect: call sign_in_start, open the returned verification_uri in a browser, enter the user_code, then call sign_in_complete. If Graph reports 403, ask a tenant admin to grant admin consent for the delegated permissions in the Entra app registration, then reconnect.'

let pendingSignIn = null

export function redact(text) {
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
export function readTokens(c) {
  try {
    const raw = fs.readFileSync(c.tokenPath, 'utf8')
    const j = JSON.parse(raw)
    return j && typeof j === 'object' ? j : null
  } catch { return null }
}

export function saveTokens(c, tokens) {
  const dir = path.dirname(c.tokenPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(c.tokenPath, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 })
  try { fs.chmodSync(c.tokenPath, 0o600) } catch { /* best effort */ }
}

export function clearTokens(c) {
  try { fs.rmSync(c.tokenPath, { force: true }) } catch { /* ignore */ }
}

// ------------------------------------------------------------------ JWT / base64 helpers
export function b64urlDecode(s) {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8')
}

export function parseJwt(token) {
  try {
    const parts = String(token || '').split('.')
    if (parts.length < 2) return null
    const payload = JSON.parse(b64urlDecode(parts[1]))
    return payload && typeof payload === 'object' ? payload : null
  } catch { return null }
}

export function jwtExpiryMs(token) {
  const p = parseJwt(token)
  if (!p) return null
  const exp = Number(p.exp)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null
}

export function accountFromJwt(token) {
  const p = parseJwt(token)
  if (!p) return null
  return p.preferred_username || p.upn || p.email || p.unique_name || p.name || p.sub || null
}

export function truncate(s, max) {
  if (typeof s !== 'string') return s === undefined || s === null ? null : s
  if (s.length <= max) return s
  return s.slice(0, max) + '\n… [truncated ' + (s.length - max) + ' chars]'
}

// ------------------------------------------------------------------ validation helpers
export function needString(args, key) {
  const v = args ? args[key] : undefined
  if (typeof v !== 'string' || !v.trim()) throw new Error('Missing required string argument "' + key + '".')
  return v.trim()
}

export function optString(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new Error('Argument "' + key + '" must be a string.')
  const t = v.trim()
  return t || undefined
}

export function optInt(args, key, def, min, max) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return def
  let n = NaN
  if (typeof v === 'number') n = v
  else if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) n = Number(v.trim())
  if (!Number.isInteger(n)) throw new Error('Argument "' + key + '" must be an integer.')
  if (n < min || n > max) throw new Error('Argument "' + key + '" must be between ' + min + ' and ' + max + '.')
  return n
}

export function needInt(args, key, min) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') throw new Error('Missing required integer argument "' + key + '".')
  return optInt(args, key, undefined, min, 2147483647)
}

export function optBool(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'boolean') return v
  if (v === 'true') return true
  if (v === 'false') return false
  throw new Error('Argument "' + key + '" must be a boolean.')
}

export function optEnum(args, key, values) {
  const v = optString(args, key)
  if (v === undefined) return undefined
  const low = v.toLowerCase()
  if (!values.includes(low)) throw new Error('Argument "' + key + '" must be one of: ' + values.join(', ') + '.')
  return low
}

export function optList(args, key) {
  const v = args ? args[key] : undefined
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean)
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.map((s) => s.trim()).filter(Boolean)
  throw new Error('Argument "' + key + '" must be an array of strings.')
}

export function encodeGraphPath(p) {
  const clean = String(p).replace(/^\/+|\/+$/g, '')
  if (!clean) throw new Error('Path must not be empty.')
  const segs = clean.split('/')
  for (const s of segs) {
    if (!s || s === '.' || s === '..') throw new Error('Invalid path: segments cannot be empty, "." or "..".')
  }
  return segs.map((s) => encodeURIComponent(s)).join('/')
}

export function buildQuery(query) {
  if (!query) return ''
  const usp = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue
    usp.set(k, String(v))
  }
  const s = usp.toString()
  return s ? '?' + s : ''
}

export function parseAddresses(v, key) {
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

export function toRecipients(list) {
  return list.map((address) => ({ emailAddress: { address } }))
}

export function emailsOf(list) {
  if (!Array.isArray(list)) return []
  return list.map((r) => (r && r.emailAddress ? { name: r.emailAddress.name || null, address: r.emailAddress.address || null } : null)).filter(Boolean)
}

export function emailOf(rec) {
  return rec && rec.emailAddress ? { name: rec.emailAddress.name || null, address: rec.emailAddress.address || null } : null
}

export function htmlToText(html) {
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

export function cancelledWrite(extra) {
  return { cancelled: true, reason: 'confirm was false; nothing was changed.', ...(extra || {}) }
}

// ------------------------------------------------------------------ OAuth
export async function httpFetch(url, init, label) {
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

export async function tokenRequest(c, form) {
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

export function tokensFromResponse(c, data, previous) {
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

export async function getAccessToken(c) {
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
export async function graphRequest(c, method, pathname, opts) {
  const options = opts || {}
  const token = await getAccessToken(c)
  const url = c.graphBase + pathname + buildQuery(options.query)
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/json', ...(options.headers || {}) }
  let body
  if (options.rawBody !== undefined) {
    headers['Content-Type'] = options.contentType || 'text/plain; charset=utf-8'
    body = options.rawBody
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const res = await httpFetch(url, { method: method || 'GET', headers, body }, 'Microsoft Graph request')
  const text = await res.text().catch(() => '')
  if (!res.ok) throw graphError(res.status, res.statusText, text)
  if (res.status === 204 || !text.trim()) return null
  if (options.returnRawText) return text
  try { return JSON.parse(text) } catch { return text }
}

function graphError(status, statusText, text) {
  let detail = text
  try {
    const j = JSON.parse(text)
    if (j && j.error) detail = j.error.message || j.error.code || text
  } catch { /* keep raw */ }
  detail = truncate(String(detail || statusText || 'request failed'), 600)
  let extra = ''
  if (status === 401) extra = ' — your Office 365 session expired or the token is invalid. Call sign_in_start, then sign_in_complete to reconnect.'
  else if (status === 403) extra = ' — permission denied. Check the Entra app registration delegated permissions (' + SCOPES + ') and admin consent, then reconnect with sign_in_start / sign_in_complete.'
  return new Error('Microsoft Graph ' + status + ' ' + (statusText || '') + ': ' + detail + extra)
}

export async function graphDownloadBuffer(c, pathname, opts) {
  const options = opts || {}
  const token = await getAccessToken(c)
  const url = c.graphBase + pathname + buildQuery(options.query)
  const res = await httpFetch(url, { method: 'GET', headers: { Authorization: 'Bearer ' + token, ...(options.headers || {}) } }, 'Microsoft Graph download')
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw graphError(res.status, res.statusText, text)
  }
  const capBytes = options.capBytes
  const len = Number(res.headers.get('content-length'))
  if (capBytes && Number.isFinite(len) && len > capBytes) throw new Error('File is too large to read (' + len + ' bytes exceeds the ' + capBytes + '-byte cap).')
  const buf = Buffer.from(await res.arrayBuffer())
  if (capBytes && buf.length > capBytes) throw new Error('File is too large to read (' + buf.length + ' bytes exceeds the ' + capBytes + '-byte cap).')
  return { buffer: buf, contentType: res.headers.get('content-type') || '' }
}

export async function graphDownloadText(c, pathname, capBytes, opts) {
  const dl = await graphDownloadBuffer(c, pathname, opts)
  const buf = dl.buffer
  const truncated = buf.length > capBytes
  const text = buf.subarray(0, Math.min(buf.length, capBytes)).toString('utf8')
  return { text, bytes: buf.length, truncated, contentType: dl.contentType }
}

export function maskClientId(id) {
  if (!id) return null
  if (id.length <= 8) return id.slice(0, 2) + '…'
  return id.slice(0, 4) + '…' + id.slice(-4)
}

// ------------------------------------------------------------------ auth tools
export async function authStatus() {
  const c = cfg()
  const tokens = readTokens(c)
  const exp = tokens ? Number(tokens.expires_at) : NaN
  const now = Date.now()
  const signedIn = Boolean(tokens && tokens.access_token)
  const expired = signedIn ? (Number.isFinite(exp) ? exp <= now : false) : false
  const pending = pendingSignIn && pendingSignIn.expiresAt > now ? { user_code: pendingSignIn.userCode, verification_uri: pendingSignIn.verificationUri, expires_at: new Date(pendingSignIn.expiresAt).toISOString() } : null
  const healthStatus = !c.clientId ? 'unconfigured' : !signedIn ? 'not_signed_in' : expired && !(tokens && tokens.refresh_token) ? 'expired' : 'signed_in'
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
    health: {
      status: healthStatus,
      ok: healthStatus === 'signed_in',
      can_refresh: Boolean(tokens && tokens.refresh_token),
      domains: ['mail', 'calendar', 'contacts', 'teams', 'sharepoint-onedrive', 'excel', 'word-powerpoint-onenote', 'planner']
    },
    reconnect_steps: ['sign_in_start', 'open verification_uri and enter user_code', 'sign_in_complete'],
    hint: !c.clientId ? MISSING_CLIENT_MSG : !signedIn ? NOT_SIGNED_IN_MSG : 'Signed in. Tokens refresh automatically when they expire.'
  }
}

export async function signInStart() {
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

export async function signInComplete() {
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

export async function signOut() {
  const c = cfg()
  pendingSignIn = null
  const existed = fs.existsSync(c.tokenPath)
  clearTokens(c)
  return { signed_out: true, removed_token_cache: existed, token_path: c.tokenPath }
}

export function authTools() {
  return [
    {
      name: 'auth_status',
      description: 'Check whether Office 365 is configured, whether a cached sign-in exists, and when the access token expires. Includes health/reconnect guidance.',
      inputSchema: { type: 'object', properties: {} },
      run: () => authStatus()
    },
    {
      name: 'sign_in_start',
      description: 'Start Microsoft device-code sign-in. Returns a verification URL and user code; approve it in a browser, then call sign_in_complete. Does not wait for approval.',
      inputSchema: { type: 'object', properties: {} },
      run: () => signInStart()
    },
    {
      name: 'sign_in_complete',
      description: 'Check the pending Microsoft device-code sign-in once. Saves tokens when approved; returns pending_sign_in while waiting (call again after a few seconds).',
      inputSchema: { type: 'object', properties: {} },
      run: () => signInComplete()
    },
    {
      name: 'sign_out',
      description: 'Sign out of Office 365 by deleting the cached token file on this Mac.',
      inputSchema: { type: 'object', properties: {} },
      run: () => signOut()
    }
  ]
}
