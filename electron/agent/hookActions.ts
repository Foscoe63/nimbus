// Runtime implementations for non-command hook actions (agent, prompt, mcp_tool) bound to an AgentInstance.
import type { AgentInstance } from './instance'
import type { HookConfig } from '../../shared/types'
import type { HookPayload, HookRuntime } from './hooks'
import { registerHookRuntimeFactory, renderHookTemplate } from './hooks'
import { oneShot } from './oneshot'
import * as subagents from './subagents'

function renderArgs(value: unknown, payload: HookPayload): unknown {
  if (typeof value === 'string') return renderHookTemplate(value, payload)
  if (Array.isArray(value)) return value.map((v) => renderArgs(v, payload))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = renderArgs(v, payload)
    return out
  }
  return value
}

function defaultAgentPrompt(payload: HookPayload): string {
  const subject = payload.tool_name || payload.agent_name || payload.agent_type || 'event'
  return 'Hook event "' + (payload.event || '') + '" fired for ' + subject + '.\n\nPayload:\n' + JSON.stringify(payload, null, 2) + '\n\nHandle this hook action and finish with a short report.'
}

export function hookRuntimeFor(inst: AgentInstance): HookRuntime {
  return {
    agent: async (hook: HookConfig, payload: HookPayload) => {
      const prompt = renderHookTemplate(hook.prompt || defaultAgentPrompt(payload), payload).trim()
      const background = hook.background !== false
      const description = String(hook.description || ('Hook agent: ' + (payload.event || payload.tool_name || 'event'))).slice(0, 80)
      const id = 'hookag-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
      try {
        const res = await subagents.spawnAgent(inst, {
          description,
          prompt,
          subagent_type: hook.agentType || 'general-purpose',
          ...(hook.model ? { model: hook.model } : {}),
          ...(hook.agentName ? { name: hook.agentName } : {}),
          ...(background ? { run_in_background: true } : {})
        }, { id, progress: () => undefined }, { id })
        if (res.isError) return { warning: 'Agent hook failed (' + (payload.event || '') + '): ' + String(res.output || '').slice(0, 300) }
        if (!background) return { message: 'Hook agent finished: ' + String(res.output || '').slice(0, 1200) }
        return { message: 'Hook started agent: ' + description }
      } catch (e) {
        return { warning: 'Agent hook failed (' + (payload.event || '') + '): ' + (e instanceof Error ? e.message : String(e)) }
      }
    },
    prompt: async (hook: HookConfig, payload: HookPayload) => {
      if (inst.ctx.req.team?.budget || inst.budget) {
        if (payload.event === 'PreToolUse') return { text: JSON.stringify({ decision: 'deny', reason: 'A required prompt hook cannot run within this budget.' }) }
        return { warning: 'Skipped unmetered prompt hook during a budgeted run.' }
      }
      const text = renderHookTemplate(hook.prompt || ('Hook event "' + (payload.event || '') + '" fired. Payload:\n' + JSON.stringify(payload, null, 2)), payload)
      const system = hook.system || 'You are a hook action for a coding agent. Review the hook event payload and reply with concise guidance for the agent. If you need to deny a tool call, reply with JSON {"decision":"deny","reason":"..."} (PreToolUse only) or {"systemMessage":"..."}.'
      try {
        const r = await oneShot(hook.model ? { providerId: inst.providerId, model: hook.model, baseURL: inst.baseURL, apiKey: inst.apiKey, signal: inst.signal } : inst, system, [{ role: 'user', content: text }])
        return { text: r.text }
      } catch (e) {
        return { warning: 'Prompt hook failed (' + (payload.event || '') + '): ' + (e instanceof Error ? e.message : String(e)) }
      }
    },
    mcpCall: async (tool: string, args: Record<string, unknown>, _hook: HookConfig, payload: HookPayload) => {
      try {
        const r = await inst.ctx.deps.mcp.call(tool, renderArgs(args, payload) as Record<string, unknown>, inst.signal)
        return { text: r.text, isError: r.isError }
      } catch (e) {
        return { warning: 'MCP hook failed (' + (payload.event || '') + '): ' + (e instanceof Error ? e.message : String(e)) }
      }
    }
  }
}

registerHookRuntimeFactory((inst) => hookRuntimeFor(inst as AgentInstance))
