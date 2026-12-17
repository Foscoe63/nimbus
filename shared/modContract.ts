// The mod API contract. ADDITIVE ONLY within a major version: events and `$` namespaces may be added,
// never renamed or removed, so mods written against 1.x keep working. tests/run.mjs checks that
// docs/MODS.md documents every entry here, and that nothing here disappears.
export const MOD_API_VERSION = '1.0'

export const MOD_EVENTS = [
  'session.start', 'prompt.submit', 'prompt.compose', 'command.run', 'tool.call',
  'turn.start', 'turn.step', 'turn.complete', 'ui.render', 'ui.press', 'ui.close'
] as const

export const MOD_NAMESPACES = [
  'ui', 'session', 'model', 'fs', 'process', 'store', 'state', 'clock', 'command', 'tool', 'mcp', 'agent'
] as const

export type ModEvent = (typeof MOD_EVENTS)[number]
