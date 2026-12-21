import type { ChatMessage } from './types'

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

export interface SlashInput {
  name: string
  args: string
}

/** Parse a slash command from composer input. Returns null for ordinary messages. */
export function parseSlashInput(text: string): SlashInput | null {
  const mm = /^\/([\p{L}\p{N}_:.-]+)(?:\s+([\s\S]*))?$/u.exec(text.trim())
  if (!mm) return null
  return { name: mm[1].toLowerCase(), args: (mm[2] || '').trim() }
}

/** The partial command name shown in the slash menu (only while no arguments are typed). */
export function slashQuery(text: string): string | undefined {
  const m = /^\s*\/([\p{L}\p{N}_:.-]*)$/u.exec(text)
  return m ? m[1] : undefined
}

/** Resolve typed composer input against a command list (case-insensitive, arguments preserved). */
export function resolveSlashCommand<T extends { name: string }>(
  commands: readonly T[],
  text: string
): { cmd: T; args: string } | null {
  const hit = parseSlashInput(text)
  if (!hit) return null
  const cmd = commands.find((c) => c.name.toLowerCase() === hit.name)
  return cmd ? { cmd, args: hit.args } : null
}

export function filterCommands<T extends { name: string; description?: string }>(cmds: readonly T[], q: string): T[] {
  const s = q.toLowerCase()
  if (!s) return cmds.slice()
  const starts = cmds.filter((c) => c.name.toLowerCase().startsWith(s))
  const incl = cmds.filter(
    (c) =>
      !c.name.toLowerCase().startsWith(s) &&
      (c.name.toLowerCase().includes(s) || (c.description || '').toLowerCase().includes(s))
  )
  return [...starts, ...incl]
}

const COMMAND_PROMPTS: Record<string, (arg: string) => string> = {
  subtask: (a) =>
    'Run the following as a background subtask: call the Agent tool with subagent_type "fork" and run_in_background true, ' +
    'then tell me briefly that it started and keep this conversation free for other work.\n\nSubtask:\n' + a,
  ultrareview: () =>
    'Do a thorough multi-agent review of the current working-tree changes (inspect them with git status and git diff). ' +
    'Launch 3 or 4 review subagents in parallel with the Agent tool, each read-only and each with a different lens: ' +
    '(1) correctness and edge cases, (2) security, (3) tests and coverage gaps, (4) style, naming and maintainability. ' +
    'Give each subagent the exact diff scope. When they finish, synthesize ONE prioritized review: blocking issues first, then ' +
    'suggestions, each with file:line references and a concrete fix. Do not modify any files.',
  skill: (a) => a
}

/** Preserve the selection marker so the host, not the model, resolves manual skills. */
export function userHistoryMessage(m: ChatMessage): ChatMessage {
  if (m.id?.startsWith('cmd:skill:')) return { role: 'user', content: m.content, id: m.id, attachments: m.attachments }
  return { role: 'user', content: expandCommandMessage(m), attachments: m.attachments }
}

/** Expand user-typed slash command messages (id "cmd:<name>:…") into the instruction the model should see. */
export function expandCommandMessage(m: ChatMessage): string {
  const id = m.id || ''
  if (!id.startsWith('cmd:')) return m.content
  const [, name, ...rest] = id.split(':')
  const typed = m.content.replace(/^\/\S+\s*/, '')
  if (name === 'skill') {
    const skill = rest[0] || ''
    return 'Use the "' + skill + '" skill (Skill tool)' + (typed ? ' with these arguments: ' + typed : '') + '.'
  }
  const f = COMMAND_PROMPTS[name]
  return f ? f(typed) : m.content
}
