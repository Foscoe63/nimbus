import { useCallback, useEffect, useRef, useState } from 'react'
import { api, uid } from '../../lib/api'
import type {
  AgentEvent, AppConfig, ChatMessage, Conversation, PermissionRequest, PlanRequest, Project, QuestionRequest, ToolCall
} from '../../lib/types'
import { buildSystemPrompt } from '../../lib/systemPrompt'
import { appendTextSegment, upsertToolSegment } from '../../lib/segments'
import { ERROR_PREFIX, isErrorMessage, stripThinking } from './util'
import { userHistoryMessage } from '../../lib/slash'
import { collectReports, reportDigest } from '../../lib/agentReports'

export interface ConvInteraction {
  permission: PermissionRequest | null
  question: QuestionRequest | null
  plan: PlanRequest | null
  notices: string[]
}

export type InteractionKind = 'permission' | 'question' | 'plan'

export interface EngineDeps {
  getConfig(): AppConfig
  getConv(id: string): Conversation | undefined
  getProject(id?: string): Project | undefined
  /** Replace a conversation in the store. `persist` also writes it to disk. */
  update(id: string, fn: (c: Conversation) => Conversation, persist: boolean): void
  onFinished(conv: Conversation, info: { error?: string; stopped: boolean }): void
  onNeedModel(conv: Conversation): void
}

interface Run {
  cancelled: boolean
  cancel: (() => void) | null
  stop: () => void
}

/**
 * Streams Chat-mode replies through the agent engine (chatMode profile): the model can use
 * file/browser/MCP tools in its chat workspace, with the same permission/question/plan cards
 * as Code mode. Several conversations can stream at once; each has its own Stop.
 */
export function useChatEngine(deps: EngineDeps) {
  const depsRef = useRef(deps)
  depsRef.current = deps
  const runs = useRef(new Map<string, Run>())
  const cwdRef = useRef<Promise<string> | null>(null)
  const [streaming, setStreaming] = useState<ReadonlySet<string>>(() => new Set())
  const [interactions, setInteractions] = useState<Record<string, ConvInteraction>>({})

  const mark = useCallback((id: string, on: boolean) => {
    setStreaming((prev) => {
      if (prev.has(id) === on) return prev
      const n = new Set(prev)
      if (on) n.add(id)
      else n.delete(id)
      return n
    })
  }, [])

  const setInteraction = useCallback((convId: string, patch: Partial<ConvInteraction>) => {
    setInteractions((prev) => {
      const cur: ConvInteraction = prev[convId] || { permission: null, question: null, plan: null, notices: [] }
      return { ...prev, [convId]: { ...cur, ...patch } }
    })
  }, [])

  const clearInteraction = useCallback((convId: string, kind: InteractionKind) => {
    setInteractions((prev) => {
      const cur = prev[convId]
      if (!cur || !cur[kind]) return prev
      return { ...prev, [convId]: { ...cur, [kind]: null } }
    })
  }, [])

  const pushNotice = useCallback((convId: string, message: string) => {
    setInteractions((prev) => {
      const cur = prev[convId] || { permission: null, question: null, plan: null, notices: [] as string[] }
      const notices = [...cur.notices, message].slice(-5)
      return { ...prev, [convId]: { ...cur, notices } }
    })
  }, [])

  const clearInteractions = useCallback((convId: string) => {
    setInteractions((prev) => {
      if (!prev[convId]) return prev
      const n = { ...prev }
      delete n[convId]
      return n
    })
  }, [])

  const getCwd = useCallback((): Promise<string> => {
    if (!cwdRef.current) {
      cwdRef.current = api
        .getAppInfo()
        .then((info) => (info?.userData ? info.userData.replace(/[\\/]+$/, '') + '/chat-workspace' : ''))
        .catch(() => '')
    }
    return cwdRef.current
  }, [])

  const generateTitle = useCallback((conv: Conversation) => {
    const d = depsRef.current
    const cfg = d.getConfig()
    if (!cfg.appearance.dynamicConversations || conv.autoRenamed) return
    const users = conv.messages.filter((m) => m.role === 'user')
    if (users.length !== 1) return
    const asst = conv.messages.find((m) => m.role === 'assistant' && !isErrorMessage(m))
    if (!asst || !conv.model) return
    const pc = cfg.providers[conv.providerId]
    if (!pc) return
    let out = ''
    api.sendChat(
      {
        providerId: conv.providerId,
        model: conv.model,
        apiKey: pc.apiKey,
        baseURL: pc.baseURL,
        messages: [
          {
            role: 'system',
            content:
              'Write a very short title (at most 6 words) for the conversation below. Reply with only the title: no quotes, no trailing punctuation.'
          },
          {
            role: 'user',
            content: 'User: ' + users[0].content.slice(0, 600) + '\n\nAssistant: ' + stripThinking(asst.content).slice(0, 600)
          }
        ]
      },
      (c) => {
        if (c.type === 'delta') out += c.content
        else if (c.type === 'done') {
          const t = stripThinking(out).replace(/["'`*#\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.。]+$/, '')
          if (t && t.length <= 80) d.update(conv.id, (cur) => (cur.autoRenamed ? cur : { ...cur, title: t, autoRenamed: true }), true)
        }
      }
    )
  }, [])

  const run = useCallback(
    async (convId: string): Promise<void> => {
      const d = depsRef.current
      const conv0 = d.getConv(convId)
      if (!conv0 || runs.current.has(convId)) return
      const cfg = d.getConfig()
      const providerId = conv0.providerId || cfg.defaults.providerId
      if (!conv0.model) {
        d.onNeedModel(conv0)
        return
      }
      const pc = cfg.providers[providerId]
      const token: Run = { cancelled: false, cancel: null, stop: () => undefined }
      runs.current.set(convId, token)
      mark(convId, true)

      const placeholder: ChatMessage = { id: uid(), role: 'assistant', content: '', ts: Date.now() }
      let buf = ''
      let thinking = ''
      let thinkingDirty = false
      let toolsDirty = false
      let tools: ToolCall[] = []
      const executions = new Map<string, string | undefined>()
      let timer: ReturnType<typeof setTimeout> | null = null
      let finished = false

      const flush = (): void => {
        timer = null
        if (!buf && !thinkingDirty && !toolsDirty) return
        const add = buf
        buf = ''
        const th = thinking || undefined
        const tcs = tools.length ? tools.slice() : undefined
        thinkingDirty = false
        toolsDirty = false
        d.update(
          convId,
          (c) => {
            const msgs = c.messages.slice()
            const i = msgs.findIndex((m) => m.id === placeholder.id)
            const applySegs = (m: ChatMessage): ChatMessage => {
              let out = m
              if (add) out = appendTextSegment(out, add)
              if (tcs) for (const tc of tcs) out = upsertToolSegment(out, tc)
              return { ...out, thinking: th }
            }
            if (i >= 0) msgs[i] = applySegs(msgs[i])
            else if (add || th || tcs) msgs.push(applySegs({ ...placeholder }))
            return { ...c, messages: msgs, updatedAt: Date.now() }
          },
          false
        )
      }
      const schedule = (): void => {
        if (!timer) timer = setTimeout(flush, 40)
      }

      const finish = (info: { error?: string; stopped?: boolean }): void => {
        if (finished) return
        finished = true
        if (timer) clearTimeout(timer)
        flush()
        runs.current.delete(convId)
        mark(convId, false)
        clearInteractions(convId)
        d.update(
          convId,
          (c) => {
            const msgs = c.messages.slice()
            const i = msgs.findIndex((m) => m.id === placeholder.id)
            if (i >= 0) {
              const m = msgs[i]
              if (!m.content.trim() && !m.thinking && !(m.toolCalls && m.toolCalls.length)) msgs.splice(i, 1)
            }
            if (info.error) msgs.push({ id: uid(), role: 'assistant', content: ERROR_PREFIX + info.error, ts: Date.now() })
            return { ...c, messages: msgs, updatedAt: Date.now() }
          },
          true
        )
        const final = d.getConv(convId)
        if (final) {
          d.onFinished(final, { error: info.error, stopped: !!info.stopped })
          if (!info.error && !info.stopped) generateTitle(final)
        }
      }

      token.stop = () => {
        token.cancelled = true
        token.cancel?.()
        finish({ stopped: true })
      }

      // Upsert a tool chip on the placeholder (streaming updates reuse the same id).
      const upsertTool = (tc: ToolCall): void => {
        const i = tools.findIndex((t) => t.id === tc.id)
        if (i >= 0) {
          const prev = tools[i]
          // A late launch receipt must not replace a handback.
          if (prev.input.__sub && tc.name === 'Agent' && !('__sub' in tc.input)) return
          tools[i] = { ...tc, input: { ...prev.input, ...tc.input } }
        } else tools.push(tc)
        toolsDirty = true
        schedule()
      }

      // Project folder listing gives the model some context about the linked folder.
      const project = d.getProject(conv0.projectId)
      let folder: { path: string; listing?: string[] } | undefined
      if (project?.path) {
        folder = { path: project.path }
        try {
          const es = await api.listDir(project.path)
          folder.listing = es.slice(0, 60).map((e) => e.name + (e.isDir ? '/' : ''))
        } catch {
          /* folder may be gone; keep the path only */
        }
      }
      const cwd = await getCwd()
      if (token.cancelled) return

      d.update(convId, (c) => ({ ...c, messages: [...c.messages, placeholder] }), false)
      const conv = d.getConv(convId) || conv0

      const history: ChatMessage[] = []
      for (const m of conv.messages) {
        if (m.id === placeholder.id || isErrorMessage(m)) continue
        if (m.role === 'user') history.push(userHistoryMessage(m))
        else if (m.role === 'assistant') {
          const reports = (m.toolCalls || []).map(reportDigest).filter(Boolean).join('\n')
          const t = [stripThinking(m.content), reports].filter(Boolean).join('\n\n')
          if (t.trim()) history.push({ role: 'assistant', content: t })
        }
      }
      const sys = buildSystemPrompt(cfg, {
        mode: 'chat',
        projectInstructions: project?.instructions,
        projectName: project?.name,
        projectFolder: folder,
        effort: conv.effort || cfg.defaults.effort
      })

      token.cancel = api.agentRun(
        {
          runId: uid(),
          providerId,
          model: conv.model,
          messages: history,
          priorReports: collectReports(conv.messages),
          systemPrompt: sys,
          cwd,
          permissionMode: conv.permissionMode || cfg.defaults.permissionMode,
          effort: conv.effort || cfg.defaults.effort,
          maxSteps: 25,
          baseURL: pc?.baseURL,
          apiKey: pc?.apiKey,
          tools: { files: true, shell: false, browser: cfg.capabilities.browserTools, mcp: true },
          trustedFolders: cfg.code.trustedFolders || [],
          bypassPermissions: (conv.permissionMode || cfg.defaults.permissionMode) === 'bypassPermissions',
          chatMode: true,
          parallelAgents: cfg.code.dynamicWorkflows,
          conversationId: conv.id
        },
        (e: AgentEvent) => {
          if (finished) return
          switch (e.type) {
            case 'text':
              buf += e.content
              schedule()
              break
            case 'thinking':
              thinking += e.content
              thinkingDirty = true
              schedule()
              break
            case 'tool_call':
              upsertTool(e.call)
              break
            case 'permission':
              setInteraction(convId, { permission: e.request })
              break
            case 'question':
              setInteraction(convId, { question: e.request })
              break
            case 'plan':
              setInteraction(convId, { plan: e.request })
              break
            case 'notice':
              pushNotice(convId, e.message)
              break
            case 'subagent_start':
              executions.set(e.id, e.executionId)
              upsertTool({
                id: e.id,
                name: 'Agent',
                input: { description: e.description, subagent_type: e.agentType, __sub: undefined },
                status: 'running',
                startedAt: e.startedAt
              })
              break
            case 'subagent_done': {
              if (!executions.has(e.id) || executions.get(e.id) !== e.executionId) break
              executions.delete(e.id)
              const prev = tools.find((t) => t.id === e.id)
              upsertTool({
                id: e.id,
                name: 'Agent',
                input: { ...prev?.input, __sub: { executionId: e.executionId, status: e.status, reason: e.reason, result: e.result.slice(0, 6000),
                  inputTokens: e.inputTokens, outputTokens: e.outputTokens, toolCount: e.toolCount } },
                status: e.status === 'error' || e.status === 'aborted' || e.reason === 'max_steps' ? 'error' : 'done',
                output: e.result,
                durationMs: e.durationMs
              })
              break
            }
            case 'error':
              finish({ error: e.error })
              break
            case 'done':
              finish({})
              break
            default:
              // usage / step / todos / tasks / mode / nested subagent events: nothing to render in Chat.
              break
          }
        }
      )
      if (token.cancelled) token.cancel?.()
    },
    [mark, generateTitle, getCwd, setInteraction, pushNotice, clearInteractions]
  )

  const stop = useCallback((id: string) => runs.current.get(id)?.stop(), [])
  const isStreaming = useCallback((id: string) => runs.current.has(id), [])
  const stopAll = useCallback(() => Array.from(runs.current.values()).forEach((r) => r.stop()), [])
  useEffect(() => () => Array.from(runs.current.values()).forEach((r) => { r.cancelled = true; r.cancel?.() }), [])

  return { streaming, run, stop, stopAll, isStreaming, interactions, clearInteraction }
}