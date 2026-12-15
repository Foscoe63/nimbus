import type { ChatMessage, ChatChunk } from './types'
import { openAIUserContent, textWithAttachments } from './content'
import { sseData, errMessage } from './sse'

export async function listOpenAIModels(baseURL: string, apiKey?: string): Promise<string[]> {
  const url = (baseURL || '').replace(/\/$/, '') + '/models'
  const headers: Record<string, string> = { accept: 'application/json' }
  if (apiKey) headers.authorization = 'Bearer ' + apiKey
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const json = (await res.json()) as { data?: Array<{ id?: string; name?: string }> }
  const ids = (json.data || []).map((m) => m.id || m.name).filter((x): x is string => Boolean(x))
  return Array.from(new Set(ids)).sort()
}

export async function checkOpenAI(baseURL: string, apiKey?: string): Promise<{ ok: boolean; model?: string; error?: string }> {
  try {
    const models = await listOpenAIModels(baseURL, apiKey)
    return { ok: true, model: models[0] }
  } catch (e) {
    return { ok: false, error: errMessage(e) }
  }
}

/** Plain chat messages (no tools) in OpenAI wire format, with attachment support. */
export function toOpenAIChatMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const m of messages) {
    if (m.role === 'tool') continue
    if (m.role === 'user') out.push({ role: 'user', content: openAIUserContent(m) })
    else out.push({ role: m.role, content: m.role === 'assistant' ? m.content : textWithAttachments(m) })
  }
  return out
}

export async function* chatOpenAI(req: {
  model: string
  messages: ChatMessage[]
  apiKey?: string
  baseURL: string
  signal?: AbortSignal
}): AsyncGenerator<ChatChunk> {
  const base = (req.baseURL || '').replace(/\/$/, '')
  const url = base + '/chat/completions'
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (req.apiKey) headers.authorization = 'Bearer ' + req.apiKey
  if (/openrouter\.ai/.test(req.baseURL || '')) headers['x-title'] = 'Nimbus'
  const body = { model: req.model, messages: toOpenAIChatMessages(req.messages), stream: true }
  let res: Response
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: req.signal })
  } catch (e) {
    if (req.signal && req.signal.aborted) return
    yield { type: 'error', error: 'Connection failed — is the server running? ' + errMessage(e) }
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
    let json: { choices?: Array<{ delta?: { content?: string } }> }
    try { json = JSON.parse(data) } catch { continue }
    const delta = json.choices && json.choices[0] && json.choices[0].delta && json.choices[0].delta.content
    if (delta) yield { type: 'delta', content: delta }
  }
}
