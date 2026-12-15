// Google OAuth + API core (Gmail / Calendar / Drive). Electron-free; fetch-based, base URLs overridable for tests.
import { createHash, randomBytes } from 'crypto'

export type GoogleKind = 'gmail' | 'calendar' | 'drive'
export const GOOGLE_KINDS: GoogleKind[] = ['gmail', 'calendar', 'drive']

export interface GoogleToken { accessToken: string; refreshToken: string; expiresAt: number; email?: string; scope?: string }
export type GoogleTokenStore = Partial<Record<GoogleKind, GoogleToken>>

export interface GoogleCreds { clientId: string; clientSecret: string }
export interface GoogleEndpoints { tokenUrl?: string; userinfoUrl?: string; gmailBase?: string; calendarBase?: string; driveBase?: string; revokeUrl?: string }

const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const DEFAULT_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const DEFAULT_GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1'
const DEFAULT_CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3'
const DEFAULT_DRIVE_BASE = 'https://www.googleapis.com/drive/v3'

export const GOOGLE_SCOPES: Record<GoogleKind, string[]> = {
  gmail: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.send'],
  calendar: ['openid', 'email', 'https://www.googleapis.com/auth/calendar'],
  drive: ['openid', 'email', 'https://www.googleapis.com/auth/drive.metadata.readonly']
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function buildAuthUrl(opts: { clientId: string; redirectUri: string; scope: string; state: string; codeChallenge: string }): string {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  u.searchParams.set('client_id', opts.clientId)
  u.searchParams.set('redirect_uri', opts.redirectUri)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('scope', opts.scope)
  u.searchParams.set('state', opts.state)
  u.searchParams.set('code_challenge', opts.codeChallenge)
  u.searchParams.set('code_challenge_method', 'S256')
  u.searchParams.set('access_type', 'offline')
  u.searchParams.set('prompt', 'consent')
  u.searchParams.set('include_granted_scopes', 'true')
  return u.toString()
}

interface TokenResponse { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }

async function postToken(url: string, form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() })
  const json = (await res.json().catch(() => ({}))) as TokenResponse
  if (!res.ok || json.error) throw new Error('Google token request failed: ' + (json.error_description || json.error || 'HTTP ' + res.status))
  return json
}

export async function exchangeCode(opts: { code: string; clientId: string; clientSecret: string; redirectUri: string; codeVerifier: string; tokenUrl?: string }): Promise<{ accessToken: string; refreshToken: string; expiresAt: number; scope?: string }> {
  const body = await postToken(opts.tokenUrl || DEFAULT_TOKEN_URL, {
    code: opts.code,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    redirect_uri: opts.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: opts.codeVerifier
  })
  if (!body.access_token) throw new Error('Google token response missing access_token')
  return { accessToken: body.access_token, refreshToken: body.refresh_token || '', expiresAt: Date.now() + (body.expires_in || 3600) * 1000, scope: body.scope }
}

export async function refreshAccessToken(opts: { refreshToken: string; clientId: string; clientSecret: string; tokenUrl?: string }): Promise<{ accessToken: string; expiresAt: number }> {
  const body = await postToken(opts.tokenUrl || DEFAULT_TOKEN_URL, {
    refresh_token: opts.refreshToken,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    grant_type: 'refresh_token'
  })
  if (!body.access_token) throw new Error('Google refresh response missing access_token')
  return { accessToken: body.access_token, expiresAt: Date.now() + (body.expires_in || 3600) * 1000 }
}

export async function revokeToken(refreshTokenOrAccess: string, url = 'https://oauth2.googleapis.com/revoke'): Promise<void> {
  try { await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refreshTokenOrAccess }).toString() }) } catch { /* best effort */ }
}

export async function fetchUserEmail(accessToken: string, userinfoUrl = DEFAULT_USERINFO_URL): Promise<string | undefined> {
  try {
    const res = await fetch(userinfoUrl, { headers: { authorization: 'Bearer ' + accessToken } })
    if (!res.ok) return undefined
    const json = (await res.json()) as { email?: string }
    return json.email
  } catch { return undefined }
}

/** Get a valid access token, refreshing when within 60s of expiry. save() persists mutations. */
export async function getAccessToken(kind: GoogleKind, store: GoogleTokenStore, save: (s: GoogleTokenStore) => void, creds: GoogleCreds, endpoints?: GoogleEndpoints): Promise<string> {
  const tok = store[kind]
  if (!tok) throw new Error('Google ' + kind + ' is not connected. Connect it in Settings > Plugins > Google connectors.')
  if (tok.accessToken && tok.expiresAt - Date.now() > 60000) return tok.accessToken
  if (!tok.refreshToken) throw new Error('Google ' + kind + ' session expired and no refresh token is available. Reconnect it in Settings.')
  const refreshed = await refreshAccessToken({ refreshToken: tok.refreshToken, clientId: creds.clientId, clientSecret: creds.clientSecret, tokenUrl: endpoints?.tokenUrl })
  tok.accessToken = refreshed.accessToken
  tok.expiresAt = refreshed.expiresAt
  save(store)
  return tok.accessToken
}

async function apiFetch(url: string, accessToken: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, headers: { authorization: 'Bearer ' + accessToken, ...(init?.headers || {}) } })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error('Google API HTTP ' + res.status + (text ? ' \u2014 ' + text.slice(0, 300) : ''))
  }
  return res
}

/** Run fn with a fresh token; on 401 refresh once and retry. */
async function withAuth<T>(kind: GoogleKind, store: GoogleTokenStore, save: (s: GoogleTokenStore) => void, creds: GoogleCreds, endpoints: GoogleEndpoints | undefined, fn: (token: string) => Promise<T>): Promise<T> {
  const token = await getAccessToken(kind, store, save, creds, endpoints)
  try { return await fn(token) }
  catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (!/HTTP 401/.test(msg)) throw e
    const tok = store[kind]
    if (!tok || !tok.refreshToken) throw e
    const refreshed = await refreshAccessToken({ refreshToken: tok.refreshToken, clientId: creds.clientId, clientSecret: creds.clientSecret, tokenUrl: endpoints?.tokenUrl })
    tok.accessToken = refreshed.accessToken
    tok.expiresAt = refreshed.expiresAt
    save(store)
    return fn(refreshed.accessToken)
  }
}

function b64urlDecode(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4))
  return Buffer.from(b64 + pad, 'base64').toString('utf8')
}

function findTextPart(payload: any): string {
  if (!payload) return ''
  if (payload.mimeType === 'text/plain' && payload.body && payload.body.data) return b64urlDecode(payload.body.data)
  for (const part of payload.parts || []) {
    const t = findTextPart(part)
    if (t) return t
  }
  return ''
}

function headerValue(headers: Array<{ name: string; value: string }> | undefined, name: string): string {
  const h = (headers || []).find((x) => x.name.toLowerCase() === name.toLowerCase())
  return h ? h.value : ''
}

function base64UrlEncode(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/[=]+$/, '')
}

// ------------------------------------------------------------------ Gmail
export class GmailClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.gmailBase || DEFAULT_GMAIL_BASE).replace(/\/$/, '') }

  async searchMessages(q: string, maxResults = 10): Promise<Array<{ id: string; threadId: string; from: string; subject: string; date: string; snippet: string }>> {
    return withAuth('gmail', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const listUrl = this.base() + '/users/me/messages?q=' + encodeURIComponent(q || '') + '&maxResults=' + Math.min(Math.max(maxResults, 1), 25)
      const listRes = await apiFetch(listUrl, token)
      const list = (await listRes.json()) as { messages?: Array<{ id: string; threadId: string }> }
      const out = []
      for (const m of (list.messages || []).slice(0, 10)) {
        const metaRes = await apiFetch(this.base() + '/users/me/messages/' + encodeURIComponent(m.id) + '?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date', token)
        const meta = (await metaRes.json()) as any
        const headers = meta.payload?.headers || []
        out.push({ id: m.id, threadId: m.threadId, from: headerValue(headers, 'From'), subject: headerValue(headers, 'Subject'), date: headerValue(headers, 'Date'), snippet: String(meta.snippet || '') })
      }
      return out
    })
  }

  async readMessage(id: string): Promise<{ headers: Record<string, string>; bodyText: string }> {
    return withAuth('gmail', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/users/me/messages/' + encodeURIComponent(id) + '?format=full', token)
      const msg = (await res.json()) as any
      const headers: Record<string, string> = {}
      for (const h of msg.payload?.headers || []) headers[h.name] = h.value
      const bodyText = findTextPart(msg.payload).slice(0, 500000)
      return { headers, bodyText: bodyText || String(msg.snippet || '') }
    })
  }

  private buildRaw(to: string, subject: string, body: string): string {
    const lines = ['To: ' + to, 'Subject: ' + subject, 'Content-Type: text/plain; charset="UTF-8"', '', body]
    return base64UrlEncode(lines.join('\r\n'))
  }

  async createDraft(input: { to: string; subject: string; body: string }): Promise<{ id: string }> {
    return withAuth('gmail', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/users/me/drafts', token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: { raw: this.buildRaw(input.to, input.subject, input.body) } }) })
      const j = (await res.json()) as any
      return { id: String(j.id || (j.message && j.message.id) || '') }
    })
  }

  async sendMessage(input: { to: string; subject: string; body: string }): Promise<{ id: string }> {
    return withAuth('gmail', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/users/me/messages/send', token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw: this.buildRaw(input.to, input.subject, input.body) }) })
      const j = (await res.json()) as any
      return { id: String(j.id || '') }
    })
  }
}

// ------------------------------------------------------------------ Calendar
export class CalendarClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.calendarBase || DEFAULT_CALENDAR_BASE).replace(/\/$/, '') }

  async listEvents(opts: { calendarId?: string; timeMin?: string; timeMax?: string; maxResults?: number } = {}): Promise<any[]> {
    return withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const cal = encodeURIComponent(opts.calendarId || 'primary')
      const params = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', maxResults: String(Math.min(Math.max(opts.maxResults || 20, 1), 100)) })
      params.set('timeMin', opts.timeMin || new Date().toISOString())
      if (opts.timeMax) params.set('timeMax', opts.timeMax)
      const res = await apiFetch(this.base() + '/calendars/' + cal + '/events?' + params.toString(), token)
      const j = (await res.json()) as any
      return (j.items || []).map((e: any) => ({ id: e.id, summary: e.summary || '', start: e.start, end: e.end, location: e.location || '', description: e.description || '', htmlLink: e.htmlLink || '' }))
    })
  }

  async getEvent(calendarId: string, eventId: string): Promise<any> {
    return withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/calendars/' + encodeURIComponent(calendarId || 'primary') + '/events/' + encodeURIComponent(eventId), token)
      return res.json()
    })
  }

  async createEvent(input: { calendarId?: string; summary: string; description?: string; start: string; end: string; location?: string }): Promise<{ id: string }> {
    return withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/calendars/' + encodeURIComponent(input.calendarId || 'primary') + '/events', token, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ summary: input.summary, description: input.description || '', location: input.location || '', start: { dateTime: input.start }, end: { dateTime: input.end } })
      })
      const j = (await res.json()) as any
      return { id: String(j.id || '') }
    })
  }

  async deleteEvent(calendarId: string, eventId: string): Promise<void> {
    await withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      await apiFetch(this.base() + '/calendars/' + encodeURIComponent(calendarId || 'primary') + '/events/' + encodeURIComponent(eventId), token, { method: 'DELETE' })
    })
  }
}

// ------------------------------------------------------------------ Drive
export class DriveClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.driveBase || DEFAULT_DRIVE_BASE).replace(/\/$/, '') }

  async listFiles(opts: { q?: string; pageSize?: number } = {}): Promise<any[]> {
    return withAuth('drive', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const params = new URLSearchParams({ fields: 'files(id,name,mimeType,modifiedTime,size)', pageSize: String(Math.min(Math.max(opts.pageSize || 20, 1), 100)) })
      if (opts.q) params.set('q', opts.q)
      const res = await apiFetch(this.base() + '/files?' + params.toString(), token)
      const j = (await res.json()) as any
      return (j.files || []).map((f: any) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, size: f.size }))
    })
  }

  async getFileMetadata(id: string): Promise<any> {
    return withAuth('drive', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/files/' + encodeURIComponent(id) + '?fields=id,name,mimeType,modifiedTime,size,webViewLink,exportLinks', token)
      return res.json()
    })
  }

  async readFileText(id: string): Promise<string> {
    return withAuth('drive', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const meta = await this.getFileMetadata(id)
      const mime = String(meta.mimeType || '')
      if (mime.startsWith('application/vnd.google-apps.document') || mime === 'application/vnd.google-apps.spreadsheet' || mime.startsWith('application/vnd.google-apps.presentation')) {
        const res = await apiFetch(this.base() + '/files/' + encodeURIComponent(id) + '/export?mimeType=' + encodeURIComponent('text/plain'), token)
        return (await res.text()).slice(0, 200000)
      }
      if (/^image\//.test(mime) || /^video\//.test(mime) || /^audio\//.test(mime) || /zip|pdf|octet-stream/.test(mime)) {
        throw new Error('Drive file ' + id + ' is binary (' + mime + '); read_file_text only supports text content')
      }
      const size = Number(meta.size || 0)
      if (size > 200000) throw new Error('Drive file ' + id + ' is ' + size + ' bytes, above the 200k text limit')
      const res = await apiFetch(this.base() + '/files/' + encodeURIComponent(id) + '?alt=media', token)
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.subarray(0, 8000).includes(0)) throw new Error('Drive file ' + id + ' looks binary; refusing to return it as text')
      return buf.toString('utf8').slice(0, 200000)
    })
  }
}
