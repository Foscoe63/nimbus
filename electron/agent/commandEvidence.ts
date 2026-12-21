import fs from 'fs'
import type { AgentInstance } from './instance'

export const safeCalls = new Set(['Read', 'Glob', 'Grep'])

type Check = { command: string; cwd: string; exitCode: number | null }
type Session = { cwd: string; checks: string[]; results: Map<number, Check>; ranBash: boolean }
const active = new WeakMap<AgentInstance, Session>()

function directory(cwd: string): string {
  if (cwd.startsWith('ssh://')) return cwd
  try { return fs.realpathSync(cwd) } catch { return cwd }
}

export function startEvidence(inst: AgentInstance, checks: string[]): void {
  active.set(inst, { cwd: directory(inst.cwd), checks, results: new Map(), ranBash: false })
}

export function clearEvidence(inst: AgentInstance): void {
  active.delete(inst)
}

export function invalidateEvidence(inst: AgentInstance, name: string): void {
  // Only Bash.run knows the actual command after hooks and authorization.
  if (safeCalls.has(name) || name === 'Bash') return
  discardChecks(inst)
}

export function discardChecks(inst: AgentInstance): void {
  const session = active.get(inst)
  if (session) session.results = new Map()
}

// Never infer success from tool events, stdout, or a model's report. Capture the
// launch directory before the shell can change it. A late completion writes only
// into its original map, not a later execution or a post-edit generation.
export function beginCommand(inst: AgentInstance, command: string, cwd: string, background: boolean) {
  const session = active.get(inst)
  if (!session) return
  session.ranBash = true
  if (background || !session.checks.includes(command)) {
    session.results = new Map()
    return
  }
  const results = session.results
  const check: Check = { command, cwd: directory(cwd), exitCode: null }
  // Repeated entries require separate executions. A rerun supersedes the last result.
  const missing = session.checks.findIndex((c, i) => c === command && results.get(i)?.exitCode !== 0)
  results.set(missing < 0 ? session.checks.lastIndexOf(command) : missing, check)
  return (code: number | null): void => {
    if (!inst.signal.aborted) check.exitCode = code
  }
}

export function ranBash(inst: AgentInstance): boolean {
  return active.get(inst)?.ranBash ?? false
}

export function commandEvidence(inst: AgentInstance) {
  const session = active.get(inst)
  if (!session) return
  const checks = session.checks.map((command, index) => session.results.get(index) ?? { command, cwd: null, exitCode: null })
  const passed = directory(inst.cwd) === session.cwd &&
    checks.every(check => check.cwd === session.cwd && check.exitCode === 0)
  return { passed, expectedCwd: session.cwd, checks }
}
