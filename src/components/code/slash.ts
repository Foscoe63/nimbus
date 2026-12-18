export interface SlashCommand {
  name: string
  description: string
  /** takes free text after the name (shows "/name " in the input when picked) */
  arg?: string
  /** only valid inside an existing session */
  sessionOnly?: boolean
  skill?: boolean
  /** provided by an enabled mod */
  mod?: boolean
  run(arg: string): void
}

/** Display order mirrors the reference menu. */
export const SLASH_META: Array<Omit<SlashCommand, 'run'>> = [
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
]

export function filterCommands(cmds: SlashCommand[], q: string): SlashCommand[] {
  const s = q.toLowerCase()
  if (!s) return cmds
  const starts = cmds.filter((c) => c.name.toLowerCase().startsWith(s))
  const incl = cmds.filter((c) => !c.name.toLowerCase().startsWith(s) && (c.name.toLowerCase().includes(s) || c.description.toLowerCase().includes(s)))
  return [...starts, ...incl]
}
