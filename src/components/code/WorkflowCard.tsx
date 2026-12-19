import { useState } from 'react'
import { Check, ChevronRight, CircleAlert, Square, Workflow as WorkflowIcon } from 'lucide-react'
import { Badge, Button, Spinner } from '../common'
import { Markdown } from '../../lib/markdown'
import type { ToolCall } from '../../lib/types'
import type { SubagentState } from './useAgentRun'
import { AgentCard } from './AgentCard'
import type { ViewLevel } from './ToolLine'
import { fmtDuration, fmtTokens, str } from './util'
import { useT } from '../../lib/i18n/useT'

/** A Workflow tool call rendered like an agent card: phases, nested subagents, live status, stop and result. */
export function WorkflowCard({ call, subs, view, cwd, onStop, onOpenPreview }: { call: ToolCall; subs: SubagentState[]; view: ViewLevel; cwd?: string; onStop?: (id: string) => void; onOpenPreview?: (path: string) => void }) {
  const t = useT()
  const [open, setOpen] = useState<boolean | null>(null)
  const input = call.input || {}
  const wf = (input && typeof (input as any).__wf === 'object' && (input as any).__wf) || {}
  const phases: string[] = Array.isArray(wf.phases) ? wf.phases.filter((p: unknown) => typeof p === 'string') : []
  const background = Boolean(input.run_in_background)
  const toolDone = call.status === 'done' || call.status === 'error' || call.status === 'denied'
  const wfStatus = typeof wf.status === 'string' ? wf.status : ''
  const running = background ? (!wfStatus || wfStatus === 'running') : !toolDone
  const failed = call.status === 'error' || call.status === 'denied' || wfStatus === 'error'
  const stopped = wfStatus === 'stopped'
  const title = str(input.description) || str(input.title) || str(input.name) || t('code.workflow.title')
  const result = background ? (typeof wf.result === 'string' ? wf.result : '') : (typeof wf.result === 'string' && wf.result) || call.output || ''
  const isDone = (s: SubagentState): boolean => s.finished || s.status === 'done' || s.status === 'error' || s.status === 'aborted'
  const total = subs.length
  const doneCount = subs.filter(isDone).length
  const tok = subs.reduce((n, s) => n + (s.inputTokens || 0) + (s.outputTokens || 0), 0)
  const elapsed = background
    ? (typeof wf.endedAt === 'number' ? wf.endedAt - (call.startedAt || Date.now()) : undefined)
    : call.durationMs ?? (toolDone ? undefined : undefined)
  const last = [...subs].reverse().find((s) => !isDone(s)) || [...subs].reverse()[0]
  const canExpand = phases.length > 0 || total > 0 || Boolean(result)
  const expanded = open ?? view === 'verbose'

  // Group subagents by the workflow phase they started in, keeping phase order and any unphased agents last.
  const groups: Array<{ title: string; items: SubagentState[] }> = []
  if (phases.length) {
    for (const p of phases) groups.push({ title: p, items: [] })
    const loose: SubagentState[] = []
    for (const s of subs) {
      const g = s.phase ? groups.find((x) => x.title === s.phase) : undefined
      if (g) g.items.push(s)
      else loose.push(s)
    }
    if (loose.length) groups.push({ title: '', items: loose })
  } else if (subs.length) {
    groups.push({ title: '', items: subs })
  }

  return (
    <div className={'cd-agent cd-workflow' + (running ? ' is-running' : '') + (failed ? ' is-failed' : '') + (expanded ? ' is-open' : '')} data-workflow="1">
      <div className="cd-agent-head">
        <button type="button" className="cd-agent-main" onClick={() => canExpand && setOpen(!expanded)} aria-expanded={canExpand ? expanded : undefined} aria-label={expanded ? t('code.workflow.hide') : t('code.workflow.view')}>
          <span className="cd-agent-icon"><WorkflowIcon size={15} strokeWidth={1.9} /></span>
          <span className="cd-agent-title">
            <span className="cd-agent-desc">{title}</span>
            <span className="cd-agent-meta">
              <span className="cd-chip">{t('code.workflow.title')}</span>
              {background && <Badge variant="accent" size="sm">{t('code.agent.background')}</Badge>}
              {total > 0 && <span>{doneCount}/{total}</span>}
              {elapsed != null && elapsed >= 0 && <span>{fmtDuration(elapsed)}</span>}
              {tok > 0 && <span>{t('code.agent.tokens', { tokens: fmtTokens(tok) })}</span>}
            </span>
          </span>
          <span className="cd-agent-status">
            {running ? <Spinner size={14} /> : failed ? <CircleAlert size={15} className="cd-st-err" /> : stopped ? <Square size={12} className="cd-st-warn" /> : <Check size={15} className="cd-st-ok" />}
            {canExpand && <ChevronRight size={14} className="cd-tl-chev" aria-hidden />}
          </span>
        </button>
        {running && onStop && (
          <Button size="sm" variant="ghost" icon={<Square size={11} fill="currentColor" />} onClick={() => onStop(call.id)} aria-label={t('code.workflow.stop')}>{t('code.agent.stop')}</Button>
        )}
      </div>
      {running && !expanded && (
        <div className="cd-agent-live">
          {phases.length ? phases[phases.length - 1] : ''}{last ? (phases.length ? ' · ' : '') + last.description : (!phases.length ? t('code.agent.starting') : '')}
        </div>
      )}
      {expanded && (
        <div className="cd-agent-body cd-wf-body">
          {groups.map((g, gi) => (
            <div key={gi} className="cd-wf-phase">
              {g.title && (
                <div className="cd-wf-phase-head">
                  <span className="cd-wf-phase-name">{g.title}</span>
                  <span className="cd-wf-phase-count">{g.items.filter(isDone).length}/{g.items.length}</span>
                </div>
              )}
              {g.items.length > 0 ? (
                <div className="cd-wf-agents">
                  {g.items.map((s) => (
                    <AgentCard
                      key={s.id}
                      call={{ id: s.id, name: 'Agent', status: s.finished ? (s.status === 'error' ? 'error' : s.status === 'aborted' ? 'denied' : 'done') : 'running', input: { description: s.description, subagent_type: s.agentType } }}
                      sub={s} view={view} cwd={cwd} onStop={onStop} onOpenPreview={onOpenPreview}
                    />
                  ))}
                </div>
              ) : (g.title ? <div className="cd-muted-line">{t('code.workflow.noAgents')}</div> : null)}
            </div>
          ))}
          {result && !running && (
            <div className="cd-agent-result">
              <div className="cd-agent-result-label">{t('code.agent.result')}</div>
              <div className="cd-prose"><Markdown content={result} /></div>
            </div>
          )}
          {!groups.length && !result && <div className="cd-muted-line">{t('code.agent.starting')}</div>}
        </div>
      )}
    </div>
  )
}
