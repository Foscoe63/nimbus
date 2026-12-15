import type { PlanRequest, QuestionRequest } from '../../../shared/types'
import type { AgentInstance, Tool } from '../instance'
import { fireHooks, hookPayloadBase } from '../hooks'

function lastAssistantText(inst: AgentInstance): string {
  for (let i = inst.messages.length - 1; i >= 0; i--) {
    const m = inst.messages[i]
    if (m.role === 'assistant' && m.content.trim()) return m.content.trim()
  }
  return ''
}

function setPlanMode(inst: AgentInstance, on: boolean): void {
  inst.planMode = on
  inst.emit({ type: 'mode', planMode: on })
}
export { setPlanMode }

export const AskUserQuestion: Tool = {
  name: 'AskUserQuestion',
  group: 'core',
  readOnly: true,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () =>
    'Ask the user 1-4 multiple-choice questions when you need a decision or missing information that you cannot get from the code. Each question has a short header chip, 2-4 options (label + description) and multiSelect. The user can always type a different answer. Do not use it to ask for plan approval (use ExitPlanMode) or for things you can find out yourself.',
  schema: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            header: { type: 'string', description: 'Very short label (max ~12 chars)' },
            options: {
              type: 'array',
              minItems: 2,
              maxItems: 4,
              items: {
                type: 'object',
                properties: { label: { type: 'string' }, description: { type: 'string' }, preview: { type: 'string' } },
                required: ['label', 'description']
              }
            },
            multiSelect: { type: 'boolean' }
          },
          required: ['question', 'header', 'options', 'multiSelect']
        }
      }
    },
    required: ['questions']
  },
  async run(inst, input) {
    const qs = Array.isArray(input.questions) ? input.questions : []
    if (!qs.length || qs.length > 4) return { output: 'Provide between 1 and 4 questions.', isError: true }
    const req: QuestionRequest = {
      id: inst.ctx.newId('q_'),
      runId: inst.ctx.req.runId,
      questions: qs.map((q: any) => ({
        question: String(q.question || ''),
        header: String(q.header || '').slice(0, 24),
        options: (Array.isArray(q.options) ? q.options : []).map((o: any) => ({ label: String(o.label || ''), description: String(o.description || '') })),
        multiSelect: Boolean(q.multiSelect)
      }))
    }
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'Elicitation', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), questions: req.questions }, inst.emit, inst.ctx.hookWarned)
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'Notification', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), kind: 'question' }, inst.emit, inst.ctx.hookWarned)
    try { inst.ctx.deps.buddy?.({ event: 'question_pending', sessionId: inst.ctx.req.runId, title: 'Question for you', status: req.questions[0]?.header || '', time: new Date().toISOString() }) } catch { /* ignore */ }
    inst.ctx.emitRoot({ type: 'question', request: req })
    const answers = await inst.ctx.deps.askQuestion(req, inst.signal)
    if (!answers) return { output: 'User dismissed the question.' }
    return { output: 'The user answered:\n' + Object.entries(answers).map(([q, a]) => '- "' + q + '" = "' + a + '"').join('\n') + '\nContinue with these answers in mind.' }
  }
}

export const EnterPlanMode: Tool = {
  name: 'EnterPlanMode',
  group: 'core',
  readOnly: true,
  parallel: false,
  available: (inst) => inst.isRoot && !inst.planMode,
  description: () =>
    'Switch into plan mode before starting a non-trivial change (new feature, refactor, several valid approaches, many files). In plan mode you may only explore with read-only tools; you then present a plan with ExitPlanMode and wait for approval. Do not use it for small fixes or pure questions.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    setPlanMode(inst, true)
    return { output: 'Plan mode is on. You can now only use read-only tools. Explore the code, think through the design, then call ExitPlanMode with the plan (as markdown in your message) to ask for approval.' }
  }
}

export const ExitPlanMode: Tool = {
  name: 'ExitPlanMode',
  group: 'core',
  readOnly: true,
  parallel: false,
  available: (inst) => inst.isRoot && inst.planMode,
  description: () =>
    'Finish planning. Write the full plan as markdown in your message text first (steps, files to change, risks), then call this tool to present it. It blocks until the user approves or asks for changes. Optionally list the shell commands you will need in allowedPrompts.',
  schema: {
    type: 'object',
    properties: {
      allowedPrompts: {
        type: 'array',
        items: { type: 'object', properties: { tool: { type: 'string', enum: ['Bash'] }, prompt: { type: 'string' } }, required: ['tool', 'prompt'] }
      }
    }
  },
  async run(inst, input) {
    let plan = lastAssistantText(inst)
    if (Array.isArray(input.allowedPrompts) && input.allowedPrompts.length) {
      plan += '\n\n**Commands this plan will run**\n' + input.allowedPrompts.map((p: any) => '- ' + String(p.prompt)).join('\n')
    }
    if (!plan) return { output: 'Write the plan in your message before calling ExitPlanMode.', isError: true }
    const req: PlanRequest = { id: inst.ctx.newId('plan_'), runId: inst.ctx.req.runId, plan }
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'Notification', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), kind: 'plan' }, inst.emit, inst.ctx.hookWarned)
    try { inst.ctx.deps.buddy?.({ event: 'plan_pending', sessionId: inst.ctx.req.runId, title: 'Plan approval needed', status: 'plan', time: new Date().toISOString() }) } catch { /* ignore */ }
    inst.ctx.emitRoot({ type: 'plan', request: req })
    const res = await inst.ctx.deps.askPlan(req, inst.signal)
    if (res.decision === 'reject') {
      return { output: 'The user did not approve the plan' + (res.feedback ? ': ' + res.feedback : '.') + ' Stay in plan mode, revise the plan and call ExitPlanMode again.', isError: true }
    }
    setPlanMode(inst, false)
    if (res.decision === 'approve-auto') inst.policy.setMode('auto')
    return { output: 'The user approved the plan. Plan mode is off' + (res.decision === 'approve-auto' ? ' and the session now runs in auto mode' : '') + '. Implement the plan now.' }
  }
}
