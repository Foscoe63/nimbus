// Explicit worker continuation, not replay: only complete tool turns become model history.
import fs from 'fs'
import path from 'path'
import { randomBytes } from 'crypto'
import type { AgentHandle, AgentInstance, RunContext } from './instance'
import type { LoopMessage } from './types'
import { toolInventory } from './tools'
import { journalKey, workspaceRevision } from './workflowJournal'

const TTL = 24 * 60 * 60 * 1000
const LIMIT = 24
const MAX_BYTES = 256 * 1024
const validKey = /^[a-f0-9]{32}$/
const pure = new Set(['Read', 'Glob', 'Grep'])
interface Step {
  key: string
  worker: string
  at: number
  owner: string
  scope: string
  revision: string
  turns: number
  history: LoopMessage[]
}
interface Slot { key: string; dir: string; disk: boolean }
const slots = new WeakMap<AgentInstance, Slot>()
const busy = new Map<string, AgentInstance>()
const memory = new Map<string, string>()

function directory(ctx: RunContext): string | undefined {
  if (!ctx.req.team?.checkpoints || !ctx.req.conversationId?.trim() || !ctx.appDataDir ||
      !path.isAbsolute(ctx.appDataDir) || !path.isAbsolute(ctx.cwd) || ctx.cwd !== ctx.originalCwd ||
      ctx.ssh || ctx.sshOverride || ctx.req.sshRemote || ctx.req.sandboxed || ctx.worktrees.length) return
  return path.join(ctx.appDataDir, 'worker-steps')
}

function eligible(h: AgentHandle): string | undefined {
  const w = h.inst
  // A budget ledger cannot be reconstructed from successful turns (failed streams
  // and verification also consume it). Never substitute a fresh ledger on resume.
  if (!h.assignment || w.isRoot || w.isFork || w.budget || h.worktree || h.remoteWork || h.parentIsolated ||
      w.sshOverride || w.cwd !== w.ctx.cwd || w.shellCwd !== w.cwd || w.messages[0]?.role !== 'user') return
  return directory(w.ctx)
}

function owner(ctx: RunContext): string {
  return journalKey([1, ctx.req.conversationId, ctx.cwd])
}

function scope(h: AgentHandle): string {
  const w = h.inst
  const { ctx } = w
  const cfg = ctx.deps.config()
  const { eager, deferred } = toolInventory(w)
  const inventory = [...eager, ...deferred].map(t => [t.name, t.group, t.readOnly, t.schema] as const)
    .sort((a, b) => a[0].localeCompare(b[0]))
  return journalKey({
    owner: owner(ctx), assignment: h.assignment, prompt: w.messages[0].content, definition: w.def,
    type: h.type, name: w.name, system: w.systemOverride, model: w.model, provider: w.providerId,
    endpoint: w.baseURL, effort: w.effort, maxSteps: w.maxSteps, team: ctx.req.team,
    permissions: [ctx.req.permissionMode, ctx.req.bypassPermissions, w.policy.mode, w.policy.acceptEdits,
      w.policy.dontAsk, w.bypass, w.planMode, ctx.root?.planMode, ctx.trusted, ctx.remembered,
      ctx.sandboxMode, cfg.sandbox, cfg.allowedSites, cfg.mcpToolPolicies, ctx.effectiveHooks ?? cfg.hooks],
    tools: ctx.req.tools, inventory
  })
}

// Project fields explicitly in both directions. Do not persist the original prompt,
// provider blocks, attachments, reasoning, permissions, or mutable execution state.
function project(history: LoopMessage[]): LoopMessage[] | undefined {
  if (!Array.isArray(history) || history.length > 256) return
  const result: LoopMessage[] = []
  const ids = new Set<string>()
  for (let i = 0; i < history.length;) {
    const m = history[i++]
    if (typeof m.content !== 'string' || m.attachments?.length || m.image) return
    if (m.role === 'user') {
      result.push({ role: 'user', content: m.content })
      continue
    }
    if (m.role !== 'assistant' || !Array.isArray(m.toolCalls) || !m.toolCalls.length || m.toolCalls.length > 64) return
    const calls: NonNullable<LoopMessage['toolCalls']> = []
    result.push({ role: 'assistant', content: m.content, toolCalls: calls })
    for (const { id, name, input } of m.toolCalls) {
      if (!id || typeof id !== 'string' || ids.has(id) || !name || typeof name !== 'string' ||
          !input || typeof input !== 'object' || Array.isArray(input)) return
      ids.add(id)
      const r = history[i++]
      if (r?.role !== 'tool' || r.toolCallId !== id || r.isError || r.image || typeof r.content !== 'string') return
      calls.push({ id, name, input })
      result.push({ role: 'tool', toolCallId: id, content: r.content })
    }
  }
  if (ids.size) return result
}

async function storage() {
  try {
    const { safeStorage } = await import('electron')
    if (safeStorage && (await import('../store')).safeStorageUsable() &&
        !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) return safeStorage
  } catch { /* no Electron or OS keychain */ }
}

function file(slot: Slot): string { return path.join(slot.dir, slot.key) }

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  if (!fs.lstatSync(dir).isDirectory()) throw Error('Invalid worker checkpoint directory.')
  const entries: Array<{ key: string; time: number }> = []
  for (const key of fs.readdirSync(dir)) {
    if (!validKey.test(key) && !/^[a-f0-9]{32}\.tmp$/.test(key)) continue
    const p = path.join(dir, key)
    const stat = fs.lstatSync(p)
    if (!stat.isFile()) continue
    if (Date.now() - stat.mtimeMs > TTL || key.endsWith('.tmp')) fs.unlinkSync(p)
    else entries.push({ key, time: stat.mtimeMs })
  }
  return entries.sort((a, b) => b.time - a.time).map(e => e.key)
}

function write(slot: Slot, data: Buffer): void {
  fs.mkdirSync(slot.dir, { recursive: true, mode: 0o700 })
  const keys = files(slot.dir)
  const target = file(slot)
  const tmp = target + '.tmp'
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, target)
    slot.disk = true
  } finally { fs.rmSync(tmp, { force: true }) }
  for (const key of keys.filter(k => k !== slot.key).slice(LIMIT - 1)) {
    try { fs.unlinkSync(path.join(slot.dir, key)) } catch { /* retry pruning on next write */ }
  }
}

function discard(w: AgentInstance): void {
  const slot = slots.get(w)
  if (!slot) return
  if (slot.disk) {
    try {
      if (!fs.lstatSync(slot.dir).isDirectory()) throw Error()
      fs.unlinkSync(file(slot))
      const fd = fs.openSync(slot.dir, 'r')
      try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('Cannot invalidate worker checkpoint; refusing unsafe continuation.')
    }
  }
  memory.delete(file(slot))
  busy.delete(slot.key)
  slots.delete(w)
}

export function workerStepKey(inst: AgentInstance): string | undefined {
  return slots.get(inst)?.key
}

export async function beginWorkerStep(inst: AgentInstance): Promise<void> {
  const slot = slots.get(inst)
  if (!slot) return
  // A failed handle may still be addressable via SendMessage. It cannot reuse
  // a checkpoint already handed off to an explicitly resumed worker.
  if (busy.get(slot.key) !== inst) throw Error('Use explicit worker checkpoint resume instead of reactivating this handle.')
  const calls = inst.messages.at(-1)?.toolCalls
  const hooks = inst.ctx.effectiveHooks ?? inst.ctx.deps.config().hooks
  if (hooks?.length || !calls?.length || !calls.every(c => pure.has(c.name))) discard(inst)
}

export async function saveWorkerStep(inst: AgentInstance): Promise<void> {
  const h = inst.ctx.handles.get(inst.id)
  if (!h || h.inst !== inst) return
  const dir = eligible(h)
  if (!dir) return
  try {
    const history = project(inst.messages.slice(1))
    if (!history) return
    const revision = await workspaceRevision(inst.cwd)
    if (!revision) return
    const crypto = await storage()
    const slot = slots.get(inst) ?? { dir, key: randomBytes(16).toString('hex'), disk: false }
    const turns = history.filter(m => m.role === 'assistant').length
    const step: Step = { key: slot.key, worker: inst.id, owner: owner(inst.ctx), scope: scope(h), history, turns, at: Date.now(), revision }
    const text = JSON.stringify(step)
    if (Buffer.byteLength(text) > MAX_BYTES || (inst.apiKey && text.includes(inst.apiKey)) ||
        /-----BEGIN [^"]*PRIVATE KEY-----|Bearer\s+\S+|(?:password|api[_-]?key|access_token|secret)["']?\s*[:=]\s*["']?\S+/i.test(text)) return
    let encrypted: Buffer | undefined
    try { encrypted = crypto?.encryptString(text) } catch { /* keychain locked */ }
    if (encrypted) {
      write(slot, encrypted)
      memory.delete(file(slot))
    } else {
      if (slot.disk) discard(inst)
      slot.disk = false
      memory.set(file(slot), text)
      if (memory.size > LIMIT) memory.delete(memory.keys().next().value!)
    }
    slots.set(inst, slot)
    busy.set(slot.key, inst)
  } catch { /* optional persistence must not fail a completed turn */ }
}

export async function finishWorker(h: AgentHandle): Promise<void> {
  const slot = slots.get(h.inst)
  if (!slot || busy.get(slot.key) !== h.inst) return
  if (h.reason === 'stop') discard(h.inst)
  else busy.delete(slot.key)
}

async function candidates(ctx: RunContext, key?: string): Promise<Array<{ slot: Slot; step: Step }>> {
  const dir = directory(ctx)
  if (!dir) return []
  const crypto = await storage()
  const revision = await workspaceRevision(ctx.cwd)
  if (!revision) return []
  const keys = new Set([...memory.keys()].filter(p => path.dirname(p) === dir).map(p => path.basename(p)))
  if (crypto) for (const k of files(dir).slice(0, LIMIT)) keys.add(k)
  const found: Array<{ slot: Slot; step: Step }> = []
  for (const k of keys) {
    if ((key && key !== k) || busy.has(k)) continue
    try {
      const slot = { dir, key: k, disk: false }
      const p = file(slot)
      let text = memory.get(p)
      if (!text && crypto) {
        const stat = fs.lstatSync(p)
        if (!stat.isFile() || stat.size > MAX_BYTES * 2) continue
        text = crypto.decryptString(fs.readFileSync(p))
        slot.disk = true
      }
      if (!text || Buffer.byteLength(text) > MAX_BYTES) continue
      const step: Step = JSON.parse(text)
      if (step.key !== k || !Number.isSafeInteger(step.turns) || !Number.isSafeInteger(step.at) || step.at > Date.now() || Date.now() - step.at > TTL ||
          step.owner !== owner(ctx) || step.revision !== revision) continue
      found.push({ slot, step })
    } catch { /* corrupt, incomplete, or unreadable */ }
  }
  return found
}

export async function listWorkerSteps(ctx: RunContext): Promise<string[]> {
  try {
    return (await candidates(ctx)).map(({ step }) => {
      const worker = /^[a-zA-Z0-9_-]{1,80}$/.test(step.worker) ? step.worker : 'worker'
      return `${step.key} — ${worker}, ${step.turns} completed tool turns, ${new Date(step.at).toISOString()}`
    })
  } catch { return [] }
}

export async function restoreWorker(h: AgentHandle, key: string): Promise<string> {
  const w = h.inst
  const unavailable = Error('Worker checkpoint unavailable, active, expired, or incompatible with this assignment, workspace or permissions.')
  if (typeof key !== 'string' || !validKey.test(key) || !eligible(h) || w.messages.length !== 1) throw unavailable
  try {
    const [match] = await candidates(w.ctx, key)
    if (!match || busy.has(key) || match.step.scope !== scope(h)) throw unavailable
    const history = project(match.step.history)
    if (!history) throw unavailable
    w.messages.push(...history, { role: 'user', content: 'Continue from the completed tool results above. Do not repeat completed actions. Re-read files before editing.' })
    w.readSet.clear()
    slots.set(w, match.slot)
    busy.set(key, w)
    return `Resumed checkpoint ${key} after ${match.step.turns} completed tool turns.`
  } catch { throw unavailable }
}
