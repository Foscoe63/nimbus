import type { AgentRunRequest } from '../../shared/types'
import { truncateMiddle } from './tools/util'
import type { AgentDeps, LoopMessage } from './types'

/** Only a current, explicitly selected slash command can invoke a manual-only skill. */
export async function applyManualSkill(req: AgentRunRequest, deps: AgentDeps, messages: LoopMessage[]): Promise<void> {
  const source = req.messages.at(-1)
  const target = messages.at(-1)
  if (source?.role !== 'user' || target?.role !== 'user' || !source.id?.startsWith('cmd:skill:')) return
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(source.content.trim())
  const name = source.id.slice('cmd:skill:'.length, source.id.lastIndexOf(':'))
  if (!name || !match || match[1].toLowerCase() !== name.toLowerCase()) return
  const args = match[2] || ''
  const skill = await deps.skills.loadManual?.(name, args, req.tools.mcp ? deps.mcp : undefined)
  if (!skill) throw new Error('Skill not available for manual use: ' + name)
  const files = skill.files.length ? '\nBundled files relative to ' + skill.dir + ': ' + skill.files.join(', ') : ''
  target.content = 'Use the selected skill ' + skill.name + ':\n' + truncateMiddle(skill.body + files) + (args ? '\n\nUser arguments: ' + args : '')
}
