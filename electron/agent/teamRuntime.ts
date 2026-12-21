import { freemem } from 'node:os'
import type { AgentEvent } from '../../shared/types'
import { getProvider } from '../providers/registry'
import { complexity } from './agentControls'
import type { AgentHandle, AgentInstance, RunContext } from './instance'
import { Semaphore } from './types'

type Release = () => void
const noop = (): void => {}

export function acquireWorker(h: AgentHandle): Promise<Release | undefined> {
  const { inst } = h
  const { ctx, signal } = inst
  const pool = inst.parent && !inst.parent.isRoot ? ctx.nestedLimiter : ctx.limiter
  if (!ctx.req.team?.concurrency) return pool.acquire(signal)
  const cost = { simple: 1, standard: 1.5, complex: 2 }[complexity(h.assignment || h.description)]
  // Reserve 512 MiB, then budget one unit per 512 MiB free. Re-sample at admission.
  return pool.acquire(signal, cost, () => Math.max(1, Math.floor(freemem() / (512 * 1024 ** 2)) - 1))
}

interface Endpoint {
  pool: Semaphore
  requests: Set<{ limit: number }>
  throttled?: number
  cooldown?: NodeJS.Timeout
}

const endpoints = new Map<string, Endpoint>()

function endpointKey(inst: AgentInstance): string {
  const base = inst.baseURL || getProvider(inst.providerId)?.defaultBaseURL
  if (!base) return inst.providerId
  try {
    const url = new URL(base)
    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    return base.replace(/\/+$/, '')
  }
}

function endpoint(key: string): Endpoint {
  let state = endpoints.get(key)
  if (!state) {
    state = { pool: new Semaphore(Infinity), requests: new Set() }
    endpoints.set(key, state)
  }
  return state
}

function configuredLimit(inst: AgentInstance): number {
  const n = inst.ctx.req.team?.providerLimit
  return n && Number.isFinite(n) && n >= 1 ? Math.min(32, Math.floor(n)) : 4
}

function capacity(state: Endpoint): number {
  // The strictest participating session wins until its last request leaves.
  let limit = state.throttled ?? Infinity
  for (const request of state.requests) limit = Math.min(limit, request.limit)
  return limit
}

/** Hold only for the stream, never across tool execution or child joins. */
export async function acquireProvider(inst: AgentInstance): Promise<Release> {
  const { signal } = inst
  if (!inst.ctx.req.team?.concurrency) return noop
  signal.throwIfAborted()
  const key = endpointKey(inst)
  const state = endpoint(key)
  const request = { limit: configuredLimit(inst) }
  state.requests.add(request)
  const slot = await state.pool.acquire(signal, 1, () => capacity(state))
  const release = (): void => {
    if (!state.requests.delete(request)) return
    if (slot) slot()
    else state.pool.drain()
    if (!state.requests.size && !state.cooldown) endpoints.delete(key)
  }
  if (signal.aborted) {
    release()
    signal.throwIfAborted()
  }
  return release
}

export function reportThrottle(inst: AgentInstance): void {
  if (!inst.ctx.req.team?.concurrency) return
  const key = endpointKey(inst)
  const state = endpoint(key)
  state.throttled = Math.max(1, Math.floor(Math.min(configuredLimit(inst), capacity(state)) / 2))
  if (state.cooldown) clearTimeout(state.cooldown)
  state.cooldown = setTimeout(() => {
    state.throttled = state.cooldown = undefined
    state.pool.drain()
    if (!state.requests.size) endpoints.delete(key)
  }, 30_000)
  state.cooldown.unref()
}

interface Edge {
  from: AgentInstance
  to: string
}

const waits = new WeakMap<RunContext, Set<Edge>>()
const watches = new WeakMap<AgentInstance, { reset: Release; pauses: number }>()

/** Progress on a dependency is also progress for its waiting ancestors. */
function progress(inst: AgentInstance, seen = new Set<string>()): void {
  if (seen.has(inst.id)) return
  seen.add(inst.id)
  watches.get(inst)?.reset()
  for (const edge of waits.get(inst.ctx) ?? []) {
    if (edge.to === inst.id) progress(edge.from, seen)
  }
}

export function pulse(inst: AgentInstance, event: AgentEvent): void {
  if (!inst.ctx.req.team?.watchdog) return
  if (event.type === 'notice' || event.type === 'subagent_progress' || event.type === 'subagent_event') return
  progress(inst)
}

function paused(inst: AgentInstance, seen = new Set<string>()): boolean {
  if (seen.has(inst.id)) return false
  seen.add(inst.id)
  if (watches.get(inst)?.pauses) return true
  for (const edge of waits.get(inst.ctx) ?? []) {
    if (edge.from !== inst) continue
    const target = inst.ctx.handles.get(edge.to)
    if (target && paused(target.inst, seen)) return true
  }
  return false
}

export function pauseWatch(inst: AgentInstance): Release {
  const watch = watches.get(inst)
  if (!watch) return noop
  watch.pauses++
  let resumed = false
  return () => {
    if (resumed) return
    resumed = true
    if (--watch.pauses === 0 && watches.get(inst) === watch) progress(inst)
  }
}

export function watchWorker(h: AgentHandle): Release {
  const { inst } = h
  const { signal } = inst
  const team = inst.ctx.req.team
  if (!team?.watchdog || signal.aborted) return noop
  const n = team.stallSeconds
  const seconds = n && Number.isFinite(n) && n > 0 ? Math.min(n, 3600) : 300
  let timer: NodeJS.Timeout | undefined
  let deadline = 0
  const arm = (ms: number): void => {
    timer = setTimeout(check, ms)
    timer.unref()
  }
  const check = (): void => {
    timer = undefined
    // A resume or a removed edge will restart the timer, without polling.
    if (paused(inst)) return
    const remaining = deadline - Date.now()
    if (remaining > 0) return arm(remaining)
    const targets = [...(waits.get(inst.ctx) ?? [])].filter(e => e.from === inst).map(e => e.to)
    const cause = targets.length ? ` waiting for ${targets.join(', ')}` : ''
    h.stallReason = `Agent ${h.id} stalled${cause}: no progress for ${seconds}s.`
    inst.controller.abort()
  }
  const reset = (): void => {
    // Streaming tokens move the deadline without reallocating timers.
    deadline = Date.now() + seconds * 1000
    if (!timer) arm(seconds * 1000)
  }
  const cleanup = (): void => {
    signal.removeEventListener('abort', cleanup)
    if (timer) clearTimeout(timer)
    if (watches.get(inst)?.reset === reset) watches.delete(inst)
  }
  watches.set(inst, { reset, pauses: 0 })
  signal.addEventListener('abort', cleanup, { once: true })
  reset()
  return cleanup
}

function path(edges: Set<Edge>, id: string, goal: string, seen = new Set<string>()): string[] | undefined {
  if (id === goal) return [id]
  if (seen.has(id)) return
  seen.add(id)
  for (const edge of edges) {
    if (edge.from.id !== id) continue
    const rest = path(edges, edge.to, goal, seen)
    if (rest) return [id, ...rest]
  }
}

export function waitForWorker(inst: AgentInstance, targetId: string): Release {
  const { ctx, signal } = inst
  if (!ctx.req.team?.watchdog || signal.aborted) return noop
  const edges = waits.get(ctx) ?? new Set<Edge>()
  waits.set(ctx, edges)
  const edge = { from: inst, to: targetId }
  const cleanup = (): void => {
    if (!edges.delete(edge)) return
    signal.removeEventListener('abort', cleanup)
    progress(inst)
  }
  edges.add(edge)
  signal.addEventListener('abort', cleanup, { once: true })
  const cycle = path(edges, targetId, inst.id)
  if (cycle) {
    const reason = `Agent deadlock: circular wait ${[inst.id, ...cycle].join(' → ')}.`
    // Mark all participants before abort can cascade from parent to child.
    const workers = cycle.map(id => ctx.handles.get(id)).filter((h): h is AgentHandle => !!h)
    for (const h of workers) h.stallReason = reason
    for (const h of workers) h.inst.controller.abort()
  }
  return cleanup
}
