// In-app scheduler (main-process timers): cron jobs + one-off wakeups. Durable jobs persist to disk. No electron imports.
import fs from 'fs'
import path from 'path'
import type { SchedulerHost, ScheduleJob } from './types'

type Field = Set<number>

function parseField(src: string, min: number, max: number): Field | null {
  const out = new Set<number>()
  for (const part of src.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part.trim())
    if (!m) return null
    const step = m[2] ? Number(m[2]) : 1
    if (step < 1) return null
    let lo: number
    let hi: number
    if (m[1] === '*') { lo = min; hi = max }
    else if (m[1].includes('-')) { const [a, b] = m[1].split('-').map(Number); lo = a; hi = b }
    else { lo = Number(m[1]); hi = m[2] ? max : lo }
    if (lo < min || hi > max || lo > hi) return null
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out.size ? out : null
}

export interface CronSpec {
  minute: Field
  hour: Field
  dom: Field
  month: Field
  dow: Field
  domStar: boolean
  dowStar: boolean
}

export function parseCron(expr: string): CronSpec | null {
  const f = expr.trim().split(/\s+/)
  if (f.length !== 5) return null
  const minute = parseField(f[0], 0, 59)
  const hour = parseField(f[1], 0, 23)
  const dom = parseField(f[2], 1, 31)
  const month = parseField(f[3], 1, 12)
  const dowRaw = parseField(f[4].replace(/\b7\b/g, '0'), 0, 7)
  if (!minute || !hour || !dom || !month || !dowRaw) return null
  const dow = new Set(Array.from(dowRaw).map((d) => d % 7))
  return { minute, hour, dom, month, dow, domStar: f[2].startsWith('*'), dowStar: f[4].startsWith('*') }
}

/** Next firing time strictly after `from` (local time), or null if none within ~5 years. */
export function nextCron(spec: CronSpec, from: number): number | null {
  const d = new Date(from)
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() + 1)
  const limit = from + 5 * 366 * 86400000
  while (d.getTime() < limit) {
    if (!spec.month.has(d.getMonth() + 1)) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue }
    const domOk = spec.dom.has(d.getDate())
    const dowOk = spec.dow.has(d.getDay())
    const dayOk = spec.domStar && spec.dowStar ? true : spec.domStar ? dowOk : spec.dowStar ? domOk : domOk || dowOk
    if (!dayOk) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue }
    if (!spec.hour.has(d.getHours())) { d.setHours(d.getHours() + 1, 0, 0, 0); continue }
    if (!spec.minute.has(d.getMinutes())) { d.setMinutes(d.getMinutes() + 1, 0, 0); continue }
    return d.getTime()
  }
  return null
}

export interface SchedulerOptions {
  /** called when a job fires */
  fire(job: ScheduleJob): void
  /** file used to persist durable jobs ('' = no persistence) */
  file: string
  now?: () => number
}

export class Scheduler implements SchedulerHost {
  private jobs = new Map<string, ScheduleJob>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private seq = 0
  private now: () => number
  constructor(private opts: SchedulerOptions) {
    this.now = opts.now || Date.now
  }

  /** load durable jobs from disk and arm the timer */
  load(): void {
    if (!this.opts.file) return
    try {
      const list = JSON.parse(fs.readFileSync(this.opts.file, 'utf8')) as ScheduleJob[]
      for (const j of list) {
        if (!j || !j.id || !j.durable) continue
        if (j.cron) {
          const spec = parseCron(j.cron)
          if (!spec) continue
          if (j.next <= this.now()) { const n = nextCron(spec, this.now()); if (!n) continue; j.next = n }
        } else if (j.next <= this.now()) continue
        this.jobs.set(j.id, j)
      }
    } catch { /* no file yet */ }
    this.arm()
  }

  private persist(): void {
    if (!this.opts.file) return
    try {
      fs.mkdirSync(path.dirname(this.opts.file), { recursive: true })
      fs.writeFileSync(this.opts.file, JSON.stringify(Array.from(this.jobs.values()).filter((j) => j.durable), null, 2))
    } catch { /* best effort */ }
  }

  private id(prefix: string): string {
    return prefix + this.now().toString(36).slice(-4) + (++this.seq).toString(36) + Math.random().toString(36).slice(2, 4)
  }

  createCron(j: { cron: string; prompt: string; recurring: boolean; durable: boolean; runId?: string; cwd?: string }): ScheduleJob | { error: string } {
    const spec = parseCron(j.cron)
    if (!spec) return { error: 'Invalid cron expression "' + j.cron + '". Use 5 fields: minute hour day-of-month month day-of-week.' }
    if (!j.prompt.trim()) return { error: 'prompt is required' }
    const next = nextCron(spec, this.now())
    if (!next) return { error: 'That cron expression never fires.' }
    const job: ScheduleJob = { id: this.id('cron_'), kind: 'cron', cron: j.cron.trim(), next, prompt: j.prompt, recurring: j.recurring, durable: j.durable, runId: j.runId, cwd: j.cwd }
    this.jobs.set(job.id, job)
    this.persist()
    this.arm()
    return job
  }

  createWakeup(j: { delaySeconds: number; prompt: string; reason?: string; runId?: string; cwd?: string }): ScheduleJob | { error: string } {
    const job: ScheduleJob = { id: this.id('wake_'), kind: 'wakeup', next: this.now() + j.delaySeconds * 1000, prompt: j.prompt, reason: j.reason, recurring: false, durable: false, runId: j.runId, cwd: j.cwd }
    this.jobs.set(job.id, job)
    this.arm()
    return job
  }

  delete(id: string): boolean {
    const had = this.jobs.delete(id)
    if (had) { this.persist(); this.arm() }
    return had
  }

  list(): ScheduleJob[] {
    return Array.from(this.jobs.values()).sort((a, b) => a.next - b.next)
  }

  cancelWakeups(runId: string): number {
    let n = 0
    for (const [id, j] of this.jobs) if (j.kind === 'wakeup' && j.runId === runId) { this.jobs.delete(id); n++ }
    if (n) this.arm()
    return n
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    let soon = Infinity
    for (const j of this.jobs.values()) soon = Math.min(soon, j.next)
    if (!Number.isFinite(soon)) return
    const delay = Math.min(Math.max(soon - this.now(), 0), 2_000_000_000)
    this.timer = setTimeout(() => this.tick(), delay)
    this.timer.unref?.()
  }

  private tick(): void {
    const t = this.now()
    for (const j of Array.from(this.jobs.values())) {
      if (j.next > t) continue
      try { this.opts.fire({ ...j }) } catch { /* listener errors must not kill the scheduler */ }
      if (j.recurring && j.cron) {
        const spec = parseCron(j.cron)
        const n = spec ? nextCron(spec, t) : null
        if (n) j.next = n
        else this.jobs.delete(j.id)
      } else this.jobs.delete(j.id)
    }
    this.persist()
    this.arm()
  }
}
