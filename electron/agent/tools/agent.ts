import { agentControls } from '../agentControls'
import { MAX_AGENT_DEPTH, type Tool } from '../instance'
import { deliverMessage, spawnAgent } from '../subagents'

export const Agent: Tool = {
  name: 'Agent',
  group: 'core',
  readOnly: true, // permitted in plan mode (Explore/Plan only; checked in run)
  parallel: (inst, input) => {
    const def = inst.ctx.agentDefs.find((d) => d.name.toLowerCase() === String(input.subagent_type || 'general-purpose').toLowerCase())
    return Boolean(input.run_in_background) || Boolean(def && (def.readOnly || def.name === 'fork')) || Boolean(inst.ctx.req.parallelAgents)
  },
  available: (inst) => (inst.isRoot || inst.isFork) && inst.depth < MAX_AGENT_DEPTH,
  description: (inst) =>
    'Launch a subagent: a separate agent with its own empty context that works on a task and returns ONE final message. Use it for open-ended searches that need several rounds, broad "how does X work" questions, independent subtasks you can run in parallel (several Agent calls in one turn), and to keep bulky output out of your context. ' +
    'Do not use it for a single known file or symbol lookup or a tiny edit - do those directly. Brief the agent fully: it knows nothing about this conversation (except type "fork", which inherits bounded recent whole turns). ' +
    'Set run_in_background to continue working meanwhile; the result arrives on a later turn. Give it a name (and optionally team_name) to make it a teammate you can message with SendMessage and address in TaskUpdate owner. Names are unique for this run. ' +
    'Teammates share this run\'s task list: create tasks with TaskCreate, assign owners and dependencies with TaskUpdate, then delegate. isolation "worktree" runs it in a throwaway git worktree. ' +
    'Examples: Agent{description:\'find auth code\', prompt:\'Find where session tokens are validated. Report file:line.\', subagent_type:\'Explore\'}; Agent{description:\'add tests\', prompt:\'Add unit tests for src/cart.ts covering empty-cart checkout.\', subagent_type:\'general-purpose\', name:\'tests\', team_name:\'cart\'}.\n\nAgent types:\n' +
    inst.ctx.agentDefs.map((d) => '- ' + d.name + ': ' + d.description + ' (Tools: ' + (d.tools === 'all' ? 'all except Agent' : d.tools.join(', ')) + ')').join('\n'),
  schema: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'Short (3-5 words) label for the task' },
      prompt: { type: 'string', description: 'Complete instructions for the agent' },
      subagent_type: { type: 'string', description: 'Agent type; default general-purpose' },
      model: { type: 'string', description: 'Model alias (sonnet, opus, haiku, fable) or id; default: inherit. Opt in with auto for complexity selection on the current provider.' },
      ...agentControls,
      effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
      run_in_background: { type: 'boolean' },
      name: { type: 'string', description: 'Name to address the agent with SendMessage' },
      team_name: { type: 'string' },
      mode: { type: 'string', enum: ['acceptEdits', 'auto', 'bypassPermissions', 'default', 'dontAsk', 'plan', 'bubble'] },
      isolation: { type: 'string', enum: ['worktree'] }
    },
    required: ['description', 'prompt']
  },
  run: (inst, input, h) => spawnAgent(inst, input, h, { id: h.id })
}

export const SendMessage: Tool = {
  name: 'SendMessage',
  group: 'core',
  readOnly: false,
  parallel: false,
  description: () =>
    'Send a message to a named agent or teammate (the name you gave it in Agent), to "main", or to any agent id. Text only. A running agent receives it on its next step; a finished agent resumes in this run if its workspace is available. Workflow-owned and remote agents do not accept messages.',
  schema: {
    type: 'object',
    properties: {
      to: { type: 'string', description: 'Agent name or id' },
      message: { type: 'string' },
      summary: { type: 'string' },
      notify_when_idle: { type: 'boolean' }
    },
    required: ['to', 'message']
  },
  run: (inst, input) => deliverMessage(inst.ctx, inst, String(input.to), String(input.message))
}
