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
    blurb: 'One-click remote GitHub MCP — paste a fine-grained PAT in the editor, then enable.',
    config: {
      id: 'github',
      name: 'GitHub',
      command: '',
      args: [],
      env: {},
      enabled: false,
      transport: 'http',
      url: 'https://api.githubcopilot.com/mcp/',
      headers: { Authorization: 'Bearer YOUR_GITHUB_TOKEN' },
    },
  },
  {
    id: 'office365',
    name: 'Office 365',
    blurb:
      'Requires a locally installed Office365 MCP server binary (Claude ships its own; Nimbus does not bundle one) — set the command path, then sign in with Microsoft on first run.',
    config: {
      id: 'office365',
      name: 'Office 365',
      command: '',
      args: [],
      env: { OFFICE365_TENANT_ID: '', OFFICE365_CLIENT_ID: '' },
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
