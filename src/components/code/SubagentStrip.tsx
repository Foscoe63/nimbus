import { useEffect, useState } from 'react'
import { Bot, Square, TriangleAlert } from 'lucide-react'
import { IconButton, Spinner } from '../common'
import type { SubagentState } from './useAgentRun'
import type { TFunction } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export function stageLabel(t: TFunction, stage: SubagentState['stage']): string {
  if (stage === 'queued') return t('code.composer.queued')
  if (stage === 'finalizing') return t('code.agent.finalizing')
  return t('code.tool.running')
}

export function canStopAgent(s: SubagentState): boolean {
  return !s.finished && s.stage !== 'finalizing' && (s.status === 'running' || s.status === 'background')
}

export function agentDiagnostics(s: SubagentState): string {
  return [s.description, s.id, s.executionId !== s.id && s.executionId].filter(Boolean).join('\n')
}

/** A subagent counts as active until it finishes; background agents stay listed while running. */
export function activeSubagents(subs: Record<string, SubagentState>): SubagentState[] {
  return Object.values(subs).filter((s) => !s.finished).sort((a, b) => a.startedAt - b.startedAt)
}

/** Agents that ended in an error since the last run started; shown until dismissed by the next run. */
export function failedSubagents(subs: Record<string, SubagentState>): SubagentState[] {
  return Object.values(subs).filter((s) => s.finished && s.status === 'error' && s.reason !== 'max_steps')
}

function secs(since: number, now: number): string {
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's'
}

/** Compact "running work" strip above the composer: live subagents with elapsed time and a stop button. */
export function SubagentStrip({ subs, onStop }: { subs: Record<string, SubagentState>; onStop(id: string): void }) {
  const t = useT()
  const active = activeSubagents(subs)
  const stoppable = active.filter(canStopAgent)
  const failed = failedSubagents(subs)
  const partial = Object.values(subs).filter((s) => s.finished && s.reason === 'max_steps')
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active.length) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active.length])
  if (!active.length && !failed.length && !partial.length) return null
  return (
    <div className="cd-substrip" role="status" aria-label={t('code.subagent.runningAria')}>
      {active.map((s) => (
        <span key={s.executionId || s.id} className="cd-subchip" title={agentDiagnostics(s)} data-execution-id={s.executionId} data-stage={s.stage}>
          <Spinner size={11} />
          <Bot size={12} />
          <span className="cd-subchip-name">{s.name || s.agentType}</span>
          <span>{s.resumed && t('code.agent.resumed') + ' · '}{stageLabel(t, s.stage)}</span>
          <span className="cd-subchip-desc">{s.description}</span>
          <span className="cd-subchip-time">{s.toolCount === 1 ? t('code.subagent.toolCount', { count: s.toolCount }) : t('code.subagent.toolsCount', { count: s.toolCount })} · {secs(s.startedAt, now)}</span>
          {canStopAgent(s) && <IconButton label={t('code.subagent.stopAria', { name: s.name || s.agentType })} size="sm" icon={<Square size={11} />} onClick={() => onStop(s.id)} />}
        </span>
      ))}
      {partial.map((s) => (
        <span key={s.executionId || s.id} className="cd-subchip" title={agentDiagnostics(s)} data-execution-id={s.executionId}>
          <TriangleAlert size={12} className="cd-st-warn" />
          <span className="cd-subchip-name">{s.name || s.agentType}</span>
          <span>{t('code.agent.stepLimit')}</span>
          <span className="cd-subchip-desc">{s.description}</span>
        </span>
      ))}
      {failed.map((s) => (
        <span key={s.executionId || s.id} className="cd-subchip is-failed" title={agentDiagnostics(s) + '\n' + (s.result || t('code.subagent.failedTitle'))} data-execution-id={s.executionId}>
          <TriangleAlert size={12} />
          <span className="cd-subchip-name">{s.name || s.agentType}</span>
          <span className="cd-subchip-desc">{t('code.subagent.failedDesc', { description: s.description })}</span>
        </span>
      ))}
      {stoppable.length > 1 && (
        <button type="button" className="cd-subchip cd-subchip-action" onClick={() => stoppable.forEach((s) => onStop(s.id))}>
          <Square size={11} />
          <span>{t('code.subagent.stopAll')}</span>
        </button>
      )}
    </div>
  )
}
