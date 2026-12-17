// Opt-in run trace: one JSON object per line for every agent event, so a run can be replayed or inspected
// offline. Off by default. Enable with NIMBUS_TRACE=1 (writes to ~/.nimbus/traces) or NIMBUS_TRACE_DIR=<dir>.
// Pure Node (no electron imports) so it is unit-tested directly.
import fs from 'fs'
import os from 'os'
import path from 'path'

const MAX_STR = 2000

/** Shortens long strings (tool output, file contents) so traces stay small; keeps structure intact. */
export function summarize(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > MAX_STR ? value.slice(0, MAX_STR) + '…[+' + (value.length - MAX_STR) + ' chars]' : value
  if (value === null || typeof value !== 'object') return value
  if (depth > 6) return '[deep]'
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => summarize(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    // image/attachment payloads are data URLs: never write them
    out[k] = k === 'data' && typeof v === 'string' && v.startsWith('data:') ? '[data-url ' + v.length + ' chars]' : summarize(v, depth + 1)
  }
  return out
}

export function traceDir(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.NIMBUS_TRACE_DIR) return env.NIMBUS_TRACE_DIR
  if (env.NIMBUS_TRACE === '1') return path.join(os.homedir(), '.nimbus', 'traces')
  return null
}

/** Wraps an emit function so each event is also appended to <dir>/<runId>.jsonl. Returns emit unchanged when tracing is off. */
export function withTrace<E extends { type: string }>(emit: (e: E) => void, runId: string, dir: string | null = traceDir()): (e: E) => void {
  if (!dir) return emit
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'run'
  const file = path.join(dir, safe + '.jsonl')
  const t0 = Date.now()
  let seq = 0
  try { fs.mkdirSync(dir, { recursive: true }) } catch { return emit }
  return (e: E) => {
    try { fs.appendFileSync(file, JSON.stringify({ seq: seq++, t: Date.now() - t0, ts: new Date().toISOString(), event: summarize(e) }) + '\n') } catch { /* tracing must never break a run */ }
    emit(e)
  }
}
