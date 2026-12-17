// Routines service: <userData>/routines.json store + scheduler timers + headless execution.
import { app } from 'electron'
import path from 'path'
import type { RoutineInfo } from '../../shared/types'
import { getConfigSync, loadConversations, saveConversations, upsertConversation } from '../store'
import { computeNextFire, loadRoutines, reconcileInterrupted, routineUid, saveRoutines, validateSchedule } from '../agent/routines'
import { executeRoutine } from '../agent/routineRunner'
import { agentHost } from './agentHost'
import { broadcast } from './windows'
import { notify } from './notify'
import { log } from './log'

function routinesFile(): string { return path.join(app.getPath('userData'), 'routines.json') }

let routines: RoutineInfo[] = []
let timer: NodeJS.Timeout | null = null
const running = new Set<string>()
// Safety net against a hung run (a tool or stream that never settles): generous, because research routines legitimately run long.
const ROUTINE_TIMEOUT_MS = 2 * 60 * 60 * 1000

export function routinesList(): RoutineInfo[] { return routines.map((r) => ({ ...r })) }
function persist(): void { try { saveRoutines(routinesFile(), routines) } catch (e) { log.warn('routines save failed', e) } }
function nextFire(r: RoutineInfo, from: number = Date.now()): number | null {
  if (!r.enabled) return null
  return computeNextFire(r.schedule, from, r.lastRunAt || r.createdAt)
}
function computeDue(r: RoutineInfo, now: number): boolean {
  if (!r.enabled || running.has(r.id)) return false
  const anchor = r.lastRunAt || r.createdAt
  const next = computeNextFire(r.schedule, anchor - 1, r.lastRunAt)
  return next !== null && next <= now
}
function arm(): void {
  if (timer) clearTimeout(timer)
  timer = null
  let soon = Infinity
  for (const r of routines) { const n = nextFire(r); if (n !== null) soon = Math.min(soon, n) }
  if (!Number.isFinite(soon)) return
  const delay = Math.min(Math.max(soon - Date.now(), 0), 3600000)
  timer = setTimeout(() => { void tick() }, delay)
  timer.unref?.()
}
async function tick(): Promise<void> {
  const now = Date.now()
  for (const r of [...routines]) if (computeDue(r, now)) { try { await runRoutineById(r.id) } catch { /* recorded on routine */ } }
  arm()
}

export async function runRoutineById(id: string): Promise<{ conversationId: string }> {
  const r = routines.find((x) => x.id === id)
  if (!r) throw new Error('Routine not found: ' + id)
  if (running.has(id)) throw new Error('Routine is already running: ' + r.title)
  running.add(id)
  r.lastStatus = 'running'
  persist()
  try {
    const cfg = getConfigSync()
    const res = await executeRoutine(r, {
      startRun: (req, emit) => agentHost.start(req, emit),
      abortRun: (runId) => agentHost.abort(runId),
      timeoutMs: ROUTINE_TIMEOUT_MS,
      upsertConversation: (c) => upsertConversation(c),
      notify: (title, body, opts) => notify(title, body, opts),
      broadcastConversationsChanged: () => broadcast('conversations:changed'),
      config: () => ({ ...(cfg as any), defaults: cfg.defaults, providers: cfg.providers }) as any,
      toolsFor: (c: any) => ({ files: c.capabilities.fileTools, shell: c.capabilities.shellTool, browser: c.capabilities.browserTools, mcp: true }),
      workspaceDir: () => path.join(app.getPath('userData'), 'routines-workspace'),
      uid: () => 'conv-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
    })
    r.lastRunAt = Date.now()
    r.lastStatus = res.status
    r.lastConversationId = res.conversationId
    if ((r as any).recurring === false) r.enabled = false
    return { conversationId: res.conversationId }
  } catch (e) {
    r.lastRunAt = Date.now()
    r.lastStatus = 'error'
    log.error('routine run failed', e)
    throw e
  } finally {
    running.delete(id)
    persist()
    arm()
  }
}

export function routineCreate(input: Omit<RoutineInfo, 'id' | 'createdAt' | 'lastRunAt' | 'lastStatus' | 'lastConversationId'>): RoutineInfo[] {
  const valid = validateSchedule(input.schedule)
  if (valid) throw new Error(valid)
  if (!String(input.title || '').trim()) throw new Error('A routine title is required')
  if (!String(input.instructions || '').trim()) throw new Error('Routine instructions are required')
  routines.push({ ...input, id: routineUid(), createdAt: Date.now(), enabled: input.enabled !== false })
  persist(); arm()
  return routinesList()
}

export function routineUpdate(id: string, patch: Partial<RoutineInfo>): RoutineInfo[] {
  const r = routines.find((x) => x.id === id)
  if (!r) throw new Error('Routine not found: ' + id)
  if (patch.schedule) { const valid = validateSchedule(patch.schedule); if (valid) throw new Error(valid) }
  Object.assign(r, patch, { id: r.id, createdAt: r.createdAt })
  persist(); arm()
  return routinesList()
}

export function routineDelete(id: string): RoutineInfo[] {
  const before = routines.length
  routines = routines.filter((r) => r.id !== id)
  if (routines.length === before) throw new Error('Routine not found: ' + id)
  persist(); arm()
  return routinesList()
}

export const routinesHost = {
  listRoutines(): RoutineInfo[] { return routinesList() },
  async run(id: string): Promise<{ conversationId: string }> { return runRoutineById(id) },
  createFromCron(j: { cron: string; prompt: string; recurring: boolean }): { id: string; next: number } | { error: string } {
    const schedule = { type: 'cron' as const, expr: j.cron }
    const valid = validateSchedule(schedule)
    if (valid) return { error: valid }
    const r: RoutineInfo = { id: routineUid(), title: j.prompt.slice(0, 40), instructions: j.prompt, schedule, enabled: true, createdAt: Date.now(), ...(j.recurring ? {} : { recurring: false } as any) }
    routines.push(r); persist(); arm()
    return { id: r.id, next: nextFire(r) || Date.now() }
  },
  list(): Array<{ id: string; kind: string; cron?: string; next: number; prompt: string; recurring: boolean; durable: boolean }> {
    return routines.filter((r) => r.schedule.type === 'cron').map((r) => ({ id: r.id, kind: 'cron', cron: (r.schedule as any).expr, next: nextFire(r) || 0, prompt: r.instructions, recurring: (r as any).recurring !== false, durable: true }))
  },
  delete(id: string): boolean {
    const before = routines.length
    routines = routines.filter((r) => r.id !== id)
    if (routines.length === before) return false
    persist(); arm()
    return true
  }
}

export function initRoutines(): void {
  routines = loadRoutines(routinesFile())
  if (reconcileInterrupted(routines)) {
    for (const r of routines) if (r.lastStatus === 'interrupted') log.warn('Routine interrupted (previous run never finished):', r.title)
    persist()
  }
  arm()
  log.info('Routines loaded:', routines.length)
  // Archive inactive Code sessions per Settings → Code → Archive inactive.
  try {
    const mode = getConfigSync().code.archiveInactive
    if (mode === '7d' || mode === '30d') {
      const limit = (mode === '7d' ? 7 : 30) * 24 * 60 * 60 * 1000
      const now = Date.now()
      void loadConversations().then(async (list) => {
        let changed = false
        for (const c of list) {
          if (c.mode === 'code' && !c.archived && !c.pinned && now - (c.updatedAt || 0) > limit) { c.archived = true; changed = true }
        }
        if (changed) await saveConversations(list)
      }).catch(() => undefined)
    }
  } catch { /* optional sweep */ }
}
