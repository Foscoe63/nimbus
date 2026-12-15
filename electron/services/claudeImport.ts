// Import from Claude Desktop / Claude Code into Nimbus config (services layer).
import { app } from 'electron'
import os from 'os'
import { loadConfig } from '../store'
import { mergeHooks, mergeMcpServers, readClaudeSources } from '../agent/claudeImport'
import { updateConfig } from './appConfig'
import { startMcpFromConfig } from './agentHost'
import { log } from './log'

export async function importClaudeConfig(): Promise<{ mcpServers: number; hooks: number; skills: number; agents: number; sources: string[] }> {
  const found = readClaudeSources(os.homedir(), app.getPath('appData'))
  const cfg = await loadConfig()
  const mcp = mergeMcpServers(cfg.capabilities.mcpServers, found.mcpServers)
  const hooks = mergeHooks(cfg.code.hooks || [], found.hooks)
  if (mcp.added || hooks.added) {
    await updateConfig((c) => {
      c.capabilities.mcpServers = mcp.merged
      c.code.hooks = hooks.merged
    })
    startMcpFromConfig()
  }
  log.info('Claude import:', mcp.added, 'servers,', hooks.added, 'hooks,', found.skills, 'skills,', found.agents, 'agents from', found.sources.length, 'sources')
  return { mcpServers: mcp.added, hooks: hooks.added, skills: found.skills, agents: found.agents, sources: found.sources }
}
