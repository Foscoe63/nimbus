// Hooks: lifecycle actions — shell command (JSON payload on stdin), HTTP request, MCP tool, model prompt, or subagent.
// Fail-open: errors and timeouts produce a warning string, never crash the run.
import { spawn } from 'child_process'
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
  agent_name?: string
  description?: string
  prompt?: string
  event?: string
  [k: string]: unknown
}

export interface HookOutcome {
  deny?: string
  /** a PreToolUse hook wants the user to confirm this call, whatever the session's mode */
  ask?: string
  updatedInput?: Record<string, unknown>
  messages: string[]
  /** text for the model (additionalContext in Claude Code hooks) */
  context: string[]
  warnings: string[]
}

export type HookRuntimeFactory = (inst: unknown) => HookRuntime
let runtimeFactory: HookRuntimeFactory | null = null
const runtimeByInst = new WeakMap<object, HookRuntime>()
const HOOK_RUNTIME = Symbol('nimbusHookRuntime')
/** Register the runtime builder for agent/prompt/mcp hook actions (services or hookActions registers it at load). */
export function registerHookRuntimeFactory(fn: HookRuntimeFactory): void { runtimeFactory = fn }

export interface HookRuntime {
  /** '''agent''' action: start or await a subagent. Returns notices/warnings; errors fail open. */
  agent?: (hook: HookConfig, payload: HookPayload) => Promise<{ message?: string; warning?: string; deny?: string }>
  /** '''prompt''' action: ask a separate model with the hook prompt + payload. */
  prompt?: (hook: HookConfig, payload: HookPayload) => Promise<{ text?: string; warning?: string }>
  /** '''mcp_tool''' action: call a connected MCP/connector tool. */
  mcpCall?: (tool: string, args: Record<string, unknown>, hook: HookConfig, payload: HookPayload) => Promise<{ text?: string; isError?: boolean; warning?: string }>
}

const DEFAULT_TIMEOUT = 10000

/** Replace {{json}}, {{event}}, {{tool_name}}, {{agent_name}}, {{tool_result}}, {{prompt}}, ... in action templates. */
export function renderHookTemplate(tpl: string, payload: HookPayload): string {
  const safe = (v: unknown): string => typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v)
  return String(tpl || '')
    .replace(/\{\{\s*json\s*\}\}/g, () => JSON.stringify(payload, null, 2))
    .replace(/\{\{\s*(event|tool_name|agent_name|description|tool_result|summary|prompt|cwd|session_id|run_id|agent_type)\s*\}\}/g, (_m, k: string) => safe(payload[k]))
    .replace(/\{\{\s*tool_input\s*\}\}/g, () => JSON.stringify(payload.tool_input ?? {}, null, 2))
}

function matches(h: HookConfig, event: HookConfig['event'], payload: HookPayload): boolean {
  if (h.event !== event) return false
  if (!h.matcher) return true
  const subject = payload.tool_name || payload.agent_type || payload.agent_name || (event === 'SessionStart' ? 'startup' : '')
  try { return new RegExp(h.matcher).test(subject) } catch { return h.matcher === subject }
}

interface HookReply {
  decision?: string
  reason?: string
  updatedInput?: Record<string, unknown>
  systemMessage?: string
  additionalContext?: unknown
  hookSpecificOutput?: { additionalContext?: unknown; permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: Record<string, unknown> }
}

function parseReply(stdout: string): HookReply | null {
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

function runOne(h: HookConfig, payload: HookPayload): Promise<{ code: number | null; stdout: string; stderr?: string; timedOut: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false
    const done = (r: { code: number | null; stdout: string; stderr?: string; timedOut: boolean; error?: string }): void => {
      if (settled) return
      settled = true
      resolve(r)
    }
    let child
    try {
      child = spawn('/bin/zsh', ['-lc', h.command || ''], { cwd: payload.cwd, env: childEnv(h.pluginRoot ? { CLAUDE_PLUGIN_ROOT: h.pluginRoot, CLAUDE_PROJECT_DIR: payload.cwd } : undefined), stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      return done({ code: null, stdout: '', timedOut: false, error: String(e) })
    }
    let out = ''
    let err = ''
    const timeout = Math.max(100, h.timeoutMs ?? DEFAULT_TIMEOUT)
    const timer = setTimeout(() => {
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* gone */ } }
      done({ code: null, stdout: out, timedOut: true })
    }, timeout)
    timer.unref?.()
    child.stdout?.on('data', (d: Buffer) => { if (out.length < 200000) out += d.toString('utf8') })
    child.stderr?.on('data', (d: Buffer) => { if (err.length < 20000) err += d.toString('utf8') })
    child.stdin?.on('error', () => undefined)
    child.on('error', (e) => { clearTimeout(timer); done({ code: null, stdout: out, timedOut: false, error: e.message }) })
    child.on('close', (code) => { clearTimeout(timer); done({ code, stdout: out, stderr: err, timedOut: false }) })
    try { child.stdin?.end(JSON.stringify(payload)) } catch { /* ignore */ }
  })
}

async function runHttp(h: HookConfig, payload: HookPayload, timeout: number): Promise<{ status: number; text: string } | { error: string }> {
  const url = String(h.url || '').trim()
  if (!url) return { error: 'missing url' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(100, timeout))
  timer.unref?.()
  try {
    const res = await fetch(url, {
      method: (h.method || 'POST').toUpperCase(),
      headers: { 'content-type': 'application/json', ...(h.headers || {}) },
      body: h.body ? renderHookTemplate(h.body, payload) : JSON.stringify(payload),
      signal: controller.signal
    })
    const text = await res.text().catch(() => '')
    return { status: res.status, text: text.slice(0, 200000) }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  } finally {
    clearTimeout(timer)
  }
}

/** Why a PreToolUse reply blocks the call: Claude's current permissionDecision, or the older decision "deny"/"block". */
function denyReason(reply: HookReply): string | undefined {
  const own = reply.hookSpecificOutput
  if (own?.permissionDecision !== 'deny' && reply.decision !== 'deny' && reply.decision !== 'block') return
  return String(own?.permissionDecisionReason || reply.reason || 'denied by hook')
}

function applyReply(reply: HookReply | null, event: HookConfig['event'], out: HookOutcome): boolean {
  if (!reply) return false
  if (reply.systemMessage) out.messages.push(String(reply.systemMessage).slice(0, 4000))
  const context = reply.hookSpecificOutput?.additionalContext ?? reply.additionalContext
  if (typeof context === 'string' && context.trim()) out.context.push(context.slice(0, 20000))
  const updated = reply.hookSpecificOutput?.updatedInput ?? reply.updatedInput
  if (updated && typeof updated === 'object') out.updatedInput = updated
  if (event !== 'PreToolUse') return false
  const deny = denyReason(reply)
  if (deny) {
    out.deny = deny
    out.messages = out.messages.filter((m) => m !== reply.systemMessage)
    return true
  }
  if (reply.hookSpecificOutput?.permissionDecision === 'ask') out.ask ||= String(reply.hookSpecificOutput.permissionDecisionReason || 'a hook asks you to confirm')
  return false
}

/** Run all hooks matching `event` in order. PreToolUse deny short-circuits the rest. */
export async function runHooks(hooks: HookConfig[] | undefined, event: HookConfig['event'], payload: HookPayload, runtimeArg?: HookRuntime): Promise<HookOutcome> {
  const out: HookOutcome = { messages: [], context: [], warnings: [] }
  if (!hooks || !hooks.length) return out
  const runtime = runtimeArg ?? ((payload as any)[HOOK_RUNTIME] as HookRuntime | undefined)
  for (const h of hooks) {
    if (!matches(h, event, payload)) continue
    const kind = h.type || 'command'
    const fullPayload: HookPayload = { ...payload, event }
    const timeout = Math.max(100, h.timeoutMs ?? DEFAULT_TIMEOUT)
    const label = kind === 'command' ? String(h.command || '').slice(0, 80) : (h.description || h.url || h.tool || h.agentName || h.agentType || h.type || 'hook').toString().slice(0, 80)
    if (kind === 'command') {
      const r = await runOne(h, fullPayload)
      if (r.timedOut) { out.warnings.push('Hook timed out (' + event + '): ' + label); continue }
      if (r.error) { out.warnings.push('Hook failed (' + event + '): ' + r.error); continue }
      const reply = parseReply(r.stdout)
      if (applyReply(reply, event, out)) return out
      // plain text from a plugin's SessionStart hook is context too
      if (!reply && event === 'SessionStart' && h.pluginRoot && r.code === 0 && r.stdout.trim()) out.context.push(r.stdout.trim().slice(0, 20000))
      if (event === 'PreToolUse' && r.code === 2) {
        out.deny = String(reply?.reason || r.stderr?.trim().slice(0, 4000) || 'denied by hook')
        out.messages = out.messages.filter((m) => m !== reply?.systemMessage)
        return out
      }
      if (r.code !== 0 && r.code !== 2) out.warnings.push('Hook exited ' + r.code + ' (' + event + '): ' + (r.stdout || '').split('\n').slice(-2).join(' ').slice(0, 200))
      continue
    }
    if (kind === 'http') {
      const r = await runHttp(h, fullPayload, timeout)
      if ('error' in r) { out.warnings.push('HTTP hook failed (' + event + '): ' + r.error); continue }
      if (r.status < 200 || r.status >= 300) { out.warnings.push('HTTP hook returned ' + r.status + ' (' + event + '): ' + label); continue }
      const reply = parseReply(r.text)
      if (applyReply(reply, event, out)) return out
      continue
    }
    if (kind === 'agent') {
      if (!runtime?.agent) { out.warnings.push('Agent hook unavailable (' + event + '): ' + label); continue }
      try {
        const r = await runtime.agent(h, fullPayload)
        if (r.warning) out.warnings.push(r.warning)
        if (r.message) out.messages.push(r.message)
        if (event === 'PreToolUse' && r.deny) { out.deny = r.deny; return out }
      } catch (e) {
        out.warnings.push('Agent hook failed (' + event + '): ' + (e instanceof Error ? e.message : String(e)))
      }
      continue
    }
    if (kind === 'prompt') {
      if (!runtime?.prompt) { out.warnings.push('Prompt hook unavailable (' + event + '): ' + label); continue }
      try {
        const r = await runtime.prompt(h, fullPayload)
        if (r.warning) out.warnings.push(r.warning)
        else if (r.text && r.text.trim()) {
          const reply = parseReply(r.text)
          if (reply && applyReply(reply, event, out)) return out
          if (!reply) out.messages.push(r.text.trim().slice(0, 4000))
        }
      } catch (e) {
        out.warnings.push('Prompt hook failed (' + event + '): ' + (e instanceof Error ? e.message : String(e)))
      }
      continue
    }
    if (kind === 'mcp_tool') {
      if (!runtime?.mcpCall) { out.warnings.push('MCP hook unavailable (' + event + '): ' + label); continue }
      if (!h.tool) { out.warnings.push('MCP hook has no tool (' + event + ')'); continue }
      try {
        const r = await runtime.mcpCall(h.tool, h.arguments || {}, h, fullPayload)
        if (r.warning) out.warnings.push(r.warning)
        if (r.isError) out.warnings.push('MCP hook tool error (' + event + '): ' + String(r.text || '').slice(0, 200))
        else if (r.text && r.text.trim()) {
          const reply = parseReply(r.text)
          if (reply && applyReply(reply, event, out)) return out
        }
      } catch (e) {
        out.warnings.push('MCP hook failed (' + event + '): ' + (e instanceof Error ? e.message : String(e)))
      }
      continue
    }
    out.warnings.push('Unknown hook type "' + String(kind) + '" (' + event + ')')
  }
  return out
}

export type HookEmit = (e: import('../../shared/types').AgentEvent) => void

/** Fire hooks for an event and surface messages/warnings as notices on the given emit. Fail-open. */
export async function fireHooks(hooks: HookConfig[] | undefined, event: HookConfig['event'], payload: HookPayload, emit?: HookEmit, seenWarnings?: Set<string>, runtime?: HookRuntime): Promise<HookOutcome> {
  const out = await runHooks(hooks, event, payload, runtime)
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
  const payload: HookPayload = { cwd: inst.cwd, session_id: runId, run_id: runId, ...(agentType ? { agent_type: agentType } : {}) }
  if (runtimeFactory && inst && typeof inst === 'object') {
    let rt: HookRuntime | undefined = runtimeByInst.get(inst as object)
    if (!rt) {
      try { rt = runtimeFactory(inst); runtimeByInst.set(inst as object, rt) } catch { rt = undefined }
    }
    // enumerable symbol so `{ ...hookPayloadBase(inst, ...), tool_name }` spreads keep the runtime; JSON.stringify ignores it
    if (rt) Object.defineProperty(payload, HOOK_RUNTIME, { value: rt, enumerable: true, configurable: true })
  }
  return payload
}
