import { discover } from './discovery'
import type { AgentInstance, Tool, ToolHandle } from '../instance'
import { modsBridge } from '../../mods/bridge'
import type { McpToolBinding, ToolDef } from '../types'
import { Edit, Glob, Grep, NotebookEdit, Read, Write } from './fs'
import { Bash, Monitor } from './shell'
import { WebFetch, WebSearch } from './web'
import { TaskCreate, TaskGet, TaskList, TaskRun, TaskStop, TaskUpdate, TodoWrite } from './tasks'
import { AskUserQuestion, EnterPlanMode, ExitPlanMode } from './interact'
import {
  CronCreate, CronDelete, CronList, EnterWorktree, ExitWorktree, ListMcpResources, ListRoutines, ListSkills, MemoryList, MemoryRead, MemoryWrite, RunRoutine,
  ReadMcpResource, ScheduleWakeup, Skill
} from './misc'
import { Agent, SendMessage } from './agent'
import { GetSession, HandOffToSession, ListSessions, ReadTranscript, SendSessionMessage, StartSession, StopSession } from './sessions'
import { LSP } from './lsp'
import { Workflow } from './workflow'
import { GetGoal, PauseGoal, SetGoal } from './goals'
import { BrowserClick, BrowserEvaluate, BrowserOpen, BrowserScreenshot, BrowserText, BrowserType, ScreenCapture } from './browsert'
import { BrowserRepl } from './browserRepl'
import { Android, Computer, Simulator } from './device'
import { LAYOUT_TOOLS } from './layout'
import { RunCode } from './codeMode'
import { ChromeActiveTab, ChromeEval, ChromeNavigate, ChromeScreenshot, ChromeTabs } from './chromeExt'
import { ListAgents, PushNotification, ReadNotifications } from './agentsNotify'
import { McpEvents, McpTaskCheck, McpTaskResumePolling, McpTaskShowQuestion, ReadMcpResourceDir, RefreshMcpTools, WaitForMcpServers } from './mcpTasks'
import { NimbusPlugins, NimbusSettings } from './self'
import { CreateArtifact, ListArtifacts, ReadArtifact, ReadArtifactMessages, UpdateArtifact } from './artifacts'

export const DEFER_THRESHOLD = 40

/** Static tools hidden behind ToolSearch when deferral is active (names list stays in the system prompt). */
const DEFERRED_STATIC = new Set([
  'simulator', 'android', 'computer',
  ...LAYOUT_TOOLS.map((t) => t.name),
  'LSP',
  'start_session', 'hand_off_to_session', 'list_sessions', 'read_transcript', 'get_session', 'send_message', 'stop_session',
  'SetGoal', 'GetGoal', 'PauseGoal',
  'PushNotification', 'ReadNotifications',
  'WaitForMcpServers', 'RefreshMcpTools', 'McpTaskCheck', 'McpTaskResumePolling', 'McpTaskShowQuestion', 'ReadMcpResourceDir', 'McpEvents',
  'chrome_tabs', 'chrome_active_tab', 'chrome_navigate', 'chrome_eval', 'chrome_screenshot', 'browser_repl',
  'EnterWorktree', 'ExitWorktree'
])

/** Tools sent eagerly in chat mode (conversational assistant). Every other tool stays reachable but deferred behind ToolSearch, so chat loses no capability. */
const CHAT_TOOLS = new Set([
  'NimbusSettings', 'NimbusPlugins',
  'Read', 'Write', 'Edit', 'NotebookEdit', 'Glob', 'Grep',
  'WebFetch', 'WebSearch', 'AskUserQuestion',
  'Skill', 'ListSkills',
  'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'ListRoutines', 'RunRoutine',
  'memory_list', 'memory_read', 'memory_write',
  'ListMcpResources', 'ReadMcpResource', 'ToolSearch',
  'CreateArtifact', 'UpdateArtifact', 'ListArtifacts', 'ReadArtifact', 'ReadArtifactMessages',
  'browser_open', 'browser_text', 'browser_screenshot', 'screen_capture', 'browser_click', 'browser_type', 'browser_evaluate'
])

// A text-emulated call is evidence that this model needs schemas in-band.
export const textToolAgents = new WeakSet<AgentInstance>()

export const ToolSearch: Tool = {
  name: 'ToolSearch',
  group: 'core',
  readOnly: true,
  parallel: false,
  description: () =>
    'Load deferred tools by intent or keywords (semantic:false for literal search), or select:name1,name2 for exact names. Callable next turn.',
  schema: {
    type: 'object',
    properties: { query: { type: 'string' }, max_results: { type: 'number' }, semantic: { type: 'boolean' } },
    required: ['query']
  },
  async run(inst, input) {
    const q = String(input.query || '').trim()
    const all = toolInventory(inst).searchable.map((t) => definition(t, inst))
    let hits: typeof all
    if (q.startsWith('select:')) {
      const names = q.slice(7).split(',').map((s) => s.trim().toLowerCase())
      hits = []
      for (const name of new Set(names)) {
        const matches = all.filter((t) => t.name.toLowerCase() === name)
        if (matches.length === 1) hits.push(matches[0])
      }
    } else {
      hits = discover(all, q, input.max_results, input.semantic !== false)
    }
    if (!hits.length) return { output: 'No deferred tool matched "' + q + '".' }
    for (const t of hits) inst.activatedTools.add(t.name)
    if (!textToolAgents.has(inst)) return { output: 'Available next turn: ' + hits.map((t) => t.name).join(', ') }
    return { output: 'Loaded ' + hits.length + ' tool(s); you can call them now:\n\n' + hits.map((t) => t.name + ' — ' + t.description + '\nschema: ' + JSON.stringify(t.schema)).join('\n\n') }
  }
}

export const STATIC_TOOLS: Tool[] = [
  Read, Write, Edit, NotebookEdit, Glob, Grep,
  Bash, Monitor,
  WebFetch, WebSearch,
  TodoWrite, TaskCreate, TaskUpdate, TaskGet, TaskList, TaskRun, TaskStop,
  AskUserQuestion, EnterPlanMode, ExitPlanMode,
  Skill, ListSkills, NimbusSettings, NimbusPlugins,
  EnterWorktree, ExitWorktree,
  ScheduleWakeup, CronCreate, CronDelete, CronList, ListRoutines, RunRoutine,
  MemoryList, MemoryRead, MemoryWrite,
  ListMcpResources, ReadMcpResource,
  SendMessage, Agent,
  StartSession, HandOffToSession, ListSessions, ReadTranscript, GetSession, SendSessionMessage, StopSession,
  ToolSearch,
  LSP, Workflow, SetGoal, GetGoal, PauseGoal,
  BrowserOpen, BrowserText, BrowserScreenshot, ScreenCapture,
  ListAgents, PushNotification, ReadNotifications,
  BrowserClick, BrowserType, BrowserEvaluate, BrowserRepl,
  Computer,
  WaitForMcpServers, RefreshMcpTools, McpTaskCheck, McpTaskResumePolling, McpTaskShowQuestion, ReadMcpResourceDir, McpEvents,
  CreateArtifact, UpdateArtifact, ListArtifacts, ReadArtifact, ReadArtifactMessages,
  ...LAYOUT_TOOLS,
  Simulator, Android,
  RunCode,
  ChromeTabs, ChromeActiveTab, ChromeNavigate, ChromeEval, ChromeScreenshot
]

export const dispatchPolicies = new WeakMap<ToolHandle, string | undefined>()
const selections = new WeakMap<Tool, McpToolBinding>()
export function mcpPolicy(inst: AgentInstance, tool: Tool) {
  const d = selections.get(tool)
  if (!d) return undefined
  const policy = inst.ctx.deps.config().mcpToolPolicies?.[d.serverId]?.[d.tool]
  return { ...d, policy }
}

function mcpToolObjects(inst: AgentInstance): Tool[] {
  const policies = inst.ctx.deps.config().mcpToolPolicies || {}
  return inst.ctx.deps.mcp.tools().filter((d) => policies[d.serverId]?.[d.tool] !== 'deny').map(
    (d): Tool => {
      const wrapper: Tool = {
        name: d.name,
        group: 'mcp',
        readOnly: false,
        parallel: false,
        defer: true,
        description: () => d.description,
        schema: d.schema,
        async run(i, input, handle) {
          const current = mcpPolicy(i, wrapper)!
          if (!i.ctx.req.tools.mcp || current.policy === 'deny' || (dispatchPolicies.has(handle) ? dispatchPolicies.get(handle) !== current.policy : current.policy === 'ask')) {
            return { output: 'MCP policy requires fresh approval or denies this action.', isError: true }
          }
          const r = await i.ctx.deps.mcp.call(d.name, input, i.signal, d)
          return { output: r.text || '(empty result)', isError: r.isError }
        }
      }
      selections.set(wrapper, d)
      return wrapper
    }
  )
}

function modToolObjects(): Tool[] {
  return modsBridge.toolDefs().map((d): Tool => ({
    name: d.name,
    group: 'mcp',
    readOnly: false,
    parallel: false,
    description: () => d.description,
    schema: d.schema,
    async run(_i, input, h) {
      try {
        const out = await modsBridge.callModTool(d.name, input as Record<string, unknown>, h?.id || '', _i.isRoot ? undefined : _i.id)
        return { output: out || '(empty result)', isError: out.startsWith('ERROR:') }
      } catch (e) { return { output: 'ERROR: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
    }
  }))
}

/** MCP tools are deferred like before only once 4+ are connected; static tools by flag/name, and in chat everything outside CHAT_TOOLS. */
function isDeferred(t: Tool, inst: AgentInstance, mcpCount: number): boolean {
  if (t.name.startsWith('mcp__')) return mcpCount >= 4
  if (t.defer === true || DEFERRED_STATIC.has(t.name)) return true
  return Boolean(inst.ctx.req.chatMode) && t.group !== 'mcp' && !CHAT_TOOLS.has(t.name)
}

const ALWAYS_EXCLUDED_FOR_CHILDREN = new Set(['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'Workflow', 'SetGoal', 'PauseGoal'])

function isFamilyName(name: string): boolean {
  return name === 'simulator' || name === 'android' || name === 'computer'
}

/** True when an agent definition explicitly lists this tool (or a legacy device action of its family). */
function defListsToolExplicitly(inst: AgentInstance, t: Tool): boolean {
  const def = inst.def
  if (!def || def.tools === 'all') return false
  const lname = t.name.toLowerCase()
  const family = isFamilyName(t.name)
  return def.tools.some((x) => {
    const l = x.toLowerCase()
    return l === lname || (family && l.startsWith(lname + '_'))
  })
}

function allowedByDef(inst: AgentInstance, t: Tool): boolean {
  const def = inst.def
  if (!def) return true
  const family = isFamilyName(t.name)
  const matches = (x: string): boolean => {
    const l = x.toLowerCase()
    return l === t.name.toLowerCase() || (family && l.startsWith(t.name.toLowerCase() + '_'))
  }
  // Whole-tool bans only on the exact name; legacy per-action bans (simulator_boot) are enforced inside the wrapper.
  if (def.disallowedTools?.some((x) => {
    const key = x.toLowerCase()
    return key === t.name.toLowerCase() || (t.name.startsWith('mcp__') &&
      (key === 'mcp' || (key.startsWith('mcp__') && key.endsWith('__') && t.name.toLowerCase().startsWith(key))))
  })) return false
  if (def.tools === 'all') return inst.isRoot ? true : !ALWAYS_EXCLUDED_FOR_CHILDREN.has(t.name)
  const list = def.tools.map((x) => x.toLowerCase())
  if (t.name.startsWith('mcp__')) return list.some((x) => x === 'mcp' || x === t.name.toLowerCase() || (x.startsWith('mcp__') && t.name.toLowerCase().startsWith(x)))
  return list.some(matches)
}

interface EligibleInfo {
  hasResources: boolean
  hasSkills: boolean
}

function eligible(inst: AgentInstance, t: Tool, info: EligibleInfo): boolean {
  const ctx = inst.ctx
  // These create other runs whose model requests cannot share this ledger.
  if ((ctx.req.team?.budget || inst.budget) &&
    [StartSession, HandOffToSession, SendSessionMessage, ScheduleWakeup, CronCreate, RunRoutine].includes(t)) return false
  const groups = ctx.req.tools
  if (t.group !== 'core' && !groups[t.group]) return false
  if (t.available && !t.available(inst)) return false
  if ((t.name === 'Skill' || t.name === 'ListSkills') && !info.hasSkills) return false
  if ((t.name.startsWith('browser_') || t.name === 'screen_capture') && !ctx.deps.browser && !ctx.deps.captureScreen) return false
  if ((t === ListMcpResources || t === ReadMcpResource || t === ReadMcpResourceDir) && !info.hasResources) return false
  if (inst.planMode && !t.readOnly) return false
  if (inst.def && inst.def.readOnly && !t.readOnly) return false
  if (!allowedByDef(inst, t)) return false
  return true
}

function definition(t: Tool, inst: AgentInstance): ToolDef {
  let schema = t.schema
  if (t === Agent && inst.ctx.req.team?.checkpoints && inst.isRoot) {
    const properties = schema.properties as Record<string, unknown>
    schema = { ...schema, properties: { ...properties, resume_checkpoint: {
      type: 'string', description: 'Explicit worker checkpoint ID from TaskList. Supply the original assignment, agent type and model. Never guess an ID.'
    } } }
  }
  return { name: t.name, description: t.description(inst), schema }
}

// Compute from this agent's allowlist, never from the last turn of a sibling.
// Keep activated entries searchable so overlapping searches are idempotent.
export function toolInventory(inst: AgentInstance) {
  const { req, deps } = inst.ctx
  const mcp = req.tools.mcp ? mcpToolObjects(inst) : []
  const info = {
    hasResources: req.tools.mcp && (deps.mcp.hasResources?.() ?? mcp.length > 0),
    hasSkills: deps.skills.list(req.tools.mcp).length > 0
  }
  const pool = [...STATIC_TOOLS, ...modToolObjects(), ...mcp]
  const live = pool.filter((t) => t !== ToolSearch && eligible(inst, t, info))
  const count = live.filter((t) => selections.has(t)).length
  const canSearch = eligible(inst, ToolSearch, info) && (req.chatMode || live.length > DEFER_THRESHOLD)
  const searchable = canSearch ? live.filter((t) => isDeferred(t, inst, count) && !defListsToolExplicitly(inst, t)) : []
  const deferred = new Set(searchable.filter((t) => !inst.activatedTools.has(t.name)))
  const eager = live.filter((t) => !deferred.has(t))
  if (searchable.length) eager.push(ToolSearch)
  return { eager, searchable, deferred: [...deferred] }
}

export function deferredToolList(inst: AgentInstance): ToolDef[] {
  return toolInventory(inst).deferred.map((t) => definition(t, inst))
}

export interface ToolSet {
  tools: Tool[]
  byName: Map<string, Tool>
  defs: ToolDef[]
}

export function collectTools(inst: AgentInstance): ToolSet {
  const { eager: tools } = toolInventory(inst)
  return {
    tools,
    byName: new Map(tools.map((t) => [t.name, t])),
    defs: tools.map((t) => definition(t, inst)).sort((a, b) => a.name.localeCompare(b.name))
  }
}
