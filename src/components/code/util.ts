import type { ChatMessage, Conversation, ToolCall } from '../../lib/types'

export const MAX_OUTPUT_CHARS = 2000
export const FEEDBACK_URL = 'https://github.com/Foscoe63/nimbus/issues/new'

export function basename(p: string): string {
  const s = p.replace(/[\\/]+$/, '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i >= 0 ? s.slice(i + 1) || s : s
}

export function dirname(p: string): string {
  const s = p.replace(/[\\/]+$/, '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i > 0 ? s.slice(0, i) : '/'
}

export function shortPath(p: string, max = 34): string {
  if (p.length <= max) return p
  const parts = p.split('/')
  if (parts.length <= 3) return '…' + p.slice(-(max - 1))
  return parts.slice(0, 2).join('/') + '/…/' + parts.slice(-1)[0]
}

/** Path relative to cwd when inside it. */
export function relPath(p: string, cwd?: string): string {
  if (!cwd) return p
  const base = cwd.replace(/\/+$/, '')
  if (p === base) return '.'
  if (p.startsWith(base + '/')) return p.slice(base.length + 1)
  return p
}

export function slugify(s: string): string {
  const out = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '')
  return out || 'session-' + Math.random().toString(36).slice(2, 6)
}

// Keep in sync with src/lib/estimate.ts (CJK-aware token estimate).
export function estimateTokens(text: string): number {
  const s = text || ''
  if (!s) return 0
  const cjk = s.match(/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/g)?.length || 0
  return cjk + Math.ceil((s.length - cjk) / 4)
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '') + 'M'
  if (n >= 10_000) return Math.round(n / 1000) + 'K'
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(Math.round(n))
}

export function fmtDuration(ms?: number): string {
  if (ms == null) return ''
  if (ms < 1000) return Math.round(ms) + 'ms'
  const s = ms / 1000
  if (s < 60) return (s < 10 ? s.toFixed(1) : Math.round(s)) + 's'
  const m = Math.floor(s / 60)
  return m + 'm ' + Math.round(s % 60) + 's'
}

export function contextWindowFor(providerId: string, model: string): number {
  const m = (model || '').toLowerCase()
  const k = m.match(/(\d{2,3})k\b/)
  if (/\b1m\b|-1m|1000k/.test(m)) return 1_000_000
  if (k && Number(k[1]) >= 8) return Number(k[1]) * 1000
  if (providerId === 'anthropic' || m.includes('claude')) return 200_000
  return 128_000
}

export function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
}

export function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s
}

/** Canonical tool name used for UI decisions (engine names are PascalCase; legacy names are snake_case). */
export function canonTool(name: string): string {
  const n = name.toLowerCase()
  const map: Record<string, string> = {
    bash: 'Bash', shell: 'Bash', run_command: 'Bash', bashoutput: 'Bash',
    read: 'Read', read_file: 'Read',
    write: 'Write', write_file: 'Write',
    edit: 'Edit', edit_file: 'Edit', multiedit: 'Edit',
    notebookedit: 'NotebookEdit',
    glob: 'Glob', list_dir: 'Glob', ls: 'Glob',
    grep: 'Grep', search: 'Grep',
    webfetch: 'WebFetch', web_fetch: 'WebFetch', fetch: 'WebFetch',
    websearch: 'WebSearch', web_search: 'WebSearch',
    todowrite: 'TodoWrite', taskcreate: 'TaskCreate', taskupdate: 'TaskUpdate', taskget: 'TaskGet', tasklist: 'TaskList', taskstop: 'TaskStop',
    agent: 'Agent', task: 'Agent', sendmessage: 'SendMessage',
    askuserquestion: 'AskUserQuestion', enterplanmode: 'EnterPlanMode', exitplanmode: 'ExitPlanMode',
    skill: 'Skill', listskills: 'ListSkills', toolsearch: 'ToolSearch', monitor: 'Monitor',
    enterworktree: 'EnterWorktree', exitworktree: 'ExitWorktree',
    listagents: 'ListAgents', pushnotification: 'PushNotification', lsp: 'LSP', workflow: 'Workflow',
    simulatorlist: 'SimulatorList', simulatorboot: 'SimulatorBoot', simulatorshutdown: 'SimulatorShutdown', simulatorerase: 'SimulatorErase',
    simulatorinstall: 'SimulatorInstall', simulatorlaunch: 'SimulatorLaunch', simulatorscreenshot: 'SimulatorScreenshot', simulatoropenurl: 'SimulatorOpenUrl'
  }
  return map[n] || name
}

export function isEditTool(name: string): boolean {
  const c = canonTool(name)
  return c === 'Edit' || c === 'Write' || c === 'NotebookEdit'
}

export function toolFilePath(call: ToolCall): string {
  const i = call.input || {}
  return str(i.file_path ?? i.notebook_path ?? i.path ?? '')
}

export function isInFlight(c: ToolCall): boolean {
  return c.status === 'pending' || c.status === 'running' || c.status === 'awaiting'
}

/** Transcript display: once a session has been /clear-ed, messages before the last clear divider are no longer shown. */
export function afterLastClear(messages: ChatMessage[]): ChatMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    if ((messages[i].id || '').startsWith('clear:')) return messages.slice(i)
  }
  return messages
}

/** Messages after the last /clear marker, with the latest compaction summary placed first. */
export function activeContext(messages: ChatMessage[]): ChatMessage[] {
  let start = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const id = messages[i].id || ''
    if (id.startsWith('clear:') || id.startsWith('compact:')) { start = i; break }
  }
  const out = messages.slice(start)
  if (out.length && (out[0].id || '').startsWith('clear:')) out.shift()
  return out
}

const COMMAND_PROMPTS: Record<string, (arg: string) => string> = {
  subtask: (a) =>
    'Run the following as a background subtask: call the Agent tool with subagent_type "fork" and run_in_background true, ' +
    'then tell me briefly that it started and keep this conversation free for other work.\n\nSubtask:\n' + a,
  ultrareview: () =>
    'Do a thorough multi-agent review of the current working-tree changes (inspect them with git status and git diff). ' +
    'Launch 3 or 4 review subagents in parallel with the Agent tool, each read-only and each with a different lens: ' +
    '(1) correctness and edge cases, (2) security, (3) tests and coverage gaps, (4) style, naming and maintainability. ' +
    'Give each subagent the exact diff scope. When they finish, synthesize ONE prioritized review: blocking issues first, then ' +
    'suggestions, each with file:line references and a concrete fix. Do not modify any files.',
  skill: (a) => a
}

/** Expand user-typed slash command messages (id "cmd:<name>:…") into the instruction the model should see. */
export function expandCommandMessage(m: ChatMessage): string {
  const id = m.id || ''
  if (!id.startsWith('cmd:')) return m.content
  const [, name, ...rest] = id.split(':')
  const typed = m.content.replace(/^\/\S+\s*/, '')
  if (name === 'skill') {
    const skill = rest[0] || ''
    return 'Use the "' + skill + '" skill (Skill tool)' + (typed ? ' with these arguments: ' + typed : '') + '.'
  }
  const f = COMMAND_PROMPTS[name]
  return f ? f(typed) : m.content
}

function digestTool(c: ToolCall): string {
  const i = c.input || {}
  const key = str(i.command ?? i.file_path ?? i.pattern ?? i.path ?? i.url ?? i.query ?? i.description ?? '')
  const out = (c.output || '').replace(/\s+/g, ' ').trim()
  return '- ' + canonTool(c.name) + (key ? ' ' + clip(key, 120) : '') + (c.status === 'error' ? ' (failed)' : c.status === 'denied' ? ' (denied)' : '') + (out ? ' → ' + clip(out, 220) : '')
}

/** History sent to the engine: text-only turns (tool activity folded into a short digest), after the last clear/compact. */
export function buildHistory(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  const flat: ChatMessage[] = []
  for (const m of activeContext(messages)) {
    if (m.role === 'assistant' && m.segments && m.segments.length > 0) {
      for (const s of m.segments) flat.push(s.kind === 'text' ? { ...m, content: s.text, toolCalls: undefined, segments: undefined } : { ...m, content: '', toolCalls: s.calls, segments: undefined })
    } else flat.push(m)
  }
  for (const m of flat) {
    const id = m.id || ''
    if (m.role === 'tool') continue
    if (m.role === 'system') {
      if (id.startsWith('compact:')) out.push({ role: 'user', content: '[Summary of the earlier conversation]\n' + m.content })
      continue
    }
    if (m.role === 'user') {
      out.push({ role: 'user', content: expandCommandMessage(m), attachments: m.attachments })
      continue
    }
    let content = m.content || ''
    const calls = (m.toolCalls || []).filter((c) => !['TodoWrite', 'AskUserQuestion'].includes(canonTool(c.name)))
    if (calls.length) content += (content ? '\n\n' : '') + '(Earlier tool activity this turn:\n' + calls.slice(0, 12).map(digestTool).join('\n') + (calls.length > 12 ? '\n… ' + (calls.length - 12) + ' more' : '') + ')'
    if (content.trim()) out.push({ role: 'assistant', content })
  }
  return out
}

export function estimateContextTokens(messages: ChatMessage[]): { messages: number; tools: number } {
  let msgs = 0
  let toolsT = 0
  for (const m of activeContext(messages)) {
    if (m.role === 'system' && !(m.id || '').startsWith('compact:')) continue
    msgs += estimateTokens(m.content || '') + 4
    for (const a of m.attachments || []) msgs += a.kind === 'text' ? estimateTokens(a.data) : 800
    for (const c of m.toolCalls || []) {
      toolsT += estimateTokens(JSON.stringify(c.input || {})) + estimateTokens(c.output || '')
    }
  }
  return { messages: msgs, tools: toolsT }
}

export interface CtxPart { key: string; label: string; tokens: number; color: string }
/** Estimated context use (≈4 chars/token). Shared by the composer ring and the Details panel. */
export function contextBreakdown(
  config: import('../../lib/types').AppConfig, messages: ChatMessage[], providerId: string, model: string, mcpTools: number
): { list: CtxPart[]; used: number; window: number; free: number; ratio: number } {
  const est = estimateContextTokens(messages)
  const cap = config.capabilities
  const toolsT = 3200 + (cap.fileTools ? 2600 : 0) + (cap.shellTool ? 900 : 0) + (cap.browserTools ? 1500 : 0) + mcpTools * 170
  const memItems = config.yourNimbus.memory.useMemory ? config.yourNimbus.memory.items.map((i) => i.text).join('\n') : ''
  const memT = estimateTokens(config.yourNimbus.instructions) + estimateTokens(memItems)
  const list: CtxPart[] = [
    { key: 'messages', label: 'Messages', tokens: est.messages + est.tools, color: 'var(--c-accent)' },
    { key: 'system', label: 'System prompt', tokens: 1800, color: '#e5a93d' },
    { key: 'tools', label: 'Tools', tokens: toolsT, color: '#e8734a' },
    { key: 'memory', label: 'Memory & instructions', tokens: memT, color: '#4fbf86' }
  ]
  const used = list.reduce((n, x) => n + x.tokens, 0)
  const window = contextWindowFor(providerId, model)
  return { list, used, window, free: Math.max(0, window - used), ratio: Math.min(1, used / window) }
}

export function sessionEnv(s: Conversation): string {
  return basename(s.cwd || '') || 'No folder'
}

export function lastUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i].content
  return ''
}

export function titleFromPrompt(p: string): string {
  const t = p.replace(/\s+/g, ' ').trim()
  return t.length > 48 ? t.slice(0, 48).trimEnd() + '…' : t || 'New session'
}

export function transcriptToMarkdown(s: Conversation): string {
  const lines: string[] = ['# ' + s.title, '', '- Folder: ' + (s.cwd || ''), '- Model: ' + s.providerId + ' / ' + s.model, '- Updated: ' + new Date(s.updatedAt).toLocaleString(), '']
  for (const m of s.messages) {
    if (m.role === 'user') lines.push('## You', '', m.content, '')
    else if (m.role === 'assistant') {
      lines.push('## Nimbus', '')
      if (m.content) lines.push(m.content, '')
      for (const c of m.toolCalls || []) {
        lines.push('**' + canonTool(c.name) + '** ' + clip(str((c.input || {}).command ?? (c.input || {}).file_path ?? (c.input || {}).pattern ?? (c.input || {}).description ?? ''), 200), '')
        if (c.output) lines.push('~~~', clip(c.output, 1500), '~~~', '')
      }
    } else if (m.role === 'system') lines.push('> ' + m.content.replace(/\n/g, '\n> '), '')
  }
  return lines.join('\n')
}

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', json: 'json',
  md: 'markdown', py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', sh: 'bash', zsh: 'bash', bash: 'bash', yml: 'yaml', yaml: 'yaml',
  toml: 'ini', ini: 'ini', css: 'css', scss: 'scss', html: 'xml', xml: 'xml', svg: 'xml', sql: 'sql', lua: 'lua', diff: 'diff'
}
export function langFor(path: string): string | undefined {
  const m = /\.([A-Za-z0-9]+)$/.exec(path)
  return m ? LANG_BY_EXT[m[1].toLowerCase()] : undefined
}

export function copyText(s: string): void {
  try { void navigator.clipboard.writeText(s) } catch { /* ignore */ }
}

export interface ConnectorCounts { ready: number; reconnect: number; connect: number; total: number }
/** Classify MCP servers for status labels: ready / failed-to-connect (error) / not-yet-connected (stopped, starting, disabled…). */
export function connectorCounts(servers: ReadonlyArray<{ status: string }>): ConnectorCounts {
  let ready = 0
  let reconnect = 0
  let connect = 0
  for (const s of servers) {
    if (s.status === 'ready') ready++
    else if (s.status === 'error') reconnect++
    else connect++
  }
  return { ready, reconnect, connect, total: servers.length }
}

/** e.g. "2 ready · 2 to connect", "1 ready · 1 to reconnect · 2 to connect", "2 to reconnect", "None connected". */
export function connectorsLabel(servers: ReadonlyArray<{ status: string }>): string {
  const c = connectorCounts(servers)
  if (c.total === 0) return 'None connected'
  const parts: string[] = []
  if (c.ready) parts.push(c.ready + ' ready')
  if (c.reconnect) parts.push(c.reconnect + ' to reconnect')
  if (c.connect) parts.push(c.connect + ' to connect')
  return parts.join(' · ')
}

/** SSH environment cwd like ssh://user@host[:port]/remote/dir (engine handles the transport). */
export function isSshCwd(cwd?: string | null): boolean { return !!cwd && cwd.startsWith('ssh://') }
export function sshCwdFor(host: { host: string; remoteDir?: string }): string {
  const dir = (host.remoteDir || '~').replace(/\/+$/, '') || '~'
  const h = host.host.replace(/\/+$/, '')
  return 'ssh://' + h + (dir.startsWith('/') ? '' : '/') + dir
}
export function sshHostOf(cwd?: string | null): string {
  const m = cwd ? /^ssh:\/\/([^/]+)/.exec(cwd) : null
  return m ? m[1] : ''
}
export function coworkDirFor(userData: string, sessionId: string): string {
  return userData.replace(/\/+$/, '') + '/cowork/' + sessionId
}
export function isHtmlPath(p: string): boolean { return /\.html?$/i.test(p) }
export function isSvgPath(p: string): boolean { return /\.svg$/i.test(p) }

export function readAsDataURL(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result))
    r.onerror = () => rej(r.error)
    r.readAsDataURL(f)
  })
}
export function readAsText(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result))
    r.onerror = () => rej(r.error)
    r.readAsText(f)
  })
}
