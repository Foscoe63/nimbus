// Context management: token estimate + automatic summarisation of old turns.
import type { AgentInstance } from './instance'
import type { LoopMessage } from './types'
import { isAnthropic, oneShot } from './oneshot'
import { truncateMiddle } from './tools/util'
import { modsBridge } from '../mods/bridge'
import { estimateTextTokens } from '../../src/lib/estimate'

export const COMPACT_THRESHOLD = 0.8
const KEEP_TAIL = 6

export function estimateTokens(system: string, messages: LoopMessage[]): number {
  let tokens = estimateTextTokens(system)
  for (const m of messages) {
    tokens += estimateTextTokens(m.content)
    if (m.toolCalls) tokens += estimateTextTokens(JSON.stringify(m.toolCalls))
    if (m.attachments) for (const a of m.attachments) tokens += a.kind === 'image' ? 4000 : estimateTextTokens(a.data)
  }
  return tokens
}

const WINDOW_TABLE: Array<[RegExp, number]> = [
  [/claude/i, 200000],
  [/gpt-5/i, 400000],
  [/gpt-4\.1/i, 256000],
  [/gemini-2\.5/i, 256000],
  [/gemini/i, 256000],
  [/qwen3/i, 128000],
  [/llama-4/i, 128000],
  [/deepseek.*v4/i, 1048576],
  [/deepseek/i, 128000],
  [/qwen/i, 128000],
  [/llama/i, 128000]
]

/** Conservative known context windows by model substring (caps are safe underestimates of vendor maxima). */
export function modelContextWindow(model: string): number {
  for (const [re, n] of WINDOW_TABLE) if (re.test(model || '')) return n
  return 128000
}

export function contextWindow(inst: AgentInstance): number {
  return inst.ctx.deps.config().contextWindow || modelContextWindow(inst.model) || (isAnthropic(inst.providerId) ? 200000 : 128000)
}

function render(m: LoopMessage): string {
  if (m.role === 'tool') return '[tool result] ' + truncateMiddle(m.content, 1500)
  if (m.role === 'assistant') {
    const calls = (m.toolCalls || []).map((c) => '[called ' + c.name + ' ' + truncateMiddle(JSON.stringify(c.input), 300) + ']').join('\n')
    return 'Assistant: ' + m.content + (calls ? '\n' + calls : '')
  }
  return 'User: ' + m.content
}

/** Summarise everything but the last few turns into one message. Returns true if it compacted. */
export async function maybeCompact(inst: AgentInstance, force: boolean, system = '', estBase = 0): Promise<boolean> {
  const hooks = inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks
  const msgs = inst.messages
  if (msgs.length < 8 && !force) return false
  const est = Math.max(estimateTokens(system, msgs) + estBase, inst.lastInputTokens)
  const threshold = inst.ctx.deps.config().compactThreshold ?? COMPACT_THRESHOLD
  if (!force && est < contextWindow(inst) * threshold) return false
  let cut = msgs.length - KEEP_TAIL
  while (cut > 1 && msgs[cut].role === 'tool') cut--
  if (cut < 2) return false
  const head = msgs.slice(0, cut)
  const tail = msgs.slice(cut)
  const { fireHooks, hookPayloadBase } = await import('./hooks')
  await fireHooks(hooks, 'PreCompact', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), message_count: head.length }, inst.emit, inst.ctx.hookWarned)
  const tokensBefore = est
  const execCompact = async (): Promise<{ tokensBefore: number; tokensAfter: number } | { skip: true }> => {
  let transcript = head.map(render).join('\n\n')
  if (transcript.length > 80000) transcript = transcript.slice(0, 30000) + '\n… [middle omitted] …\n' + transcript.slice(transcript.length - 50000)
  let summary: string
  try {
    const r = await oneShot(
      inst,
      'You compress a coding-agent conversation so work can continue with less context. Write a dense, factual summary in markdown.',
      [{
        role: 'user',
        content:
          'Summarise the conversation below. Keep: the user\'s goals and constraints, decisions made, files read/changed (absolute paths) and how, commands run and their outcomes, errors and fixes, open TODOs, and the exact next step. Drop pleasantries and bulky tool output.\n\n<conversation>\n' +
          transcript +
          '\n</conversation>'
      }]
    )
    summary = r.text.trim()
  } catch (e) {
    inst.emit({ type: 'notice', level: 'warn', message: 'Could not summarise context: ' + (e instanceof Error ? e.message : String(e)) })
    return { skip: true }
  }
  if (!summary) {
    inst.emit({ type: 'notice', level: 'warn', message: 'Could not summarise context: the model returned an empty summary.' })
    return { skip: true }
  }
  inst.messages = [{ role: 'user', content: '[Summary of the earlier part of this conversation, generated automatically to free up context]\n\n' + summary }, ...tail]
  inst.lastInputTokens = 0
  if (inst.isRoot) inst.emit({ type: 'compacted', summary, messageCount: head.length })
  return { tokensBefore, tokensAfter: estimateTokens(system, inst.messages) + estBase }
  }
  // Mods may observe/wrap compaction, but a misbehaving mod must never block it:
  // if the bridge throws (or a mod never calls next), run the summarizer directly.
  let compacted: any
  try {
    compacted = await modsBridge.sessionCompact({ trigger: force ? 'manual' : 'auto', ...(inst.isRoot ? {} : { agentId: inst.id }) }, execCompact)
  } catch {
    compacted = inst.messages !== msgs ? { tokensBefore, tokensAfter: estimateTokens(system, inst.messages) + estBase } : await execCompact().catch(() => null)
  }
  if (!compacted || typeof compacted.tokensAfter !== 'number') return false
  await fireHooks(hooks, 'PostCompact', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), message_count: head.length }, inst.emit, inst.ctx.hookWarned)
  inst.emit({ type: 'notice', level: 'info', message: 'Context was getting full, so earlier turns were summarised (' + head.length + ' messages).' })
  return true
}
