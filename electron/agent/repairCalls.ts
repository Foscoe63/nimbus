import type { LoopMessage, TurnResult } from './types'
import { stableStringify } from './stuck'

type Calls = TurnResult['toolCalls']

// Object key order must not make a replay of a successful sibling look new.
function signature(c: Calls[number]): string {
  return stableStringify([c.name, c.input])
}

/** Retry responses are private proposals, not another executable turn. Only the
 * original IDs go to the UI/transcript; commit arguments into those slots. */
export async function repairCalls(
  history: LoopMessage[], turn: TurnResult, text: string, calls: Calls,
  retry: (messages: LoopMessage[]) => Promise<Calls>
): Promise<void> {
  if (!calls.some((c) => c.parseError)) return
  const previousIds = new Set(history.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []))
  const accepted = new Set(calls.filter((c) => !c.parseError).map(signature))
  for (let round = 0; round < 2; round++) {
    const bad = calls.filter((c) => c.parseError)
    if (!bad.length) break
    // Request one slot per name so even providers generating fresh IDs can correlate.
    const targets = new Map<string, Calls[number]>()
    for (const c of bad) if (!targets.has(c.name)) targets.set(c.name, c)
    const messages: LoopMessage[] = [...history, {
      role: 'assistant', content: text, rawBlocks: turn.rawBlocks,
      toolCalls: calls.map(({ id, name, input }) => ({ id, name, input }))
    }]
    for (const c of calls) {
      const target = targets.get(c.name) === c
      messages.push({ role: 'tool', toolCallId: c.id, isError: target,
        content: target ? 'Invalid arguments: ' + c.parseError + '. Re-emit this slot only (' + c.id + ', ' + c.name + ') with valid JSON. No prose or other actions.' : 'Queued separately. Do not repeat.' })
    }
    const proposals = await retry(messages)
    const ids = new Map<string, number>()
    for (const c of proposals) ids.set(c.id, (ids.get(c.id) ?? 0) + 1)
    for (const [name, slot] of targets) {
      const candidates = proposals.filter((p) => p.name === name && !p.parseError && ids.get(p.id) === 1 && !previousIds.has(p.id) &&
        !calls.some((c) => c.id === p.id && c !== slot) && !accepted.has(signature(p)))
      const unique = new Map(candidates.map((c) => [signature(c), c]))
      if (unique.size !== 1) continue // ambiguous; never guess which action to execute
      slot.input = candidates[0].input
      delete slot.parseError
      accepted.add(signature(slot))
    }
  }
}
