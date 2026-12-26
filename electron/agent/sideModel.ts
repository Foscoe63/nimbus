// Side requests (memory saving, page reading) go to the Small model when one is set (electron-free).
import type { AgentInstance } from './instance'
import { oneShot } from './oneshot'

export interface SmallModel {
  providerId: string
  model: string
  baseURL?: string
  apiKey?: string
  /** told why a request to the small model was not answered */
  failed?: (why: string) => void
}

type Target = Pick<AgentInstance, 'providerId' | 'model' | 'baseURL' | 'apiKey' | 'signal'>

/** Longest wait for the small model before the session's own model is used instead. */
const SMALL_TIMEOUT_MS = 90000

/** One request, answered by the small model if it can, otherwise by the model of `inst`. */
export async function sideShot(
  inst: Target,
  small: SmallModel | undefined,
  system: string,
  messages: Parameters<typeof oneShot>[2],
  signal: AbortSignal = inst.signal,
  send: typeof oneShot = oneShot
): Promise<{ text: string }> {
  if (small) {
    try {
      const { failed: _failed, ...target } = small
      const res = await send({ ...target, signal: AbortSignal.any([signal, AbortSignal.timeout(SMALL_TIMEOUT_MS)]) }, system, messages)
      if (res.text.trim()) return res
      small.failed?.('empty reply')
    } catch (e) {
      if (signal.aborted) throw e
      small.failed?.(e instanceof Error ? e.message : String(e))
    }
  }
  return send({ providerId: inst.providerId, model: inst.model, baseURL: inst.baseURL, apiKey: inst.apiKey, signal }, system, messages)
}
