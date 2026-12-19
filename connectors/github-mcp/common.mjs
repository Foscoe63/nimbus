// Shared helpers for the bundled GitHub MCP server.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SERVER_NAME = 'nimbus-github'
export const SERVER_VERSION = '2.0.0'
export const PROTOCOL_VERSION = '2024-11-05'
export const API_VERSION = '2022-11-28'
export const DEFAULT_API_BASE = 'https://api.github.com'
export const DEFAULT_OAUTH_BASE = 'https://github.com'
export const REQUEST_TIMEOUT_MS = 30000

export function log(...parts) {
  try { process.stderr.write('[github-mcp] ' + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ') + '\n') } catch { /* ignore */ }
}

function envFlag(name) {
  const v = (process.env[name] || '').trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes' || v === 'on'
}

export function apiBase() {
  const raw = (process.env.GITHUB_API_BASE || '').trim() || DEFAULT_API_BASE
  return raw.replace(/\/+$/, '')
}

export function oauthBase() {
  const raw = (process.env.GITHUB_OAUTH_BASE || '').trim() || DEFAULT_OAUTH_BASE
  return raw.replace(/\/+$/, '')
}

// ------------------------------------------------------------------ toolsets / read-only / lockdown
export const ALL_TOOLSETS = ['repos', 'issues', 'pull_requests', 'actions', 'releases', 'gists', 'notifications', 'discussions', 'projects', 'security', 'users']

const TOOLSET_ALIASES = {
  repo: 'repos', repositories: 'repos', repository: 'repos', code: 'repos',
  issue: 'issues',
  pr: 'pull_requests', prs: 'pull_requests', pull: 'pull_requests', pulls: 'pull_requests',
  action: 'actions', workflows: 'actions',
  release: 'releases', tags: 'releases',
  gist: 'gists',
  notification: 'notifications', notifications: 'notifications',
  discussion: 'discussions',
  project: 'projects', projects: 'projects',
  security: 'security', code_security: 'security', secret_protection: 'security', dependabot: 'security',
  user: 'users', users: 'users', search: 'users'
}

export function activeToolsets() {
  const raw = (process.env.GITHUB_TOOLSETS || '').trim().toLowerCase()
  if (!raw || raw === 'all' || raw === '*') return new Set(ALL_TOOLSETS)
  const out = new Set()
  for (const part of raw.split(/[,\s]+/).filter(Boolean)) {
    if (part === 'all' || part === '*') return new Set(ALL_TOOLSETS)
    const target = TOOLSET_ALIASES[part] || (ALL_TOOLSETS.includes(part) ? part : null)
    if (target) out.add(target)
    else log('ignoring unknown GITHUB_TOOLSETS entry:', part)
  }
  if (!out.size) return new Set(ALL_TOOLSETS)
  return out
}

export function isReadOnly() { return envFlag('GITHUB_READ_ONLY') }

let cachedLockdown
export function lockdown() {
  if (cachedLockdown !== undefined) return cachedLockdown
  const raw = (process.env.GITHUB_LOCKDOWN || '').trim()
  if (!raw) { cachedLockdown = null; return null }
  const m = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(raw)
  if (!m || m[2] === '.' || m[2] === '..') {
    cachedLockdown = null
    throw new Error('Invalid GITHUB_LOCKDOWN "' + raw + '": expected "owner/repo" (e.g. "octo-org/octo-repo").')
  }
  cachedLockdown = { owner: m[1], repo: m[2], full: (m[1] + '/' + m[2]).toLowerCase() }
  return cachedLockdown
}

export function checkLockdown(owner, repo) {
  const lock = lockdown()
  if (!lock) return
  if ((owner + '/' + repo).toLowerCase() !== lock.full) {
    throw new Error('GitHub connector is locked down to ' + lock.owner + '/' + lock.repo + ' (GITHUB_LOCKDOWN); access to ' + owner + '/' + repo + ' is refused.')
  }
}

export function lockedFullNameAllowed(fullName) {
  const lock = lockdown()
  if (!lock) return true
  return String(fullName || '').toLowerCase() === lock.full
}

export function enforceLockedQuery(q) {
  const lock = lockdown()
  if (!lock) return q
  let hasRepo = false
  const repoRe = /\brepo:([^\s]+)/ig
  let m
  while ((m = repoRe.exec(q))) {
    hasRepo = true
    if (m[1].toLowerCase() !== lock.full) {
      throw new Error('GitHub connector is locked down to ' + lock.owner + '/' + lock.repo + ' (GITHUB_LOCKDOWN); search query references ' + m[1] + '.')
    }
  }
  const ownerRe = /\b(?:org|user):([^\s]+)/ig
  while ((m = ownerRe.exec(q))) {
    if (m[1].toLowerCase() !== lock.owner.toLowerCase()) {
      throw new Error('GitHub connector is locked down to ' + lock.owner + '/' + lock.repo + ' (GITHUB_LOCKDOWN); search query references owner ' + m[1] + '.')
    }
  }
  if (hasRepo) return q
  return q.trim() + ' repo:' + lock.owner + '/' + lock.repo
}

export function checkLockedSearchRepositories(q) {
  const lock = lockdown()
  if (!lock) return
  let m
  const repoRe = /\brepo:([^\s]+)/ig
  while ((m = repoRe.exec(q))) {
    if (m[1].toLowerCase() !== lock.full) throw new Error('GitHub connector is locked down to ' + lock.owner + '/' + lock.repo + ' (GITHUB_LOCKDOWN); search query references ' + m[1] + '.')
  }
  const ownerRe = /\b(?:org|user):([^\s]+)/ig
  while ((m = ownerRe.exec(q))) {
    if (m[1].toLowerCase() !== lock.owner.toLowerCase()) throw new Error('GitHub connector is locked down to ' + lock.owner + '/' + lock.repo + ' (GITHUB_LOCKDOWN); search query references owner ' + m[1] + '.')
  }
}

// ------------------------------------------------------------------ tokens
const TOKEN_ENV_KEYS = ['GITHUB_TOKEN', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'GH_TOKEN', 'GITHUB_OAUTH_TOKEN']

export function envTokenKey() {
  for (const key of TOKEN_ENV_KEYS) {
    const v = (process.env[key] || '').trim()
    if (v && v !== 'YOUR_GITHUB_TOKEN') return key
  }
  return ''
}

export function envToken() {
  const key = envTokenKey()
  return key ? (process.env[key] || '').trim() : ''
}

export function tokenCachePath() {
  return (process.env.NIMBUS_GITHUB_TOKEN_PATH || '').trim() || path.join(os.homedir(), '.nimbus', 'connectors', 'github-token.json')
}

export function readCachedToken() {
  try {
    const raw = fs.readFileSync(tokenCachePath(), 'utf8')
    const j = JSON.parse(raw)
    if (j && typeof j === 'object' && typeof j.access_token === 'string' && j.access_token) return j
    return null
  } catch { return null }
}

export function saveCachedToken(tokens) {
  const p = tokenCachePath()
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 })
  fs.writeFileSync(p, JSON.stringify(tokens, null, 2) + '\n', { mode: 0o600 })
  try { fs.chmodSync(p, 0o600) } catch { /* best effort */ }
}

export function clearCachedToken() {
  try { fs.rmSync(tokenCachePath(), { force: true }) } catch { /* ignore */ }
}

const ghCli = { checked: false, token: '' }

function runGhAuthToken() {
  return new Promise((resolve) => {
    if (envFlag('GITHUB_DISABLE_GH_CLI')) { resolve(''); return }
    try {
      execFile('gh', ['auth', 'token'], { timeout: 5000, maxBuffer: 64 * 1024 }, (err, stdout) => {
        if (err) { resolve(''); return }
        const t = String(stdout || '').trim().split(/\s+/)[0] || ''
        resolve(t && t !== 'YOUR_GITHUB_TOKEN' ? t : '')
      })
    } catch { resolve('') }
  })
}

export async function ghCliAuthToken() {
  if (!ghCli.checked) {
    ghCli.checked = true
    ghCli.token = await runGhAuthToken()
  }
  return ghCli.token
}

export async function getToken() {
  const e = envToken()
  if (e) return e
  const cached = readCachedToken()
  if (cached && cached.access_token) return cached.access_token
  return ghCliAuthToken()
}

export function tokenSource() {
  if (envToken()) return envTokenKey().toLowerCase()
  const cached = readCachedToken()
  if (cached && cached.access_token) return 'oauth_cache'
  if (ghCli.token) return 'gh_cli'
  return 'none'
}

export const MISSING_TOKEN_MSG =
  'GitHub token is missing. Open Settings → Plugins → Connectors, edit the GitHub server, and set GITHUB_TOKEN (or GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN) in Environment variables. ' +
  'Alternatively run "gh auth login" on this Mac — the server falls back to "gh auth token" — or set GITHUB_OAUTH_CLIENT_ID and use oauth_sign_in_start. ' +
  'Create a fine-grained personal access token at https://github.com/settings/personal-access-tokens/new (repository contents/issues/pull requests as needed), then reconnect the server.'

export function redact(text, extraToken) {
  let s = String(text ?? '')
  const secrets = [extraToken, envToken(), ghCli.token]
  const cached = readCachedToken()
  if (cached) secrets.push(cached.access_token, cached.refresh_token)
  if (pendingOAuth.current) secrets.push(pendingOAuth.current.deviceCode)
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) s = s.split(secret).join('[redacted]')
  }
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [redacted]')
  s = s.replace(/gh[pousr]_[A-Za-z0-9_]{10,}/g, '[redacted]')
  s = s.replace(/github_pat_[A-Za-z0-9_]{10,}/g, '[redacted]')
  return s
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

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/

export function ownerRepo(args) {
  const owner = needString(args, 'owner')
  const repo = needString(args, 'repo')
  if (!OWNER_RE.test(owner)) throw new Error('Invalid GitHub owner "' + owner + '": use letters, digits or hyphens, at most 39 characters, no leading/trailing hyphen.')
  if (!REPO_RE.test(repo) || repo === '.' || repo === '..') throw new Error('Invalid GitHub repository name "' + repo + '": use letters, digits, ".", "_" or "-".')
  checkLockdown(owner, repo)
  return { owner, repo }
}

export function validateRef(ref) {
  if (!ref) return ref
  if (!/^[^\s\u0000-\u001f~^:?*\[\\]+$/.test(ref) || ref.includes('..')) throw new Error('Invalid git ref "' + ref + '".')
  return ref
}

export function encodePath(p) {
  const clean = String(p).replace(/^\/+|\/+$/g, '')
  if (!clean) throw new Error('Path must not be empty.')
  const segs = clean.split('/')
  for (const s of segs) {
    if (!s || s === '.' || s === '..') throw new Error('Invalid path "' + p + '": path segments cannot be empty, "." or "..".')
  }
  return segs.map((s) => encodeURIComponent(s)).join('/')
}

export function pageParams(args, defaultSize) {
  return {
    per_page: optInt(args, 'per_page', defaultSize || 10, 1, 100),
    page: optInt(args, 'page', 1, 1, 1000000)
  }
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

// ------------------------------------------------------------------ HTTP
async function httpFetch(url, init, label) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
  if (timer.unref) timer.unref()
  try {
    return await fetch(url, { ...init, signal: ac.signal })
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'request timed out after ' + REQUEST_TIMEOUT_MS + 'ms' : (e && e.message) || String(e)
    throw new Error(redact(label + ' failed: ' + msg))
  } finally {
    clearTimeout(timer)
  }
}

export async function gh(pathname, opts) {
  const options = opts || {}
  const token = await getToken()
  if (!token) throw new Error(MISSING_TOKEN_MSG)
  const url = apiBase() + pathname + buildQuery(options.query)
  const headers = {
    Authorization: 'Bearer ' + token,
    Accept: options.accept || 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
    'User-Agent': 'nimbus-github-mcp/' + SERVER_VERSION,
    ...(options.headers || {})
  }
  let body
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  const res = await httpFetch(url, { method: options.method || 'GET', headers, body }, 'GitHub request (' + (options.method || 'GET') + ' ' + pathname + ')')
  const text = await res.text().catch(() => '')
  if (!res.ok) {
    let detail = text
    try {
      const j = JSON.parse(text)
      if (j && typeof j === 'object') {
        detail = j.message || text
        if (Array.isArray(j.errors) && j.errors.length) {
          const extra = j.errors.map((x) => (typeof x === 'string' ? x : x && (x.message || x.code || x.field) ? [x.field, x.code, x.message].filter(Boolean).join(': ') : '')).filter(Boolean).join('; ')
          if (extra) detail += ' (' + extra + ')'
        }
        if (j.documentation_url) detail += ' — ' + j.documentation_url
      }
    } catch { /* keep raw text */ }
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset'))
      if (Number.isFinite(reset) && reset > 0) detail += ' (rate limit exceeded; resets at ' + new Date(reset * 1000).toISOString() + ')'
    }
    detail = String(detail || res.statusText || 'request failed').slice(0, 800)
    if (res.status === 401) {
      throw new Error(redact('GitHub API 401 ' + (res.statusText || 'Unauthorized') + ': ' + detail + ' — the GitHub token is expired or invalid. Update GITHUB_TOKEN (or run "gh auth login" / reconnect the server), then try again.'))
    }
    if (res.status === 403 && /Bad credentials/i.test(detail)) {
      throw new Error(redact('GitHub API 403 ' + (res.statusText || 'Forbidden') + ': ' + detail + ' — the GitHub token is invalid or lacks permission. Update GITHUB_TOKEN (or reconnect the server).'))
    }
    throw new Error(redact('GitHub API ' + res.status + ' ' + res.statusText + ': ' + detail))
  }
  if (res.status === 204 || !text.trim()) return null
  const ct = res.headers.get('content-type') || ''
  if (ct.includes('json') || /^[\s]*[\[{]/.test(text)) {
    try { return JSON.parse(text) } catch { return text }
  }
  return text
}

export async function ghGraphQL(query, variables) {
  const data = await gh('/graphql', { method: 'POST', body: { query, variables: variables || {} } })
  if (data && Array.isArray(data.errors) && data.errors.length) {
    throw new Error('GitHub GraphQL error: ' + data.errors.map((e) => (e && e.message) || JSON.stringify(e)).join('; '))
  }
  return data && data.data !== undefined ? data.data : data
}

// ------------------------------------------------------------------ optional OAuth device flow
export const pendingOAuth = { current: null }

export function oauthClientId() { return (process.env.GITHUB_OAUTH_CLIENT_ID || process.env.GITHUB_CLIENT_ID || '').trim() }

export async function oauthDeviceStart() {
  const clientId = oauthClientId()
  if (!clientId) throw new Error('GitHub OAuth is not configured: set GITHUB_OAUTH_CLIENT_ID (an OAuth app client id) or use GITHUB_TOKEN / gh auth login instead.')
  const res = await httpFetch(oauthBase() + '/login/device/code', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, scope: 'repo read:org notifications gist' }).toString()
  }, 'GitHub OAuth device request')
  const text = await res.text().catch(() => '')
  let data = null
  try { data = JSON.parse(text) } catch { /* raw */ }
  if (!res.ok || !data || !data.device_code || !data.user_code) {
    throw new Error('Could not start GitHub OAuth sign-in' + (data && data.error ? ' (' + data.error + ')' : ' (HTTP ' + res.status + ')') + (data && data.error_description ? ': ' + data.error_description : ''))
  }
  const expiresIn = Number(data.expires_in) || 900
  const interval = Number(data.interval) || 5
  pendingOAuth.current = {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri || 'https://github.com/login/device',
    expiresAt: Date.now() + expiresIn * 1000,
    interval
  }
  return {
    status: 'pending_sign_in',
    verification_uri: pendingOAuth.current.verificationUri,
    user_code: data.user_code,
    expires_in: expiresIn,
    interval,
    message: data.message || ('Open ' + pendingOAuth.current.verificationUri + ' and enter the code ' + data.user_code + '.'),
    next_step: 'Approve in the browser, then call oauth_sign_in_complete (repeat every ' + interval + 's while it reports pending).'
  }
}

export async function oauthDeviceComplete() {
  const clientId = oauthClientId()
  if (!clientId) throw new Error('GitHub OAuth is not configured: set GITHUB_OAUTH_CLIENT_ID or use GITHUB_TOKEN / gh auth login.')
  const pending = pendingOAuth.current
  if (!pending) throw new Error('No GitHub OAuth sign-in is in progress. Call oauth_sign_in_start first.')
  if (Date.now() > pending.expiresAt) {
    pendingOAuth.current = null
    throw new Error('The GitHub sign-in code expired. Call oauth_sign_in_start to get a new code.')
  }
  const res = await httpFetch(oauthBase() + '/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, device_code: pending.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }).toString()
  }, 'GitHub OAuth token request')
  const text = await res.text().catch(() => '')
  let data = null
  try { data = JSON.parse(text) } catch { /* raw */ }
  if (data && data.access_token) {
    const tokens = {
      access_token: data.access_token,
      token_type: data.token_type || 'bearer',
      scope: data.scope || '',
      obtained_at: Date.now()
    }
    saveCachedToken(tokens)
    pendingOAuth.current = null
    return { status: 'signed_in', token_type: tokens.token_type, scope: tokens.scope, token_path: tokenCachePath(), message: 'GitHub OAuth token saved. Calls now use the cached token when env tokens are absent.' }
  }
  const code = data && data.error
  if (code === 'authorization_pending' || code === 'slow_down') {
    return { status: 'pending_sign_in', error: code, message: code === 'slow_down' ? 'GitHub asked to slow down polling; wait longer before calling oauth_sign_in_complete again.' : 'Not approved yet. Approve the code in the browser, then call oauth_sign_in_complete again.', verification_uri: pending.verificationUri, user_code: pending.userCode }
  }
  if (code === 'expired_token' || code === 'access_denied') {
    pendingOAuth.current = null
    throw new Error(code === 'expired_token' ? 'The GitHub device code expired. Call oauth_sign_in_start again.' : 'GitHub sign-in was denied. Call oauth_sign_in_start to try again.')
  }
  throw new Error('GitHub OAuth sign-in failed' + (code ? ' (' + code + ')' : ' (HTTP ' + res.status + ')') + (data && data.error_description ? ': ' + data.error_description : ''))
}

export function oauthSignOut() {
  pendingOAuth.current = null
  const existed = fs.existsSync(tokenCachePath())
  clearCachedToken()
  return { signed_out: true, removed_token_cache: existed, token_path: tokenCachePath() }
}

// ------------------------------------------------------------------ formatting helpers
export function truncate(s, max) {
  if (typeof s !== 'string') return s === undefined || s === null ? null : s
  if (s.length <= max) return s
  return s.slice(0, max) + '\n… [truncated ' + (s.length - max) + ' chars]'
}

export function userOf(u) {
  return u && typeof u === 'object' ? { login: u.login || null, html_url: u.html_url || null } : null
}

export function labelNames(ls) {
  if (!Array.isArray(ls)) return []
  return ls.map((l) => (typeof l === 'string' ? l : l && l.name)).filter(Boolean)
}

export function repoFromUrl(u) {
  if (typeof u !== 'string') return null
  const m = /repos\/([^/]+\/[^/]+)$/.exec(u)
  return m ? m[1] : null
}

export function mapRepo(r) {
  if (!r || typeof r !== 'object') return r
  return {
    id: r.id,
    full_name: r.full_name,
    name: r.name,
    owner: r.owner ? r.owner.login : null,
    description: r.description || null,
    html_url: r.html_url,
    private: Boolean(r.private),
    fork: Boolean(r.fork),
    archived: Boolean(r.archived),
    default_branch: r.default_branch || null,
    stars: r.stargazers_count,
    forks: r.forks_count,
    open_issues: r.open_issues_count,
    language: r.language || null,
    topics: Array.isArray(r.topics) ? r.topics : [],
    permissions: r.permissions || undefined,
    created_at: r.created_at,
    updated_at: r.updated_at,
    pushed_at: r.pushed_at || null
  }
}

export function mapIssue(i) {
  return {
    id: i.id,
    number: i.number,
    title: i.title,
    state: i.state,
    html_url: i.html_url,
    user: userOf(i.user),
    labels: labelNames(i.labels),
    comments: i.comments,
    created_at: i.created_at,
    updated_at: i.updated_at,
    closed_at: i.closed_at || null,
    is_pull_request: Boolean(i.pull_request),
    ...(i.body !== undefined ? { body: truncate(i.body || '', 8000) } : {})
  }
}

export function mapPull(p) {
  return {
    number: p.number,
    title: p.title,
    state: p.state,
    draft: Boolean(p.draft),
    merged: p.merged === undefined ? undefined : Boolean(p.merged),
    user: userOf(p.user),
    labels: labelNames(p.labels),
    head: p.head ? { ref: p.head.ref, sha: p.head.sha, label: p.head.label } : null,
    base: p.base ? { ref: p.base.ref, sha: p.base.sha, label: p.base.label } : null,
    html_url: p.html_url,
    created_at: p.created_at,
    updated_at: p.updated_at,
    closed_at: p.closed_at || null,
    merged_at: p.merged_at || null,
    comments: p.comments,
    commits: p.commits,
    additions: p.additions,
    deletions: p.deletions,
    changed_files: p.changed_files
  }
}

export function mapComment(c) {
  return {
    id: c.id,
    html_url: c.html_url || null,
    created_at: c.created_at || null,
    updated_at: c.updated_at || null,
    user: userOf(c.user),
    author_association: c.author_association || null,
    body: truncate(c.body || '', 8000)
  }
}

export function cancelledWrite(reason) {
  return { cancelled: true, reason: reason || 'confirm was false; nothing was changed.' }
}

// Schema helpers shared by tool modules
export const ownerProp = { type: 'string', description: 'Repository owner (user or organization).' }
export const repoProp = { type: 'string', description: 'Repository name.' }
export const pagingSchema = {
  per_page: { type: 'integer', minimum: 1, maximum: 100, description: 'Results per page (1-100, default depends on the tool).' },
  page: { type: 'integer', minimum: 1, description: 'Page number (1-based).' }
}
export const refProp = { type: 'string', description: 'Branch name, tag or commit SHA.' }
