// Hooks: user shell commands fired at lifecycle events, JSON payload in / JSON reply out.
// Fail-open: errors and timeouts produce a warning string, never crash the run.
import { spawn } from 'child_process'
import path from 'path'
import type { HookConfig } from '../../shared/types'
import { childEnv } from './env'

export interface HookPayload {
  tool_name?: string
  tool_input?: Record<string, unknown>
  tool_result?: string
  cwd: string
  session_id: string
  run_id?: string
  agent_type?: string
  prompt?: string
  [k: string]: unknown
}

export interface HookOutcome {
  deny?: string
  updatedInput?: Record<string, unknown>
  messages: string[]
  warnings: string[]
}

const DEFAULT_TIMEOUT = 10000

function matches(h: HookConfig, event: HookConfig['event'], payload: HookPayload): boolean {
  if (h.event !== event) return false
  if (!h.matcher) return true
  const subject = payload.tool_name || payload.agent_type || ''
  try { return new RegExp(h.matcher).test(subject) } catch { return h.matcher === subject }
}

function parseReply(stdout: string): { decision?: string; reason?: string; updatedInput?: Record<string, unknown>; systemMessage?: string } | null {
  const s = stdout.trim()
  if (!s) return null
  const candidates = [s, ...s.split('\n').reverse()]
  for (const c of candidates) {
    try {
      const v = JSON.parse(c)
      if (v && typeof v === 'object') return v
    } catch { /* next */ }
  }
  // last {...} span
  const m = /\{[\s\S]*\}\s*$/.exec(s)
  if (m) { try { return JSON.parse(m[0]) } catch { return null } }
  return null
}

function runOne(h: HookConfig, payload: HookPayload): Promise<{ code: number | null; stdout: string; timedOut: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false
    const done = (r: { code: number | null; stdout: string; timedOut: boolean; error?: string }): void => {
      if (settled) return
      settled = true
      resolve(r)
    }
    let child
    try {
      child = spawn('/bin/zsh', ['-lc', h.command], { cwd: payload.cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      return done({ code: null, stdout: '', timedOut: false, error: String(e) })
    }
    let out = ''
    const timeout = Math.max(100, h.timeoutMs ?? DEFAULT_TIMEOUT)
    const timer = setTimeout(() => {
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* gone */ } }
      done({ code: null, stdout: out, timedOut: true })
    }, timeout)
    timer.unref?.()
    child.stdout?.on('data', (d: Buffer) => { if (out.length < 200000) out += d.toString('utf8') })
    child.stderr?.on('data', () => undefined)
    child.stdin?.on('error', () => undefined)
    child.on('error', (e) => { clearTimeout(timer); done({ code: null, stdout: out, timedOut: false, error: e.message }) })
    child.on('close', (code) => { clearTimeout(timer); done({ code, stdout: out, timedOut: false }) })
    try { child.stdin?.end(JSON.stringify(payload)) } catch { /* ignore */ }
  })
}

/** Run all hooks matching `event` in order. PreToolUse deny short-circuits the rest. */
export async function runHooks(hooks: HookConfig[] | undefined, event: HookConfig['event'], payload: HookPayload): Promise<HookOutcome> {
  const out: HookOutcome = { messages: [], warnings: [] }
  if (!hooks || !hooks.length) return out
  for (const h of hooks) {
    if (!matches(h, event, payload)) continue
    const r = await runOne(h, { ...payload, event })
    if (r.timedOut) { out.warnings.push('Hook timed out (' + event + '): ' + h.command.slice(0, 80)); continue }
    if (r.error) { out.warnings.push('Hook failed (' + event + '): ' + r.error); continue }
    const reply = parseReply(r.stdout)
    if (reply?.systemMessage) out.messages.push(reply.systemMessage)
    if (reply?.updatedInput && typeof reply.updatedInput === 'object') out.updatedInput = reply.updatedInput
    if (event === 'PreToolUse' && (reply?.decision === 'deny' || r.code === 2)) {
      out.deny = (reply?.reason || 'denied by hook').toString()
      out.messages = out.messages.filter((m) => m !== reply?.systemMessage)
      return out
    }
    if (r.code !== 0 && r.code !== 2) out.warnings.push('Hook exited ' + r.code + ' (' + event + '): ' + (r.stdout || '').split('\n').slice(-2).join(' ').slice(0, 200))
  }
  // hooks run in the project root context
  void path
  return out
}

export type HookEmit = (e: import('../../shared/types').AgentEvent) => void

/** Fire hooks for an event and surface messages/warnings as notices on the given emit. Fail-open. */
export async function fireHooks(hooks: HookConfig[] | undefined, event: HookConfig['event'], payload: HookPayload, emit?: HookEmit, seenWarnings?: Set<string>): Promise<HookOutcome> {
  const out = await runHooks(hooks, event, payload)
  if (emit) {
    for (const w of out.warnings) {
      if (seenWarnings) { if (seenWarnings.has(w)) continue; seenWarnings.add(w) }
      emit({ type: 'notice', level: 'warn', message: w })
    }
    for (const m of out.messages) emit({ type: 'notice', level: 'info', message: m })
  }
  return out
}

export function hookPayloadBase(inst: { cwd: string }, runId: string, agentType?: string): HookPayload {
  return { cwd: inst.cwd, session_id: runId, run_id: runId, ...(agentType ? { agent_type: agentType } : {}) }
}
