// Google OAuth + API core (Gmail / Calendar / Sheets / Docs / Drive).
// Ported from GrizzyBot's direct-Google path: ONE unified credential for all
// five services, a fixed loopback redirect (http://127.0.0.1:8765), unioned
// scopes preserved across re-sign-ins, and the same request-parsing rules
// (Gmail drafts, calendar read windows, calendar event drafts, sheet refs)
// so a Google client already registered for GrizzyBot works here unchanged.
// Electron-free; fetch-based, base URLs overridable for tests.
import { createHash, randomBytes } from 'crypto'

export type GoogleKind = 'gmail' | 'calendar' | 'sheets' | 'docs' | 'drive'
export const GOOGLE_KINDS: GoogleKind[] = ['gmail', 'calendar', 'sheets', 'docs', 'drive']

/** Fixed port so `redirect_uri` is stable and can be registered once in Google Cloud Console. No trailing slash. */
export const LOOPBACK_PORT = 8765
export const LOOPBACK_REDIRECT_URI = 'http://127.0.0.1:8765'

export const GOOGLE_SETUP_GUIDE: Array<{ title: string; body: string; linkTitle?: string; linkUrl?: string }> = [
  {
    title: 'Open Google Cloud Console',
    body: 'Sign in with the Google account that owns Gmail / Calendar. Create a project (or pick an existing one) — one project can cover every Google app in Nimbus.',
    linkTitle: 'console.cloud.google.com',
    linkUrl: 'https://console.cloud.google.com/'
  },
  {
    title: 'Enable the APIs you need',
    body: 'APIs & Services → Library. Enable Gmail API, Google Calendar API, Google Sheets API, Google Docs API, and Google Drive API (skip any you do not use).',
    linkTitle: 'API Library',
    linkUrl: 'https://console.cloud.google.com/apis/library'
  },
  {
    title: 'Configure the OAuth consent screen',
    body: 'APIs & Services → OAuth consent screen. User type: External (or Internal for Workspace-only). App name: Nimbus. Add your Google account under Test users while the app is in Testing. Scopes can stay default for now — Nimbus requests them at sign-in.',
    linkTitle: 'Consent screen',
    linkUrl: 'https://console.cloud.google.com/apis/credentials/consent'
  },
  {
    title: 'Create OAuth client + redirect URI',
    body: 'Credentials → Create credentials → OAuth client ID. Prefer Desktop app. Then open the client → Authorized redirect URIs → Add URI and paste exactly: http://127.0.0.1:8765 (no trailing slash). Save.',
    linkTitle: 'Create credentials',
    linkUrl: 'https://console.cloud.google.com/apis/credentials'
  },
  {
    title: 'Copy Client ID and Client Secret',
    body: 'Paste Client ID + Client secret into Nimbus Settings → Plugins → Google connectors. Save, then Sign in with Google. One sign-in unlocks Gmail, Calendar, Sheets, Docs, and Drive. Error 400 redirect_uri_mismatch means http://127.0.0.1:8765 is missing from that client’s Authorized redirect URIs.',
  }
]

export interface GoogleToken { accessToken: string; refreshToken: string; expiresAt: number; email?: string; scope?: string }
/** Unified store: one credential for every Google service. Legacy per-kind fields are still read (and migrated) for old token files. */
export type GoogleTokenStore = { credential?: GoogleToken } & Partial<Record<GoogleKind, GoogleToken>>

export interface GoogleCreds { clientId: string; clientSecret: string }
export interface GoogleEndpoints { tokenUrl?: string; userinfoUrl?: string; gmailBase?: string; calendarBase?: string; driveBase?: string; sheetsBase?: string; docsBase?: string; uploadBase?: string; revokeUrl?: string }

const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const DEFAULT_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const DEFAULT_GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1'
const DEFAULT_CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3'
const DEFAULT_DRIVE_BASE = 'https://www.googleapis.com/drive/v3'
const DEFAULT_SHEETS_BASE = 'https://sheets.googleapis.com/v4'
const DEFAULT_DOCS_BASE = 'https://docs.googleapis.com/v1'
const DEFAULT_UPLOAD_BASE = 'https://www.googleapis.com'

const KIND_SCOPES: Record<GoogleKind, string[]> = {
  gmail: ['https://www.googleapis.com/auth/gmail.modify'],
  calendar: ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/calendar.events'],
  sheets: ['https://www.googleapis.com/auth/spreadsheets'],
  docs: ['https://www.googleapis.com/auth/documents'],
  drive: ['https://www.googleapis.com/auth/drive']
}

/** Union of scopes for the given services, openid/email/profile first. Deduped, order preserved (same as GrizzyBot). */
export function scopesFor(kinds: GoogleKind[]): string[] {
  const out: string[] = ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile']
  for (const kind of kinds) {
    for (const scope of KIND_SCOPES[kind] || []) if (!out.includes(scope)) out.push(scope)
  }
  return out
}

export const GOOGLE_SCOPES: Record<GoogleKind, string[]> = {
  gmail: scopesFor(['gmail']),
  calendar: scopesFor(['calendar']),
  sheets: scopesFor(['sheets']),
  docs: scopesFor(['docs']),
  drive: scopesFor(['drive'])
}

function grantedScopes(cred: GoogleToken): Set<string> {
  const granted = new Set(String(cred.scope || '').split(/\s+/).filter(Boolean))
  // Legacy Nimbus tokens asked for the shorthand `email`/`profile` scopes.
  if (granted.has('email')) granted.add('https://www.googleapis.com/auth/userinfo.email')
  if (granted.has('profile')) granted.add('https://www.googleapis.com/auth/userinfo.profile')
  return granted
}

/** Identity scopes that never gate an API call: openid (exempt in GrizzyBot too) and userinfo.profile, which Nimbus never reads — legacy tokens granted only `email`. */
const SCOPE_EXEMPT = new Set(['openid', 'https://www.googleapis.com/auth/userinfo.profile'])

/** True when the credential's granted scopes cover everything `needed`. */
export function coversScopes(cred: GoogleToken, needed: string[]): boolean {
  const granted = grantedScopes(cred)
  return needed.every((scope) => SCOPE_EXEMPT.has(scope) || granted.has(scope))
}

function normalizeToken(raw: any): GoogleToken | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const scope = Array.isArray(raw.scope) ? raw.scope.join(' ') : raw.scope
  return {
    accessToken: String(raw.accessToken || raw.access || ''),
    refreshToken: String(raw.refreshToken || raw.refresh || ''),
    expiresAt: Number(raw.expiresAt || raw.expires || 0),
    email: raw.email ? String(raw.email) : undefined,
    scope: scope ? String(scope) : undefined
  }
}

/** The single live credential: the unified one, or (pre-migration) the first legacy per-kind token. */
export function credentialOf(store: GoogleTokenStore): GoogleToken | undefined {
  if (!store) return undefined
  if (store.credential) return store.credential
  for (const kind of GOOGLE_KINDS) {
    const tok = (store as any)[kind] as GoogleToken | undefined
    if (tok && (tok.refreshToken || tok.accessToken)) return tok
  }
  return undefined
}

export function setCredential(store: GoogleTokenStore, cred: GoogleToken): void {
  store.credential = cred
  for (const kind of GOOGLE_KINDS) delete (store as any)[kind]
}

/** Convert an old per-kind token file (`{gmail:{…},calendar:{…}}`) to the unified shape. Picks the first token with a refresh token; its scopes stay as granted, so services it never consented to report "not connected" until the next sign-in. */
export function migrateLegacyTokenStore(raw: unknown): GoogleTokenStore {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as any
  const unified = normalizeToken(r.credential)
  if (unified && (unified.refreshToken || unified.accessToken)) return { credential: unified }
  for (const kind of GOOGLE_KINDS) {
    const tok = normalizeToken(r[kind])
    if (tok && tok.refreshToken) return { credential: tok }
  }
  return {}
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
  return u.toString()
}

interface TokenResponse { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }

/** Parse a token response, keeping the previous refresh token when Google omits a new one. Expiry is skewed 60s early. */
export function parseTokenResponse(json: TokenResponse, existingRefresh = '', now = Date.now()): { accessToken: string; refreshToken: string; expiresAt: number; scope?: string } {
  if (!json.access_token) throw new Error('Google token response missing access_token')
  const expiresIn = Number(json.expires_in || 3600)
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || existingRefresh || '',
    expiresAt: now + Math.max(expiresIn - 60, 0) * 1000,
    scope: json.scope
  }
}

async function postToken(url: string, form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() })
  const json = (await res.json().catch(() => ({}))) as TokenResponse
  if (!res.ok || json.error) {
    const detail = json.error_description || json.error || ('HTTP ' + res.status)
    if (/redirect_uri/.test(detail)) {
      throw new Error(`Google rejected the redirect URI. In Cloud Console → your OAuth client → Authorized redirect URIs, add exactly ${LOOPBACK_REDIRECT_URI} (no trailing slash), Save, wait ~1 minute, try again. (${detail})`)
    }
    if (json.error === 'invalid_client' || /client secret is invalid/i.test(detail)) {
      throw new Error('Google rejected the Client ID / Client Secret pair — the provided client secret is invalid for this Client ID. In Cloud Console → Credentials, open the SAME OAuth client and re-copy both its Client ID and Client Secret exactly (an old or regenerated secret stops working), paste them in Settings → Plugins → Google connectors, then try again.')
    }
    throw new Error('Google token request failed: ' + detail)
  }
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
  return parseTokenResponse(body)
}

export async function refreshAccessToken(opts: { refreshToken: string; clientId: string; clientSecret: string; tokenUrl?: string }): Promise<{ accessToken: string; expiresAt: number }> {
  const body = await postToken(opts.tokenUrl || DEFAULT_TOKEN_URL, {
    refresh_token: opts.refreshToken,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    grant_type: 'refresh_token'
  })
  const parsed = parseTokenResponse(body, opts.refreshToken)
  return { accessToken: parsed.accessToken, expiresAt: parsed.expiresAt }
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

/** Get a valid access token for a service, refreshing when within 60s of expiry. save() persists mutations. */
export async function getAccessToken(kind: GoogleKind, store: GoogleTokenStore, save: (s: GoogleTokenStore) => void, creds: GoogleCreds, endpoints?: GoogleEndpoints): Promise<string> {
  const cred = credentialOf(store)
  if (!cred || (!cred.refreshToken && !cred.accessToken)) {
    throw new Error('Google is not connected. Sign in with Google in Settings → Plugins → Google connectors.')
  }
  if (cred.scope && !coversScopes(cred, scopesFor([kind]))) {
    const granted = grantedScopes(cred)
    const missing = scopesFor([kind]).filter((s) => !SCOPE_EXEMPT.has(s) && !granted.has(s))
    throw new Error(`Google sign-in is missing a required scope (${missing.join(', ')}) — reconnect from Settings → Plugins (Sign in with Google) to re-consent.`)
  }
  if (cred.accessToken && cred.expiresAt - Date.now() > 60000) return cred.accessToken
  if (!cred.refreshToken) throw new Error('Google session expired and no refresh token is available. Reconnect it in Settings.')
  const refreshed = await refreshAccessToken({ refreshToken: cred.refreshToken, clientId: creds.clientId, clientSecret: creds.clientSecret, tokenUrl: endpoints?.tokenUrl })
  cred.accessToken = refreshed.accessToken
  cred.expiresAt = refreshed.expiresAt
  setCredential(store, cred)
  save(store)
  return cred.accessToken
}

function collapseWhitespace(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(' ')
}

function firstUrl(text: string): string | undefined {
  for (const token of text.split(/\s+/)) {
    const trimmed = token.replace(/^["'<>(),.;]+/, '').replace(/["'<>(),.;]+$/, '')
    if (trimmed.startsWith('https://')) return trimmed
  }
  return undefined
}

/** Human-readable failure for a Google API error body (ported from GrizzyBot's PluginClient.apiErrorMessage). 401 vs 403 need opposite fixes, so they never share a hint. */
export function apiErrorMessage(status: number, bodyText: string): string {
  let message = collapseWhitespace(bodyText)
  const reasons: string[] = []
  try {
    const json = JSON.parse(bodyText) as any
    const error = json?.error && typeof json.error === 'object' ? json.error : undefined
    if (typeof json?.error_description === 'string') message = json.error_description
    else if (typeof json?.error === 'string') message = json.error
    else if (typeof error?.message === 'string') message = error.message
    if (typeof error?.status === 'string') reasons.push(error.status)
    for (const entry of Array.isArray(error?.errors) ? error.errors : []) if (typeof entry?.reason === 'string') reasons.push(entry.reason)
    for (const entry of Array.isArray(error?.details) ? error.details : []) if (typeof entry?.reason === 'string') reasons.push(entry.reason)
  } catch { /* keep collapsed raw text */ }
  const matches = (needle: string): boolean => reasons.some((r) => r.toLowerCase() === needle.toLowerCase())
  const says = (needle: string): boolean => message.toLowerCase().includes(needle.toLowerCase())
  let hint = ''
  if (status === 401) {
    hint = 'Google sign-in expired — reconnect from Plugins (Sign in with Google).'
  } else if (status === 403 && (matches('accessNotConfigured') || says('has not been used in project') || says('is disabled'))) {
    const enable = firstUrl(message)
    hint = 'That API is not enabled for your Google Cloud project.' + (enable ? ` Enable it here: ${enable}` : '') + ' Enable it, wait ~30s, then retry — you do not need to sign in again.'
  } else if (status === 403 && (matches('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || matches('insufficientPermission') || says('insufficient authentication scopes'))) {
    hint = 'This sign-in is missing a required scope — reconnect from Plugins (Sign in with Google) to re-consent.'
  } else if (status === 429 || (status === 403 && (matches('rateLimitExceeded') || matches('userRateLimitExceeded')))) {
    hint = 'Rate limited by Google — wait a moment and retry.'
  } else if (status === 403) {
    hint = 'Access denied by Google.'
  }
  const detail = collapseWhitespace(message)
  return `Google API HTTP ${status}` + (hint ? ` ${hint}` : '') + (detail ? `: ${detail.slice(0, 300)}` : '')
}

async function apiFetch(url: string, accessToken: string, init?: RequestInit, allowStatuses: number[] = []): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { authorization: 'Bearer ' + accessToken, ...(init?.headers || {}) } })
  if (!res.ok && !allowStatuses.includes(res.status)) {
    const text = await res.text().catch(() => '')
    throw new Error(apiErrorMessage(res.status, text))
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
    const cred = credentialOf(store)
    if (!cred || !cred.refreshToken) throw e
    const refreshed = await refreshAccessToken({ refreshToken: cred.refreshToken, clientId: creds.clientId, clientSecret: creds.clientSecret, tokenUrl: endpoints?.tokenUrl })
    cred.accessToken = refreshed.accessToken
    cred.expiresAt = refreshed.expiresAt
    setCredential(store, cred)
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

// ------------------------------------------------------------------ shared body parsing (GrizzyBot GoogleRequests.fields)
/** Shared shape: JSON object, `key: value` lines, or plain prose. Prose becomes the remainder (the body text). */
export function parseFields(raw: string): { fields: Record<string, string>; remainder: string } {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return { fields: {}, remainder: '' }
  try {
    const object = JSON.parse(trimmed)
    if (object && typeof object === 'object' && !Array.isArray(object)) {
      const out: Record<string, string> = {}
      for (const [key, value] of Object.entries(object)) {
        const normalized = key.toLowerCase().replace(/-/g, '_')
        if (typeof value === 'string') out[normalized] = value
        else if (typeof value === 'number' || typeof value === 'boolean') out[normalized] = String(value)
        else if (Array.isArray(value)) out[normalized] = value.filter((v) => typeof v === 'string').join(', ')
      }
      return { fields: out, remainder: '' }
    }
  } catch { /* fall through to key: value lines */ }
  const out: Record<string, string> = {}
  const lines = trimmed.split('\n')
  let consumed = 0
  for (const line of lines) {
    const text = line.trim()
    if (!text) { consumed += 1; break }
    const separator = text.indexOf(':')
    if (separator < 0) break
    const key = text.slice(0, separator).trim().toLowerCase().replace(/-/g, '_')
    if (!key || !/^[a-z_]+$/.test(key)) break
    out[key] = text.slice(separator + 1).trim()
    consumed += 1
  }
  if (!Object.keys(out).length) return { fields: {}, remainder: trimmed }
  return { fields: out, remainder: lines.slice(consumed).join('\n').trim() }
}

function splitAddresses(value: string | string[] | undefined): string[] {
  if (!value) return []
  const parts = Array.isArray(value) ? value : value.split(/[,;]/)
  return parts.map((p) => String(p).trim()).filter(Boolean)
}

// ------------------------------------------------------------------ Gmail (GrizzyBot GmailDraft)
export interface GmailDraft { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string; isHTML: boolean }

/** Validate + normalize an outgoing message. Accepts structured args, or a free-form body (JSON / `key: value` lines / prose) with the subject in `title`. Refuses — with GrizzyBot's exact wording — rather than sending nowhere. */
export function parseGmailDraft(input: { title?: string; subject?: string; to?: string | string[]; cc?: string | string[]; bcc?: string | string[]; body?: string | string[]; html?: string | boolean }): GmailDraft {
  const rawBody = Array.isArray(input.body) ? input.body.join('\n') : String(input.body || '')
  const { fields, remainder } = rawBody.trim() ? parseFields(rawBody) : { fields: {} as Record<string, string>, remainder: '' }
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) if (fields[key] !== undefined && fields[key] !== '') return fields[key]
    return undefined
  }
  const to = [...splitAddresses(input.to), ...splitAddresses(pick('to', 'recipient', 'recipients'))]
  const cc = [...splitAddresses(input.cc), ...splitAddresses(pick('cc'))]
  const bcc = [...splitAddresses(input.bcc), ...splitAddresses(pick('bcc'))]
  if (!to.length) {
    throw new Error('No recipient — nothing was sent. Pass `to` (e.g. "a@b.com"), or a `to:` line / {"to":"a@b.com","body":"…"} JSON body.')
  }
  for (const address of [...to, ...cc, ...bcc]) {
    if (!address.includes('@')) throw new Error(`${address} is not an email address — nothing was sent.`)
  }
  const subject = (input.subject || pick('subject') || input.title || '').trim()
  const htmlValue = input.html === true ? 'html' : typeof input.html === 'string' && input.html ? input.html : pick('html')
  const bodyText = htmlValue || pick('body', 'text', 'message') || remainder
  if (!bodyText) throw new Error('The message has no body — nothing was sent.')
  return { to, cc, bcc, subject, body: bodyText, isHTML: Boolean(htmlValue) }
}

function encodedHeader(raw: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/[^\x00-\x7F]/.test(raw)) return raw
  return `=?UTF-8?B?${Buffer.from(raw, 'utf8').toString('base64')}?=`
}

/** RFC 2822, base64url encoded, which is what `users.messages.send` takes. Non-ASCII subjects are encoded-word wrapped so accents survive. */
export function buildRawMessage(draft: GmailDraft): string {
  const headers = [`To: ${draft.to.join(', ')}`]
  if (draft.cc.length) headers.push(`Cc: ${draft.cc.join(', ')}`)
  if (draft.bcc.length) headers.push(`Bcc: ${draft.bcc.join(', ')}`)
  headers.push(`Subject: ${encodedHeader(draft.subject)}`)
  headers.push('MIME-Version: 1.0')
  headers.push(`Content-Type: text/${draft.isHTML ? 'html' : 'plain'}; charset=UTF-8`)
  return base64UrlEncode(headers.join('\r\n') + '\r\n\r\n' + draft.body)
}

const GMAIL_READ_PLACEHOLDERS = new Set(['', 'list', 'get', 'search', 'read'])
/** Empty/placeholder reads mean "the inbox" (GrizzyBot ComposioClient.normalizedReadQuery). */
export function normalizedGmailQuery(query: string): string {
  const trimmed = String(query || '').trim()
  return GMAIL_READ_PLACEHOLDERS.has(trimmed.toLowerCase()) ? 'in:inbox' : trimmed
}

export class GmailClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.gmailBase || DEFAULT_GMAIL_BASE).replace(/\/$/, '') }

  async searchMessages(q: string, maxResults = 10): Promise<Array<{ id: string; threadId: string; from: string; subject: string; date: string; snippet: string }>> {
    const query = normalizedGmailQuery(q)
    const limit = Math.min(Math.max(maxResults || 10, 1), 25)
    return withAuth('gmail', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const listUrl = this.base() + '/users/me/messages?q=' + encodeURIComponent(query) + '&maxResults=' + limit
      const listRes = await apiFetch(listUrl, token)
      const list = (await listRes.json()) as { messages?: Array<{ id: string; threadId: string }> }
      const out = []
      for (const m of (list.messages || []).slice(0, limit)) {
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

  async createDraft(input: { to?: string | string[]; cc?: string | string[]; bcc?: string | string[]; subject?: string; body?: string; html?: string | boolean }): Promise<{ id: string }> {
    const draft = parseGmailDraft(input)
    return withAuth('gmail', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/users/me/drafts', token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: { raw: buildRawMessage(draft) } }) })
      const j = (await res.json()) as any
      return { id: String(j.id || (j.message && j.message.id) || '') }
    })
  }

  async sendMessage(input: { to?: string | string[]; cc?: string | string[]; bcc?: string | string[]; subject?: string; body?: string; html?: string | boolean }): Promise<{ id: string; threadId: string }> {
    const draft = parseGmailDraft(input)
    return withAuth('gmail', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/users/me/messages/send', token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw: buildRawMessage(draft) }) })
      const j = (await res.json()) as any
      if (!j.id) throw new Error('Gmail returned no message id, so nothing was sent.')
      return { id: String(j.id), threadId: String(j.threadId || '') }
    })
  }
}

// ------------------------------------------------------------------ Calendar reads (GrizzyBot CalendarReadQueryParser)
export interface CalendarReadQuery { calendarId: string; text?: string; timeMin?: Date; timeMax?: Date; maxResults: number; describedAs: string }

const CALENDAR_PLACEHOLDERS = new Set(['', 'primary', 'list', 'get', 'read', 'search', 'all', 'any', 'upcoming', 'events', 'calendar', 'my calendar', 'agenda', 'schedule'])

function startOfDay(d: Date): Date { return new Date(d.getFullYear(), d.getMonth(), d.getDate()) }
function addDays(d: Date, days: number): Date { const out = new Date(d); out.setDate(out.getDate() + days); return out }
function endOfDay(d: Date): Date { return addDays(startOfDay(d), 1) }

export function dateOnlyOrNull(raw: string): Date | null {
  const text = String(raw || '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null
}

function formatDateOnly(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** A date, an ISO datetime, or a plain local `yyyy-MM-ddTHH:mm:ss`. */
export function flexibleDate(raw: string): Date | null {
  const text = String(raw || '').trim()
  const day = dateOnlyOrNull(text)
  if (day) return day
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) {
    const hasSeconds = text.length >= 19
    const date = new Date(text + (hasSeconds ? '' : ':00'))
    return isNaN(date.getTime()) ? null : date
  }
  const parsed = Date.parse(text)
  return isNaN(parsed) ? null : new Date(parsed)
}

function calendarWindowFor(raw: string, now: Date): { start: Date; end: Date } | null {
  const text = String(raw || '').trim().toLowerCase()
  const today = startOfDay(now)
  switch (text) {
    case 'today': return { start: today, end: addDays(today, 1) }
    case 'tomorrow': return { start: addDays(today, 1), end: addDays(today, 2) }
    case 'yesterday': return { start: addDays(today, -1), end: today }
    case 'this week': case 'week': return { start: today, end: addDays(today, 7) }
    case 'next week': return { start: addDays(today, 7), end: addDays(today, 14) }
    case 'this month': case 'month': return { start: today, end: addDays(today, 31) }
    default: break
  }
  for (const separator of ['..', ' to ', '…', ' - ']) {
    if (!text.includes(separator)) continue
    const halves = text.split(separator)
    if (halves.length !== 2) continue
    const start = dateOnlyOrNull(halves[0].trim())
    const end = dateOnlyOrNull(halves[1].trim())
    if (start && end) return { start, end: endOfDay(end) }
  }
  const day = dateOnlyOrNull(text)
  return day ? { start: day, end: endOfDay(day) } : null
}

/** JSON object or `key: value` / `key=value` lines (also `&`-separated). Plain prose yields no fields. Keys are stored both as-is and with underscores removed. */
export function structuredFields(raw: string): Record<string, string> {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return {}
  try {
    const object = JSON.parse(trimmed)
    if (object && typeof object === 'object' && !Array.isArray(object)) {
      const out: Record<string, string> = {}
      for (const [key, value] of Object.entries(object)) {
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue
        const normalized = key.toLowerCase().replace(/-/g, '_')
        out[normalized] = String(value)
        out[normalized.replace(/_/g, '')] = String(value)
      }
      return out
    }
  } catch { /* fall through */ }
  const out: Record<string, string> = {}
  for (const line of trimmed.split(/[\n&]/)) {
    const text = line.trim()
    const separator = text.search(/[:=]/)
    if (separator < 0) continue
    const key = text.slice(0, separator).trim().toLowerCase().replace(/-/g, '_')
    const value = text.slice(separator + 1).trim()
    if (!key || !value || !/^[a-z_]+$/.test(key)) continue
    out[key] = value
    out[key.replace(/_/g, '')] = value
  }
  return out
}

export const CALENDAR_READ_DEFAULT_WINDOW_DAYS = 30

/** Parse a free-form calendar read. "what is on today" is a time window; "find the Verizon bill" is a text search. Sending both to Google's `q=` is the bug this prevents. */
export function parseCalendarReadQuery(raw: string, now: Date = new Date()): CalendarReadQuery {
  const trimmed = String(raw || '').trim()
  const fields = structuredFields(trimmed)
  const query: CalendarReadQuery = { calendarId: 'primary', maxResults: 25, describedAs: trimmed || 'this calendar' }
  const calendarId = fields['calendarid'] || fields['calendar_id'] || fields['calendar']
  if (calendarId) query.calendarId = calendarId
  const count = Number(fields['maxresults'] || fields['max_results'] || fields['limit'] || '')
  if (fields['maxresults'] || fields['max_results'] || fields['limit']) {
    if (!isNaN(count)) query.maxResults = Math.min(100, Math.max(1, Math.trunc(count)))
  }
  const rawMin = fields['timemin'] || fields['time_min'] || fields['start'] || fields['from'] || fields['after']
  const rawMax = fields['timemax'] || fields['time_max'] || fields['end'] || fields['to'] || fields['before']
  if (rawMin) {
    const date = flexibleDate(rawMin)
    if (date) query.timeMin = date
  }
  if (rawMax) {
    const date = flexibleDate(rawMax)
    if (date) query.timeMax = rawMax.trim().length <= 10 ? endOfDay(date) : date
  }
  const term = fields['q'] || fields['query'] || fields['text'] || fields['search'] || (Object.keys(fields).length === 0 ? trimmed : undefined)
  if (term !== undefined && !CALENDAR_PLACEHOLDERS.has(term.toLowerCase())) {
    const window = calendarWindowFor(term, now)
    if (window) {
      if (!query.timeMin) query.timeMin = window.start
      if (!query.timeMax) query.timeMax = window.end
    } else {
      query.text = term
    }
  }
  if (!query.text && !query.timeMin && !query.timeMax) {
    query.timeMin = startOfDay(now)
    query.timeMax = addDays(startOfDay(now), CALENDAR_READ_DEFAULT_WINDOW_DAYS)
  }
  return query
}

export function buildCalendarEventsUrl(base: string, query: CalendarReadQuery): string {
  const params = new URLSearchParams({ maxResults: String(query.maxResults), singleEvents: 'true', orderBy: 'startTime' })
  if (query.text) params.set('q', query.text)
  if (query.timeMin) params.set('timeMin', query.timeMin.toISOString())
  if (query.timeMax) params.set('timeMax', query.timeMax.toISOString())
  return `${base.replace(/\/$/, '')}/calendars/${encodeURIComponent(query.calendarId)}/events?${params.toString()}`
}

// ------------------------------------------------------------------ Calendar event drafts (GrizzyBot CalendarEventDraft)
export interface CalendarEventDraft {
  calendarId: string
  summary: string
  details?: string
  location?: string
  isAllDay: boolean
  start: string
  end: string
  timeZone?: string
  recurrence: string[]
}

export interface CalendarEventInput {
  title?: string
  summary?: string
  body?: string
  description?: string
  details?: string
  location?: string
  calendarId?: string
  start?: string | { date?: string; dateTime?: string }
  end?: string | { date?: string; dateTime?: string }
  allDay?: boolean | string
  all_day?: boolean | string
  day?: number | string
  repeat?: string
  recurrence?: string | string[]
  timeZone?: string
  time_zone?: string
  date?: string
}

export const CALENDAR_EVENT_USAGE = 'Send the event as JSON, e.g. {"start":"2026-10-05","all_day":true,"repeat":"monthly"} or {"day":5,"repeat":"monthly"} for a day-of-month bill. Timed events take {"start":"2026-10-05T09:00:00","end":"2026-10-05T10:00:00"}. Optional: end, description, location, time_zone, recurrence (RRULE), calendar_id.'

function parseEventFields(body: string): Record<string, any> {
  const trimmed = String(body || '').trim()
  if (!trimmed) return {}
  try {
    const object = JSON.parse(trimmed)
    if (object && typeof object === 'object' && !Array.isArray(object)) {
      const out: Record<string, any> = {}
      for (const [key, value] of Object.entries(object)) out[key.trim().toLowerCase().replace(/-/g, '_')] = value
      return out
    }
  } catch { /* fall through */ }
  const out: Record<string, any> = {}
  const unkeyed: string[] = []
  for (const line of trimmed.split('\n')) {
    const text = line.trim()
    if (!text) continue
    const separator = text.indexOf(':')
    if (separator < 0) { unkeyed.push(text); continue }
    const key = text.slice(0, separator).trim().toLowerCase().replace(/-/g, '_')
    const value = text.slice(separator + 1).trim()
    if (!key || !value || key.includes(' ')) unkeyed.push(text)
    else out[key] = value
  }
  if (!Object.keys(out).length) return { description: trimmed }
  if (unkeyed.length && out['description'] === undefined) out['description'] = unkeyed.join('\n')
  return out
}

export function frequencyRRule(raw: string): string | null {
  const text = String(raw || '').trim().toUpperCase()
  switch (text) {
    case 'DAILY': case 'DAY': case 'EVERY DAY': return 'RRULE:FREQ=DAILY'
    case 'WEEKLY': case 'WEEK': case 'EVERY WEEK': return 'RRULE:FREQ=WEEKLY'
    case 'MONTHLY': case 'MONTH': case 'EVERY MONTH': return 'RRULE:FREQ=MONTHLY'
    case 'YEARLY': case 'ANNUAL': case 'ANNUALLY': case 'YEAR': case 'EVERY YEAR': return 'RRULE:FREQ=YEARLY'
    case 'NONE': case 'NEVER': case 'ONCE': case '': return null
    default: return null
  }
}

/** A bare keyword becomes a rule; anything else must already be a real RRULE. A typo like `REQ=MONTHLY` is rejected rather than dropped. */
export function normalizedRRule(raw: string): string {
  let text = String(raw || '').trim().toUpperCase()
  while (text.startsWith('RRULE:')) text = text.slice('RRULE:'.length).trim()
  if (!text) throw new Error('Empty recurrence rule.')
  const keyword = frequencyRRule(text)
  if (keyword) return keyword
  if (!text.includes('FREQ=')) {
    throw new Error(`${raw} is not a recurrence rule — use a keyword (daily, weekly, monthly, yearly) or an RRULE like RRULE:FREQ=MONTHLY;BYMONTHDAY=5.`)
  }
  return `RRULE:${text}`
}

function nextOccurrenceOfDay(day: number, now: Date): Date | null {
  // Strict: months that have no such day are skipped rather than rolling forward.
  for (let offset = 0; offset < 14; offset++) {
    const year = now.getFullYear()
    const month = now.getMonth() + offset
    const daysInMonth = new Date(year, month + 1, 0).getDate()
    if (day > daysInMonth) continue
    const candidate = new Date(year, month, day)
    if (offset === 0 && candidate.getTime() < startOfDay(now).getTime()) continue
    return candidate
  }
  return null
}

function plusOneHour(start: string): string {
  const naive = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?)$/.exec(start.trim())
  if (naive) {
    const date = flexibleDate(start)
    if (!date) throw new Error(`${start} is not a date or date-time. ${CALENDAR_EVENT_USAGE}`)
    const seconds = naive[2] ? naive[2] : ':00'
    const shifted = new Date(date.getTime() + 3600000)
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${formatDateOnly(shifted)}T${pad(shifted.getHours())}:${pad(shifted.getMinutes())}${seconds}`
  }
  const parsed = Date.parse(start)
  if (isNaN(parsed)) throw new Error(`${start} is not a date or date-time. ${CALENDAR_EVENT_USAGE}`)
  return new Date(parsed + 3600000).toISOString()
}

function localTimeZoneId(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' }
}

/** Assemble one calendar event from structured args and/or a free-form body. A body with no usable start is refused: guessing a date silently puts a wrong event on someone's calendar. */
export function parseCalendarEventDraft(input: CalendarEventInput, now: Date = new Date()): CalendarEventDraft {
  const fields = input.body ? parseEventFields(input.body) : {}
  const str = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = fields[key.toLowerCase().replace(/-/g, '_')]
      if (typeof value === 'string' && value.trim()) return value.trim()
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    }
    return undefined
  }
  const dateString = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = fields[key.toLowerCase().replace(/-/g, '_')]
      if (typeof value === 'string' && value.trim()) return value.trim()
      if (value && typeof value === 'object') {
        for (const nestedKey of ['dateTime', 'datetime', 'date']) {
          if (typeof value[nestedKey] === 'string' && value[nestedKey]) return value[nestedKey]
        }
      }
    }
    return undefined
  }
  const boolField = (...keys: string[]): boolean | undefined => {
    for (const key of keys) {
      const value = fields[key.toLowerCase().replace(/-/g, '_')]
      if (typeof value === 'boolean') return value
      if (typeof value === 'number') return Boolean(value)
      if (typeof value === 'string') {
        const lower = value.trim().toLowerCase()
        if (['true', 'yes', 'y', '1'].includes(lower)) return true
        if (['false', 'no', 'n', '0'].includes(lower)) return false
      }
    }
    return undefined
  }
  const intField = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const value = fields[key.toLowerCase().replace(/-/g, '_')]
      if (typeof value === 'number') return Math.trunc(value)
      if (typeof value === 'string' && value.trim() && !isNaN(Number(value))) return Math.trunc(Number(value))
    }
    return undefined
  }
  const nestedDate = (value: CalendarEventInput['start']): string | undefined => {
    if (!value) return undefined
    if (typeof value === 'string') return value.trim() || undefined
    return value.dateTime || value.date || undefined
  }

  const summary = input.summary || input.title || str('summary', 'title', 'name', 'event')
  if (!summary || !String(summary).trim()) throw new Error(`A calendar event needs a title. ${CALENDAR_EVENT_USAGE}`)

  const explicitAllDayRaw = input.allDay ?? input.all_day ?? boolField('all_day', 'allday', 'isallday', 'all-day')
  const explicitAllDay = typeof explicitAllDayRaw === 'string'
    ? (['true', 'yes', 'y', '1'].includes(explicitAllDayRaw.trim().toLowerCase()) ? true : ['false', 'no', 'n', '0'].includes(explicitAllDayRaw.trim().toLowerCase()) ? false : undefined)
    : explicitAllDayRaw
  const rawStart = nestedDate(input.start) || dateString('start', 'start_date', 'startdate', 'date', 'start_time', 'starttime', 'start_datetime') || (typeof input.date === 'string' ? input.date : undefined)
  const rawEnd = nestedDate(input.end) || dateString('end', 'end_date', 'enddate', 'end_time', 'endtime', 'end_datetime')
  const dayOfMonth = typeof input.day === 'number' ? Math.trunc(input.day) : typeof input.day === 'string' && input.day.trim() && !isNaN(Number(input.day)) ? Math.trunc(Number(input.day)) : intField('day', 'day_of_month', 'dayofmonth', 'monthday', 'bymonthday')
  const repeatWord = input.repeat || str('repeat', 'repeats', 'frequency', 'freq', 'recurs', 'recurrence_frequency')
  let rawRecurrence: string[] = []
  if (Array.isArray(input.recurrence)) rawRecurrence = input.recurrence.filter(Boolean)
  else if (typeof input.recurrence === 'string' && input.recurrence.trim()) rawRecurrence = [input.recurrence]
  else {
    const value = fields['recurrence'] ?? fields['rrule'] ?? fields['recurrence_rule']
    if (Array.isArray(value)) rawRecurrence = value.filter((v) => typeof v === 'string' && v)
    else if (typeof value === 'string' && value.trim()) rawRecurrence = [value]
  }

  let start: string
  let isAllDay: boolean
  if (rawStart) {
    start = rawStart
    isAllDay = explicitAllDay ?? !rawStart.includes('T')
  } else if (dayOfMonth !== undefined) {
    if (dayOfMonth < 1 || dayOfMonth > 31) throw new Error(`day must be 1–31, got ${dayOfMonth}.`)
    const date = nextOccurrenceOfDay(dayOfMonth, now)
    if (!date) throw new Error(`No upcoming date falls on day ${dayOfMonth}.`)
    start = formatDateOnly(date)
    isAllDay = explicitAllDay ?? true
  } else {
    throw new Error(`Nothing was sent to Google — the event has no start. ${CALENDAR_EVENT_USAGE}`)
  }
  if (isAllDay && start.includes('T')) start = start.slice(0, 10)

  let end: string
  if (rawEnd) {
    if (isAllDay) {
      const endDay = String(rawEnd).slice(0, 10)
      if (endDay === start) {
        const startDate = dateOnlyOrNull(start)
        if (!startDate) throw new Error(`${start} is not a yyyy-MM-dd date.`)
        end = formatDateOnly(addDays(startDate, 1))
      } else end = endDay
    } else end = rawEnd
  } else if (isAllDay) {
    const startDate = dateOnlyOrNull(start)
    if (!startDate) throw new Error(`${start} is not a yyyy-MM-dd date.`)
    end = formatDateOnly(addDays(startDate, 1))
  } else {
    end = plusOneHour(start)
  }

  let recurrence = rawRecurrence.map((rule) => normalizedRRule(rule))
  if (!recurrence.length && repeatWord) {
    const rule = frequencyRRule(repeatWord)
    if (rule) {
      // "day 5, monthly" has to pin the month day, or Google repeats on whatever day the first occurrence happened to land.
      const startDate = dateOnlyOrNull(start.slice(0, 10))
      const day = dayOfMonth ?? (startDate ? startDate.getDate() : undefined)
      recurrence = [rule.endsWith('MONTHLY') && day !== undefined ? `${rule};BYMONTHDAY=${day}` : rule]
    }
  }

  const timeZoneInput = input.timeZone || input.time_zone || str('time_zone', 'timezone', 'tz')
  return {
    calendarId: input.calendarId || str('calendar_id', 'calendarid', 'calendar') || 'primary',
    summary: String(summary).trim(),
    details: input.description || input.details || str('description', 'details', 'notes', 'body'),
    location: input.location || str('location', 'where'),
    isAllDay,
    start,
    end,
    timeZone: timeZoneInput || (isAllDay ? undefined : localTimeZoneId()),
    recurrence
  }
}

/** The request body for `POST /calendar/v3/calendars/{id}/events`. All-day ends are exclusive, so a one-day event ends on the following day (handled at parse time). */
export function calendarEventBody(draft: CalendarEventDraft): Record<string, unknown> {
  const out: Record<string, unknown> = { summary: draft.summary }
  if (draft.isAllDay) {
    out['start'] = { date: draft.start }
    out['end'] = { date: draft.end }
  } else {
    const startField: Record<string, unknown> = { dateTime: draft.start }
    const endField: Record<string, unknown> = { dateTime: draft.end }
    if (draft.timeZone) { startField['timeZone'] = draft.timeZone; endField['timeZone'] = draft.timeZone }
    out['start'] = startField
    out['end'] = endField
  }
  if (draft.details) out['description'] = draft.details
  if (draft.location) out['location'] = draft.location
  if (draft.recurrence.length) out['recurrence'] = draft.recurrence
  return out
}

export class CalendarClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.calendarBase || DEFAULT_CALENDAR_BASE).replace(/\/$/, '') }

  /** Maps a calendar's display name to its id via the account's calendar list. A name that matches nothing lists what exists rather than silently reading the wrong calendar. */
  async resolveCalendarId(name: string): Promise<string> {
    const trimmed = String(name || '').trim()
    if (!trimmed) return 'primary'
    return withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/users/me/calendarList?maxResults=250', token)
      const j = (await res.json()) as any
      const items: any[] = Array.isArray(j.items) ? j.items : []
      for (const item of items) {
        const summary = String(item.summary || '')
        const id = String(item.id || '')
        if (summary.toLowerCase() === trimmed.toLowerCase()) return id
        if (id.toLowerCase() === trimmed.toLowerCase()) return id
      }
      if (items.some((item) => item.primary === true)) {
        const names = items.map((item) => item.summary).filter(Boolean).slice(0, 10).join(', ')
        throw new Error(`No calendar named ${trimmed}. Available: ${names}.`)
      }
      return trimmed
    })
  }

  async listEvents(opts: { calendarId?: string; query?: string; q?: string; timeMin?: string; timeMax?: string; maxResults?: number } = {}): Promise<any[]> {
    let query: CalendarReadQuery
    if (typeof opts.query === 'string' && opts.query.trim()) {
      query = parseCalendarReadQuery(opts.query)
    } else if (typeof opts.q === 'string' && opts.q.trim()) {
      query = parseCalendarReadQuery(opts.q)
    } else if (opts.timeMin || opts.timeMax || opts.q !== undefined) {
      query = {
        calendarId: opts.calendarId || 'primary',
        text: opts.q || undefined,
        timeMin: opts.timeMin ? new Date(opts.timeMin) : undefined,
        timeMax: opts.timeMax ? new Date(opts.timeMax) : undefined,
        maxResults: Math.min(100, Math.max(1, Math.trunc(opts.maxResults || 25))),
        describedAs: opts.q || 'this calendar'
      }
      if (opts.timeMin && query.timeMin && isNaN(query.timeMin.getTime())) throw new Error(`timeMin is not a date: ${opts.timeMin}`)
      if (opts.timeMax && query.timeMax && isNaN(query.timeMax.getTime())) throw new Error(`timeMax is not a date: ${opts.timeMax}`)
    } else {
      query = parseCalendarReadQuery('')
    }
    if (opts.calendarId) query.calendarId = opts.calendarId
    if (opts.maxResults !== undefined && opts.query === undefined && opts.q === undefined) {
      query.maxResults = Math.min(100, Math.max(1, Math.trunc(Number(opts.maxResults) || 25)))
    }
    if (query.calendarId !== 'primary' && !query.calendarId.includes('@')) {
      query.calendarId = await this.resolveCalendarId(query.calendarId)
    }
    return withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(buildCalendarEventsUrl(this.base(), query), token)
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

  async createEvent(input: CalendarEventInput): Promise<{ id: string; htmlLink: string }> {
    const draft = parseCalendarEventDraft(input)
    return withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(this.base() + '/calendars/' + encodeURIComponent(draft.calendarId) + '/events', token, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(calendarEventBody(draft))
      })
      const j = (await res.json()) as any
      if (!j.id) throw new Error('Google returned no event id, so the event was not created.')
      return { id: String(j.id), htmlLink: String(j.htmlLink || '') }
    })
  }

  async deleteEvent(calendarId: string, eventId: string): Promise<void> {
    // Accept a bare id, or the JSON the model tends to produce.
    let id = String(eventId || '').trim()
    let calendar = calendarId || 'primary'
    if (id.startsWith('{')) {
      try {
        const object = JSON.parse(id)
        id = String(object.eventId || object.event_id || object.id || '')
        calendar = String(object.calendarId || object.calendar_id || calendar)
      } catch { /* keep the raw string; the empty-id error below explains */ id = '' }
    }
    if (!id) throw new Error(`No eventId in ${eventId}. Read the calendar first — each result ends with [eventId].`)
    await withAuth('calendar', this.store, this.save, this.creds, this.endpoints, async (token) => {
      // 410 = already gone, which is the outcome the caller wanted either way.
      await apiFetch(this.base() + '/calendars/' + encodeURIComponent(calendar) + '/events/' + encodeURIComponent(id), token, { method: 'DELETE' }, [410])
    })
  }
}

// ------------------------------------------------------------------ Sheets (GrizzyBot SheetsRef)
export interface SheetsRef { spreadsheetId: string; range: string }
export const SHEETS_DEFAULT_RANGE = 'A1:Z200'

function spreadsheetIdFromUrl(raw: string): string | null {
  if (!raw.includes('docs.google.com') && !raw.includes('/d/')) return null
  const parts = raw.split('/')
  const marker = parts.indexOf('d')
  if (marker < 0 || parts.length <= marker + 1) return null
  return parts[marker + 1]
}

/** Accepts a bare id, a full Sheets URL, `id!A1:C10`, JSON/`key: value` fields, or a structured {spreadsheetId, range} object. */
export function parseSheetsRef(input: string | { spreadsheetId?: string; url?: string; id?: string; range?: string }): SheetsRef {
  let source: string
  let range = ''
  if (typeof input === 'string') {
    const { fields, remainder } = parseFields(input)
    source = fields['spreadsheetid'] || fields['spreadsheet_id'] || fields['spreadsheet'] || fields['id'] || fields['url'] || (remainder || input)
    range = fields['range'] || fields['a1'] || ''
  } else {
    source = input.spreadsheetId || input.url || input.id || ''
    range = input.range || ''
  }
  let id = String(source || '').trim()
  const fromUrl = spreadsheetIdFromUrl(id)
  if (fromUrl) id = fromUrl
  const bang = id.indexOf('!')
  if (bang >= 0 && !range) {
    range = id.slice(bang + 1)
    id = id.slice(0, bang)
  }
  id = id.trim()
  if (!id || id.includes(' ') || id.length < 10) {
    throw new Error('Which spreadsheet? Pass its id or URL, optionally with a range — e.g. {"spreadsheetId":"1AbC…","range":"Sheet1!A1:C10"}.')
  }
  return { spreadsheetId: id, range: range || SHEETS_DEFAULT_RANGE }
}

/** The rows a write should append. Accepts JSON `values`, TSV, or CSV. */
export function sheetsRowsFrom(raw: string, values?: any[][]): string[][] {
  if (Array.isArray(values)) {
    return values.map((row) => (Array.isArray(row) ? row : [row]).map((cell) => (cell === null || cell === undefined ? '' : String(cell))))
  }
  const text = String(raw || '')
  try {
    const object = JSON.parse(text)
    if (object && Array.isArray(object.values)) {
      return object.values.map((row: any[]) => (Array.isArray(row) ? row : [row]).map((cell) => (cell === null || cell === undefined ? '' : String(cell))))
    }
  } catch { /* fall through */ }
  const { fields, remainder } = parseFields(text)
  const body = fields['rows'] || fields['values'] || (remainder || text)
  return body.split('\n').filter((line, index, arr) => !(index === arr.length - 1 && line === '')).map((line) =>
    line.split(line.includes('\t') ? '\t' : ',').map((cell) => cell.trim())
  )
}

export class SheetsClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.sheetsBase || DEFAULT_SHEETS_BASE).replace(/\/$/, '') }

  async readValues(input: string | { spreadsheetId?: string; url?: string; id?: string; range?: string }): Promise<{ spreadsheetId: string; range: string; values: any[][] }> {
    const ref = parseSheetsRef(input)
    return withAuth('sheets', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(`${this.base()}/spreadsheets/${encodeURIComponent(ref.spreadsheetId)}/values/${encodeURIComponent(ref.range)}`, token)
      const j = (await res.json()) as any
      return { spreadsheetId: ref.spreadsheetId, range: String(j.range || ref.range), values: Array.isArray(j.values) ? j.values : [] }
    })
  }

  async appendValues(input: { spreadsheetId?: string; url?: string; id?: string; range?: string; values?: any[][]; rows?: string; body?: string }): Promise<{ spreadsheetId: string; range: string; updatedRows: number; updatedCells: number }> {
    const ref = parseSheetsRef(input)
    const rows = sheetsRowsFrom(input.body || input.rows || '', input.values)
    if (!rows.length) throw new Error('No rows to append. Pass values as JSON, TSV, or CSV in the body.')
    return withAuth('sheets', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const url = `${this.base()}/spreadsheets/${encodeURIComponent(ref.spreadsheetId)}/values/${encodeURIComponent(ref.range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`
      const res = await apiFetch(url, token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: rows }) })
      const j = (await res.json()) as any
      const updates = (j && j.updates) || {}
      return {
        spreadsheetId: ref.spreadsheetId,
        range: ref.range,
        updatedRows: Number(updates.updatedRows || rows.length),
        updatedCells: Number(updates.updatedCells || 0)
      }
    })
  }
}

// ------------------------------------------------------------------ Docs
export class DocsClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.docsBase || DEFAULT_DOCS_BASE).replace(/\/$/, '') }

  async createDocument(input: { title?: string; body?: string; text?: string; content?: string }): Promise<{ id: string; documentId: string; url: string; title: string }> {
    const title = (input.title || 'Untitled').trim() || 'Untitled'
    const text = input.body || input.text || input.content || ''
    return withAuth('docs', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const createdRes = await apiFetch(`${this.base()}/documents`, token, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) })
      const created = (await createdRes.json()) as any
      const documentId = String(created.documentId || '')
      if (!documentId) throw new Error('Docs returned no documentId, so nothing was created.')
      if (text) {
        await apiFetch(`${this.base()}/documents/${encodeURIComponent(documentId)}:batchUpdate`, token, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requests: [{ insertText: { location: { index: 1 }, text } }] })
        })
      }
      return { id: documentId, documentId, url: `https://docs.google.com/document/d/${documentId}/edit`, title }
    })
  }

  async findDocuments(q = '', pageSize = 8): Promise<Array<{ id: string; name: string; mimeType: string; modifiedTime?: string }>> {
    return withAuth('docs', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const query = `mimeType='application/vnd.google-apps.document'` + (q.trim() ? ` and fullText contains '${q.trim().replace(/'/g, "\\'")}'` : '')
      const params = new URLSearchParams({ q: query, pageSize: String(Math.min(Math.max(pageSize || 8, 1), 100)), fields: 'files(id,name,mimeType,modifiedTime)' })
      const driveBase = (this.endpoints?.driveBase || DEFAULT_DRIVE_BASE).replace(/\/$/, '')
      const res = await apiFetch(`${driveBase}/files?${params.toString()}`, token)
      const j = (await res.json()) as any
      return (j.files || []).map((f: any) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime }))
    })
  }

  async readDocument(id: string): Promise<{ id: string; title: string; text: string }> {
    return withAuth('docs', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const res = await apiFetch(`${this.base()}/documents/${encodeURIComponent(id)}`, token)
      const doc = (await res.json()) as any
      const chunks: string[] = []
      const walk = (node: any): void => {
        if (!node || typeof node !== 'object') return
        if (typeof node.textRun?.content === 'string') chunks.push(node.textRun.content)
        if (Array.isArray(node)) { for (const item of node) walk(item); return }
        for (const value of Object.values(node)) walk(value)
      }
      walk(doc.body?.content || [])
      return { id: String(doc.documentId || id), title: String(doc.title || ''), text: chunks.join('').slice(0, 500000) }
    })
  }
}

// ------------------------------------------------------------------ Drive (GrizzyBot DriveUpload)
export const DRIVE_UPLOAD_BOUNDARY = 'nimbus-upload-boundary'

/** Best-effort type from the file name, so an uploaded .md is not presented to Drive as an opaque blob. */
export function mimeTypeForName(name: string): string {
  const extension = String(name || '').split('.').pop()?.toLowerCase() || ''
  switch (extension) {
    case 'md': case 'markdown': return 'text/markdown'
    case 'csv': return 'text/csv'
    case 'json': return 'application/json'
    case 'html': case 'htm': return 'text/html'
    case 'js': return 'text/javascript'
    case 'css': return 'text/css'
    case 'xml': return 'text/xml'
    case 'swift': case 'py': case 'rb': case 'go': case 'rs': case 'sh': return 'text/plain'
    default: return 'text/plain'
  }
}

/** Multipart body for `uploadType=multipart`: metadata part, then content. */
export function buildDriveMultipart(input: { name: string; mimeType: string; content: string; folderId?: string }): Buffer {
  const metadata: Record<string, unknown> = { name: input.name, mimeType: input.mimeType }
  if (input.folderId) metadata['parents'] = [input.folderId]
  const parts: string[] = [
    `--${DRIVE_UPLOAD_BOUNDARY}\r\n`,
    'Content-Type: application/json; charset=UTF-8\r\n\r\n',
    JSON.stringify(metadata),
    `\r\n--${DRIVE_UPLOAD_BOUNDARY}\r\n`,
    `Content-Type: ${input.mimeType}; charset=UTF-8\r\n\r\n`,
    input.content,
    `\r\n--${DRIVE_UPLOAD_BOUNDARY}--\r\n`
  ]
  return Buffer.from(parts.join(''), 'utf8')
}

export class DriveClient {
  constructor(private store: GoogleTokenStore, private save: (s: GoogleTokenStore) => void, private creds: GoogleCreds, private endpoints?: GoogleEndpoints) {}
  private base(): string { return (this.endpoints?.driveBase || DEFAULT_DRIVE_BASE).replace(/\/$/, '') }
  private uploadBase(): string { return (this.endpoints?.uploadBase || DEFAULT_UPLOAD_BASE).replace(/\/$/, '') }

  async listFiles(opts: { q?: string; pageSize?: number } = {}): Promise<any[]> {
    return withAuth('drive', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const params = new URLSearchParams({ fields: 'files(id,name,mimeType,modifiedTime,size)', pageSize: String(Math.min(Math.max(opts.pageSize || 20, 1), 100)) })
      if (opts.q) params.set('q', opts.q)
      const res = await apiFetch(this.base() + '/files?' + params.toString(), token)
      const j = (await res.json()) as any
      return (j.files || []).map((f: any) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, size: f.size }))
    })
  }

  /** Full-text search, the way GrizzyBot reads Drive: `fullText contains '…'` instead of a bare term Google would reject. */
  async searchFiles(q: string, pageSize = 8): Promise<any[]> {
    const query = `fullText contains '${String(q || '').trim().replace(/'/g, "\\'")}'`
    return withAuth('drive', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const params = new URLSearchParams({ q: query, pageSize: String(Math.min(Math.max(pageSize || 8, 1), 100)), fields: 'files(id,name,mimeType,modifiedTime,size)' })
      const res = await apiFetch(this.base() + '/files?' + params.toString(), token)
      const j = (await res.json()) as any
      return (j.files || []).map((f: any) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, size: f.size }))
    })
  }

  async uploadFile(input: { name?: string; title?: string; content?: string; body?: string; text?: string; mimeType?: string; parent?: string; folderId?: string }): Promise<{ id: string; name: string; webViewLink: string }> {
    const name = (input.name || input.title || 'untitled.txt').trim() || 'untitled.txt'
    const content = input.content ?? input.body ?? input.text ?? ''
    if (!content) throw new Error('Nothing to upload — the body is empty.')
    const mimeType = input.mimeType || mimeTypeForName(name)
    const body = buildDriveMultipart({ name, mimeType, content: String(content), folderId: input.parent || input.folderId })
    return withAuth('drive', this.store, this.save, this.creds, this.endpoints, async (token) => {
      const url = `${this.uploadBase()}/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`
      const res = await apiFetch(url, token, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${DRIVE_UPLOAD_BOUNDARY}` }, body: new Uint8Array(body) })
      const j = (await res.json()) as any
      return { id: String(j.id || ''), name: String(j.name || name), webViewLink: String(j.webViewLink || '') }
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
      const metaRes = await apiFetch(this.base() + '/files/' + encodeURIComponent(id) + '?fields=id,name,mimeType,modifiedTime,size,webViewLink,exportLinks', token)
      const meta = (await metaRes.json()) as any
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