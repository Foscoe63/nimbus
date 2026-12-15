// Import Claude Desktop / Claude Code configs (pure parsing + merge helpers).
import fs from 'fs'
import path from 'path'
import type { HookConfig, McpServerConfig } from '../../shared/types'
import { countAgentsInDir } from './agents'
import { discoverSkills } from './skills'

export interface ClaudeImportResult {
  mcpServers: McpServerConfig[]
  hooks: HookConfig[]
  skills: number
  agents: number
  sources: string[]
}

const HOOK_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'StopFailure', 'Setup', 'UserPromptSubmit', 'Stop', 'SubagentStart', 'SubagentStop', 'PermissionRequest', 'Notification', 'PreCompact', 'PostCompact', 'TaskCreated', 'TaskCompleted', 'FileChanged', 'InstructionsLoaded', 'CwdChanged', 'Elicitation'])

function readJson(file: string): any | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

function convertMcpServers(map: unknown, source: string): McpServerConfig[] {
  if (!map || typeof map !== 'object') return []
  const out: McpServerConfig[] = []
  for (const [name, raw] of Object.entries(map as Record<string, any>)) {
    if (!raw || typeof raw !== 'object' || typeof raw.command !== 'string' || !raw.command.trim()) continue
    out.push({
      id: 'claude-' + name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
      name,
      command: raw.command,
      args: Array.isArray(raw.args) ? raw.args.map(String) : [],
      env: raw.env && typeof raw.env === 'object' ? Object.fromEntries(Object.entries(raw.env).map(([k, v]) => [k, String(v)])) : {},
      cwd: raw.cwd ? String(raw.cwd) : undefined,
      enabled: true
    })
    void source
  }
  return out
}

function convertHooks(hooksRaw: unknown): HookConfig[] {
  if (!hooksRaw || typeof hooksRaw !== 'object') return []
  const out: HookConfig[] = []
  for (const [event, groups] of Object.entries(hooksRaw as Record<string, any>)) {
    if (!HOOK_EVENTS.has(event) || !Array.isArray(groups)) continue
    for (const g of groups) {
      const inner = g && Array.isArray(g.hooks) ? g.hooks : []
      for (const h of inner) {
        if (!h || h.type !== 'command' || typeof h.command !== 'string' || !h.command.trim()) continue
        out.push({
          event: event as HookConfig['event'],
          matcher: typeof g.matcher === 'string' && g.matcher ? g.matcher : undefined,
          command: h.command,
          timeoutMs: typeof h.timeout === 'number' ? h.timeout * 1000 : undefined
        })
      }
    }
  }
  return out
}

export function readClaudeSources(homeDir: string, appSupportDir: string): ClaudeImportResult {
  const sources: string[] = []
  const mcpServers: McpServerConfig[] = []
  const hooks: HookConfig[] = []
  const seenNames = new Set<string>()
  const pushMcp = (list: McpServerConfig[]): void => { for (const s of list) if (!seenNames.has(s.name)) { seenNames.add(s.name); mcpServers.push(s) } }

  const desktopFile = path.join(appSupportDir, 'Claude', 'claude_desktop_config.json')
  const desktop = readJson(desktopFile)
  if (desktop) { sources.push(desktopFile); pushMcp(convertMcpServers(desktop.mcpServers, desktopFile)) }

  const settingsFile = path.join(homeDir, '.claude', 'settings.json')
  const settings = readJson(settingsFile)
  if (settings) { sources.push(settingsFile); pushMcp(convertMcpServers(settings.mcpServers, settingsFile)); hooks.push(...convertHooks(settings.hooks)) }

  const dotFile = path.join(homeDir, '.claude.json')
  const dot = readJson(dotFile)
  if (dot) { sources.push(dotFile); pushMcp(convertMcpServers(dot.mcpServers, dotFile)) }

  const skills = discoverSkills([path.join(homeDir, '.claude', 'skills')], []).length
  const agents = countAgentsInDir(path.join(homeDir, '.claude', 'agents'))
  return { mcpServers, hooks, skills, agents, sources }
}

export function mergeMcpServers(existing: McpServerConfig[], imported: McpServerConfig[]): { merged: McpServerConfig[]; added: number } {
  const names = new Set(existing.map((s) => s.name.toLowerCase()))
  const merged = [...existing]
  let added = 0
  for (const s of imported) if (!names.has(s.name.toLowerCase())) { merged.push(s); names.add(s.name.toLowerCase()); added++ }
  return { merged, added }
}

export function mergeHooks(existing: HookConfig[], imported: HookConfig[]): { merged: HookConfig[]; added: number } {
  const key = (h: HookConfig): string => h.event + '|' + (h.matcher || '') + '|' + h.command
  const seen = new Set(existing.map(key))
  const merged = [...existing]
  let added = 0
  for (const h of imported) if (!seen.has(key(h))) { merged.push(h); seen.add(key(h)); added++ }
  return { merged, added }
}
