#!/usr/bin/env node
// Nimbus bundled Office 365 MCP server.
// Dependency-free Node stdio MCP server speaking newline-delimited JSON-RPC 2.0 to Microsoft Graph.
// Auth: OAuth 2.0 device code flow; tokens cached with 0600 permissions and refreshed automatically.
import { createInterface } from 'node:readline'
import { SERVER_NAME, SERVER_VERSION, PROTOCOL_VERSION, redact, log } from './core.mjs'
import { tools as mailCalendarTools } from './tools-mail-calendar.mjs'
import { tools as teamsTools } from './tools-teams.mjs'
import { tools as driveTools } from './tools-drive.mjs'
import { tools as plannerTools } from './tools-planner.mjs'

const TOOLS = [...mailCalendarTools, ...teamsTools, ...driveTools, ...plannerTools]
const HANDLERS = new Map(TOOLS.map((t) => [t.name, t]))

function makePublicTool(t) {
  return { name: t.name, description: t.description, inputSchema: t.inputSchema }
}

// ------------------------------------------------------------------ JSON-RPC
function ok(id, result) { return { jsonrpc: '2.0', id, result } }
function err(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } } }
function send(obj) {
  try { process.stdout.write(JSON.stringify(obj) + '\n') } catch (e) { log('stdout write failed:', (e && e.message) || String(e)) }
}

async function handleMessage(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return err(null, -32600, 'Invalid Request')
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined
  const id = hasId ? msg.id : null
  const method = msg.method
  if (typeof method !== 'string') return err(hasId ? id : null, -32600, 'Invalid Request: method must be a string')
  if (!hasId) return null
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {}
  try {
    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : PROTOCOL_VERSION
      return ok(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: 'Office 365 connector tools (Microsoft Graph: mail, calendar, contacts, Teams, SharePoint/OneDrive, Excel, Word/PowerPoint/OneNote, Planner). Run auth_status, then sign_in_start and sign_in_complete to sign in; if a call fails with 401 call sign_in_start/sign_in_complete to reconnect. send/forward/reply, create/update/delete and upload tools have real side effects and accept confirm:false to cancel.'
      })
    }
    if (method === 'ping') return ok(id, {})
    if (method === 'tools/list') return ok(id, { tools: TOOLS.map(makePublicTool) })
    if (method === 'tools/call') {
      const name = params.name
      if (typeof name !== 'string' || !name) return err(id, -32602, 'Invalid params: tool name is required')
      const tool = HANDLERS.get(name) || null
      if (!tool) return err(id, -32602, 'Unknown tool: ' + name)
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
      try {
        const result = await tool.run(args)
        return ok(id, { content: [{ type: 'text', text: redact(JSON.stringify(result)) }] })
      } catch (e) {
        const msgText = redact((e && e.message) || String(e))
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
