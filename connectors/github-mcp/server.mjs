#!/usr/bin/env node
// Nimbus bundled GitHub MCP server.
// Dependency-free Node stdio MCP server: newline-delimited JSON-RPC 2.0 on stdin/stdout.
// Logs go to stderr only. Token comes from GITHUB_TOKEN / GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN /
// GITHUB_OAUTH_TOKEN, an OAuth token cache (~/.nimbus/connectors/github-token.json), or "gh auth token" fallback.
import { createInterface } from 'node:readline'
import {
  SERVER_NAME, SERVER_VERSION, PROTOCOL_VERSION, activeToolsets, isReadOnly, lockdown,
  getToken, redact, log
} from './common.mjs'
import { tools as coreReposIssuesTools } from './tools-repos.mjs'
import { tools as pullsActionsTools } from './tools-pulls-actions.mjs'
import { tools as extraTools } from './tools-extra.mjs'

const ALL_TOOLS = [...coreReposIssuesTools, ...pullsActionsTools, ...extraTools]
const HANDLERS = new Map(ALL_TOOLS.map((t) => [t.name, t]))

function makePublicTool(t) {
  return { name: t.name, description: t.description, inputSchema: t.inputSchema }
}

function visibleTools() {
  const sets = activeToolsets()
  const ro = isReadOnly()
  return ALL_TOOLS
    .filter((t) => t.toolset === 'core' || sets.has(t.toolset))
    .filter((t) => !(ro && t.write))
    .map(makePublicTool)
}

function notAllowedReason(tool) {
  if (tool.toolset !== 'core' && !activeToolsets().has(tool.toolset)) {
    return 'Tool "' + tool.name + '" is disabled by GITHUB_TOOLSETS=' + ((process.env.GITHUB_TOOLSETS || '').trim() || 'all') + '. Enable the "' + tool.toolset + '" toolset or set GITHUB_TOOLSETS=all, then reconnect the server.'
  }
  if (isReadOnly() && tool.write) {
    return 'Tool "' + tool.name + '" is a write tool and is disabled because GITHUB_READ_ONLY is set. Unset GITHUB_READ_ONLY (or set it to 0) and reconnect the server to allow writes.'
  }
  return null
}

function describeConfig() {
  const sets = Array.from(activeToolsets())
  let lock = null
  try { const l = lockdown(); if (l) lock = l.owner + '/' + l.repo } catch (e) { lock = 'invalid: ' + e.message }
  return 'Toolsets active: ' + sets.join(', ') + (isReadOnly() ? '. Read-only mode: write tools hidden and denied.' : '.') + (lock ? ' Locked down to ' + lock + '.' : '') +
    ' Token sources: GITHUB_TOKEN / GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN / GITHUB_OAUTH_TOKEN, OAuth cache, or "gh auth token". Use auth_status / get_authenticated_user to verify.'
}

// ------------------------------------------------------------------ JSON-RPC
function ok(id, result) { return { jsonrpc: '2.0', id, result } }
function err(id, code, message) { return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } } }
function send(obj) {
  try { process.stdout.write(JSON.stringify(obj) + '\n') } catch (e) { log('stdout write failed:', (e && e.message) || String(e)) }
}

async function handleMessage(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return err(null, -32600, 'Invalid Request')
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined
  const id = hasId ? msg.id : null
  const method = msg.method
  if (typeof method !== 'string') return err(hasId ? id : null, -32600, 'Invalid Request: method must be a string')
  if (!hasId) return null // notifications (initialized, cancelled, …) get no response
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {}
  try {
    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : PROTOCOL_VERSION
      return ok(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: 'GitHub connector tools. ' + describeConfig() + ' Provide a token via GITHUB_TOKEN (or GITHUB_PERSONAL_ACCESS_TOKEN / GH_TOKEN), gh auth login, or optional OAuth. Use get_authenticated_user or auth_status to verify the token.'
      })
    }
    if (method === 'ping') return ok(id, {})
    if (method === 'tools/list') return ok(id, { tools: visibleTools() })
    if (method === 'tools/call') {
      const name = params.name
      if (typeof name !== 'string' || !name) return err(id, -32602, 'Invalid params: tool name is required')
      const tool = HANDLERS.get(name) || null
      if (!tool) return err(id, -32602, 'Unknown tool: ' + name)
      const denied = notAllowedReason(tool)
      if (denied) return ok(id, { content: [{ type: 'text', text: denied }], isError: true })
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      try {
        const result = await tool.run(args)
        let token = ''
        try { token = await getToken() } catch { /* ignore */ }
        return ok(id, { content: [{ type: 'text', text: redact(JSON.stringify(result), token) }] })
      } catch (e) {
        let token = ''
        try { token = await getToken() } catch { /* ignore */ }
        const msgText = redact((e && e.message) || String(e), token)
        return ok(id, { content: [{ type: 'text', text: msgText }], isError: true })
      }
    }
    return err(id, -32601, 'Method not found: ' + method)
  } catch (e) {
    return err(id, -32603, 'Internal error: ' + redact((e && e.message) || String(e)))
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let msg
  try {
    msg = JSON.parse(t)
  } catch {
    send(err(null, -32700, 'Parse error: invalid JSON'))
    return
  }
  handleMessage(msg).then(
    (res) => { if (res) send(res) },
    (e) => { send(err(msg && msg.id !== undefined ? msg.id : null, -32603, 'Internal error: ' + redact((e && e.message) || String(e)))) }
  )
})
rl.on('close', () => { /* in-flight responses still flush before the event loop empties */ })
process.on('uncaughtException', (e) => { log('uncaught exception:', (e && e.stack) || String(e)) })
process.on('unhandledRejection', (e) => { log('unhandled rejection:', (e && e.stack) || String(e)) })
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
