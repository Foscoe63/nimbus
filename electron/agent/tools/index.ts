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
import { ComputerAppActivate, ComputerAppClick, ComputerAppKey, ComputerAppScreenshot, ComputerAppType, ComputerApps, ComputerAx, ComputerBatch, ComputerCapture, ComputerClick, ComputerClipboardRead, ComputerClipboardWrite, ComputerDrag, ComputerHoldKey, ComputerKey, ComputerMouseDown, ComputerMouseUp, ComputerMove, ComputerScreens, ComputerScroll, ComputerType } from './computer'
import { SimulatorAppearance, SimulatorBoot, SimulatorBridgeStatus, SimulatorBuild, SimulatorBuildRun, SimulatorCreate, SimulatorDelete, SimulatorGesture, SimulatorGetAppContainer, SimulatorInstall, SimulatorLaunch, SimulatorList, SimulatorListApps, SimulatorListDeviceTypes, SimulatorListRuntimes, SimulatorOpenUrl, SimulatorPush, SimulatorReset, SimulatorScreenshot, SimulatorShutdown, SimulatorStatusBar, SimulatorTapElement, SimulatorUi, SimulatorUiTree } from './simulator'
import { AndroidAvdCreate, AndroidAvdDelete, AndroidAvdImages, AndroidAvdReset, AndroidApps, AndroidBuild, AndroidBuildRun, AndroidCurrentFocus, AndroidInstall, AndroidKeyEvent, AndroidLaunch, AndroidList, AndroidOpenUrl, AndroidScreenshot, AndroidSdkInstallTool, AndroidSdkStatusTool, AndroidSetup, AndroidStart, AndroidStop, AndroidSwipe, AndroidTap, AndroidText, AndroidUi } from './android'
import { LAYOUT_TOOLS } from './layout'
import { RunCode } from './codeMode'
import { ChromeActiveTab, ChromeEval, ChromeNavigate, ChromeScreenshot, ChromeTabs } from './chromeExt'
import { ListAgents, PushNotification, ReadNotifications } from './agentsNotify'
import { McpEvents, McpTaskCheck, McpTaskResumePolling, McpTaskShowQuestion, ReadMcpResourceDir, RefreshMcpTools, WaitForMcpServers } from './mcpTasks'
import { CreateArtifact, ListArtifacts, ReadArtifact, ReadArtifactMessages, UpdateArtifact } from './artifacts'

export const DEFER_THRESHOLD = 40

export const ToolSearch: Tool = {
  name: 'ToolSearch',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: (inst) => inst.ctx.deferActive,
  description: (inst) =>
    'Load deferred tools. Some MCP tools are not loaded up front to save context. Search by keywords (matches tool names and descriptions) or use "select:name1,name2" to load specific tools; matching tools become callable on your next turn. ' +
    'Deferred tools: ' + deferredList(inst).map((t) => t.name).join(', '),
  schema: {
    type: 'object',
    properties: { query: { type: 'string' }, max_results: { type: 'number' } },
    required: ['query']
  },
  async run(inst, input) {
    const q = String(input.query || '').trim()
    const max = Math.max(1, Math.min(Number(input.max_results) || 5, 20))
    const all = deferredList(inst)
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
  ComputerClick, ComputerDrag, ComputerType, ComputerKey, ComputerScroll, ComputerMove, ComputerAx,
  ComputerClipboardRead, ComputerClipboardWrite, ComputerMouseDown, ComputerMouseUp, ComputerHoldKey, ComputerBatch, ComputerScreens, ComputerCapture, ComputerApps, ComputerAppActivate, ComputerAppClick, ComputerAppType, ComputerAppKey, ComputerAppScreenshot,
  WaitForMcpServers, RefreshMcpTools, McpTaskCheck, McpTaskResumePolling, McpTaskShowQuestion, ReadMcpResourceDir, McpEvents,
  CreateArtifact, UpdateArtifact, ListArtifacts, ReadArtifact, ReadArtifactMessages,
  ...LAYOUT_TOOLS,
  SimulatorList, SimulatorBoot, SimulatorShutdown, SimulatorInstall, SimulatorLaunch, SimulatorScreenshot, SimulatorOpenUrl, SimulatorUi, SimulatorGesture, SimulatorListApps, SimulatorGetAppContainer, SimulatorPush, SimulatorAppearance, SimulatorStatusBar, SimulatorBuild, SimulatorBuildRun, SimulatorUiTree, SimulatorTapElement, SimulatorBridgeStatus, SimulatorListRuntimes, SimulatorListDeviceTypes, SimulatorCreate, SimulatorDelete, SimulatorReset,
  AndroidList, AndroidStart, AndroidStop, AndroidInstall, AndroidLaunch, AndroidOpenUrl, AndroidScreenshot, AndroidTap, AndroidSwipe, AndroidText, AndroidKeyEvent, AndroidUi, AndroidApps, AndroidCurrentFocus, AndroidBuild, AndroidBuildRun, AndroidAvdImages, AndroidAvdCreate, AndroidAvdDelete, AndroidSdkStatusTool, AndroidSetup, AndroidSdkInstallTool, AndroidAvdReset,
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

function deferredList(inst: AgentInstance): Array<{ name: string; description: string; schema: Record<string, unknown> }> {
  if (!inst.ctx.deferActive) return []
  return inst.ctx.deps.mcp.tools().filter((t) => !inst.activatedTools.has(t.name)).map((t) => ({ name: t.name, description: t.description, schema: t.schema }))
}

const ALWAYS_EXCLUDED_FOR_CHILDREN = new Set(['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'Workflow', 'SetGoal', 'PauseGoal'])

function allowedByDef(inst: AgentInstance, t: Tool): boolean {
  const def = inst.def
  if (!def) return true
  if (def.disallowedTools && def.disallowedTools.some((x) => x.toLowerCase() === t.name.toLowerCase())) return false
  if (def.tools === 'all') return inst.isRoot ? true : !ALWAYS_EXCLUDED_FOR_CHILDREN.has(t.name)
  const list = def.tools.map((x) => x.toLowerCase())
  if (t.name.startsWith('mcp__')) return list.some((x) => x === 'mcp' || x === t.name.toLowerCase() || (x.startsWith('mcp__') && t.name.toLowerCase().startsWith(x)))
  return list.includes(t.name.toLowerCase())
}

export interface ToolSet {
  tools: Tool[]
  byName: Map<string, Tool>
  defs: ToolDef[]
}

/** The tools offered to this agent on this turn (group gating, plan mode, read-only agents, deferral). */
export function collectTools(inst: AgentInstance): ToolSet {
  const ctx = inst.ctx
  const groups = ctx.req.tools
  const mcp = mcpToolObjects(inst)
  ctx.deferActive = inst.isRoot ? STATIC_TOOLS.length + mcp.length > DEFER_THRESHOLD && mcp.length >= 4 : ctx.deferActive
  const hasSkills = ctx.deps.skills.list().length > 0
  const pool: Tool[] = [...STATIC_TOOLS, ...modToolObjects(), ...(ctx.deferActive ? mcp.filter((t) => inst.activatedTools.has(t.name)) : mcp)]
  const out: Tool[] = []
  for (const t of pool) {
    if (t.group !== 'core' && !groups[t.group]) continue
    if (t.available && !t.available(inst)) continue
    if ((t.name === 'Skill' || t.name === 'ListSkills') && !hasSkills) continue
    if ((t.name.startsWith('browser_') || t.name === 'screen_capture') && !ctx.deps.browser && !ctx.deps.captureScreen) continue
    if (t.name.startsWith('computer_') && !(ctx.deps.config().computerUse && ctx.deps.computer)) continue
    if ((t.name === 'ListMcpResources' || t.name === 'ReadMcpResource') && mcp.length === 0) continue
    if (inst.planMode && !t.readOnly) continue
    if (inst.def && inst.def.readOnly && !t.readOnly) continue
    if (!allowedByDef(inst, t)) continue
    out.push(t)
  }
  return {
    tools: out,
    byName: new Map(out.map((t) => [t.name, t])),
    defs: out.map((t) => ({ name: t.name, description: t.description(inst), schema: t.schema })).sort((a, b) => a.name.localeCompare(b.name))
  }
}
