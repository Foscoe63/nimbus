import type { Tool } from '../instance'

function emitGoal(inst: import('../instance').AgentInstance): void {
  if (inst.ctx.goal) inst.ctx.emitRoot({ type: 'goal', goal: { ...inst.ctx.goal } })
}

export const SetGoal: Tool = {
  name: 'SetGoal',
  group: 'core',
  readOnly: true,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () => 'Set (or replace) the session goal. While a goal is active the run will not finish until an evaluator agrees the goal is met, so set it for substantial tasks with a clear done-condition.',
  schema: { type: 'object', properties: { text: { type: 'string', description: 'The goal / done-condition in one sentence' } }, required: ['text'] },
  async run(inst, input) {
    const text = String(input.text || '').trim()
    if (!text) return { output: 'text is required', isError: true }
    inst.ctx.goal = { text, status: 'active' }
    emitGoal(inst)
    return { output: 'Goal set: "' + text + '". The run will be checked against it before finishing.' }
  }
}

export const GetGoal: Tool = {
  name: 'GetGoal',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: (inst) => inst.isRoot,
  description: () => 'Read the current session goal and its status.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const g = inst.ctx.goal
    return { output: g ? 'Goal (' + g.status + '): ' + g.text : 'No goal is set for this session.' }
  }
}

export const PauseGoal: Tool = {
  name: 'PauseGoal',
  group: 'core',
  readOnly: true,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () => 'Pause the active goal (the finish-check is skipped while paused). SetGoal again to resume with a new or confirmed goal.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    if (!inst.ctx.goal) return { output: 'No goal is set.' }
    if (inst.ctx.goal.status === 'active') inst.ctx.goal = { ...inst.ctx.goal, status: 'paused' }
    emitGoal(inst)
    return { output: 'Goal paused: "' + inst.ctx.goal.text + '"' }
  }
}
