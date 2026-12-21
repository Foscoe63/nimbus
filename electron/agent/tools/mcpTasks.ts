import type { Tool } from '../instance'
import { truncateMiddle } from './util'

function fmtTask(t: { taskId: string; server: string; status: string; result?: string }): string {
  return 'MCP task ' + t.taskId + ' on ' + (t.server || '?') + ': ' + t.status + (t.result ? '\n' + truncateMiddle(t.result, 20000) : '')
}

export const WaitForMcpServers: Tool = {
  name: 'WaitForMcpServers',
  group: 'mcp',
  readOnly: true,
  parallel: false,
  description: () => 'Wait until the named MCP servers (or all starting servers) reach ready/error, up to timeoutMs (default 30s). Returns per-server status.',
  schema: { type: 'object', properties: { servers: { type: 'array', items: { type: 'string' } }, timeout_ms: { type: 'number' } } },
  async run(inst, input) {
    const servers = Array.isArray(input.servers) ? input.servers.map(String) : undefined
    const timeout = Math.min(Math.max(Number(input.timeout_ms) || 30000, 0), 120000)
    const states = await inst.ctx.deps.mcp.waitForServers(servers, timeout, inst.signal)
    if (!states.length) return { output: '(no MCP servers configured)' }
    return { output: states.map((s) => s.name + ': ' + s.status + (s.error ? ' (' + s.error + ')' : '')).join('\n') }
  }
}

export const RefreshMcpTools: Tool = {
  name: 'RefreshMcpTools',
  group: 'mcp',
  readOnly: true,
  parallel: false,
  description: () => 'Refresh the tool list for one MCP server (or all): re-runs tools/list so newly added/removed tools become available (and searchable via ToolSearch).',
  schema: { type: 'object', properties: { server: { type: 'string' } } },
  async run(inst, input) {
    const res = await inst.ctx.deps.mcp.refreshTools(input.server ? String(input.server) : undefined)
    return { output: res.length ? res.map((r) => r.server + ': ' + r.tools + ' tools').join('\n') : '(no MCP servers configured)' }
  }
}

export const McpTaskCheck: Tool = {
  name: 'McpTaskCheck',
  group: 'mcp',
  readOnly: true,
  parallel: true,
  description: () => 'Check an async MCP task once: returns its status, and its result text when completed.',
  schema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'] },
  async run(inst, input) {
    const t = await inst.ctx.deps.mcp.taskCheck(String(input.task_id || ''), inst.signal)
    return { output: fmtTask(t) }
  }
}

export const McpTaskResumePolling: Tool = {
  name: 'McpTaskResumePolling',
  group: 'mcp',
  readOnly: true,
  parallel: false,
  description: () => 'Wait for the final result of an async MCP task. Stopping this wait does not cancel the shared task.',
  schema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'] },
  async run(inst, input) {
    const t = await inst.ctx.deps.mcp.taskResumePolling(String(input.task_id || ''), inst.signal)
    return { output: fmtTask(t), isError: t.status === 'failed' }
  }
}

export const McpTaskShowQuestion: Tool = {
  name: 'McpTaskShowQuestion',
  group: 'mcp',
  readOnly: true,
  parallel: true,
  description: () => 'Show any pending elicitation/question for an async MCP task in input-required state, so you can ask the user about it.',
  schema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'] },
  async run(inst, input) {
    const t = inst.ctx.deps.mcp.taskShowQuestion(String(input.task_id || ''))
    if (!t.elicitation) return { output: 'MCP task ' + t.taskId + ' (' + t.status + ') has no pending question.' }
    return { output: 'Pending elicitation for MCP task ' + t.taskId + ':\n' + JSON.stringify(t.elicitation, null, 1) }
  }
}

export const ReadMcpResourceDir: Tool = {
  name: 'ReadMcpResourceDir',
  group: 'mcp',
  readOnly: true,
  parallel: true,
  description: () => 'List resources under a URI prefix/directory on an MCP server (and read the exact resource when the URI itself is a resource).',
  schema: { type: 'object', properties: { server: { type: 'string' }, uri: { type: 'string' } }, required: ['uri'] },
  async run(inst, input) {
    try {
      const out = await inst.ctx.deps.mcp.readResourceDir(input.server ? String(input.server) : undefined, String(input.uri || ''))
      return { output: truncateMiddle(out, 20000) }
    } catch (e) { return { output: String(e instanceof Error ? e.message : e), isError: true } }
  }
}

export const McpEvents: Tool = {
  name: 'McpEvents',
  group: 'mcp',
  readOnly: true,
  parallel: false,
  description: () => 'Wait for a new MCP notification (default 30s, no replay). Run-owned events include params. Catalog changes and unsolicited events return metadata only. For unsolicited events, specify a unique server name or ID and the exact event method; otherwise filters match method substrings on run-owned events and catalog changes.',
  schema: { type: 'object', properties: { server: { type: 'string' }, event: { type: 'string' }, timeout_ms: { type: 'number' } } },
  async run(inst, input) {
    const timeout = Math.min(Math.max(Number(input.timeout_ms) || 30000, 0), 120000)
    const hit = await inst.ctx.deps.mcp.waitForEvent({ server: input.server ? String(input.server) : undefined, event: input.event ? String(input.event) : undefined }, timeout, inst.signal)
    if (inst.signal.aborted) return { output: 'MCP event wait cancelled.' }
    if (!hit) return { output: 'No matching MCP event arrived within ' + Math.round(timeout / 1000) + 's (timeout).' }
    return { output: JSON.stringify({ server: hit.server, method: hit.method, params: hit.params ?? null, at: new Date(hit.at).toISOString() }, null, 1) }
  }
}
