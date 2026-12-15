// Helpers that turn shared ChatMessage (+ attachments) into provider-specific content.
import type { Attachment, ChatMessage } from '../../shared/types'

/** User text with text-file attachments appended as fenced blocks. */
export function textWithAttachments(m: ChatMessage): string {
  let text = m.content || ''
  for (const a of m.attachments || []) {
    if (a.kind !== 'text') continue
    text += (text ? '\n\n' : '') + '<attachment name="' + a.name.replace(/"/g, "'") + '">\n' + a.data + '\n</attachment>'
  }
  return text
}

export function imageAttachments(m: ChatMessage): Attachment[] {
  return (m.attachments || []).filter((a) => a.kind === 'image' && /^data:/i.test(a.data))
}

export function parseDataUrl(url: string): { mime: string; data: string } | null {
  const mt = /^data:([^;,]+)?(;[^,]*)?,(.*)$/s.exec(url)
  if (!mt) return null
  const isB64 = /;base64/i.test(mt[2] || '')
  const payload = mt[3]
  return { mime: mt[1] || 'application/octet-stream', data: isB64 ? payload : Buffer.from(decodeURIComponent(payload)).toString('base64') }
}

/** OpenAI content: string when there are no images, else an array of parts. */
export function openAIUserContent(m: ChatMessage): string | Array<Record<string, unknown>> {
  const text = textWithAttachments(m)
  const imgs = imageAttachments(m)
  if (!imgs.length) return text
  const parts: Array<Record<string, unknown>> = []
  if (text) parts.push({ type: 'text', text })
  for (const a of imgs) parts.push({ type: 'image_url', image_url: { url: a.data } })
  return parts
}

/** Anthropic user content blocks. */
export function anthropicUserBlocks(m: ChatMessage): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = []
  for (const a of imageAttachments(m)) {
    const p = parseDataUrl(a.data)
    if (p) blocks.push({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } })
  }
  const text = textWithAttachments(m)
  if (text) blocks.push({ type: 'text', text })
  return blocks
}
