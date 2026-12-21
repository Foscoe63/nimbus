import type { TaskItem } from '../../shared/types'

const tiers = ['simple', 'standard', 'complex'] as const
type Tier = typeof tiers[number]

export const agentControls = {
  complexity: { type: 'string', enum: [...tiers], description: 'Optional override for model:auto; otherwise inferred from task.' },
  model_options: {
    type: 'object', additionalProperties: false,
    description: 'Optional model:auto tier map. Exact IDs from the current provider only; missing/unavailable tiers inherit.',
    properties: { simple: { type: 'string' }, standard: { type: 'string' }, complex: { type: 'string' } }
  },
  budget: {
    type: 'object', additionalProperties: false,
    description: 'Lifetime model usage across resumes. Estimated input preflight, stop after a turn reaches a limit (can overshoot). USD requires exact model ID and both explicit positive USD/M token rates; never guess prices.',
    properties: {
      max_tokens: { type: 'integer', minimum: 1, description: 'Input plus output' },
      max_usd: { type: 'number', exclusiveMinimum: 0 },
      model: { type: 'string' },
      input_usd_per_million: { type: 'number', exclusiveMinimum: 0 },
      output_usd_per_million: { type: 'number', exclusiveMinimum: 0 }
    }
  }
}

export function complexity(prompt: string): Tier {
  if (prompt.length > 1600 || /\b(architect\w*|migration|migrate|redesign|security|concurrency|multi[- ]file|root cause|refactor)\b/i.test(prompt)) return 'complex'
  if (prompt.length < 400 && /^(find|list|locate|summarize|read|grep|look up|identify)\b/i.test(prompt.trim())) return 'simple'
  return 'standard'
}

export function autoModel(parent: string, models: string[], input: Record<string, any>): string {
  const tier: Tier = tiers.includes(input.complexity) ? input.complexity : complexity(String(input.prompt))
  if (input.model_options !== undefined) {
    const id = input.model_options?.[tier]
    return typeof id === 'string' && models.includes(id) ? id : parent
  }
  // No price ranking or assumptions about unknown model families.
  if (tier === 'standard') return parent
  const family = tier === 'simple' ? /(?:^|[-/.])(mini|nano|haiku|flash|lite|small)(?:[-/.]|$)/i
    : /(?:^|[-/.])(opus|pro|large)(?:[-/.]|$)/i
  return models.find(id => family.test(id)) || parent
}

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

/** Separate from per-execution usage events: SendMessage must not replenish limits. */
export class AgentBudget {
  private tokens = 0
  private usd = 0
  private readonly maxTokens: number
  private readonly maxUsd: number
  private readonly inputRate: number
  private readonly outputRate: number
  blocked?: string

  constructor(raw: unknown, model: string) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        Object.keys(raw).some(k => !Object.hasOwn(agentControls.budget.properties, k))) {
      throw new Error('Invalid agent budget fields.')
    }
    const b = raw as Record<string, unknown>
    if (b.max_tokens === undefined && b.max_usd === undefined) throw new Error('Budget needs max_tokens or max_usd.')
    if (b.max_tokens !== undefined && (!positive(b.max_tokens) || !Number.isSafeInteger(b.max_tokens))) throw new Error('max_tokens must be a positive integer.')
    if (b.max_usd !== undefined && !positive(b.max_usd)) throw new Error('max_usd must be positive.')
    if (b.max_usd !== undefined && (b.model !== model || !positive(b.input_usd_per_million) || !positive(b.output_usd_per_million))) {
      throw new Error('Unknown price for ' + model + ': budget.model must match and both positive USD per million rates are required.')
    }
    this.maxTokens = Number(b.max_tokens ?? Infinity)
    this.maxUsd = Number(b.max_usd ?? Infinity)
    this.inputRate = b.max_usd === undefined ? 0 : Number(b.input_usd_per_million)
    this.outputRate = b.max_usd === undefined ? 0 : Number(b.output_usd_per_million)
  }

  stop(reason: string): never {
    this.blocked ??= 'Agent incomplete: ' + reason
    throw new Error(this.blocked)
  }

  check(estimatedInput = 0): void {
    if (this.blocked) throw new Error(this.blocked)
    const suffix = estimatedInput ? ' (including estimated next input)' : ''
    if (this.tokens + estimatedInput >= this.maxTokens) this.stop('token budget reached: ' + this.maxTokens + suffix)
    if (this.usd + estimatedInput * this.inputRate / 1e6 >= this.maxUsd) this.stop('spending budget reached: $' + this.maxUsd + suffix)
  }

  charge(input: number, output: number, estimated = false): void {
    if (![input, output].every(n => Number.isSafeInteger(n) && n >= 0) || !input ||
        (estimated && Number.isFinite(this.maxUsd))) this.stop('provider usage unavailable for budget accounting.')
    this.tokens += input + output
    this.usd += (input * this.inputRate + output * this.outputRate) / 1e6
    this.check()
  }
}

export function delegationAdvice(tasks: TaskItem[]): string {
  const done = new Set(tasks.filter(t => t.status === 'completed').map(t => t.id))
  const ready: string[] = []
  const waiting: string[] = []
  for (const t of tasks) {
    if (t.status !== 'pending' || t.owner?.trim()) continue
    const blockers = (t.blockedBy || []).filter(id => !done.has(id))
    if (blockers.length) waiting.push('#' + t.id + ' awaits ' + blockers.map(id => '#' + id).join(', '))
    else ready.push('#' + t.id + ' (' + complexity(t.subject + ' ' + t.description) + ')')
  }
  return [
    ready.length ? 'Consider delegating ' + ready.join(', ') + (ready.length > 1 ? ' in parallel if workspaces do not conflict.' : '.') : '',
    waiting.length ? 'Do not delegate yet: ' + waiting.join('; ') + '.' : ''
  ].filter(Boolean).join('\n')
}