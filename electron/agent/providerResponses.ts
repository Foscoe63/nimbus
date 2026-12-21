import { createHash } from 'crypto'
import { imageAttachments, textWithAttachments } from '../providers/content'
import { sseData } from '../providers/sse'
import type { LoopMessage, TurnHandlers, TurnParams, TurnResult } from './types'

function responseInput(messages: LoopMessage[]) {
  const items: Record<string, unknown>[] = []
  for (const m of messages) {
    if (m.role === 'tool') {
      const text = m.content || '(no output)'
      const output = m.image ? [{ type: 'input_text', text }, { type: 'input_image', image_url: `data:${m.image.mime};base64,${m.image.data}` }] : text
      items.push({ type: 'function_call_output', call_id: m.toolCallId, output })
    } else if (m.role === 'assistant') {
      if (m.content) items.push({ role: m.role, content: m.content })
      for (const c of m.toolCalls || []) items.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) })
    } else {
      const msg = { role: m.role, content: m.content, attachments: m.attachments }
      const text = textWithAttachments(msg)
      const images = imageAttachments(msg)
      items.push({ role: m.role, content: images.length ? [
        { type: 'input_text', text }, ...images.map(a => ({ type: 'input_image', image_url: a.data }))
      ] : text })
    }
  }
  return items
}

// Snapshot values, not object identities: hooks may rewrite accepted inputs,
// and compaction, repairs or deduplication can replace earlier transcript slots.
function digest(p: TurnParams, messages: LoopMessage[]) {
  return createHash('sha256').update(JSON.stringify([p.sessionId, p.baseURL, p.apiKey, p.model, p.system, p.tools, messages])).digest('hex')
}

/** Only the official endpoint, and only with a fresh, opt-in loop cursor.
 * Return null on a rejected request before streaming, never after generation. */
export async function responsesTurn(
  p: TurnParams, h: TurnHandlers, markEmitted: () => void, cacheKey: string, reasoning: boolean,
  httpError: (res: Response) => Promise<Error>,
  parseArgs: (raw: string) => { input: Record<string, unknown>; error?: string }
): Promise<TurnResult | null> {
  const cursor = p.cursor!
  const prev = cursor.previous
  cursor.previous = undefined
  const append = prev && p.messages.length > prev.count && digest(p, p.messages.slice(0, prev.count)) === prev.digest
  const body = {
    model: p.model, store: true, stream: true, prompt_cache_key: cacheKey,
    // Responses does not inherit instructions or the tool catalog.
    instructions: p.system || undefined,
    tools: p.tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: false })),
    reasoning: reasoning ? { effort: p.effort } : undefined,
    previous_response_id: append ? prev.id : undefined,
    input: responseInput(append ? p.messages.slice(prev.count) : p.messages),
    max_output_tokens: p.maxOutputTokens
  }
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + p.apiKey },
    body: JSON.stringify(body), signal: p.signal
  })
  if ([400, 404, 422].includes(res.status)) {
    cursor.disabled = true
    await res.body?.cancel()
    return null
  }
  if (!res.ok || !res.body) throw await httpError(res)
  let text = ''
  const started = new Set<string>()
  for await (const data of sseData(res.body)) {
    if (data === '[DONE]') break
    const ev = JSON.parse(data)
    if (ev.type === 'error' || ev.type === 'response.failed') throw new Error(ev.response?.error?.message || ev.message || 'Responses API failure')
    if (ev.type === 'response.output_text.delta' || ev.type === 'response.refusal.delta') {
      markEmitted()
      text += ev.delta
      h.onText(ev.delta)
    }
    if (ev.type === 'response.output_item.added' && ev.item?.type === 'function_call') {
      markEmitted()
      started.add(ev.item.call_id)
      h.onToolStart(ev.item.call_id, ev.item.name)
    }
    if (ev.type !== 'response.completed' && ev.type !== 'response.incomplete') continue
    const r = ev.response
    const complete = ev.type === 'response.completed'
    const toolCalls: TurnResult['toolCalls'] = []
    let finalText = ''
    let reusable = complete && Boolean(r.id)
    for (const item of r.output) {
      if (item.type === 'message') {
        for (const block of item.content) finalText += block.text || block.refusal || ''
      } else if (item.type === 'function_call') {
        if (!complete || !item.call_id || !item.name) throw new Error('Incomplete Responses tool call')
        if (!started.has(item.call_id)) { markEmitted(); h.onToolStart(item.call_id, item.name) }
        const parsed = parseArgs(item.arguments)
        try { if (JSON.stringify(JSON.parse(item.arguments)) !== JSON.stringify(parsed.input)) reusable = false } catch { reusable = false }
        toolCalls.push({ id: item.call_id, name: item.name, input: parsed.input, parseError: parsed.error })
      }
    }
    if (!text && finalText) { text = finalText; h.onText(text) }
    if (reusable && text === finalText) {
      const history: LoopMessage[] = [...p.messages, { role: 'assistant', content: text,
        toolCalls: toolCalls.length ? toolCalls.map(({ id, name, input }) => ({ id, name, input })) : undefined }]
      cursor.previous = { id: r.id, count: history.length, digest: digest(p, history) }
    }
    return { text, thinking: '', toolCalls, stop: !complete ? 'length' : toolCalls.length ? 'tool_use' : 'stop',
      usage: r.usage ? { inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, cacheReadTokens: r.usage.input_tokens_details?.cached_tokens || 0 } : undefined }
  }
  throw new Error('Responses stream interrupted before completion')
}
