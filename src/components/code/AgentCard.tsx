import { useState } from 'react'
import { Bot, Brain, Check, ChevronRight, CircleAlert, Compass, GitFork, Map as MapIcon, Square, Wrench, X } from 'lucide-react'
import { Badge, Button, Spinner } from '../common'
import { Markdown } from '../../lib/markdown'
import type { ToolCall } from '../../lib/types'
import type { SubagentState, SubItem } from './useAgentRun'
import { ToolLine, type ViewLevel } from './ToolLine'
import { ToolGroup } from '../chat/ToolGroup'
import { clip, fmtDuration, fmtTokens, str } from './util'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

function typeIcon(t: string) {
  const p = { size: 15, strokeWidth: 1.9 }
  if (t === 'Explore') return <Compass {...p} />
  if (t === 'Plan') return <MapIcon {...p} />
  if (t === 'fork') return <GitFork {...p} />
  if (t === 'general-purpose') return <Bot {...p} />
  return <Wrench {...p} />
}

/** Rebuild a SubagentState from the snapshot stored on the Agent tool call (after reload). */
export function subagentFromSnapshot(id: string, call: ToolCall, s: any): SubagentState {
  return {
    id, agentType: s.agentType || str(call.input?.subagent_type) || 'general-purpose', description: s.description || str(call.input?.description),
    name: s.name, team: s.team, phase: s.phase, model: s.model, background: s.background, startedAt: call.startedAt || 0, status: s.status || 'done', items: s.items || [],
    result: s.result, durationMs: s.durationMs ?? call.durationMs, toolCount: s.toolCount || 0, inputTokens: s.inputTokens, outputTokens: s.outputTokens, cacheReadTokens: s.cacheReadTokens, cacheCreationTokens: s.cacheCreationTokens, finished: true
  }
}

export function subFromCall(call: ToolCall): SubagentState | null {
  const s = (call.input as any)?.__sub
  if (s && typeof s === 'object') return subagentFromSnapshot(call.id, call, { ...s, result: call.output ?? s.result })
  return null
}

function liveFromCall(call: ToolCall): SubagentState {
  const i = call.input || {}
  const done = call.status === 'done' || call.status === 'error' || call.status === 'denied'
  return {
    id: call.id, agentType: str(i.subagent_type) || 'general-purpose', description: str(i.description) || getT()('code.agent.subagent'), name: str(i.name) || undefined,
    model: str(i.model) || undefined, background: !!i.run_in_background, startedAt: call.startedAt || 0,
    status: call.status === 'error' || call.status === 'denied' ? 'error' : done ? 'done' : 'running', items: [], result: call.output, durationMs: call.durationMs, toolCount: 0, finished: done
  }
}

export function NestedTranscript({ items, view, cwd, onOpenPreview }: { items: SubItem[]; view: ViewLevel; cwd?: string; onOpenPreview?: (path: string) => void }) {
  const nodes: React.ReactNode[] = []
  let run: NonNullable<SubItem['call']>[] = []
  const flush = (key: string): void => {
    if (!run.length) return
    const calls = run
    nodes.push(
      <ToolGroup key={key} calls={calls}>
        {calls.map((c, i) => <ToolLine key={c.id + i} call={c} cwd={cwd} view={view} compact onOpenPreview={onOpenPreview} />)}
      </ToolGroup>
    )
    run = []
  }
  items.forEach((it, i) => {
    if (it.kind === 'tool' && it.call) { run.push(it.call); return }
    flush('grp-' + i)
    nodes.push(it.kind === 'thinking'
      ? (view === 'thinking' || view === 'verbose' ? <Thinking key={i} text={it.text || ''} /> : null)
      : <div key={i} className="cd-nested-text cd-prose"><Markdown content={it.text || ''} /></div>)
  })
  flush('grp-end')
  return <div className="cd-nested">{nodes}</div>
}

export function Thinking({ text, defaultOpen = false }: { text: string; defaultOpen?: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(defaultOpen)
  if (!text.trim()) return null
  return (
    <div className={'cd-think' + (open ? ' is-open' : '')}>
      <button type="button" className="cd-think-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Brain size={13} /> <span>{t('code.agent.thinking')}</span>
        {!open && <span className="cd-think-peek">{clip(text.replace(/\s+/g, ' ').trim(), 90)}</span>}
        <ChevronRight size={13} className="cd-tl-chev" />
      </button>
      {open && <div className="cd-think-body">{text}</div>}
    </div>
  )
}

export function AgentCard({ call, sub, view, cwd, onStop, onOpenPreview }: { call: ToolCall; sub?: SubagentState | null; view: ViewLevel; cwd?: string; onStop?: (id: string) => void; onOpenPreview?: (path: string) => void }) {
  const t = useT()
  const s = sub ?? subFromCall(call) ?? liveFromCall(call)
  const [open, setOpen] = useState<boolean | null>(null)
  const expanded = open ?? view === 'verbose'
  const running = !s.finished && (s.status === 'running' || s.status === 'background') && call.status !== 'error'
  const failed = s.status === 'error' || call.status === 'error' || call.status === 'denied'
  const last = [...s.items].reverse().find((i) => i.kind === 'tool')?.call
  const tok = (s.inputTokens || 0) + (s.outputTokens || 0)
  const canExpand = s.items.length > 0 || !!s.result || !!call.output
  const result = s.result ?? call.output
  return (
    <div className={'cd-agent' + (running ? ' is-running' : '') + (failed ? ' is-failed' : '') + (expanded ? ' is-open' : '')} data-agent={s.agentType}>
      <div className="cd-agent-head">
        <button type="button" className="cd-agent-main" onClick={() => canExpand && setOpen(!expanded)} aria-expanded={canExpand ? expanded : undefined}>
          <span className="cd-agent-icon">{typeIcon(s.agentType)}</span>
          <span className="cd-agent-title">
            <span className="cd-agent-desc">{s.description}</span>
            <span className="cd-agent-meta">
              <span className="cd-chip">{s.agentType}</span>
              {s.name && <span className="cd-chip is-soft">@{s.name}</span>}
              {s.team && <span className="cd-chip is-soft">{s.team}</span>}
              {s.phase && <span className="cd-chip is-soft">{s.phase}</span>}
              {s.model && <span className="cd-chip is-soft">{s.model}</span>}
              {s.background && <Badge variant="accent" size="sm">{t('code.agent.background')}</Badge>}
              {s.isolation === 'worktree' && <span className="cd-chip is-soft">{t('code.agent.worktree')}</span>}
              {s.toolCount > 0 && <span>{s.toolCount === 1 ? t('code.agent.toolCall', { count: s.toolCount }) : t('code.agent.toolCalls', { count: s.toolCount })}</span>}
              {s.durationMs != null && <span>{fmtDuration(s.durationMs)}</span>}
              {tok > 0 && <span>{t('code.agent.tokens', { tokens: fmtTokens(tok) })}</span>}
              {s.cacheReadTokens ? <span>{t('code.agent.cached', { tokens: fmtTokens(s.cacheReadTokens) })}</span> : null}
            </span>
          </span>
          <span className="cd-agent-status">
            {running ? <Spinner size={14} /> : failed ? <CircleAlert size={15} className="cd-st-err" /> : s.status === 'aborted' ? <Square size={12} className="cd-st-warn" /> : <Check size={15} className="cd-st-ok" />}
            {canExpand && <ChevronRight size={14} className="cd-tl-chev" aria-hidden />}
          </span>
        </button>
        {running && onStop && (
          <Button size="sm" variant="ghost" icon={<Square size={11} fill="currentColor" />} onClick={() => onStop(s.id)} aria-label={t('code.agent.stopAria', { name: s.description })}>{t('code.agent.stop')}</Button>
        )}
      </div>
      {running && !expanded && last && (
        <div className="cd-agent-live">{str(last.name)} · {clip(str(last.input?.command ?? last.input?.file_path ?? last.input?.pattern ?? last.input?.description ?? ''), 80)}</div>
      )}
      {expanded && (
        <div className="cd-agent-body">
          {s.items.length > 0 ? <NestedTranscript items={s.items} view={view} cwd={cwd} onOpenPreview={onOpenPreview} /> : null}
          {result && (s.finished || !running) && (
            <div className="cd-agent-result">
              <div className="cd-agent-result-label">{t('code.agent.result')}</div>
              <div className="cd-prose"><Markdown content={result} /></div>
            </div>
          )}
          {!s.items.length && !result && <div className="cd-muted-line">{t('code.agent.starting')}</div>}
        </div>
      )}
    </div>
  )
}

export { X }
