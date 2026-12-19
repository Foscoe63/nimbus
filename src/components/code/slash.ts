import { filterCommands, resolveSlashCommand, slashQuery, type SlashCommand } from '../../lib/slash'
import { getT } from '../../lib/i18n'
export type { SlashCommand }
export { filterCommands, resolveSlashCommand, slashQuery }

/** Display order mirrors the reference menu. */
export const SLASH_META = [
  { name: 'btw', description: 'Ask a quick side question without adding it to the session', arg: 'question', sessionOnly: true },
  { name: 'ultrareview', description: 'Review the working-tree changes with several parallel review agents', sessionOnly: true },
  { name: 'rewind', description: 'Go back to an earlier message and continue from there', sessionOnly: true },
  { name: 'fork', description: 'Duplicate this session at this point into a new session', sessionOnly: true },
  { name: 'subtask', description: 'Run a task in a background agent while you keep working', arg: 'task', sessionOnly: true },
  { name: 'mcp', description: 'Manage connectors and MCP servers' },
  { name: 'plugin', description: 'Manage plugins, skills and agents' },
  { name: 'feedback', description: 'Send feedback or report a problem' },
  { name: 'model', description: 'Choose the model for this session' },
  { name: 'effort', description: 'Set how much effort the model spends (low, medium, high)', arg: 'low | medium | high' },
  { name: 'fast', description: 'Toggle fast mode (low effort)' },
  { name: 'focus', description: 'Toggle the focused transcript (prose only)' },
  { name: 'plan', description: 'Toggle plan mode: explore and plan without changing anything' },
  { name: 'compact', description: 'Summarize older messages to free up context', sessionOnly: true },
  { name: 'clear', description: 'Clear this conversation and start a fresh context', sessionOnly: true }
] as const satisfies ReadonlyArray<Omit<SlashCommand, 'run'>>

export type CodeSlashName = (typeof SLASH_META)[number]['name']
export type CodeSlashHandler = (arg: string) => void

/**
 * Build the complete built-in command list from SLASH_META and an exhaustive handler map.
 * Adding a command to SLASH_META requires a handler in both Code screens at compile time.
 * Extra commands (mods / skills) are appended after built-ins so built-ins always win name conflicts.
 */
export function buildSlashCommands(
  handlers: Record<CodeSlashName, CodeSlashHandler>,
  extra: readonly SlashCommand[] = []
): SlashCommand[] {
  const t = getT()
  return [
    ...SLASH_META.map((m): SlashCommand => {
      const arg = 'arg' in m ? m.arg : undefined
      return {
        ...m,
        description: t('code.slash.' + m.name + '.desc') || m.description,
        arg: arg ? t('code.slash.' + m.name + '.arg') : undefined,
        run: handlers[m.name]
      }
    }),
    ...extra
  ]
}
