// Headless routine execution (electron-free): create a conversation, run the agent, record the outcome.
import fs from 'fs'
import path from 'path'
import type { AgentEvent, AgentRunRequest, Conversation, RoutineInfo } from '../../shared/types'
import type { CoreConfig } from './types'

export interface RoutineRunDeps {
  startRun(req: AgentRunRequest, emit: (e: AgentEvent) => void): Promise<void>
  /** Abort a live run by runId (used when the timeout fires). */
  abortRun?: (runId: string) => void
  /** Give up (and abort) after this many ms; 0/unset = no timeout. */
  timeoutMs?: number
  upsertConversation(conv: Conversation): Promise<Conversation[]>
  notify(title: string, body: string, opts?: { silent?: boolean; bounce?: boolean }): void
  broadcastConversationsChanged(): void
  config(): CoreConfig & { defaults: { providerId: string; model: string }; providers: Record<string, { model: string; baseURL?: string; apiKey?: string }> }
  toolsFor(config: CoreConfig): AgentRunRequest['tools']
  workspaceDir(): string
  uid(): string
}

export async function executeRoutine(routine: RoutineInfo, deps: RoutineRunDeps): Promise<{ conversationId: string; status: 'ok' | 'error'; text: string }> {
  const cfg = deps.config()
  const providerId = routine.providerId || cfg.defaults.providerId
  const model = routine.model || cfg.defaults.model || (cfg.providers[providerId] && cfg.providers[providerId].model) || ''
  const cwd = routine.repoPath || deps.workspaceDir()
  try { fs.mkdirSync(cwd, { recursive: true }) } catch { /* repoPath may be a file-waterfall; agent will surface */ }
  const now = Date.now()
  const conv: Conversation = {
    id: deps.uid(),
    title: routine.title,
    providerId,
    model,
    messages: [{ role: 'user', content: routine.instructions, ts: now }],
    createdAt: now,
    updatedAt: now,
    mode: 'chat'
  }
  await deps.upsertConversation(conv)
  deps.broadcastConversationsChanged()
  let text = ''
  let failure = ''
  const req: AgentRunRequest = {
    runId: 'routine-' + conv.id,
    providerId,
    model,
    messages: conv.messages,
    systemPrompt: '',
    cwd,
    permissionMode: 'auto',
    effort: 'medium',
    baseURL: (cfg.providers[providerId] && cfg.providers[providerId].baseURL) || undefined,
    apiKey: (cfg.providers[providerId] && cfg.providers[providerId].apiKey) || undefined,
    tools: deps.toolsFor(cfg),
    trustedFolders: [],
    bypassPermissions: false,
    chatMode: false
  }
  const timeoutMs = deps.timeoutMs && deps.timeoutMs > 0 ? deps.timeoutMs : 0
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        try { deps.abortRun?.(req.runId) } catch { /* the run may already be gone */ }
      }, timeoutMs)
    }
    await deps.startRun(req, (e) => {
      if (e.type === 'text') text += e.content
      else if (e.type === 'error') failure = e.error
      else if (e.type === 'done' && e.reason === 'error' && !failure) failure = 'Run ended with an error'
    })
    if (timedOut && !failure) failure = `Routine timed out after ${Math.round(timeoutMs / 60000)} minutes`
  } catch (e) {
    failure = timedOut ? `Routine timed out after ${Math.round(timeoutMs / 60000)} minutes` : e instanceof Error ? e.message : String(e)
  } finally {
    if (timer) clearTimeout(timer)
  }
  const status: 'ok' | 'error' = failure ? 'error' : 'ok'
  const finalText = failure ? 'Routine failed: ' + failure : text.trim() || '(routine finished with no reply)'
  conv.messages.push({ role: 'assistant', content: finalText, ts: Date.now() })
  conv.updatedAt = Date.now()
  await deps.upsertConversation(conv)
  deps.broadcastConversationsChanged()
  if (deps.config().scheduledTaskNotify !== false) deps.notify(status === 'ok' ? 'Scheduled task completed: ' + routine.title : 'Scheduled task failed: ' + routine.title, status === 'ok' ? finalText.slice(0, 200) : failure.slice(0, 200), { bounce: status === 'ok' })
  return { conversationId: conv.id, status, text: finalText }
}

export function routinesWorkspaceDir(userDataDir: string): string {
  return path.join(userDataDir, 'routines-workspace')
}
