// Automatic memory generation: after a root run finishes, extract lasting
// facts from the tail of the conversation and save them via deps.memory.add.
// Gated by capabilities in CoreConfig (generateFromChats / useMemory).
import type { AgentInstance } from './instance'
import { sideShot } from './sideModel'

export async function maybeGenerateMemory(inst: AgentInstance): Promise<void> {
  const cfg = inst.ctx.deps.config()
  // checked before the first await: the run aborts its own signal once this has started
  if (!cfg.generateFromChats || !cfg.useMemory || inst.signal.aborted) return
  const msgs = inst.messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && (m.content || '').trim())
  if (msgs.length < 2) return
  const tail = msgs.slice(-12)
  const transcript = tail.map((m) => (m.role === 'user' ? 'User: ' : 'Assistant: ') + m.content.slice(0, 2500)).join('\n\n').slice(-30000)
  const sensitiveRule = cfg.memoryIncludeSensitive
    ? 'Include durable facts of every kind.'
    : 'Skip sensitive details (health, beliefs, politics, finances, credentials) entirely.'
  let out = ''
  try {
    const r = await sideShot(
      inst,
      cfg.smallModels?.memory,
      'You extract lasting memories from a conversation so the assistant remembers them later. Output ONLY a JSON array of short factual strings (max 5), each a durable preference, fact about the user, project decision, or convention. ' + sensitiveRule + ' Skip one-off task details, transient errors, and anything already obvious. Empty array if nothing durable. No markdown fences.',
      [{ role: 'user', content: 'Conversation:\n\n' + transcript }],
      AbortSignal.timeout(180000)
    )
    out = r.text || ''
  } catch { return }
  const match = out.match(/\[[\s\S]*\]/)
  if (!match) return
  let facts: unknown
  try { facts = JSON.parse(match[0]) } catch { return }
  if (!Array.isArray(facts)) return
  const existing = new Set((inst.ctx.deps.memory?.list() || []).map((i) => i.text.trim().toLowerCase()))
  for (const f of facts.slice(0, 5)) {
    const text = String(f || '').trim().slice(0, 500)
    if (!text || existing.has(text.toLowerCase())) continue
    try { inst.ctx.deps.memory?.add(text) } catch { /* memory store unavailable */ }
    existing.add(text.toLowerCase())
  }
}