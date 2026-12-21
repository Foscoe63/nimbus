import type { ChatMessage, ToolCall } from './types'

export function acceptsExecution(sub: { executionId?: string; finished: boolean } | undefined, id?: string): boolean {
  return !!sub && !sub.finished && sub.executionId === id
}

interface Report { id: string; status: string; result: string }

function reports(call: ToolCall): Report[] {
  const input = call.input || {}
  const snapshots = call.name === 'Agent' ? [[call.id, input.__sub] as const]
    : (call.name === 'Workflow' || call.name === 'TaskRun') && input.__subs && typeof input.__subs === 'object' ? Object.entries(input.__subs) : []
  const out: Report[] = []
  for (const [id, value] of snapshots) {
    if (!value || typeof value !== 'object') continue
    const s = value as Record<string, unknown>
    if (typeof s.result !== 'string' || !s.result) continue
    const key = typeof s.executionId === 'string' ? s.executionId : id
    out.push({ id: 'report:' + key, status: String(s.reason === 'max_steps' ? 'incomplete' : s.status || 'done'), result: s.result.slice(0, 6000) })
  }
  return out
}

/** Limit IPC size independently of history length. Keep the newest snapshot for each execution. */
export function collectReports(messages: ChatMessage[]): Report[] {
  const found = new Map<string, Report>()
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'assistant') continue
    const calls = m.toolCalls || m.segments?.flatMap(s => s.kind === 'tools' ? s.calls : []) || []
    for (const call of calls.slice().reverse()) {
      for (const r of reports(call).reverse()) {
        if (!found.has(r.id)) found.set(r.id, r)
        if (found.size === 24) return [...found.values()].reverse()
      }
    }
  }
  return [...found.values()].reverse()
}

export function reportDigest(call: ToolCall): string {
  const rows = reports(call)
  if (!rows.length) return ''
  return rows.slice(-6).map(r => {
    const text = r.result.replace(/\s+/g, ' ').trim()
    const limit = Math.floor(780 / Math.min(6, rows.length))
    return '[' + r.status + ' ' + r.id + '] ' + (text.length > limit ? text.slice(0, limit) + '…' : text)
  }).join('\n')
}
