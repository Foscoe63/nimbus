import type { TaskItem } from '../../shared/types'
import type { AgentInstance } from './instance'
import { canSchedule, MAX_BATCH } from './taskScheduler'

const action = /^(?:add|analy[sz]e|audit|build|check|compare|configure|create|debug|design|document|edit|extract|find|fix|generate|identify|implement|inspect|integrate|investigate|list|locate|migrate|modify|move|plan|prepare|read|refactor|remove|rename|replace|research|review|run|scan|summari[sz]e|test|update|validate|verify|write)\s+\S/i

interface Step {
  text: string
  needs: number[]
}

// Match the whole request or abstain. Never silently drop an unparsed
// constraint, an unknown dependency, or the tail of an oversized plan.
function steps(prompt: string): Step[] {
  if (prompt.length > 12000 || /```|~~~|^(?: {4}|\t)/m.test(prompt)) return []
  const lines = prompt.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  if (/^(?:please )?(?:tasks|steps|plan|do the following|complete the following tasks):$/i.test(lines[0])) lines.shift()
  if (lines.length === 1 && !lines[0].includes('`')) {
    const parts = lines[0].split(/(?:,\s*|\s+)(?:and\s+)?then\s+|;\s+/i)
    lines.splice(0, 1, ...parts)
  }
  const result: Step[] = []
  let phase = 0
  let start = 0
  let prior: number[] = []
  const leaves = new Set<number>()
  let parallel = false
  for (let line of lines) {
    if (line.length > 800 || result.length >= MAX_BATCH) return []
    const heading = line.match(/^phase\s+(\d+)(?:\s*[:.-]\s*|\s+)?(.*)$/i)
    if (heading) {
      if (+heading[1] !== phase + 1 || (phase && start === result.length)) return []
      phase++
      prior = result.slice(start).map((_, i) => start + i)
      leaves.clear()
      start = result.length
      line = heading[2]
      parallel = /^\(?parallel\)?:?$/i.test(line)
      if (!line || parallel) continue
    }
    const marker = line.match(/^(?:(?:step\s+)?(\d+)[.):]|[-*](?:\s+\[ \])?)\s+/i)
    if (marker?.[1] && +marker[1] !== result.length + 1) return []
    let text = line.slice(marker?.[0].length).replace(/^please\s+/i, '')
    const refs = text.match(/\s+[(\[]?(?:depends on|blocked by|after)\s*:?\s*((?:steps?\s+)?#?\d+(?:(?:,\s*|\s+and\s+)#?\d+)*)[)\]]?\.?$/i)
    if (refs) text = text.slice(0, refs.index)
    if (!action.test(text) || /\b(?:depends on|blocked by|after)\b|\?$/i.test(text)) return []
    // Only earlier steps can be prerequisites. Phase boundaries are barriers;
    // within a phase serialize by default unless parallelism is explicit.
    const needs = refs ? refs[1].match(/\d+/g)!.map(n => Number(n) - 1)
      : parallel ? [] : [...leaves]
    if (needs.some(n => n < 0 || n >= result.length)) return []
    needs.forEach(n => leaves.delete(n))
    leaves.add(result.length)
    result.push({ text, needs: [...new Set([...prior, ...needs])] })
  }
  return result.length >= 2 && start < result.length ? result : []
}

export async function decomposeRequest(inst: AgentInstance, prompt: string): Promise<void> {
  const { ctx } = inst
  const { req } = ctx
  if (req.team?.decompose !== true || !canSchedule(inst) || req.chatMode || req.sandboxed || req.coworkDir ||
      req.resume || inst.tasks.length || inst.signal.aborted || ctx.closing) return
  const { def } = inst
  if (def && ['taskrun', 'tasklist', 'taskupdate'].some(name =>
    def.disallowedTools?.some(t => t.toLowerCase() === name) ||
    (def.tools !== 'all' && !def.tools.some(t => t.toLowerCase() === name)))) return
  const plan = steps(prompt)
  if (!plan.length) return
  const tasks: TaskItem[] = plan.map(({ text }) => ({
    id: ctx.nextTaskId(), subject: text.slice(0, 120), description: text,
    status: 'pending', blocks: [], blockedBy: []
  }))
  plan.forEach(({ needs }, i) => {
    for (const dep of needs) {
      tasks[i].blockedBy!.push(tasks[dep].id)
      tasks[dep].blocks!.push(tasks[i].id)
    }
  })
  inst.tasks.push(...tasks)
  ctx.emitRoot({ type: 'tasks', tasks: tasks.map(t => ({ ...t })) })
  inst.push(`Draft tasks ${tasks.map(t => '#' + t.id).join(', ')} inferred from this request; nothing has run. Review TaskList against the original request, correct dependencies and supply missing context with TaskUpdate. Use TaskRun only if delegation is appropriate and authorized.`)
}
