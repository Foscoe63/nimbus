// Resolves bundled connector commands ("nimbus:github", "nimbus:office365", or any "nimbus:<name>")
// into a concrete Node/Electron spawn: process.execPath + bundled server.mjs; the MCP stdio transport runs Node configs via Electron utilityProcess (no RunAsNode needed).
// No top-level electron import, so this module is safe to import from plain Node (tests).
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { McpServerConfig } from '../../shared/types'

/** Known connector command names mapped to their folder under connectors/ (packaged under resources/connectors/). */
export const BUNDLED_CONNECTORS: Record<string, string> = {
  'nimbus:github': 'github-mcp',
  'nimbus:office365': 'office365-mcp'
}

let cachedAppPath: string | null | undefined

function electronAppPath(): string | null {
  if (cachedAppPath !== undefined) return cachedAppPath
  cachedAppPath = null
  try {
    // Lazy dynamic lookup: under Electron main this returns the app path; under plain Node it throws / returns a path string.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { app?: { getAppPath?: () => string } } | string
    if (electron && typeof electron === 'object' && electron.app && typeof electron.app.getAppPath === 'function') cachedAppPath = electron.app.getAppPath()
  } catch { /* not running inside Electron */ }
  return cachedAppPath
}

function resourcesPath(): string | null {
  const p = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  return typeof p === 'string' && p ? p : null
}

function unique(paths: Array<string | null | undefined>): string[] {
  const out: string[] = []
  for (const p of paths) {
    if (!p) continue
    const abs = path.resolve(p)
    if (!out.includes(abs)) out.push(abs)
  }
  return out
}

/** Candidate server.mjs locations for a connector folder, in priority order. */
export function connectorServerCandidates(folder: string): string[] {
  const res = resourcesPath()
  const appPath = electronAppPath()
  const cwd = process.cwd()
  const dir = typeof __dirname === 'string' ? __dirname : null
  return unique([
    // Packaged app: extraResources build/connectors -> resources/connectors
    res ? path.join(res, 'connectors', folder, 'server.mjs') : null,
    // Development / unpackaged: app root or build output
    appPath ? path.join(appPath, 'connectors', folder, 'server.mjs') : null,
    appPath ? path.join(appPath, 'build', 'connectors', folder, 'server.mjs') : null,
    // Dev fallbacks when the app path is unavailable (e.g. plain Node, tests)
    path.join(cwd, 'connectors', folder, 'server.mjs'),
    path.join(cwd, 'build', 'connectors', folder, 'server.mjs'),
    dir ? path.join(dir, '..', '..', 'connectors', folder, 'server.mjs') : null,
    dir ? path.join(dir, '..', '..', 'build', 'connectors', folder, 'server.mjs') : null
  ])
}

/** Find the bundled server.mjs for a connector folder, or throw a clear error listing where we looked. */
export function findConnectorServer(folder: string): string {
  const candidates = connectorServerCandidates(folder)
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch { /* keep looking */ }
  }
  throw new Error(
    'Bundled connector "' + folder + '" was not found. Looked for server.mjs in: ' + candidates.join(', ') +
    '. In a development checkout run "npm run build:connectors"; in an installed app reinstall Nimbus so resources/connectors is present.'
  )
}

export function isConnectorCommand(command: string | undefined | null): boolean {
  return /^\s*nimbus:/.test(command || '')
}

/**
 * Rewrite a "nimbus:<name>" connector config into a concrete stdio spawn config.
 * Non-connector configs are returned unchanged.
 */
export function resolveConnectorConfig(cfg: McpServerConfig): McpServerConfig {
  const raw = (cfg.command || '').trim()
  if (!raw.toLowerCase().startsWith('nimbus:')) return cfg
  const requested = raw.slice('nimbus:'.length).trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(requested)) {
    throw new Error('Invalid connector name "' + requested + '" in command "' + raw + '".')
  }
  const folder = BUNDLED_CONNECTORS[raw.toLowerCase()] || requested
  const serverPath = findConnectorServer(folder)
  const extraArgs = Array.isArray(cfg.args) ? cfg.args.map((a) => String(a)) : []
  const env: Record<string, string> = { ...(cfg.env || {}) }
  return {
    ...cfg,
    command: process.execPath,
    args: [serverPath, ...extraArgs],
    env,
    transport: cfg.transport || 'stdio'
  }
}

// ------------------------------------------------------------------ capability + health metadata
// Static capability descriptions for the bundled connectors, used by UI copy/health hints.
// Everything here is dependency-free and safe to import from plain Node (tests).
export interface ConnectorEnvField {
  key: string
  label: string
  description: string
  required?: boolean
  secret?: boolean
}

export interface ConnectorCapability {
  id: string
  folder: string
  label: string
  description: string
  auth: 'token-or-gh-cli-or-oauth' | 'oauth-device-code'
  env: ConnectorEnvField[]
  toolsets?: string[]
  domains?: string[]
  readOnlyEnv?: string
  lockdownEnv?: string
  authSteps: string[]
}

export const GITHUB_TOOLSET_NAMES = ['repos', 'issues', 'pull_requests', 'actions', 'releases', 'gists', 'notifications', 'discussions', 'projects', 'security', 'users']
export const OFFICE365_SCOPES = 'offline_access User.Read Mail.ReadWrite Mail.Send Calendars.ReadWrite Contacts.Read Files.Read Files.ReadWrite Files.ReadWrite.All Sites.Read.All Chat.ReadWrite Chat.ReadBasic Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Send Notes.Read.All Tasks.ReadWrite'
export const OFFICE365_DOMAINS = ['mail', 'calendar', 'contacts', 'teams', 'sharepoint-onedrive', 'excel', 'word-powerpoint-onenote', 'planner']

export const CONNECTOR_CAPABILITIES: Record<string, ConnectorCapability> = {
  github: {
    id: 'github',
    folder: 'github-mcp',
    label: 'GitHub',
    description: 'GitHub REST + GraphQL tools across repositories, issues, pull requests, Actions, releases/tags, gists, notifications, discussions, projects (read-only) and security alerts.',
    auth: 'token-or-gh-cli-or-oauth',
    env: [
      { key: 'GITHUB_TOKEN', label: 'Personal access token', description: 'Fine-grained PAT (or classic token). Also accepted: GITHUB_PERSONAL_ACCESS_TOKEN, GH_TOKEN, GITHUB_OAUTH_TOKEN.', secret: true },
      { key: 'GITHUB_TOOLSETS', label: 'Toolsets', description: 'Comma-separated toolset names or "all". Options: ' + GITHUB_TOOLSET_NAMES.join(', ') + '.' },
      { key: 'GITHUB_READ_ONLY', label: 'Read-only mode', description: 'Set to 1 (or true) to hide and deny all mutating tools.' },
      { key: 'GITHUB_LOCKDOWN', label: 'Repository lockdown', description: 'owner/repo: refuse access to any other repository and restrict searches to it.' },
      { key: 'GITHUB_API_BASE', label: 'API base URL', description: 'Optional, default https://api.github.com (GitHub Enterprise or tests).' },
      { key: 'GITHUB_OAUTH_CLIENT_ID', label: 'OAuth client id', description: 'Optional: enables oauth_sign_in_start / oauth_sign_in_complete device flow.', secret: true },
    ],
    toolsets: [...GITHUB_TOOLSET_NAMES],
    readOnlyEnv: 'GITHUB_READ_ONLY',
    lockdownEnv: 'GITHUB_LOCKDOWN',
    authSteps: [
      'Set GITHUB_TOKEN (or run "gh auth login" on this Mac; the server falls back to gh auth token)',
      'Or set GITHUB_OAUTH_CLIENT_ID and call oauth_sign_in_start / oauth_sign_in_complete',
      'Call get_authenticated_user or auth_status to verify the token (401 means expired/invalid: update the token and reconnect)',
    ],
  },
  office365: {
    id: 'office365',
    folder: 'office365-mcp',
    label: 'Office 365',
    description: 'Microsoft Graph tools across mail, calendar, contacts, Teams, SharePoint/OneDrive, Excel, Word/PowerPoint/OneNote text and Planner.',
    auth: 'oauth-device-code',
    env: [
      { key: 'OFFICE365_CLIENT_ID', label: 'Application (client) ID', description: 'Microsoft Entra ID app registration client id; enable "Allow public client flows" for device code sign-in.', required: true },
      { key: 'OFFICE365_TENANT_ID', label: 'Tenant', description: 'Tenant id/domain or "common" (default) / "organizations" for work accounts.' },
      { key: 'OFFICE365_CLIENT_SECRET', label: 'Client secret', description: 'Optional, only for confidential app registrations.', secret: true },
    ],
    domains: [...OFFICE365_DOMAINS],
    authSteps: [
      'Set OFFICE365_CLIENT_ID (and tenant/secret if needed) with delegated permissions: ' + OFFICE365_SCOPES,
      'Enable the connector, then call auth_status to confirm configuration',
      'Call sign_in_start, open verification_uri in a browser and enter user_code',
      'Call sign_in_complete (repeat while it reports pending_sign_in); tokens refresh automatically and are cached with 0600 permissions',
      'On 401 call sign_in_start / sign_in_complete to reconnect; on 403 ask a tenant admin for admin consent for the permissions, then reconnect',
    ],
  },
}

/** Look up bundled connector capability metadata from a config command ("nimbus:github", "nimbus:office365", …). */
export function connectorCapability(command: string | undefined | null): ConnectorCapability | null {
  const raw = (command || '').trim()
  if (!raw.toLowerCase().startsWith('nimbus:')) return null
  const requested = raw.slice('nimbus:'.length).trim().toLowerCase()
  const folder = BUNDLED_CONNECTORS[raw.toLowerCase()] || requested
  for (const cap of Object.values(CONNECTOR_CAPABILITIES)) {
    if (cap.folder === folder || cap.id === requested) return cap
  }
  return null
}

export interface ConnectorHealth {
  id: string
  folder: string
  state: 'ready' | 'needs-config' | 'needs-auth' | 'unknown'
  ready: boolean
  missing: string[]
  warnings: string[]
  hints: string[]
  tokenCachePath?: string
}

function truthy(v: string | undefined): boolean {
  const s = (v || '').trim().toLowerCase()
  return s === '1' || s === 'true' || s === 'yes' || s === 'on'
}

function readJsonFile(p: string): { ok: boolean; data?: Record<string, unknown>; mode?: number } {
  try {
    const mode = fs.statSync(p).mode & 0o777
    const raw = fs.readFileSync(p, 'utf8')
    const data = JSON.parse(raw) as unknown
    if (data && typeof data === 'object' && !Array.isArray(data)) return { ok: true, data: data as Record<string, unknown>, mode }
    return { ok: false, mode }
  } catch { return { ok: false } }
}

/**
 * Lightweight local health check for a connector config (no network, no process spawn).
 * Reports missing env vars, cached-token state, env warnings and actionable next steps.
 */
export function connectorHealth(cfg: McpServerConfig): ConnectorHealth {
  const command = cfg.command || ''
  const raw = command.trim().toLowerCase()
  const requested = raw.startsWith('nimbus:') ? raw.slice('nimbus:'.length).trim() : ''
  const folder = BUNDLED_CONNECTORS[raw] || requested
  const cap = connectorCapability(command)
  if (!cap) {
    return { id: requested || folder || 'unknown', folder: folder || '', state: 'unknown', ready: false, missing: [], warnings: [command ? 'Not a bundled connector command.' : 'No command configured.'], hints: [] }
  }
  const env = cfg.env || {}
  const missing: string[] = []
  const warnings: string[] = []
  const hints: string[] = []

  if (cap.id === 'github') {
    const tokenKeys = ['GITHUB_TOKEN', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'GH_TOKEN', 'GITHUB_OAUTH_TOKEN']
    const hasEnvToken = tokenKeys.some((k) => { const v = (env[k] || '').trim(); return Boolean(v && v !== 'YOUR_GITHUB_TOKEN') })
    const cachePath = (env.NIMBUS_GITHUB_TOKEN_PATH || '').trim() || path.join(os.homedir(), '.nimbus', 'connectors', 'github-token.json')
    const cached = readJsonFile(cachePath)
    const hasCached = Boolean(cached.ok && cached.data && typeof cached.data.access_token === 'string' && cached.data.access_token)
    const hasGhFallback = !truthy(env.GITHUB_DISABLE_GH_CLI)
    const lockRaw = (env.GITHUB_LOCKDOWN || '').trim()
    if (lockRaw && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(lockRaw)) warnings.push('GITHUB_LOCKDOWN is not in owner/repo form: "' + lockRaw + '".')
    const toolsetsRaw = (env.GITHUB_TOOLSETS || '').trim().toLowerCase()
    if (toolsetsRaw && toolsetsRaw !== 'all' && toolsetsRaw !== '*') {
      const aliases = new Set(['repo', 'repositories', 'repository', 'code', 'issue', 'pr', 'prs', 'pull', 'pulls', 'action', 'workflows', 'release', 'tags', 'gist', 'notification', 'notifications', 'discussion', 'project', 'projects', 'security', 'code_security', 'secret_protection', 'dependabot', 'user', 'users', 'search', ...GITHUB_TOOLSET_NAMES])
      const unknown = toolsetsRaw.split(/[,\s]+/).filter((x) => x && !aliases.has(x))
      if (unknown.length) warnings.push('Unknown GITHUB_TOOLSETS entries (ignored by server): ' + unknown.join(', ') + '.')
    }
    if (truthy(env.GITHUB_READ_ONLY)) hints.push('Read-only mode is on: write tools are hidden and denied.')
    if (lockRaw) hints.push('Locked down to ' + lockRaw + ': other repositories are refused.')
    if (hasEnvToken) return { id: cap.id, folder: cap.folder, state: 'ready', ready: true, missing: [], warnings, hints, tokenCachePath: cachePath }
    if (hasCached) { hints.push('Using cached OAuth token (no env token set).'); return { id: cap.id, folder: cap.folder, state: 'ready', ready: true, missing: [], warnings, hints, tokenCachePath: cachePath } }
    missing.push('GITHUB_TOKEN')
    hints.push('Set GITHUB_TOKEN to a fine-grained PAT, or run "gh auth login"' + (hasGhFallback ? ' (the server falls back to gh auth token)' : '') + ', or set GITHUB_OAUTH_CLIENT_ID and sign in with oauth_sign_in_start.')
    hints.push('Use get_authenticated_user or auth_status to verify; 401 means the token expired or is invalid — update it and reconnect.')
    return { id: cap.id, folder: cap.folder, state: 'needs-auth', ready: false, missing, warnings, hints, tokenCachePath: cachePath }
  }

  if (cap.id === 'office365') {
    const clientId = (env.OFFICE365_CLIENT_ID || '').trim()
    if (!clientId) missing.push('OFFICE365_CLIENT_ID')
    const cachePath = (env.NIMBUS_OFFICE365_TOKEN_PATH || '').trim() || path.join(os.homedir(), '.nimbus', 'connectors', 'office365-token.json')
    const cached = readJsonFile(cachePath)
    const hasToken = Boolean(cached.ok && cached.data && (typeof cached.data.access_token === 'string' || typeof cached.data.refresh_token === 'string'))
    if (cached.ok && cached.mode !== undefined && (cached.mode & 0o077) !== 0) warnings.push('Office 365 token cache permissions are ' + cached.mode.toString(8) + '; expected 0600 (the server rewrites it as 0600 on save).')
    if (!clientId) {
      hints.push('Create an Entra ID app registration with "Allow public client flows" enabled and delegated permissions: ' + OFFICE365_SCOPES + '.')
      hints.push('Set OFFICE365_CLIENT_ID, then reconnect the server.')
      return { id: cap.id, folder: cap.folder, state: 'needs-config', ready: false, missing, warnings, hints, tokenCachePath: cachePath }
    }
    if (!hasToken) {
      hints.push('Ask the assistant to call auth_status, then sign_in_start; open the verification link, enter the user code, then call sign_in_complete.')
      return { id: cap.id, folder: cap.folder, state: 'needs-auth', ready: false, missing: [], warnings, hints, tokenCachePath: cachePath }
    }
    const exp = Number(cached.data && cached.data.expires_at)
    if (Number.isFinite(exp) && exp <= Date.now() && !(cached.data && cached.data.refresh_token)) {
      warnings.push('Cached access token is expired and no refresh token is stored.')
      hints.push('Call sign_in_start, then sign_in_complete to reconnect.')
      return { id: cap.id, folder: cap.folder, state: 'needs-auth', ready: false, missing: [], warnings, hints, tokenCachePath: cachePath }
    }
    if (Number.isFinite(exp) && exp <= Date.now()) hints.push('Access token is expired; it will refresh automatically using the cached refresh token (otherwise call sign_in_start / sign_in_complete).')
    return { id: cap.id, folder: cap.folder, state: 'ready', ready: true, missing: [], warnings, hints, tokenCachePath: cachePath }
  }

  return { id: cap.id, folder: cap.folder, state: 'unknown', ready: false, missing, warnings, hints }
}
