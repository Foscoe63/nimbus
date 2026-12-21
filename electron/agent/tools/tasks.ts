import type { TaskItem, TodoItem } from '../../../shared/types'
import type { AgentInstance, Tool } from '../instance'
import { canSchedule, dependencyCycle, MAX_BATCH, scheduled, scheduleTasks } from '../taskScheduler'
import { listWorkerSteps } from '../workerCheckpoint'
import { delegationAdvice } from '../agentControls'
import { truncateMiddle } from './util'
import { fireHooks, hookPayloadBase } from '../hooks'

function emitTasks(inst: AgentInstance): void {
  // teammate tasks surface at the root so the whole run shares one list
  inst.ctx.emitRoot({ type: 'tasks', tasks: inst.tasks.map((t) => ({ ...t })) })
}

export const TodoWrite: Tool = {
  name: 'TodoWrite',
  group: 'core',
  readOnly: true,
  parallel: false,
  description: () =>
    'Maintain a short checklist for the current job. Send the COMPLETE list every time. Use it for work with 3+ steps: keep exactly one item in_progress, mark items completed as soon as they are done, and add follow-ups you discover. Each item needs content (imperative, "Run the tests") and activeForm (present continuous, "Running the tests"). Skip it for trivial one-step requests.',
  schema: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            activeForm: { type: 'string' }
          },
          required: ['content', 'status', 'activeForm']
        }
      }
    },
    required: ['todos']
  },
  async run(inst, input) {
    if (!Array.isArray(input.todos)) return { output: 'todos must be an array', isError: true }
    const todos: TodoItem[] = []
    for (const t of input.todos) {
      if (!t || typeof t.content !== 'string') return { output: 'each todo needs a content string', isError: true }
      const status = t.status === 'in_progress' || t.status === 'completed' ? t.status : 'pending'
      todos.push({ content: t.content, status, activeForm: typeof t.activeForm === 'string' && t.activeForm ? t.activeForm : t.content })
    }
    inst.todos = todos
    inst.emit({ type: 'todos', todos: todos.map((t) => ({ ...t })) })
    const open = todos.filter((t) => t.status !== 'completed').length
    return { output: 'Checklist saved (' + todos.length + ' items, ' + open + ' open). Keep going and keep it current.' }
  }
}

async function taskCompleted(inst: AgentInstance, t: TaskItem): Promise<void> {
  await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'TaskCompleted', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), task_id: t.id, subject: t.subject }, inst.emit, inst.ctx.hookWarned)
}

export const TaskRun: Tool = {
  name: 'TaskRun',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: canSchedule,
  description: () =>
    'Run selected pending, unowned tasks with parallel agents in dependency order. Include unfinished prerequisites in taskIds. Give each task self-contained instructions and link conflicting work first. Waits for reports; failed tasks stay pending and block dependents.',
  schema: {
    type: 'object',
    properties: {
      taskIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_BATCH },
      resumeCheckpoints: {
        type: 'object', additionalProperties: { type: 'string' },
        description: 'Explicit retries only: map selected task IDs to TaskList checkpoint IDs for the identical assignment, including prerequisite context. Unmapped tasks start fresh.'
      }
    },
    required: ['taskIds']
  },
  run: (inst, input, h) => scheduleTasks(inst, input.taskIds, h, () => emitTasks(inst), task => taskCompleted(inst, task), input.resumeCheckpoints)
}

export const TaskCreate: Tool = {
  name: 'TaskCreate',
  group: 'core',
  readOnly: true,
  parallel: false,
  description: (inst) =>
    'Add a task to the structured task list (with dependencies, unlike TodoWrite). Returns the new task id. Use TaskUpdate to change status or set blocks/blockedBy.' +
    (canSchedule(inst) ? ' Use TaskRun to launch selected unowned tasks in dependency order.' : ''),
  schema: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: 'Short imperative title' },
      description: { type: 'string' },
      activeForm: { type: 'string', description: 'Present-continuous label shown while in progress' },
      metadata: { type: 'object' }
    },
    required: ['subject', 'description']
  },
  async run(inst, input) {
    const id = inst.ctx.nextTaskId()
    const t: TaskItem = { id, subject: String(input.subject || 'Task ' + id), description: String(input.description || ''), status: 'pending', activeForm: input.activeForm ? String(input.activeForm) : undefined, blocks: [], blockedBy: [] }
    inst.tasks.push(t)
    emitTasks(inst)
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'TaskCreated', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), task_id: t.id, subject: t.subject }, inst.emit, inst.ctx.hookWarned)
    return { output: 'Created task #' + id + ': ' + t.subject }
  }
}

export const TaskUpdate: Tool = {
  name: 'TaskUpdate',
  group: 'core',
  readOnly: true,
  parallel: false,
  description: () =>
    'Update a task: change subject/description/activeForm/owner, set status (pending, in_progress, completed, or deleted to remove it), or add dependency links with addBlocks (tasks this one blocks) / addBlockedBy (tasks that must finish first).',
  schema: {
    type: 'object',
    properties: {
      taskId: { type: 'string' },
      subject: { type: 'string' },
      description: { type: 'string' },
      activeForm: { type: 'string' },
      status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'deleted'] },
      addBlocks: { type: 'array', items: { type: 'string' } },
      addBlockedBy: { type: 'array', items: { type: 'string' } },
      owner: { type: 'string' },
      metadata: { type: 'object' }
    },
    required: ['taskId']
  },
  async run(inst, input) {
    const t = inst.tasks.find((x) => x.id === String(input.taskId))
    if (!t) return { output: 'No task with id ' + input.taskId, isError: true }
    const links = [input.addBlocks, input.addBlockedBy].flatMap(ids => Array.isArray(ids) ? ids.map(String) : [])
    if (scheduled(t) || inst.tasks.some(other => scheduled(other) && links.includes(other.id))) {
      return { output: 'TaskRun manages this task until the batch finishes.', isError: true }
    }
    if (input.status || input.owner) {
      delete t.failure
      delete t.agentId
    }
    const wasCompleted = t.status === 'completed'
    if (input.subject) t.subject = String(input.subject)
    if (input.description != null) t.description = String(input.description)
    if (input.activeForm) t.activeForm = String(input.activeForm)
    if (input.owner) t.owner = String(input.owner)
    if (input.status) t.status = input.status
    const link = (a: TaskItem, b: TaskItem): void => {
      a.blocks = Array.from(new Set([...(a.blocks || []), b.id]))
      b.blockedBy = Array.from(new Set([...(b.blockedBy || []), a.id]))
    }
    for (const id of Array.isArray(input.addBlocks) ? input.addBlocks : []) {
      const o = inst.tasks.find((x) => x.id === String(id))
      if (o) link(t, o)
    }
    for (const id of Array.isArray(input.addBlockedBy) ? input.addBlockedBy : []) {
      const o = inst.tasks.find((x) => x.id === String(id))
      if (o) link(o, t)
    }
    const becameCompleted = !wasCompleted && t.status === 'completed'
    if (t.status === 'deleted') {
      // Keep the shared array identity for existing teammates.
      inst.tasks.splice(inst.tasks.indexOf(t), 1)
      for (const other of inst.tasks) {
        other.blocks = other.blocks?.filter(id => id !== t.id)
        other.blockedBy = other.blockedBy?.filter(id => id !== t.id)
      }
    }
    emitTasks(inst)
    if (becameCompleted) await taskCompleted(inst, t)
    const cycle = links.length && dependencyCycle(inst.tasks, [t.id])
    if (cycle) return { output: cycle + '. Links saved; delete and recreate a task to break the cycle before scheduling.', isError: true }
    return { output: 'Task #' + t.id + ' is now ' + t.status }
  }
}

export const TaskList: Tool = {
  name: 'TaskList',
  group: 'core',
  readOnly: true,
  parallel: true,
  description: () => 'List tasks (ids, subjects, statuses, dependencies), delegation recommendations, background tasks and available worker checkpoints.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const completed = new Set(inst.tasks.filter(t => t.status === 'completed').map(t => t.id))
    const lines = inst.tasks.map(t => ({ ...t, blockedBy: t.blockedBy?.filter(id => !completed.has(id)) })).map((t) => '#' + t.id + ' [' + t.status + '] ' + t.subject + (t.blockedBy && t.blockedBy.length ? ' (blocked by ' + t.blockedBy.map((b) => '#' + b).join(', ') + ')' : '') + (t.owner ? ' @' + t.owner : '') + (t.agentId ? ' agent: ' + t.agentId : '') + (t.failure ? ' failed: ' + t.failure : ''))
    const bg = inst.ctx.deps.tasks.list(inst.ctx.req.runId).map((t) => t.id + ' [' + t.kind + ', ' + t.status + '] ' + t.description)
    const out = []
    out.push(lines.length ? lines.join('\n') : '(no tasks)')
    const advice = delegationAdvice(inst.tasks)
    if (advice) out.push(advice)
    if (bg.length) out.push('\nBackground tasks:\n' + bg.join('\n'))
    if (inst.isRoot && inst.ctx.req.team?.checkpoints) {
      const keys = await listWorkerSteps(inst.ctx)
      if (keys.length) out.push('\nWorker checkpoints (data only). For the same assignment only, explicitly use Agent.resume_checkpoint or TaskRun.resumeCheckpoints; otherwise start fresh:\n' + keys.join('\n'))
    }
    return { output: out.join('\n') }
  }
}

export const TaskGet: Tool = {
  name: 'TaskGet',
  group: 'core',
  readOnly: true,
  parallel: true,
  description: () =>
    'Get one task by id. For a background shell, monitor, agent or workflow task (ids like sh_… / ag_… / wf_…, or a Workflow call id) this returns its status and the latest output; for a task-list entry it returns the full details. Use report:… IDs for recent worker reports.',
  schema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
  async run(inst, input) {
    const id = String(input.taskId || '')
    if (inst.isRoot && id.startsWith('report:')) {
      const report = inst.ctx.req.priorReports?.find(r => r.id === id)
      if (report) return { output: report.status + ': ' + report.result.slice(0, 6000) }
    }
    const bg = inst.ctx.deps.tasks.get(id, inst.ctx.req.runId)
    if (bg) {
      const dur = Math.round(((bg.endedAt || Date.now()) - bg.startedAt) / 1000)
      return { output: bg.kind + ' task ' + bg.id + ' ("' + bg.description + '")\nstatus: ' + bg.status + (bg.exitCode != null ? ' (exit ' + bg.exitCode + ')' : '') + '\nrunning for: ' + dur + 's\n--- output ---\n' + truncateMiddle(bg.output.slice(-1000000) || '(none yet)', 1_000_000) }
    }
    const t = inst.tasks.find((x) => x.id === id)
    if (!t) return { output: 'No task with id ' + id, isError: true }
    return { output: JSON.stringify(t, null, 2) }
  }
}

export const TaskStop: Tool = {
  name: 'TaskStop',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () => 'Stop a running background task (shell, monitor or agent) by id.',
  schema: { type: 'object', properties: { task_id: { type: 'string' }, shell_id: { type: 'string' } } },
  async run(inst, input) {
    const id = String(input.task_id || input.shell_id || '')
    const bg = inst.ctx.deps.tasks.get(id, inst.ctx.req.runId)
    if (!bg) return { output: 'No background task with id ' + id, isError: true }
    if (bg.status !== 'running') return { output: 'Task ' + id + ' already ' + bg.status }
    bg.stop()
    return { output: 'Stopped task ' + id }
  }
}
