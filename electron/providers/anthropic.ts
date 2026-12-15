import type { ChatMessage, ChatChunk } from './types'
import { anthropicUserBlocks, textWithAttachments } from './content'
import { sseData, errMessage } from './sse'

export const ANTHROPIC_DEFAULT_BASE = 'https://api.anthropic.com/v1'

export function anthropicBase(baseURL?: string): string {
  return (baseURL || ANTHROPIC_DEFAULT_BASE).replace(/\/$/, '')
}

export function anthropicHeaders(apiKey: string): Record<string, string> {
  return { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
}

type AMsg = { role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }

/** Convert plain chat history (no tools) to Anthropic messages, merging same-role neighbours. */
export function toAnthropicMessages(messages: ChatMessage[]): { system?: string; messages: AMsg[] } {
  let system = ''
  const out: AMsg[] = []
  for (const m of messages) {
    if (m.role === 'system') {
      system += (system ? '\n\n' : '') + m.content
      continue
    }
    if (m.role === 'tool') continue
    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user'
    const blocks = role === 'user' ? anthropicUserBlocks(m) : m.content ? [{ type: 'text', text: textWithAttachments(m) }] : []
    if (!blocks.length) continue
    const last = out[out.length - 1]
    if (last && last.role === role) last.content.push(...blocks)
    else out.push({ role, content: blocks })
  }
  return { system: system || undefined, messages: out }
}

export async function listAnthropicModels(apiKey: string, baseURL?: string): Promise<string[]> {
  const res = await fetch(anthropicBase(baseURL) + '/models?limit=100', {
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', accept: 'application/json' }
  })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const json = (await res.json()) as { data?: Array<{ id?: string }> }
  return (json.data || []).map((m) => m.id).filter((x): x is string => Boolean(x)).sort()
}

export async function checkAnthropic(apiKey: string, baseURL?: string): Promise<{ ok: boolean; model?: string; error?: string }> {
  try {
    const models = await listAnthropicModels(apiKey, baseURL)
    return { ok: true, model: models[0] }
  } catch (e) {
    return { ok: false, error: errMessage(e) }
  }
}

export async function* chatAnthropic(req: {
  model: string
  messages: ChatMessage[]
  apiKey: string
  baseURL?: string
  signal?: AbortSignal
}): AsyncGenerator<ChatChunk> {
  const converted = toAnthropicMessages(req.messages)
  const body: Record<string, unknown> = { model: req.model, max_tokens: 8192, stream: true, messages: converted.messages }
  if (converted.system) body.system = [{ type: 'text', text: converted.system, cache_control: { type: 'ephemeral' } }]
  {
    const lastMsg = (body.messages as any[]).slice(-1)[0]
    if (lastMsg && Array.isArray(lastMsg.content) && lastMsg.content.length) {
      const last = lastMsg.content[lastMsg.content.length - 1]
      lastMsg.content[lastMsg.content.length - 1] = { ...last, cache_control: { type: 'ephemeral' } }
    }
  }
  let res: Response
  try {
    res = await fetch(anthropicBase(req.baseURL) + '/messages', {
      method: 'POST',
      headers: anthropicHeaders(req.apiKey),
      body: JSON.stringify(body),
      signal: req.signal
    })
  } catch (e) {
    if (req.signal && req.signal.aborted) return
    yield { type: 'error', error: 'Connection failed. ' + errMessage(e) }
    return
  }
  if (!res.ok || !res.body) {
    let detail = ''
    try { detail = await res.text() } catch { /* ignore */ }
    yield { type: 'error', error: 'HTTP ' + res.status + (detail ? ' — ' + detail.slice(0, 200) : '') }
    return
  }
  for await (const data of sseData(res.body)) {
    if (data === '[DONE]') return
    let json: { type?: string; delta?: { type?: string; text?: string }; error?: { message?: string } }
    try { json = JSON.parse(data) } catch { continue }
    if (json.type === 'content_block_delta' && json.delta && json.delta.type === 'text_delta' && json.delta.text) {
      yield { type: 'delta', content: json.delta.text }
    } else if (json.type === 'error') {
      yield { type: 'error', error: (json.error && json.error.message) || 'Provider error' }
      return
    }
  }
}
