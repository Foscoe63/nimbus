// Streaming single-turn calls with tool support for OpenAI-compatible endpoints and Anthropic.
import { classifyFailure, parseRetryAfter, withRetries } from './retry'
import type { LoopMessage, ToolDef, TurnHandlers, TurnParams, TurnResult } from './types'
import { anthropicUserBlocks, openAIUserContent, textWithAttachments } from '../providers/content'
import { anthropicBase, anthropicHeaders } from '../providers/anthropic'
import { SYSTEM_STATIC_BREAKPOINT } from './prompt'
import { responsesTurn } from './providerResponses'
import { createHash } from 'crypto'
import { sseData } from '../providers/sse'
import { isMlxBaseURL, resolveMlxTarget } from '../services/mlx'

function newId(prefix: string): string {
  return prefix + Math.random().toString(36).slice(2, 12)
}

async function httpError(res: Response): Promise<Error> {
  let detail = ''
  try { detail = await res.text() } catch { /* ignore */ }
  const err = new Error('HTTP ' + res.status + (detail ? ' — ' + detail.slice(0, 400) : '')) as Error & { retryAfterMs?: number }
  err.retryAfterMs = parseRetryAfter(res.headers.get('retry-after'))
  return err
}

export function parseToolArgs(raw: string): { input: Record<string, unknown>; error?: string } {
  const s = (raw || '').trim()
  if (!s) return { input: {} }
  try {
    const v = JSON.parse(s)
    if (v && typeof v === 'object' && !Array.isArray(v)) return { input: v as Record<string, unknown> }
    return { input: {}, error: 'Tool arguments must be a JSON object' }
  } catch {
    // common repair: truncated JSON missing closing braces
    for (const tail of ['}', '"}', '"}}', ']}']) {
      try {
        const v = JSON.parse(s + tail)
        if (v && typeof v === 'object') return { input: v as Record<string, unknown> }
      } catch { /* keep trying */ }
    }
    return { input: {}, error: 'Could not parse tool arguments as JSON: ' + s.slice(0, 200) }
  }
}

// ---------- inline <think> splitting (local reasoning models) ----------
class ThinkSplitter {
  private inThink = false
  private buf = ''
  constructor(private onText: (s: string) => void, private onThink: (s: string) => void) {}
  push(chunk: string): void {
    this.buf += chunk
    for (;;) {
      const tag = this.inThink ? '</think>' : '<think>'
      const i = this.buf.indexOf(tag)
      if (i >= 0) {
        this.emit(this.buf.slice(0, i))
        this.buf = this.buf.slice(i + tag.length)
        this.inThink = !this.inThink
        continue
      }
      // hold back a possible partial tag at the end
      let keep = 0
      for (let k = Math.min(tag.length - 1, this.buf.length); k > 0; k--) {
        if (tag.startsWith(this.buf.slice(this.buf.length - k))) { keep = k; break }
      }
      this.emit(this.buf.slice(0, this.buf.length - keep))
      this.buf = this.buf.slice(this.buf.length - keep)
      return
    }
  }
  flush(): void {
    this.emit(this.buf)
    this.buf = ''
  }
  private emit(s: string): void {
    if (!s) return
    if (this.inThink) this.onThink(s)
    else this.onText(s)
  }
}

// ---------- OpenAI-compatible ----------
export function toOpenAIAgentMessages(system: string, messages: LoopMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  if (system) out.push({ role: 'system', content: system })
  for (const m of messages) {
    if (m.role === 'system') out.push({ role: 'system', content: m.content })
    else if (m.role === 'user') out.push({ role: 'user', content: openAIUserContent({ role: 'user', content: m.content, attachments: m.attachments }) })
    else if (m.role === 'assistant') {
      const msg: Record<string, unknown> = { role: 'assistant', content: m.content || '' }
      if (m.toolCalls && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.input || {}) }
        }))
      }
      out.push(msg)
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.image ? [{ type: 'text', text: m.content || '(image)' }, { type: 'image_url', image_url: { url: 'data:' + m.image.mime + ';base64,' + m.image.data } }] : m.content || '(no output)' })
    }
  }
  return out
}

export function isRetryableError(e: unknown): boolean {
  const k = classifyFailure(e).kind
  return k !== 'cert' && k !== 'other'
}

async function streamOpenAITurnOnce(p: TurnParams, h: TurnHandlers, markEmitted: () => void): Promise<TurnResult> {
  const official = /^https:\/\/api\.openai\.com\/v1\/?$/.test(p.baseURL)
  const reasoning = official && /^(?:o[134]|gpt-5)(?:[.-]|$)/i.test(p.model) && !/chat|pro/i.test(p.model)
  const cacheKey = promptCacheKeyFor(p.baseURL, JSON.stringify([p.model, splitSystemPrompt(p.system).staticPart]))
  p = { ...p, system: p.system.replace(SYSTEM_STATIC_BREAKPOINT, '\n\n') }
  if (official && cacheKey && p.cursor && !p.cursor.disabled && (!p.maxOutputTokens || p.maxOutputTokens >= 16)) {
    const result = await responsesTurn(p, h, markEmitted, cacheKey, reasoning, httpError, parseToolArgs)
    if (result) return result
  }
  const url = (p.baseURL || '').replace(/\/$/, '') + '/chat/completions'
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (p.apiKey) headers.authorization = 'Bearer ' + p.apiKey
  if (/openrouter\.ai/.test(p.baseURL || '')) headers['x-title'] = 'Nimbus'
  const body: Record<string, unknown> = {
    model: p.model,
    messages: toOpenAIAgentMessages(p.system, p.messages),
    stream: true,
    stream_options: { include_usage: true }
  }
  if (reasoning) body.reasoning_effort = p.effort
  if (p.maxOutputTokens) body[official ? 'max_completion_tokens' : 'max_tokens'] = p.maxOutputTokens
  if (cacheKey) body.prompt_cache_key = cacheKey
  if (p.tools.length) {
    body.tools = p.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }))
  }
  let res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: p.signal })
  if (res.status === 400 && body.stream_options) {
    // Retry parameter rejection once; never drop the reserved output limit.
    if (reasoning) delete body.reasoning_effort
    else delete body.stream_options
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: p.signal })
  }
  if (!res.ok || !res.body) throw await httpError(res)

  let text = ''
  let thinking = ''
  let finish = ''
  let usage: TurnResult['usage']
  type Acc = { index: number; id: string; name: string; args: string; started: boolean }
  const calls: Acc[] = []
  const byIndex = new Map<number, Acc>()
  const split = new ThinkSplitter(
    (s) => { text += s; h.onText(s) },
    (s) => { thinking += s; h.onThinking(s) }
  )

  for await (const data of sseData(res.body)) {
    if (data === '[DONE]') break
    let json: any
    try { json = JSON.parse(data) } catch { continue }
    if (json.error) throw new Error(typeof json.error === 'string' ? json.error : json.error.message || 'Provider error')
    if (json.usage && (json.usage.prompt_tokens != null || json.usage.completion_tokens != null)) {
      usage = { inputTokens: json.usage.prompt_tokens || 0, outputTokens: json.usage.completion_tokens || 0, cacheReadTokens: json.usage.prompt_tokens_details?.cached_tokens || 0 }
    }
    const choice = json.choices && json.choices[0]
    if (!choice) continue
    const d = choice.delta || {}
    const reasoning = d.reasoning_content || d.reasoning
    if (typeof reasoning === 'string' && reasoning) { markEmitted(); thinking += reasoning; h.onThinking(reasoning) }
    if (typeof d.content === 'string' && d.content) { markEmitted(); split.push(d.content) }
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const idx = typeof tc.index === 'number' ? tc.index : 0
        let acc = byIndex.get(idx)
        // Some servers reuse index 0 for every parallel call; a new id means a new call.
        if (acc && tc.id && acc.id && tc.id !== acc.id) acc = undefined
        if (!acc) {
          acc = { index: idx, id: tc.id || '', name: '', args: '', started: false }
          byIndex.set(idx, acc)
          calls.push(acc)
        }
        if (tc.id && !acc.id) acc.id = tc.id
        const fn = tc.function || {}
        if (fn.name) acc.name += fn.name
        if (fn.arguments != null) acc.args += typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments)
        if (!acc.started && acc.name) {
          if (!acc.id) acc.id = newId('call_')
          acc.started = true
          markEmitted(); h.onToolStart(acc.id, acc.name)
        }
      }
    }
    if (choice.finish_reason) finish = choice.finish_reason
  }
  split.flush()

  const toolCalls = calls
    .filter((c) => c.name)
    .map((c) => {
      const parsed = parseToolArgs(c.args)
      return { id: c.id || newId('call_'), name: c.name, input: parsed.input, parseError: parsed.error }
    })
  const stop: TurnResult['stop'] = toolCalls.length ? 'tool_use' : finish === 'length' ? 'length' : finish === 'stop' || !finish ? 'stop' : 'other'
  return { text, thinking, toolCalls, stop, usage }
}

// Providers match the serialized tool catalog as part of their cache prefix.
function stablePrefix(p: TurnParams): TurnParams {
  return { ...p, tools: [...p.tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0) }
}

export async function streamOpenAITurn(p: TurnParams, h: TurnHandlers): Promise<TurnResult> {
  p = stablePrefix(p)
  return withRetries(async (markEmitted) => {
    // Local MLX: resolve the model bundle and start mlx_lm.server (OpenAI-compatible) before the request.
    // The server takes the local bundle path as the request model.
    const params = isMlxBaseURL(p.baseURL)
      ? await resolveMlxTarget(p.model, p.baseURL, p.signal).then((t) => ({ ...p, baseURL: t.baseURL, model: t.model }))
      : p
    return streamOpenAITurnOnce(params, h, markEmitted)
  }, p.signal, h.onRetry, { heartbeat: h.onWait })
}

// ---------- Anthropic ----------
type AMsg = { role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }

export function toAnthropicAgentMessages(messages: LoopMessage[]): AMsg[] {
  const out: AMsg[] = []
  const push = (role: 'user' | 'assistant', blocks: Array<Record<string, unknown>>): void => {
    if (!blocks.length) return
    const last = out[out.length - 1]
    if (last && last.role === role) last.content.push(...blocks)
    else out.push({ role, content: blocks })
  }
  for (const m of messages) {
    if (m.role === 'system') continue
    if (m.role === 'user') {
      const blocks = anthropicUserBlocks({ role: 'user', content: m.content, attachments: m.attachments })
      // tool_result blocks must lead the user message
      const last = out[out.length - 1]
      if (last && last.role === 'user') last.content.push(...blocks)
      else push('user', blocks)
    } else if (m.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = []
      if (m.rawBlocks) blocks.push(...m.rawBlocks)
      if (m.content && m.content.trim()) blocks.push({ type: 'text', text: textWithAttachments({ role: 'assistant', content: m.content }) })
      for (const c of m.toolCalls || []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input || {} })
      push('assistant', blocks)
    } else if (m.role === 'tool') {
      const block: Record<string, unknown> = m.image ? { type: 'tool_result', tool_use_id: m.toolCallId, content: [{ type: 'text', text: m.content || '(image)' }, { type: 'image', source: { type: 'base64', media_type: m.image.mime, data: m.image.data } }], is_error: Boolean(m.isError) } : { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content || '(no output)', is_error: Boolean(m.isError) }
      const last = out[out.length - 1]
      if (last && last.role === 'user') {
        const firstNonResult = last.content.findIndex((b) => b.type !== 'tool_result')
        if (firstNonResult === -1) last.content.push(block)
        else last.content.splice(firstNonResult, 0, block)
      } else push('user', [block])
    }
  }
  const lastMsg = out[out.length - 1]
  if (lastMsg && lastMsg.content.length) {
    const lastBlock = lastMsg.content[lastMsg.content.length - 1]
    if (!['thinking', 'redacted_thinking'].includes(String(lastBlock.type))) lastMsg.content[lastMsg.content.length - 1] = { ...lastBlock, cache_control: { type: 'ephemeral' } }
  }
  return out
}

export const THINKING_BUDGET: Record<'low' | 'medium' | 'high', number> = { low: 0, medium: 2048, high: 8192 }

export function splitSystemPrompt(system: string): { staticPart: string; dynamicPart: string } {
  const idx = (system || '').indexOf(SYSTEM_STATIC_BREAKPOINT)
  if (idx < 0) return { staticPart: system || '', dynamicPart: '' }
  return { staticPart: system.slice(0, idx), dynamicPart: system.slice(idx + SYSTEM_STATIC_BREAKPOINT.length) }
}

/** prompt_cache_key only for providers with server-side prefix caching (OpenAI / OpenRouter). */
export function promptCacheKeyFor(baseURL: string, seed: string | undefined): string | null {
  let host = ''
  try { host = new URL(baseURL || '').hostname } catch { return null }
  if (host !== 'api.openai.com' && host !== 'openrouter.ai') return null
  return 'nimbus-' + createHash('sha256').update(seed || 'default').digest('hex').slice(0, 24)
}

export function anthropicRequestBody(p: TurnParams, withThinking: boolean): Record<string, unknown> {
  p = stablePrefix(p)
  const desired = withThinking ? THINKING_BUDGET[p.effort] : 0
  const maxTokens = Math.min(p.maxOutputTokens ?? Infinity, desired + 8192)
  const budget = maxTokens > desired ? desired : 0
  const body: Record<string, unknown> = {
    model: p.model,
    max_tokens: maxTokens,
    stream: true,
    messages: toAnthropicAgentMessages(p.messages)
  }
  {
    const { staticPart, dynamicPart } = splitSystemPrompt(p.system || '')
    const blocks: Array<Record<string, unknown>> = []
    if (staticPart) blocks.push({ type: 'text', text: staticPart, cache_control: { type: 'ephemeral' } })
    if (dynamicPart) blocks.push({ type: 'text', text: dynamicPart, cache_control: { type: 'ephemeral' } })
    if (blocks.length) body.system = blocks
  }
  if (budget) body.thinking = { type: 'enabled', budget_tokens: budget }
  if (p.tools.length) body.tools = p.tools.map((t: ToolDef, i: number) => i === p.tools.length - 1 ? { name: t.name, description: t.description, input_schema: t.schema, cache_control: { type: 'ephemeral' } } : { name: t.name, description: t.description, input_schema: t.schema })
  return body
}

async function streamAnthropicTurnOnce(p: TurnParams, h: TurnHandlers, markEmitted: () => void): Promise<TurnResult> {
  const url = anthropicBase(p.baseURL) + '/messages'
  const headers = anthropicHeaders(p.apiKey || '')
  let res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(anthropicRequestBody(p, true)), signal: p.signal })
  if (res.status === 400 && p.effort !== 'low') {
    // the model may not support extended thinking with a budget; retry once without it
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(anthropicRequestBody(p, false)), signal: p.signal })
  }
  if (!res.ok || !res.body) throw await httpError(res)

  type Block = { type: string; id?: string; name?: string; text?: string; thinking?: string; signature?: string; json?: string; data?: string }
  const blocks = new Map<number, Block>()
  let stopReason = ''
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  let sawUsage = false

  for await (const data of sseData(res.body)) {
    let ev: any
    try { ev = JSON.parse(data) } catch { continue }
    switch (ev.type) {
      case 'message_start':
        if (ev.message && ev.message.usage) {
          sawUsage = true
          cacheReadTokens = ev.message.usage.cache_read_input_tokens || 0
          cacheCreationTokens = ev.message.usage.cache_creation_input_tokens || 0
          inputTokens = (ev.message.usage.input_tokens || 0) + cacheReadTokens + cacheCreationTokens
          outputTokens = ev.message.usage.output_tokens || 0
        }
        break
      case 'content_block_start': {
        const cb = ev.content_block || {}
        const b: Block = { type: cb.type, id: cb.id, name: cb.name, text: '', thinking: '', json: '', data: cb.data }
        blocks.set(ev.index, b)
        if (cb.type === 'tool_use' && cb.id && cb.name) { markEmitted(); h.onToolStart(cb.id, cb.name) }
        break
      }
      case 'content_block_delta': {
        const b = blocks.get(ev.index)
        const d = ev.delta || {}
        if (!b) break
        if (d.type === 'text_delta' && d.text) { markEmitted(); b.text += d.text; h.onText(d.text) }
        else if (d.type === 'thinking_delta' && d.thinking) { markEmitted(); b.thinking += d.thinking; h.onThinking(d.thinking) }
        else if (d.type === 'signature_delta' && d.signature) b.signature = (b.signature || '') + d.signature
        else if (d.type === 'input_json_delta' && d.partial_json != null) b.json += d.partial_json
        break
      }
      case 'message_delta':
        if (ev.delta && ev.delta.stop_reason) stopReason = ev.delta.stop_reason
        if (ev.usage) {
          sawUsage = true
          if (ev.usage.output_tokens != null) outputTokens = ev.usage.output_tokens
          if (ev.usage.input_tokens != null) inputTokens = ev.usage.input_tokens + cacheReadTokens + cacheCreationTokens
        }
        break
      case 'error':
        throw new Error((ev.error && ev.error.message) || 'Provider error')
    }
  }

  let text = ''
  let thinking = ''
  const toolCalls: TurnResult['toolCalls'] = []
  const rawBlocks: Array<Record<string, unknown>> = []
  for (const idx of Array.from(blocks.keys()).sort((a, b) => a - b)) {
    const b = blocks.get(idx) as Block
    if (b.type === 'text') text += b.text
    else if (b.type === 'thinking') {
      thinking += b.thinking
      if (b.signature) rawBlocks.push({ type: 'thinking', thinking: b.thinking, signature: b.signature })
    } else if (b.type === 'redacted_thinking' && b.data) rawBlocks.push({ type: 'redacted_thinking', data: b.data })
    else if (b.type === 'tool_use') {
      const parsed = parseToolArgs(b.json || '')
      toolCalls.push({ id: b.id || newId('toolu_'), name: b.name || '', input: parsed.input, parseError: parsed.error })
    }
  }
  const stop: TurnResult['stop'] = stopReason === 'tool_use' || toolCalls.length ? 'tool_use' : stopReason === 'max_tokens' ? 'length' : stopReason === 'end_turn' || !stopReason ? 'stop' : 'other'
  return {
    text,
    thinking,
    toolCalls,
    stop,
    usage: sawUsage ? { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens } : undefined,
    rawBlocks: rawBlocks.length ? rawBlocks : undefined
  }
}


export async function streamAnthropicTurn(p: TurnParams, h: TurnHandlers): Promise<TurnResult> {
  return withRetries((markEmitted) => streamAnthropicTurnOnce(p, h, markEmitted), p.signal, h.onRetry, { heartbeat: h.onWait })
}
