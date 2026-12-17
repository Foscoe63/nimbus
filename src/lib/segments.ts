// Ordered assistant-message segments: commentary text and tool-call runs stay
// interleaved (OpenCode-style) instead of collapsing into one text blob plus a
// separate tool list. Legacy mirror fields (content = joined text, toolCalls =
// flattened calls) are kept in sync so older consumers keep working.
import type { ChatMessage, ToolCall } from './types'

export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'tools'; calls: ToolCall[] }

export function syncSegmentMirror(m: ChatMessage): ChatMessage {
  if (!m.segments || !m.segments.length) return m
  const content = m.segments.map((s) => (s.kind === 'text' ? s.text : '')).join('')
  const toolCalls = m.segments.flatMap((s) => (s.kind === 'tools' ? s.calls : []))
  return { ...m, content, toolCalls: toolCalls.length ? toolCalls : undefined }
}

function baseSegments(m: ChatMessage): MessageSegment[] {
  if (m.segments && m.segments.length) return m.segments.slice()
  return m.content ? [{ kind: 'text', text: m.content }] : []
}

export function appendTextSegment(m: ChatMessage, text: string): ChatMessage {
  if (!text) return m
  const segs = baseSegments(m)
  const last = segs[segs.length - 1]
  if (last && last.kind === 'text') segs[segs.length - 1] = { kind: 'text', text: last.text + text }
  else segs.push({ kind: 'text', text })
  return syncSegmentMirror({ ...m, segments: segs })
}

export function upsertToolSegment(m: ChatMessage, call: ToolCall): ChatMessage {
  const segs = baseSegments(m)
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i]
    if (!s || s.kind !== 'tools') continue
    const ci = s.calls.findIndex((c) => c.id === call.id)
    if (ci >= 0) {
      const cs = s.calls.slice()
      cs[ci] = call
      segs[i] = { kind: 'tools', calls: cs }
      return syncSegmentMirror({ ...m, segments: segs })
    }
  }
  const last = segs[segs.length - 1]
  if (last && last.kind === 'tools') segs[segs.length - 1] = { kind: 'tools', calls: [...last.calls, call] }
  else segs.push({ kind: 'tools', calls: [call] })
  return syncSegmentMirror({ ...m, segments: segs })
}

function isToolOnlyMessage(m: ChatMessage): boolean {
  if (m.role !== 'assistant') return false
  if ((m.thinking || '').trim()) return false
  if (messageText(m).trim()) return false
  return (m.toolCalls && m.toolCalls.length > 0) || (m.segments || []).some((s) => s.kind === 'tools' && s.calls.length > 0)
}

/** Fold consecutive tool-only assistant messages into one grouped message for display. */
export function foldToolOnlyMessages(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    const prev = out[out.length - 1]
    if (prev && isToolOnlyMessage(prev) && isToolOnlyMessage(m)) {
      const calls = [...(prev.toolCalls || []), ...(m.toolCalls || [])]
      out[out.length - 1] = { ...prev, content: '', toolCalls: calls, segments: [{ kind: 'tools', calls }] }
    } else out.push(m)
  }
  return out
}

/** Plain text of a message (segments joined, or legacy content). */
export function messageText(m: ChatMessage): string {
  if (m.segments && m.segments.length) return m.segments.map((s) => (s.kind === 'text' ? s.text : '')).join('')
  return m.content || ''
}