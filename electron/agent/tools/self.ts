// Tools for Nimbus's own settings and plugins. Approval rules live in permissions.ts.
import type { Tool } from '../instance'
import { applyChanges, describeChanges, parseChanges, readSettings } from '../selfConfig'
import { PLUGIN_ACTIONS, type PluginCommand } from '../pluginInstall'

const fail = (e: unknown): { output: string; isError: true } => ({ output: e instanceof Error ? e.message : String(e), isError: true })

export const NimbusSettings: Tool = {
  name: 'NimbusSettings',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot && !!inst.ctx.deps.self,
  description: () =>
    'Read or change Nimbus\'s own settings (this app). action "get" returns the settings under path (omit path for all). action "set" takes changes, an object of dotted path → new value, e.g. {"theme":"dark","appearance.zoom":110}, and applies them at once. Lists are replaced whole: get first, then send the full list. Use this instead of editing nimbus-config.json. Secrets show as [hidden]; keep that text to leave them unchanged. API keys can only be entered by the user in Settings.',
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['get', 'set'] },
      path: { type: 'string', description: 'get: dotted path, e.g. "code" or "capabilities.mcpServers"' },
      changes: { type: 'object', description: 'set: dotted path → new value', additionalProperties: true }
    },
    required: ['action']
  },
  async run(inst, input) {
    const self = inst.ctx.deps.self
    if (!self) return fail('Settings are unavailable in this session.')
    if (input.action === 'get') {
      const r = readSettings(self.settings(), String(input.path || ''))
      return 'error' in r ? fail(r.error) : { output: JSON.stringify(r.value, null, 2) }
    }
    if (input.action !== 'set') return fail('action must be get or set')
    const r = parseChanges(input.changes)
    if ('error' in r) return fail(r.error)
    try { await self.update((c) => applyChanges(c, r.changes)) } catch (e) { return fail(e) }
    return { output: 'Saved and applied:\n' + describeChanges(r.changes) }
  }
}

export const NimbusPlugins: Tool = {
  name: 'NimbusPlugins',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot && !!inst.ctx.deps.self,
  description: () =>
    'Install and manage plugins for Nimbus itself (this app). Use it when the user types "/plugin install <name>" or asks to add a plugin, e.g. superpowers. Plugins add skills, agents, MCP servers and hooks. The official Claude marketplace is built in; add others by owner/repo. For a plugin made for Claude or OpenCode, "check" reports which parts work in Nimbus and "migrate" installs a converted copy that stays off until the user has seen the changes and turns it on; both take a plugin name or the full path of a folder (a plugin, a project with .opencode, or ~/.config/opencode). OpenCode plugins written as TypeScript cannot be converted: offer to port them by hand as a Nimbus mod. A new plugin is active from the user\'s next message.',
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...PLUGIN_ACTIONS] },
      name: { type: 'string', description: 'plugin name (or name@marketplace), search words, owner/repo for add_marketplace, or a folder path for check and migrate' },
      marketplace: { type: 'string', description: 'optional marketplace name' }
    },
    required: ['action']
  },
  async run(inst, input) {
    const self = inst.ctx.deps.self
    if (!self) return fail('Plugins are unavailable in this session.')
    try { return { output: await self.plugins(input as unknown as PluginCommand) } } catch (e) { return fail(e) }
  }
}
