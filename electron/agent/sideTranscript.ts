// Pure transcript reducer + prompt helpers for linked side sessions (electron-free, testable).
import type { AgentEvent, ChatMessage, ToolCall } from '../../shared/types'

export class SideTranscript {
  messages: ChatMessage[]
  private curIdx = -1
  private seq = 0
  private lastFailure = ''

  constructor(initial: ChatMessage[] = []) {
    this.messages = initial.map((m) => ({ ...m }))
  }

  private newId(): string {
    return 'side-m-' + (++this.seq).toString(36) + Math.random().toString(36).slice(2, 6)
  }

  private assistant(): ChatMessage {
    if (this.curIdx >= 0 && this.messages[this.curIdx] && this.messages[this.curIdx].role === 'assistant') return this.messages[this.curIdx]
    const m: ChatMessage = { id: this.newId(), role: 'assistant', content: '', ts: Date.now() }
    this.messages.push(m)
    this.curIdx = this.messages.length - 1
    return m
  }

  apply(e: AgentEvent): void {
    switch (e.type) {
      case 'step':
        this.curIdx = -1
        break
      case 'text': {
        const m = this.assistant()
        m.content = (m.content || '') + e.content
        break
      }
      case 'thinking': {
        const m = this.assistant()
        m.thinking = (m.thinking || '') + e.content
        break
      }
      case 'tool_call': {
        const m = this.assistant()
        const calls: ToolCall[] = m.toolCalls ? m.toolCalls.slice() : []
        const i = calls.findIndex((c) => c.id === e.call.id)
        if (i >= 0) {
          const prev = calls[i]
          calls[i] = { ...prev, ...e.call, input: { ...(prev.input || {}), ...(e.call.input || {}) }, startedAt: prev.startedAt ?? e.call.startedAt, durationMs: e.call.durationMs ?? prev.durationMs }
        } else calls.push({ ...e.call, input: { ...(e.call.input || {}) } })
        m.toolCalls = calls
        break
      }
      case 'notice':
        if (e.level === 'warn') this.messages.push({ id: 'notice:warn:' + this.newId(), role: 'system', content: e.message, ts: Date.now() })
        break
      case 'error':
        this.lastFailure = e.error
        this.messages.push({ id: 'error:' + this.newId(), role: 'system', content: e.error, ts: Date.now() })
        this.curIdx = -1
        break
      default:
        break
    }
  }

  /** Last non-empty assistant message (the child's final report). */
  finalReport(): string {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]
      if (m.role === 'assistant' && (m.content || '').trim()) return m.content.trim()
    }
    return ''
  }

  failure(): string {
    return this.lastFailure
  }
}

export function sideUserMessage(context: 'fresh' | 'fork', prompt: string, background?: string): string {
  const p = String(prompt || '').trim()
  const b = String(background || '').trim()
  if (context === 'fresh' && b) return b + '\n\n---\n\n' + p
  return p
}

export function buildSideSessionInstructions(opts: {
  name: string
  title: string
  parentSessionId: string
  parentTitle?: string
  worktree?: { path: string; branch: string }
}): string {
  const lines = [
    '# Linked side session',
    'You are a side session (name "' + opts.name + '", title "' + opts.title + '") started by another Nimbus session (session_id: ' + opts.parentSessionId + (opts.parentTitle ? ', title "' + opts.parentTitle + '"' : '') + ').',
    'Your first message is the task the parent session gave you. Do exactly that task; list unrelated problems as follow-ups instead of fixing them. Only your final message is reported back to the parent as a note, so make it a concise report: what you did or found, key file paths and commands, branch/PR links, and anything unresolved.',
    'You can message the parent or sibling sessions with send_message (use session_id "' + opts.parentSessionId + '" or "parent" for the parent, or a sibling name; list_sessions {"linked": true} lists your family) or with SendMessage to a linked session id. Use it only for a short blocker or question, never for progress updates.',
    'You are running autonomously in the background in auto permission mode: actions that would need user approval are denied instead of waiting for the user. Work within the project and report anything you could not do.'
  ]
  if (opts.worktree) lines.push('You are working in an isolated git worktree at ' + opts.worktree.path + ' on branch ' + opts.worktree.branch + '. Commit your changes on that branch and report the branch name and worktree path in your final message.')
  return lines.join('\n')
}
