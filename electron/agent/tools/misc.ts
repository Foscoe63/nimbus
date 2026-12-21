import { discover } from './discovery'
import fs from 'fs'
import path from 'path'
import type { SkillBundle } from '../types'
import { fetchPrompt, promptAliases } from '../skillRegistry'
import type { RoutineInfo, SkillInfo } from '../../../shared/types'
import type { AgentInstance, Tool } from '../instance'
import { dirtyFiles, gitCreateWorktree, gitRemoveWorktree, listWorktrees } from '../../services/git'
import { truncateMiddle } from './util'
import { fireHooks, hookPayloadBase } from '../hooks'

// ------------------------------------------------------------------ skills
function modelSkills(inst: AgentInstance) {
  const { deps, req } = inst.ctx
  const list: Array<Pick<SkillInfo, 'name' | 'description'> & Partial<SkillInfo>> = deps.skills.list(req.tools.mcp)
  return list.filter((s) => s.enabled !== false && !s.disableModelInvocation &&
    (req.tools.mcp || (s.source !== 'mcp' && !/^mcp__/i.test(s.name))))
}

// Older hosts expose only list/read. Never fall through from a miss to an arbitrary server prompt.
async function loadSkill(inst: AgentInstance, name: string, args: string): Promise<SkillBundle | null> {
  const { deps, req } = inst.ctx
  const mcp = req.tools.mcp ? deps.mcp : undefined
  if (!mcp && /^mcp__/i.test(name)) return null
  if (deps.skills.load) return deps.skills.load(name, args, mcp)
  const matches = modelSkills(inst).filter((s) => s.name.toLowerCase() === name.toLowerCase())
  if (matches.length !== 1) return null
  const skill = matches[0]
  if (!/^mcp__/i.test(name)) return deps.skills.read(skill.name)
  if (!mcp) return null
  const prompts = mcp.listPrompts().filter((p) => promptAliases(p).some((a) => a.toLowerCase() === name.toLowerCase()))
  if (prompts.length !== 1) return null
  return { ...skill, body: await fetchPrompt(mcp, prompts[0], args), dir: '', files: [] }
}

export const Skill: Tool = {
  name: 'Skill',
  group: 'core',
  readOnly: true,
  parallel: true,
  description: (inst) => 'Load instructions and bundled file names for a matching skill. Use ListSkills for descriptions. Available: ' +
    modelSkills(inst).map((s) => s.name).sort().join(', '),
  schema: {
    type: 'object',
    properties: { skill: { type: 'string', description: 'Skill name' }, args: { type: 'string', description: 'Optional arguments for the skill' } },
    required: ['skill']
  },
  async run(inst, input) {
    const name = String(input.skill || '').trim().replace(/^\//, '')
    let s: SkillBundle | null
    try { s = await loadSkill(inst, name, String(input.args || '')) }
    catch (e) { return { output: 'Skill failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
    if (!s) {
      const names = modelSkills(inst).map((x) => x.name)
      return { output: 'Unknown skill "' + name + '".' + (names.length ? ' Available: ' + names.join(', ') : ' No skills are installed.'), isError: true }
    }
    if (!s.dir && /^mcp__/i.test(s.name)) return { output: truncateMiddle('# MCP prompt: ' + s.name + '\n\n' + s.body) }
    const files = s.files.length ? '\n\nBundled files (relative to ' + s.dir + '):\n' + s.files.map((f) => '- ' + f).join('\n') : ''
    const args = input.args ? '\n\nArguments for this run: ' + String(input.args) : ''
    return { output: truncateMiddle('# Skill: ' + s.name + '\n\n' + s.body.trim() + files + args) }
  }
}

export const ListSkills: Tool = {
  name: 'ListSkills',
  group: 'core',
  readOnly: true,
  parallel: true,
  description: () => 'List skills briefly or search by intent (semantic:false for literal search).',
  schema: {
    type: 'object',
    properties: { query: { type: 'string' }, max_results: { type: 'number' }, semantic: { type: 'boolean' } }
  },
  async run(inst, input) {
    const list = modelSkills(inst)
    if (!list.length) return { output: 'No skills are installed.' }
    const query = String(input?.query || '').trim()
    const hits = query ? discover(list, query, input.max_results, input.semantic !== false) : list
    if (!hits.length) return { output: 'No matching skills.' }
    const width = query ? 320 : 96
    return { output: hits.map(s => {
      const text = s.description.replace(/\s+/g, ' ').trim()
      return s.name + ' — ' + (text.length > width ? text.slice(0, width) + '…' : text)
    }).join('\n') }
  }
}

// ------------------------------------------------------------------ memory
function mergedMemory(inst: AgentInstance): import('../../../shared/types').MemoryItem[] {
  const byId = new Map<string, import('../../../shared/types').MemoryItem>()
  for (const m of inst.ctx.deps.memory.listFiles?.(inst.cwd) || []) byId.set(m.id, m)
  for (const m of inst.ctx.deps.memory.list()) if (!byId.has(m.id)) byId.set(m.id, m)
  return Array.from(byId.values())
}

const memOn = (inst: AgentInstance): boolean => {
  const c = inst.ctx.deps.config()
  return c.autoMemory && c.useMemory
}

export const MemoryList: Tool = {
  name: 'memory_list',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: memOn,
  description: () => 'List the saved memory items (long-lived facts about the user and their projects) with ids.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const items = mergedMemory(inst)
    return { output: items.length ? items.map((m) => m.id + ': ' + m.text).join('\n') : '(memory is empty)' }
  }
}
export const MemoryRead: Tool = {
  name: 'memory_read',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: memOn,
  description: () => 'Read one memory item by id.',
  schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  async run(inst, input) {
    const m = mergedMemory(inst).find((x) => x.id === String(input.id))
    return m ? { output: m.text } : { output: 'No memory item with id ' + input.id, isError: true }
  }
}
export const MemoryWrite: Tool = {
  name: 'memory_write',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => memOn(inst) && inst.isRoot,
  description: () =>
    'Save one durable fact to memory (a user preference, a project convention, a decision) as a single short sentence. Do not store secrets, one-off task details or things already in the repo.',
  schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
  async run(inst, input) {
    const text = String(input.content ?? input.text ?? '').trim()
    if (!text) return { output: 'content is required', isError: true }
    const item = inst.ctx.deps.memory.add(text.slice(0, 500))
    try { inst.ctx.deps.memory.saveToFile?.(inst.cwd, item) } catch { /* file backing is best-effort */ }
    return { output: 'Saved to memory (' + item.id + ').' }
  }
}

// ------------------------------------------------------------------ scheduling
export const ScheduleWakeup: Tool = {
  name: 'ScheduleWakeup',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () =>
    'Schedule this session to be woken up later with a prompt (e.g. to check on a long build in 5 minutes). delaySeconds 5-86400. The prompt is delivered to the session as a user message when the timer fires, while Nimbus is running. stop:true cancels this session\'s pending wakeups.',
  schema: {
    type: 'object',
    properties: {
      delaySeconds: { type: 'number' },
      reason: { type: 'string' },
      prompt: { type: 'string' },
      stop: { type: 'boolean' },
      noop: { type: 'boolean' }
    }
  },
  async run(inst, input) {
    const sch = inst.ctx.deps.scheduler
    if (input.stop) return { output: 'Cancelled ' + sch.cancelWakeups(inst.ctx.req.runId) + ' pending wakeup(s).' }
    if (input.noop) return { output: 'Nothing scheduled.' }
    const delay = Number(input.delaySeconds)
    if (!Number.isFinite(delay) || delay < 5 || delay > 86400) return { output: 'delaySeconds must be between 5 and 86400.', isError: true }
    const job = sch.createWakeup({ delaySeconds: delay, prompt: String(input.prompt || input.reason || 'Continue where you left off.'), reason: input.reason ? String(input.reason) : undefined, runId: inst.ctx.req.runId, cwd: inst.cwd })
    if ('error' in job) return { output: job.error, isError: true }
    return { output: 'Wakeup ' + job.id + ' scheduled for ' + new Date(job.next).toLocaleTimeString() + '.' }
  }
}

export const CronCreate: Tool = {
  name: 'CronCreate',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () =>
    'Schedule a prompt with a 5-field cron expression (minute hour day-of-month month day-of-week, local time). recurring (default true) repeats; otherwise it fires once. durable:true persists across app restarts. Jobs only fire while Nimbus is running.',
  schema: {
    type: 'object',
    properties: { cron: { type: 'string' }, prompt: { type: 'string' }, recurring: { type: 'boolean' }, durable: { type: 'boolean' } },
    required: ['cron', 'prompt']
  },
  async run(inst, input) {
    if (inst.ctx.deps.routinesHost) {
      const created = inst.ctx.deps.routinesHost.createFromCron({ cron: String(input.cron || ''), prompt: String(input.prompt || ''), recurring: input.recurring !== false })
      if ('error' in created) return { output: created.error, isError: true }
      return { output: 'Scheduled routine ' + created.id + ' (' + String(input.cron) + '); next run ' + new Date(created.next).toLocaleString() + '.' }
    }
    const job = inst.ctx.deps.scheduler.createCron({
      cron: String(input.cron || ''),
      prompt: String(input.prompt || ''),
      recurring: input.recurring !== false,
      durable: Boolean(input.durable),
      runId: inst.ctx.req.runId,
      cwd: inst.cwd
    })
    if ('error' in job) return { output: job.error, isError: true }
    return { output: 'Scheduled job ' + job.id + ' (' + job.cron + '); next run ' + new Date(job.next).toLocaleString() + '.' }
  }
}
export const CronDelete: Tool = {
  name: 'CronDelete',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () => 'Delete a scheduled job by id.',
  schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  async run(inst, input) {
    const rh = inst.ctx.deps.routinesHost
    const ok = rh ? rh.delete(String(input.id)) : inst.ctx.deps.scheduler.delete(String(input.id))
    return ok ? { output: 'Deleted ' + input.id } : { output: 'No job with id ' + input.id, isError: true }
  }
}
export const CronList: Tool = {
  name: 'CronList',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: (inst) => inst.isRoot,
  description: () => 'List scheduled jobs.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const jobs = inst.ctx.deps.routinesHost ? inst.ctx.deps.routinesHost.list().filter((j) => j.kind === 'cron') : inst.ctx.deps.scheduler.list().filter((j) => j.kind === 'cron')
    return { output: jobs.length ? jobs.map((j) => j.id + ' [' + j.kind + (j.cron ? ' ' + j.cron : '') + (j.recurring ? ', recurring' : ', once') + (j.durable ? ', durable' : '') + '] next ' + new Date(j.next).toLocaleString() + ' — ' + j.prompt.slice(0, 80)).join('\n') : '(no scheduled jobs)' }
  }
}

export const ListRoutines: Tool = {
  name: 'ListRoutines',
  group: 'core',
  readOnly: true,
  parallel: true,
  description: () =>
    'List the user\'s scheduled routines (saved tasks) with id, title, enabled state, schedule, last run time/status and instructions. Pass query to filter by title/instructions/id. Use this whenever the user references a routine by name (e.g. "build an artifact from my Morning Brief routine") instead of hunting for the routines file.',
  schema: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Optional filter: substring match on title, instructions, or id (case-insensitive)' } }
  },
  async run(inst, input) {
    const rh = inst.ctx.deps.routinesHost
    let routines: RoutineInfo[] | null = rh?.listRoutines ? rh.listRoutines() : null
    if (!routines) {
      try { routines = JSON.parse(fs.readFileSync(path.join(inst.ctx.appDataDir || '', 'routines.json'), 'utf8')) as RoutineInfo[] } catch { routines = [] }
    }
    const q = String(input.query || '').trim().toLowerCase()
    const hits = q ? routines.filter((r) => (r.title + ' ' + r.instructions + ' ' + r.id).toLowerCase().includes(q)) : routines
    if (!hits.length) return { output: q ? 'No routines match "' + input.query + '".' : 'No routines defined.' }
    return { output: hits.map((r) =>
      r.id + ' | ' + r.title + ' | ' + (r.enabled ? 'enabled' : 'disabled') + ' | schedule=' + JSON.stringify(r.schedule) +
      ' | lastRun=' + (r.lastRunAt ? new Date(r.lastRunAt).toLocaleString() + ' (' + (r.lastStatus || 'ok') + ')' : 'never') +
      (r.lastConversationId ? ' | lastChat=' + r.lastConversationId : '') +
      '\n  instructions: ' + String(r.instructions || '').slice(0, 1500)
    ).join('\n') }
  }
}

export const RunRoutine: Tool = {
  name: 'RunRoutine',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => inst.isRoot,
  description: () => 'Run a scheduled routine now by id (from ListRoutines). Returns the conversation id where its output lands.',
  schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  async run(inst, input) {
    const rh = inst.ctx.deps.routinesHost
    if (!rh?.run) return { output: 'Routines host is unavailable in this session.', isError: true }
    try {
      const r = await rh.run(String(input.id || ''))
      return { output: 'Routine ' + input.id + ' started; output chat: ' + r.conversationId }
    } catch (e) { return { output: 'RunRoutine failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }
}

// ------------------------------------------------------------------ worktrees
function applyCwd(inst: AgentInstance, cwd: string): void {
  inst.cwd = cwd
  inst.shellCwd = cwd
  inst.policy.setCwd(cwd)
  if (inst.isRoot) inst.ctx.cwd = cwd
}

export const EnterWorktree: Tool = {
  name: 'EnterWorktree',
  group: 'shell',
  readOnly: false,
  parallel: false,
  description: () =>
    'Move this session into an isolated git worktree so changes do not touch the main checkout. Pass name to create a new worktree + branch (from the current HEAD), or path to switch into an existing worktree of this repository. Use ExitWorktree to leave.',
  schema: { type: 'object', properties: { name: { type: 'string' }, path: { type: 'string' } } },
  async run(inst, input) {
    const cfg = inst.ctx.deps.config()
    const from = inst.cwd
    let target: string
    let branch = ''
    if (input.path) {
      const want = path.resolve(inst.cwd, String(input.path))
      const known = await listWorktrees(inst.cwd)
      const hit = known.find((w) => path.resolve(w.path) === want)
      if (!hit) return { output: want + ' is not a worktree of this repository.', isError: true }
      target = hit.path
      branch = hit.branch || ''
    } else {
      const name = String(input.name || 'work-' + Math.random().toString(36).slice(2, 6)).replace(/[^A-Za-z0-9._/-]+/g, '-')
      const b = (cfg.branchPrefix ? cfg.branchPrefix.replace(/\/+$/, '') + '/' : '') + name
      const r = await gitCreateWorktree(inst.cwd, b, cfg.worktreeLocation)
      if ('error' in r) return { output: r.error, isError: true }
      target = r.path
      branch = r.branch
    }
    inst.ctx.worktrees.push({ from, path: target, branch })
    applyCwd(inst, target)
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'CwdChanged', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), cwd: target, previous_cwd: from }, inst.emit, inst.ctx.hookWarned)
    return { output: 'Now working in worktree ' + target + (branch ? ' (branch ' + branch + ')' : '') + '. File paths and shell commands use this folder from now on.' }
  }
}

export const ExitWorktree: Tool = {
  name: 'ExitWorktree',
  group: 'shell',
  readOnly: false,
  parallel: false,
  description: () =>
    'Leave the worktree entered with EnterWorktree and return to the original folder. action "keep" leaves the worktree on disk; "remove" deletes it (refused when it has uncommitted changes unless discard_changes is true).',
  schema: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['keep', 'remove'] }, discard_changes: { type: 'boolean' } },
    required: ['action']
  },
  async run(inst, input) {
    const idx = inst.ctx.worktrees.map((w) => w.path).lastIndexOf(inst.cwd)
    if (idx < 0) return { output: 'This session is not inside a worktree created by EnterWorktree.', isError: true }
    const wt = inst.ctx.worktrees[idx]
    if (input.action === 'remove') {
      const dirty = await dirtyFiles(wt.path)
      if (dirty.length && !input.discard_changes) {
        return { output: 'The worktree has ' + dirty.length + ' uncommitted change(s):\n' + dirty.slice(0, 15).join('\n') + '\nCommit them, or pass discard_changes:true to delete anyway.', isError: true }
      }
      applyCwd(inst, wt.from)
      await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'CwdChanged', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), cwd: wt.from, previous_cwd: wt.path }, inst.emit, inst.ctx.hookWarned)
      const r = await gitRemoveWorktree(wt.path, wt.branch, Boolean(input.discard_changes))
      inst.ctx.worktrees.splice(idx, 1)
      return r.ok ? { output: 'Removed worktree ' + wt.path + '. Back in ' + wt.from } : { output: 'Back in ' + wt.from + ' but removal failed: ' + r.error, isError: true }
    }
    applyCwd(inst, wt.from)
    await fireHooks(inst.ctx.effectiveHooks || inst.ctx.deps.config().hooks, 'CwdChanged', { ...hookPayloadBase(inst, inst.ctx.req.runId, inst.def?.name), cwd: wt.from, previous_cwd: wt.path }, inst.emit, inst.ctx.hookWarned)
    inst.ctx.worktrees.splice(idx, 1)
    return { output: 'Left worktree (kept at ' + wt.path + '). Back in ' + wt.from }
  }
}

// ------------------------------------------------------------------ MCP resources
export const ListMcpResources: Tool = {
  name: 'ListMcpResources',
  group: 'mcp',
  readOnly: true,
  parallel: true,
  description: () => 'List resources exposed by connected MCP servers (optionally for one server).',
  schema: { type: 'object', properties: { server: { type: 'string' } } },
  async run(inst, input) {
    try {
      const r = await inst.ctx.deps.mcp.listResources(input.server ? String(input.server) : undefined)
      return { output: r.length ? r.map((x) => x.server + ' | ' + x.uri + (x.name ? ' | ' + x.name : '') + (x.description ? ' — ' + x.description : '')).join('\n') : 'No resources are exposed by the connected servers.' }
    } catch (e) {
      return { output: String(e instanceof Error ? e.message : e), isError: true }
    }
  }
}
export const ReadMcpResource: Tool = {
  name: 'ReadMcpResource',
  group: 'mcp',
  readOnly: true,
  parallel: true,
  description: () => 'Read one MCP resource by server name and uri.',
  schema: { type: 'object', properties: { server: { type: 'string', description: 'Server name (optional if only one server exposes the URI)' }, uri: { type: 'string' } }, required: ['uri'] },
  async run(inst, input) {
    try {
      return { output: truncateMiddle(await inst.ctx.deps.mcp.readResource(input.server ? String(input.server) : undefined, String(input.uri))) }
    } catch (e) {
      return { output: String(e instanceof Error ? e.message : e), isError: true }
    }
  }
}
