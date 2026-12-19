// Resolves bundled connector commands ("nimbus:github", "nimbus:office365", or any "nimbus:<name>")
// into a concrete Node/Electron spawn: process.execPath + bundled server.mjs + ELECTRON_RUN_AS_NODE=1.
// No top-level electron import, so this module is safe to import from plain Node (tests).
import fs from 'fs'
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
  const env: Record<string, string> = { ...(cfg.env || {}), ELECTRON_RUN_AS_NODE: '1' }
  return {
    ...cfg,
    command: process.execPath,
    args: [serverPath, ...extraArgs],
    env,
    transport: cfg.transport || 'stdio'
  }
}
