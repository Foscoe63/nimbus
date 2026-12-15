// One-off model call (no tools) with the same provider/model as an agent. Used for WebFetch answers and compaction.
import type { AgentInstance } from './instance'
import { streamAnthropicTurn, streamOpenAITurn } from './llm'
import { getProvider } from '../providers/registry'
import type { LoopMessage, TurnResult } from './types'

export function providerBase(providerId: string, baseURL?: string): string {
  const p = getProvider(providerId)
  return baseURL || (p ? p.defaultBaseURL : '')
}

export function isAnthropic(providerId: string): boolean {
  const p = getProvider(providerId)
  return p ? p.type === 'anthropic' : providerId === 'anthropic'
}

export async function oneShot(
  inst: Pick<AgentInstance, 'providerId' | 'model' | 'baseURL' | 'apiKey' | 'signal'>,
  system: string,
  messages: LoopMessage[],
  opts?: { model?: string }
): Promise<{ text: string; result: TurnResult }> {
  const params = {
    baseURL: providerBase(inst.providerId, inst.baseURL),
    apiKey: inst.apiKey,
    model: opts?.model || inst.model,
    system,
    messages,
    tools: [],
    effort: 'low' as const,
    signal: inst.signal
  }
  const handlers = { onText: () => undefined, onThinking: () => undefined, onToolStart: () => undefined }
  const result = isAnthropic(inst.providerId) ? await streamAnthropicTurn(params, handlers) : await streamOpenAITurn(params, handlers)
  return { text: result.text, result }
}
