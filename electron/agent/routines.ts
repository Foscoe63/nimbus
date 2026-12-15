// Routines: pure schedule math + JSON store helpers. Execution lives in routineRunner.ts.
import fs from 'fs'
import path from 'path'
import type { RoutineInfo, RoutineSchedule } from '../../shared/types'
import { nextCron, parseCron } from './scheduler'

export function validateSchedule(s: RoutineSchedule): string | null {
  if (!s || typeof s !== 'object') return 'schedule is required'
  if (s.type === 'cron') return parseCron(String((s as any).expr || '')) ? null : 'Invalid cron expression (5 fields: minute hour day-of-month month day-of-week)'
  if (s.type === 'daily') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time || '')) return 'daily time must be HH:MM'
    if (!Array.isArray(s.days) || !s.days.length || s.days.some((d) => d < 0 || d > 6)) return 'daily days must be a non-empty list of 0 (Sun) .. 6 (Sat)'
    return null
  }
  if (s.type === 'weekly') {
    if (s.weekday < 0 || s.weekday > 6) return 'weekly weekday must be 0 (Sun) .. 6 (Sat)'
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time || '')) return 'weekly time must be HH:MM'
    return null
  }
  if (s.type === 'interval') return s.minutes >= 1 && s.minutes <= 10080 ? null : 'interval minutes must be 1..10080'
  return 'Unknown schedule type'
}

function atTime(from: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date(from)
  d.setHours(h, m, 0, 0)
  return d
}

/** Next fire time strictly after `from`, or null when the schedule never fires. */
export function computeNextFire(schedule: RoutineSchedule, from: number, lastRunAt?: number): number | null {
  const valid = validateSchedule(schedule)
  if (valid) return null
  const base = new Date(from)
  if (schedule.type === 'cron') {
    const spec = parseCron(schedule.expr)
    return spec ? nextCron(spec, from) : null
  }
  if (schedule.type === 'daily') {
    for (let add = 0; add < 8; add++) {
      const cand = atTime(new Date(base.getTime() + add * 86400000), schedule.time)
      if (cand.getTime() > from && schedule.days.includes(cand.getDay())) return cand.getTime()
    }
    return null
  }
  if (schedule.type === 'weekly') {
    for (let add = 0; add < 8; add++) {
      const cand = atTime(new Date(base.getTime() + add * 86400000), schedule.time)
      if (cand.getTime() > from && cand.getDay() === schedule.weekday) return cand.getTime()
    }
    return null
  }
  // interval: lastRunAt anchors the cadence (or the moment the routine was created)
  const anchor = lastRunAt && lastRunAt > 0 ? lastRunAt : from
  let next = anchor + schedule.minutes * 60000
  while (next <= from) next += schedule.minutes * 60000
  return next
}

export function loadRoutines(file: string): RoutineInfo[] {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Array.isArray(v) ? v.filter((r) => r && typeof r.id === 'string' && typeof r.title === 'string') : []
  } catch { return [] }
}

export function saveRoutines(file: string, list: RoutineInfo[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(list, null, 1))
  fs.renameSync(tmp, file)
}

/**
 * A persisted 'running' status can never be live after a restart: the running
 * set is in-memory and runs are not resumed. It means the previous process
 * quit or died mid-run. Mark such routines 'interrupted' instead of leaving
 * them showing "Running…" forever. Returns true when anything changed.
 */
export function reconcileInterrupted(routines: RoutineInfo[]): boolean {
  let changed = false
  for (const r of routines) {
    if (r.lastStatus === 'running') { r.lastStatus = 'interrupted'; changed = true }
  }
  return changed
}

export function routineUid(): string {
  return 'rt' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}
