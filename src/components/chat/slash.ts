import type { Attachment, SkillInfo } from '../../lib/types'
import { parseSlashInput, type SlashCommand } from '../../lib/slash'
export { filterCommands, resolveSlashCommand, slashQuery } from '../../lib/slash'

/** Built-in Chat-mode slash commands. Commands that need an open chat check availability at run time. */
export const CHAT_SLASH_META = [
  { name: 'clear', description: 'Clear this conversation and start a fresh context' },
  { name: 'plugin', description: 'Manage plugins, skills and agents' }
] as const satisfies ReadonlyArray<Omit<SlashCommand, 'run'>>

export const CHAT_SLASH_COMMANDS: ReadonlyArray<Omit<SlashCommand, 'run'>> = CHAT_SLASH_META

export type ChatSlashName = (typeof CHAT_SLASH_META)[number]['name']

export interface ChatSlashContext {
  conversationId: string | null
  attachments: Attachment[]
}

export type ChatSlashHandler = (args: string, ctx: ChatSlashContext) => boolean

export function isChatSlashCommand(name: string): name is ChatSlashName {
  return CHAT_SLASH_META.some((c) => c.name === name)
}

/** Run a built-in Chat slash command. Returns null when the text is not a built-in command. */
export function runChatSlashCommand(
  text: string,
  ctx: ChatSlashContext,
  handlers: Record<ChatSlashName, ChatSlashHandler>
): boolean | null {
  const input = parseSlashInput(text)
  if (!input || !isChatSlashCommand(input.name)) return null
  return handlers[input.name](input.args, ctx)
}

/** Parse a slash command typed in a Chat composer. Returns null for ordinary messages. */
export const parseChatSlash = parseSlashInput

export interface ChatSkillHit {
  name: string
  args: string
}

/** Match a typed slash command against the enabled skills. */
export function resolveChatSkill(text: string, skills: ReadonlyArray<Pick<SkillInfo, 'name' | 'enabled' | 'userInvocable'>>): ChatSkillHit | null {
  const input = parseSlashInput(text)
  if (!input) return null
  const skill = skills.find((s) => s.enabled && s.userInvocable !== false && s.name.toLowerCase() === input.name)
  return skill ? { name: skill.name, args: input.args } : null
}
