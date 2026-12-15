import type { AppConfig, Effort } from './types'

export interface SystemPromptOptions {
  /** Instructions of the project the chat belongs to. */
  projectInstructions?: string
  /** Name of the project, shown to the model. */
  projectName?: string
  /** A folder attached to the project (Chat mode cannot read it; the listing gives the model context). */
  projectFolder?: { path: string; listing?: string[] }
  /** 'chat' (renderer, no tools) or 'code' (the agent builds its own prompt in main; this is only the shared part). */
  mode?: 'chat' | 'code'
  effort?: Effort
  /** Used for the "today is …" line; defaults to now. */
  now?: Date
}

const OUTPUT_STYLES: Record<string, string> = {
  concise: 'Keep answers short and to the point. Skip preambles and avoid repeating the question.',
  explanatory: 'Explain your reasoning and the trade-offs behind your answers so the user learns why, not only what.',
  learning:
    'Teach as you help: explain key ideas, point out what to watch for, and where it helps, ask the user to try a small step themselves.'
}

const EFFORT_LINES: Record<Effort, string> = {
  low: 'Answer quickly and directly without long deliberation.',
  medium: '',
  high: 'Think the problem through carefully and check your work before answering.'
}

/**
 * Turns Settings (Your Nimbus, memory, Code behaviours, profile) plus per-chat context into a system prompt.
 * Pure: no I/O, no globals except the optional `now`.
 */
export function buildSystemPrompt(cfg: AppConfig, opts: SystemPromptOptions = {}): string {
  const mode = opts.mode || 'chat'
  const parts: string[] = []

  parts.push(
    mode === 'chat'
      ? 'You are Nimbus, a helpful, honest assistant inside a desktop chat app. Use Markdown when it helps readability and fenced code blocks (with a language tag) for code.'
      : 'You are Nimbus, a coding assistant.'
  )
  const now = opts.now || new Date()
  parts.push("Today's date is " + now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) + '.')

  const name = cfg.profile && cfg.profile.name.trim()
  if (name) parts.push("The user's name is " + name + '.')

  const instr = cfg.yourNimbus && cfg.yourNimbus.instructions.trim()
  if (instr) parts.push("The user's standing instructions (follow them in every reply):\n" + instr)

  const mem = cfg.yourNimbus && cfg.yourNimbus.memory
  if (mem && mem.useMemory && mem.items.length) {
    const lines = mem.items.map((m) => '- ' + m.text.trim()).filter((l) => l.length > 2)
    if (lines.length) {
      parts.push(
        'Things you remember about the user (use them naturally when relevant, never recite the list):\n' + lines.join('\n')
      )
    }
  }

  if (opts.projectInstructions && opts.projectInstructions.trim()) {
    parts.push(
      'This conversation belongs to the project' +
        (opts.projectName ? ' "' + opts.projectName + '"' : '') +
        '. Project instructions:\n' +
        opts.projectInstructions.trim()
    )
  }
  if (opts.projectFolder && opts.projectFolder.path) {
    let s = 'The project is linked to the folder ' + opts.projectFolder.path + '. You cannot read files in this chat; the user may paste or attach what you need.'
    if (opts.projectFolder.listing && opts.projectFolder.listing.length) {
      s += ' Top-level entries: ' + opts.projectFolder.listing.join(', ') + '.'
    }
    parts.push(s)
  }

  const c = cfg.code
  const style = OUTPUT_STYLES[c.outputStyle]
  if (style) parts.push(style)
  if (opts.effort && EFFORT_LINES[opts.effort]) parts.push(EFFORT_LINES[opts.effort])

  if (c.dynamicWorkflows) {
    parts.push('For multi-step or complex requests, first outline a short plan, then work through it step by step.')
  }
  if (c.unrelatedTask === 'ask') {
    parts.push("If the user's message is unrelated to the current conversation topic, briefly ask whether they want to switch topics before answering.")
  } else if (c.unrelatedTask === 'ignore') {
    parts.push("Always answer the user's latest message directly, even if it changes topic.")
  } else if (c.unrelatedTask === 'new-chat') {
    parts.push("If the user's message is unrelated to the current conversation topic, answer briefly and suggest starting a new chat for it.")
  }
  if (c.summaryAndNextSteps) {
    parts.push("After substantive answers, finish with a short 'Summary' and a 'Next steps' section.")
  }
  if (c.autoPRs) {
    parts.push(
      'When you propose code changes, finish with a ready-to-paste pull request title and description' +
        (c.prAsDraft ? ', and prefix the title with [Draft].' : '.')
    )
  }
  return parts.join('\n\n')
}