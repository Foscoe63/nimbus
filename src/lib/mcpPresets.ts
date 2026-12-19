import type { McpServerConfig } from './types'

/**
 * MCP server presets for Settings - Plugins - Connectors.
 *
 * Applying a preset only opens the existing MCP editor prefilled with the
 * preset's config (disabled, so nothing connects until the user finishes
 * setup in the editor and enables it). The template configs below are never
 * saved as-is: presetToConfig stamps a fresh id and deep-copies the
 * mutable fields (args/env/headers) on every apply.
 */
export interface McpPreset {
  id: string
  name: string
  blurb: string
  config: McpServerConfig
}

export const MCP_PRESETS: McpPreset[] = [
  {
    id: 'github',
    name: 'GitHub',
    blurb:
      'Bundled GitHub MCP server (ships with Nimbus, no install). Paste a fine-grained personal access token as GITHUB_TOKEN in Environment variables, then enable — the assistant can search repos/code/issues, read files and open issues/PRs.',
    config: {
      id: 'github',
      name: 'GitHub',
      command: 'nimbus:github',
      args: [],
      env: { GITHUB_TOKEN: '' },
      enabled: false,
      transport: 'stdio',
      headers: {},
    },
  },
  {
    id: 'office365',
    name: 'Office 365',
    blurb:
      'Bundled Office 365 MCP server for Microsoft Graph (mail, calendar, OneDrive; ships with Nimbus, no install). Set OFFICE365_CLIENT_ID (and tenant/secret if needed), enable it, then ask the assistant to sign in — it starts a device-code flow (open the link, enter the code) and can then list/read/send mail, manage events and read OneDrive text files.',
    config: {
      id: 'office365',
      name: 'Office 365',
      command: 'nimbus:office365',
      args: [],
      env: { OFFICE365_TENANT_ID: '', OFFICE365_CLIENT_ID: '', OFFICE365_CLIENT_SECRET: '' },
      enabled: false,
      transport: 'stdio',
    },
  },
  {
    id: 'remote-http',
    name: 'Remote HTTP template',
    blurb: 'Blank Streamable-HTTP/SSE server template — fill in the endpoint URL (and headers, if needed), then enable.',
    config: {
      id: 'remote-http',
      name: 'Remote HTTP template',
      command: '',
      args: [],
      env: {},
      enabled: false,
      transport: 'http',
      url: '',
      headers: {},
    },
  },
]

/** Stamp a fresh unique id (same Date.now/random style as uid() in lib/api) and deep-copy mutable fields. */
export function presetToConfig(p: McpPreset): McpServerConfig {
  const fresh = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  return {
    ...p.config,
    id: p.id + '-' + fresh.slice(-6),
    args: [...p.config.args],
    env: { ...p.config.env },
    ...(p.config.headers ? { headers: { ...p.config.headers } } : {}),
  }
}
