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
      'Bundled GitHub MCP server (ships with Nimbus, no install). Paste a fine-grained personal access token as GITHUB_TOKEN (or run "gh auth login" — it falls back to gh auth token), then enable. Tools cover repos, issues, pull requests, actions, releases/tags, gists, notifications, discussions, projects (read-only) and security alerts. Tune with GITHUB_TOOLSETS (comma-separated: repos,issues,pull_requests,actions,releases,gists,notifications,discussions,projects,security,users or all), GITHUB_READ_ONLY=1 to hide/deny write tools, and GITHUB_LOCKDOWN=owner/repo to refuse access to other repos.',
    config: {
      id: 'github',
      name: 'GitHub',
      command: 'nimbus:github',
      args: [],
      env: {
        GITHUB_TOKEN: '',
        GITHUB_TOOLSETS: '',
        GITHUB_READ_ONLY: '',
        GITHUB_LOCKDOWN: '',
        GITHUB_API_BASE: '',
      },
      enabled: false,
      transport: 'stdio',
      headers: {},
    },
  },
  {
    id: 'office365',
    name: 'Office 365',
    blurb:
      'Bundled Office 365 MCP server for Microsoft Graph (ships with Nimbus, no install): mail (folders, search, read, attachments, drafts, reply/forward, move/delete), calendar (events, meeting times), contacts, Teams (chats, channels, messages), SharePoint/OneDrive (sites, drives, search, upload/download, Excel ranges/tables, Word/PowerPoint text, OneNote), and Planner. Auth steps: set OFFICE365_CLIENT_ID (and tenant/secret if needed) with "Allow public client flows" + delegated permissions in Entra ID, enable the connector, then ask the assistant to run sign_in_start, open the verification link and enter the user code, and call sign_in_complete (use auth_status to check health/reconnect; tokens refresh automatically).',
    config: {
      id: 'office365',
      name: 'Office 365',
      command: 'nimbus:office365',
      args: [],
      env: { OFFICE365_TENANT_ID: '', OFFICE365_CLIENT_ID: '', OFFICE365_CLIENT_SECRET: '' },
      enabled: false,
      transport: 'stdio',
      headers: {},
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
