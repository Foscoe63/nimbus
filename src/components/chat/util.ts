import type { Attachment, ChatMessage, Conversation, ToolCall } from '../../lib/types'
import { getT } from '../../lib/i18n'

export const ERROR_PREFIX = '⚠ '

export function isErrorMessage(m: ChatMessage): boolean {
  return m.role === 'assistant' && m.content.startsWith(ERROR_PREFIX)
}

export function basename(p: string): string {
  const s = p.replace(/[\\/]+$/, '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i >= 0 ? s.slice(i + 1) : s
}

export function dirname(p: string): string {
  const s = p.replace(/[\\/]+$/, '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i > 0 ? s.slice(0, i) : ''
}

/** "qwen2.5-coder-7b-instruct" / "lmstudio-community/llama-3" → short readable id. */
export function shortModel(id: string): string {
  if (!id) return ''
  const tail = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id
  return tail.replace(/\.gguf$/i, '')
}

export function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return getT()('chat.util.newChat')
  return t.length > 48 ? t.slice(0, 46).trimEnd() + '…' : t
}

export function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s
}

/** Plain text of a message including a note for each attachment (used for search / export). */
export function messageText(m: ChatMessage): string {
  return m.content || ''
}

/** Split `<think>…</think>` (reasoning models) from the visible answer. Handles an unclosed tag while streaming. */
export function splitThinking(content: string): { thinking: string; answer: string; open: boolean } {
  let thinking = ''
  let answer = content
  let open = false
  const re = /<think>([\s\S]*?)<\/think>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content))) thinking += (thinking ? '\n\n' : '') + m[1].trim()
  answer = content.replace(re, '')
  const idx = answer.indexOf('<think>')
  if (idx >= 0) {
    thinking += (thinking ? '\n\n' : '') + answer.slice(idx + 7).trim()
    answer = answer.slice(0, idx)
    open = true
  }
  return { thinking, answer: answer.replace(/^\s+/, ''), open }
}

export function stripThinking(content: string): string {
  return splitThinking(content).answer
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      return ok
    } catch {
      return false
    }
  }
}

const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|csv|tsv|log|xml|yml|yaml|toml|ini|env|conf|cfg|html?|css|scss|less|svg|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|zsh|bash|fish|sql|lua|r|pl|dart|vue|svelte|gradle|tex|rst|diff|patch)$/i

const MAX_TEXT = 1_500_000
const MAX_IMAGE = 8_000_000

function readAs(file: File, mode: 'text' | 'url'): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(r.error)
    r.onload = () => resolve(String(r.result || ''))
    if (mode === 'text') r.readAsText(file)
    else r.readAsDataURL(file)
  })
}

/** Turn a browser File (drop / paste) into an Attachment; throws a readable Error when unsupported. */
export async function fileToAttachment(file: File): Promise<Attachment> {
  const name = file.name || 'pasted-file'
  if (file.type.startsWith('image/')) {
    if (file.size > MAX_IMAGE) throw new Error(name + ' is larger than 8 MB.')
    return { name, kind: 'image', mime: file.type, data: await readAs(file, 'url') }
  }
  const looksText = file.type.startsWith('text/') || /json|xml|javascript|yaml|x-sh|sql/.test(file.type) || TEXT_EXT.test(name) || !file.type
  if (!looksText) throw new Error(name + ' is not a text or image file.')
  if (file.size > MAX_TEXT) throw new Error(name + ' is larger than 1.5 MB.')
  const data = await readAs(file, 'text')
  if (data.includes('\u0000')) throw new Error(name + ' looks like a binary file.')
  return { name, kind: 'text', mime: file.type || 'text/plain', data }
}

export function conversationToMarkdown(c: Conversation): string {
  const out: string[] = ['# ' + c.title, '']
  for (const m of c.messages) {
    if (m.role === 'system' || m.role === 'tool') continue
    out.push('**' + (m.role === 'user' ? 'You' : 'Nimbus') + '**')
    out.push('')
    out.push(m.content.trim())
    for (const a of m.attachments || []) out.push('', '_Attachment: ' + a.name + '_')
    out.push('')
  }
  return out.join('\n')
}

export function fileNameSafe(s: string): string {
  return (s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'conversation').slice(0, 60)
}

export function isEditableTarget(t: EventTarget | null): boolean {
  const n = t as HTMLElement | null
  if (!n || !n.tagName) return false
  return n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || n.isContentEditable
}

/** One-line target summary for a tool chip: file path, command, pattern, URL, … */
export function toolSummary(tc: ToolCall): string {
  const inp = (tc.input || {}) as Record<string, unknown>
  const keys = ['file_path', 'notebook_path', 'path', 'command', 'pattern', 'query', 'url', 'description', 'title', 'name', 'prompt']
  for (const k of keys) {
    const v = inp[k]
    if (typeof v === 'string' && v.trim()) return v.replace(/\s+/g, ' ').trim().slice(0, 100)
  }
  return ''
}
