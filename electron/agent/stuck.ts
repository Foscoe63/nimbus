// Stuck-loop detection for the agent loop: when a model repeats the identical
// tool call or racks up consecutive tool errors, warn it once (injected into
// the tool result) and eventually refuse to re-execute the identical call.
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? ''
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const obj = value as Record<string, unknown>
  return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}'
}

export class StuckDetector {
  private counts = new Map<string, number>()
  private recent: string[] = []
  private errStreak = 0
  private reminded = new Set<string>()

  fingerprint(name: string, input: Record<string, unknown>): string {
    return name + ':' + stableStringify(input || {}).slice(0, 300)
  }

  /** Returns a block message when this exact call has already run too many times. */
  beforeCall(name: string, input: Record<string, unknown>): string | null {
    const fp = this.fingerprint(name, input)
    const n = this.counts.get(fp) || 0
    if (n >= 5) {
      return 'Blocked: you have already run this exact ' + name + ' call ' + n + ' times with the same arguments. Stop repeating it — if it keeps failing, the path, tool, or approach is wrong. Verify with a different method (e.g. Glob/ls for paths, codegraph/search for symbols) and change approach.'
    }
    this.counts.set(fp, n + 1)
    this.recent.push(fp)
    if (this.recent.length > 40) this.recent.shift()
    return null
  }

  /** Returns a reminder to append to the tool result, or null. */
  afterResult(name: string, input: Record<string, unknown>, isError: boolean): string | null {
    this.errStreak = isError ? this.errStreak + 1 : 0
    const fp = this.fingerprint(name, input)
    const recentCount = this.recent.filter((f) => f === fp).length
    if (recentCount >= 3 && !this.reminded.has(fp)) {
      this.reminded.add(fp)
      return 'You have now made this same ' + name + ' call ' + recentCount + ' times in this run. If it is not working, stop and change approach: verify paths/assumptions with a different tool (Glob, Read of a directory listing, codegraph search) instead of retrying variants.'
    }
    if (this.errStreak >= 4 && !this.reminded.has('err-streak')) {
      this.reminded.add('err-streak')
      return 'Several tool calls in a row have failed (' + this.errStreak + '). Pause and reconsider: check the exact path or command with a listing/search first, then try a different approach rather than retrying variations.'
    }
    return null
  }
}

const byInstance = new WeakMap<object, StuckDetector>()
export function stuckFor(inst: object): StuckDetector {
  let d = byInstance.get(inst)
  if (!d) { d = new StuckDetector(); byInstance.set(inst, d) }
  return d
}