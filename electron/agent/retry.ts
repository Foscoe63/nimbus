// Provider retry policy. Pure Node (no electron imports) so it is unit-tested directly.
//  - transient failures (429, 5xx, dropped connections): up to 10 retries, exponential 2s capped at 10s per gap
//    with jitter, never sooner than the provider's Retry-After (capped at 15 minutes)
//  - "no network path" (DNS/route down: sleeping laptop, VPN switch): its own budget, gaps up to 30s, for an hour
//  - certificate failures and other client errors: fail immediately, another attempt cannot help

export type FailureKind = 'rate' | 'server' | 'network' | 'unreachable' | 'cert' | 'other'

export const RETRY_AFTER_MAX_MS = 15 * 60_000
export const MAX_RETRIES = 10
export const UNREACHABLE_WINDOW_MS = 60 * 60_000
const BASE_MS = 2000
const GAP_MAX_MS = 10_000
const UNREACHABLE_GAP_MAX_MS = 30_000

const UNREACHABLE = /\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b/
const CERT = /(ERR_CERT_|ERR_TLS_CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_SIGNATURE_FAILURE)/
const NETWORK = /fetch failed|network|ECONNRESET|ETIMEDOUT|socket hang up|connection reset|ECONNREFUSED|EPIPE|terminated/i

/** Seconds ("120") or an HTTP date; returns milliseconds capped at 15 minutes, or undefined. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined
  const v = value.trim()
  let ms: number
  if (/^\d+(\.\d+)?$/.test(v)) ms = Number(v) * 1000
  else {
    const t = Date.parse(v)
    if (Number.isNaN(t)) return undefined
    ms = t - now
  }
  return Math.min(Math.max(0, ms), RETRY_AFTER_MAX_MS)
}

/** Text of an error plus its `cause` chain (Node's fetch hides the errno code in `cause`). */
function fullText(e: unknown): string {
  const parts: string[] = []
  let cur: any = e
  for (let i = 0; i < 4 && cur; i++) {
    parts.push(cur instanceof Error ? cur.message : String(cur))
    if (cur.code) parts.push(String(cur.code))
    cur = cur.cause
  }
  return parts.join(' ')
}

export function classifyFailure(e: unknown): { kind: FailureKind; retryAfterMs?: number } {
  const text = fullText(e)
  const retryAfterMs = typeof (e as any)?.retryAfterMs === 'number' ? (e as any).retryAfterMs : undefined
  if (CERT.test(text)) return { kind: 'cert' }
  if (UNREACHABLE.test(text)) return { kind: 'unreachable' }
  const http = /HTTP (\d{3})\b/.exec(text)
  if (http) {
    const code = Number(http[1])
    if (code === 429) return { kind: 'rate', retryAfterMs }
    if (code === 408 || code === 409 || code >= 500) return { kind: 'server', retryAfterMs }
    return { kind: 'other' }
  }
  if (NETWORK.test(text)) return { kind: 'network' }
  return { kind: 'other' }
}

export interface RetryState { retries: number; unreachableSince: number | null }
export const newRetryState = (): RetryState => ({ retries: 0, unreachableSince: null })

/** Milliseconds to wait before the next attempt, or null to give up. Mutates `state`. */
export function nextDelay(state: RetryState, e: unknown, now = Date.now(), random = Math.random): number | null {
  const { kind, retryAfterMs } = classifyFailure(e)
  if (kind === 'cert' || kind === 'other') return null
  const jitter = (ms: number): number => ms * (0.8 + random() * 0.4)
  if (kind === 'unreachable') {
    if (state.unreachableSince === null) state.unreachableSince = now
    if (now - state.unreachableSince > UNREACHABLE_WINDOW_MS) return null
    const n = state.retries++
    return Math.min(Math.ceil(jitter(Math.min(BASE_MS * 2 ** n, UNREACHABLE_GAP_MAX_MS))), UNREACHABLE_GAP_MAX_MS)
  }
  if (state.retries >= MAX_RETRIES) return null
  const n = state.retries++
  const gap = Math.ceil(jitter(Math.min(BASE_MS * 2 ** n, GAP_MAX_MS)))
  return Math.max(gap, retryAfterMs ?? 0)
}

/** Sleep that ends early (rejecting) when the signal aborts, so Stop works during a long wait. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason ?? new Error('aborted')); return }
    const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clearTimeout(t); reject(signal.reason ?? new Error('aborted')) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function describe(ms: number): string { return ms >= 1000 ? Math.round(ms / 1000) + 's' : ms + 'ms' }

/**
 * Runs `attempt` until it succeeds or the policy gives up. `attempt` receives a callback it must call once it has
 * emitted output to the user: after that point a retry would duplicate text, so the error is thrown instead.
 */
export async function withRetries<T>(
  attempt: (markEmitted: () => void) => Promise<T>,
  signal: AbortSignal,
  onRetry?: (message: string) => void,
  deps: { sleep?: (ms: number, s: AbortSignal) => Promise<void>; now?: () => number; random?: () => number; heartbeat?: () => void } = {}
): Promise<T> {
  const sleep = deps.sleep ?? abortableSleep
  const state = newRetryState()
  for (;;) {
    let emitted = false
    try {
      return await attempt(() => { emitted = true })
    } catch (e) {
      if (signal.aborted || emitted) throw e
      const wait = nextDelay(state, e, deps.now?.() ?? Date.now(), deps.random)
      if (wait === null) throw e
      const kind = classifyFailure(e).kind
      const why = e instanceof Error ? e.message.slice(0, 160) : String(e).slice(0, 160)
      onRetry?.(kind === 'unreachable'
        ? 'No network route to the provider (' + why + '); will keep retrying for up to an hour. Next attempt in ' + describe(wait)
        : 'Provider request failed (' + why + '); retrying in ' + describe(wait) + ' (retry ' + state.retries + '/' + MAX_RETRIES + ')')
      // Sleep in <=30s slices and ping the heartbeat, so a long Retry-After does not trip the stream-idle watchdog.
      for (let left = wait; left > 0; left -= 30_000) {
        await sleep(Math.min(left, 30_000), signal)
        if (left > 30_000) deps.heartbeat?.()
      }
    }
  }
}
