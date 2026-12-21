import type { AgentInstance, Tool } from '../instance'
import { modsBridge } from '../../mods/bridge'
import type { ToolDef } from '../types'
import { Edit, Glob, Grep, NotebookEdit, Read, Write } from './fs'
import { Bash, Monitor } from './shell'
import { WebFetch, WebSearch } from './web'
import { TaskCreate, TaskGet, TaskList, TaskStop, TaskUpdate, TodoWrite } from './tasks'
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
  'Read', 'Write', 'Edit', 'NotebookEdit', 'Glob', 'Grep',
  'WebFetch', 'WebSearch', 'AskUserQuestion',
  'Skill', 'ListSkills',
  'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'ListRoutines', 'RunRoutine',
  'memory_list', 'memory_read', 'memory_write',
  'ListMcpResources', 'ReadMcpResource', 'ToolSearch',
  'CreateArtifact', 'UpdateArtifact', 'ListArtifacts', 'ReadArtifact', 'ReadArtifactMessages',
  'browser_open', 'browser_text', 'browser_screenshot', 'screen_capture', 'browser_click', 'browser_type', 'browser_evaluate'
])

export const ToolSearch: Tool = {
  name: 'ToolSearch',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: (inst) => inst.ctx.deferActive,
  description: () =>
    'Load deferred tools whose schemas are not loaded yet (names are listed under "Deferred tools" in the system prompt). Search by keywords (matches tool names and descriptions) or use "select:name1,name2" to load specific tools; matching tools become callable on your next turn.',
  schema: {
    type: 'object',
    properties: { query: { type: 'string' }, max_results: { type: 'number' } },
    required: ['query']
  },
  async run(inst, input) {
    const q = String(input.query || '').trim()
    const max = Math.max(1, Math.min(Number(input.max_results) || 5, 20))
    const all = deferredToolList(inst)
    let hits: typeof all
    if (q.startsWith('select:')) {
      const names = q.slice(7).split(',').map((s) => s.trim().toLowerCase())
      hits = all.filter((t) => names.includes(t.name.toLowerCase()))
    } else {
      const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
      hits = all
        .map((t) => ({ t, score: terms.reduce((n, w) => n + (t.name.toLowerCase().includes(w) ? 2 : 0) + (t.description.toLowerCase().includes(w) ? 1 : 0), 0) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, max)
        .map((x) => x.t)
    }
    if (!hits.length) return { output: 'No deferred tool matched "' + q + '".' }
    for (const t of hits) inst.activatedTools.add(t.name)
    return { output: 'Loaded ' + hits.length + ' tool(s); you can call them now:\n\n' + hits.map((t) => t.name + ' — ' + t.description + '\nschema: ' + JSON.stringify(t.schema)).join('\n\n') }
  }
}

export const STATIC_TOOLS: Tool[] = [
  Read, Write, Edit, NotebookEdit, Glob, Grep,
  Bash, Monitor,
  WebFetch, WebSearch,
  TodoWrite, TaskCreate, TaskUpdate, TaskGet, TaskList, TaskStop,
  AskUserQuestion, EnterPlanMode, ExitPlanMode,
  Skill, ListSkills,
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

function mcpToolObjects(inst: AgentInstance): Tool[] {
  const policies = inst.ctx.deps.config().mcpToolPolicies || {}
  return inst.ctx.deps.mcp.tools().filter((d) => policies[d.serverId]?.[d.tool] !== 'deny').map(
    (d): Tool => ({
      name: d.name,
      group: 'mcp',
      readOnly: false,
      parallel: false,
      defer: true,
      description: () => d.description,
      schema: d.schema,
      async run(i, input) {
        const r = await i.ctx.deps.mcp.call(d.name, input, i.signal)
        return { output: r.text || '(empty result)', isError: r.isError }
      }
    })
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
  if (def.disallowedTools && def.disallowedTools.some((x) => x.toLowerCase() === t.name.toLowerCase())) return false
  if (def.tools === 'all') return inst.isRoot ? true : !ALWAYS_EXCLUDED_FOR_CHILDREN.has(t.name)
  const list = def.tools.map((x) => x.toLowerCase())
  if (t.name.startsWith('mcp__')) return list.some((x) => x === 'mcp' || x === t.name.toLowerCase() || (x.startsWith('mcp__') && t.name.toLowerCase().startsWith(x)))
  return list.some(matches)
}

interface EligibleInfo {
  mcpCount: number
  hasSkills: boolean
}

function eligible(inst: AgentInstance, t: Tool, info: EligibleInfo): boolean {
  const ctx = inst.ctx
  const groups = ctx.req.tools
  if (t.group !== 'core' && !groups[t.group]) return false
  if (t.available && !t.available(inst)) return false
  if ((t.name === 'Skill' || t.name === 'ListSkills') && !info.hasSkills) return false
  if ((t.name.startsWith('browser_') || t.name === 'screen_capture') && !ctx.deps.browser && !ctx.deps.captureScreen) return false
  if ((t.name === 'ListMcpResources' || t.name === 'ReadMcpResource') && info.mcpCount === 0) return false
  if (inst.planMode && !t.readOnly) return false
  if (inst.def && inst.def.readOnly && !t.readOnly) return false
  if (!allowedByDef(inst, t)) return false
  return true
}

/** Deferred tools currently available to this agent but not yet loaded by ToolSearch. */
export function deferredToolList(inst: AgentInstance): Array<{ name: string; description: string; schema: Record<string, unknown> }> {
  if (!inst.ctx.deferActive) return []
  const mcp = mcpToolObjects(inst)
  const info: EligibleInfo = { mcpCount: mcp.length, hasSkills: inst.ctx.deps.skills.list().length > 0 }
  return [...STATIC_TOOLS, ...mcp]
    .filter((t) => isDeferred(t, inst, mcp.length) && !inst.activatedTools.has(t.name) && !defListsToolExplicitly(inst, t) && eligible(inst, t, info))
    .map((t) => ({ name: t.name, description: t.description(inst), schema: t.schema }))
}

export interface ToolSet {
  tools: Tool[]
  byName: Map<string, Tool>
  defs: ToolDef[]
}

/** The tools offered to this agent on this turn (group gating, plan mode, read-only agents, deferral). */
export function collectTools(inst: AgentInstance): ToolSet {
  const ctx = inst.ctx
  const mcp = mcpToolObjects(inst)
  const mods = modToolObjects()
  const info: EligibleInfo = { mcpCount: mcp.length, hasSkills: ctx.deps.skills.list().length > 0 }
  const pool: Tool[] = [...STATIC_TOOLS, ...mods, ...mcp]
  if (inst.isRoot) {
    // Activate deferral only when the tools actually offered this turn exceed the threshold.
    const live = pool.filter((t) => t.name !== 'ToolSearch' && eligible(inst, t, info))
    // Chat defers its non-chat tools regardless of count; code mode only past the threshold.
    ctx.deferActive = live.some((t) => isDeferred(t, inst, mcp.length)) && (Boolean(ctx.req.chatMode) || live.length > DEFER_THRESHOLD)
  }
  const out: Tool[] = []
  for (const t of pool) {
    if (!eligible(inst, t, info)) continue
    if (ctx.deferActive && isDeferred(t, inst, mcp.length) && !inst.activatedTools.has(t.name) && !defListsToolExplicitly(inst, t)) continue
    out.push(t)
  }
  return {
    tools: out,
    byName: new Map(out.map((t) => [t.name, t])),
    defs: out.map((t) => ({ name: t.name, description: t.description(inst), schema: t.schema })).sort((a, b) => a.name.localeCompare(b.name))
  }
}
