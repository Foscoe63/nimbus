import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { AgentEvent } from '../../shared/types'
import type { AgentHandle, AgentInstance, RunContext } from './instance'
import { complexity } from './agentControls'

// One observation per execution, not per turn. No prompts, paths, endpoint URLs,
// credentials, tool arguments or even model names in the history.
type Sample = [key: string, completed: number, quality: number | null, ms: number,
  usd: number | null, malformed: number, calls: number]
const limit = 256
const runs = new WeakMap<RunContext, Sample[]>()
const pending = new WeakMap<AgentInstance, { usd: number | null; usage: boolean; bad: number; calls: number }>()

function key(inst: AgentInstance, model: string, tier: string): string {
  return createHash('sha256').update(JSON.stringify([inst.providerId, inst.baseURL, model, tier])).digest('hex')
}

function valid(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
}

function read(file: string): Sample[] {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > 128 * 1024) return []
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(rows)) return []
    return rows.slice(-limit).filter(row => {
      if (!Array.isArray(row) || row.length !== 7) return false
      const [id, ok, quality, ms, usd, bad, calls] = row
      return typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) && (ok === 0 || ok === 1) &&
        (quality === null || (valid(quality) && quality <= 100)) && valid(ms) &&
        (usd === null || valid(usd)) && Number.isSafeInteger(bad) && Number.isSafeInteger(calls) && bad >= 0 && bad <= calls
    })
  } catch { return [] }
}

function history(ctx: RunContext, sample?: Sample): Sample[] {
  const file = ctx.appDataDir && path.join(ctx.appDataDir, 'model-routing-v1.json')
  let rows = runs.get(ctx)
  if (!rows) {
    rows = file ? read(file) : []
    runs.set(ctx, rows)
  }
  if (sample) {
    rows.push(sample)
    if (rows.length > limit) rows.shift()
    if (file) {
      // Re-read before atomic replacement so overlapping runs don't roll back
      // each other's samples. Disk failure never disables in-run comparisons.
      const tmp = file + '.' + randomUUID()
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        fs.writeFileSync(tmp, JSON.stringify([...read(file), sample].slice(-limit)), { flag: 'wx', mode: 0o600 })
        fs.renameSync(tmp, file)
      } catch { try { fs.unlinkSync(tmp) } catch { /* optional cache */ } }
    }
  }
  return rows
}

function meter(inst: AgentInstance) {
  // Independent review forwards its usage to the worker and uses the same model.
  if (inst.id?.startsWith('review_') && inst.parent) inst = inst.parent
  let data = pending.get(inst)
  if (!data) {
    data = { usd: 0, usage: false, bad: 0, calls: 0 }
    pending.set(inst, data)
  }
  return data
}

export function observeModel(inst: AgentInstance, event: AgentEvent): void {
  if (event.type !== 'usage' || inst.ctx.req.team?.routing !== true) return
  const data = meter(inst)
  data.usage = true
  data.usd = data.usd !== null && valid(event.costUsd) ? data.usd + event.costUsd : null
}

export function observeEstimated(inst: AgentInstance): void {
  if (inst.ctx.req.team?.routing === true) meter(inst).usd = null
}

export function observeMalformed(inst: AgentInstance, count: number, calls: number): void {
  if (inst.ctx.req.team?.routing !== true || !calls) return
  const data = meter(inst)
  data.bad += count
  data.calls += calls
}

export function recordModelOutcome(h: AgentHandle): void {
  const { inst, reason, endedAt } = h
  const data = pending.get(inst)
  pending.delete(inst)
  if (inst.ctx.req.team?.routing !== true || !reason || reason === 'aborted' || endedAt == null ||
      !valid(endedAt - h.startedAt)) return
  history(inst.ctx, [
    key(inst, inst.model, complexity(h.assignment || h.description)), Number(reason === 'stop'),
    valid(h.quality) && h.quality <= 100 ? h.quality : null, endedAt - h.startedAt,
    data?.usage && valid(data.usd) ? data.usd : null, data?.bad ?? 0, data?.calls ?? 0
  ])
}

function measures(rows: Sample[]): (number | undefined)[] {
  let completed = 0, verified = 0, quality = 0, calls = 0, bad = 0, priced = 0, usd = 0, ms = 0
  for (const [, ok, score, duration, cost, errors, attempts] of rows) {
    if (score !== null) { verified++; quality += score }
    calls += attempts
    bad += errors
    // Don't reward quick, cheap failures.
    if (!ok) continue
    completed++
    ms += duration
    if (cost !== null) { priced++; usd += cost }
  }
  return [
    verified ? quality / verified : undefined,
    completed / rows.length,
    calls ? 1 - bad / calls : undefined,
    priced ? -usd / priced : undefined,
    completed ? -ms / completed : undefined
  ]
}

export function chooseMeasuredModel(parent: AgentInstance, models: string[], input: Record<string, any>, fallback: string): string {
  const team = parent.ctx.req.team
  if (team?.routing !== true || team.budget?.model || input.budget?.model ||
      (input.model && input.model !== 'auto') || input.model_options !== undefined) return fallback
  const tier = complexity(String(input.prompt || ''))
  const rows = history(parent.ctx)
  if (!rows.length) return fallback
  let candidates = [...new Set(models)].flatMap(model => {
    const id = key(parent, model, tier)
    const samples = rows.filter(row => row[0] === id)
    return samples.length ? [{ model, metrics: measures(samples) }] : []
  })
  // Require a real comparison. Prioritize verification, completion and parse
  // reliability before cost and latency. Skip a metric unless all contenders
  // have evidence; missing prices are not zero and completion isn't verification.
  if (candidates.length < 2) return fallback
  for (let i = 0; i < candidates[0].metrics.length; i++) {
    const values = candidates.map(c => c.metrics[i])
    if (!values.every((v): v is number => v !== undefined)) continue
    const best = Math.max(...values)
    candidates = candidates.filter(c => c.metrics[i] === best)
    if (candidates.length === 1) return candidates[0].model
  }
  return fallback
}
