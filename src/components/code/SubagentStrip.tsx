import { useEffect, useState } from 'react'
import { Bot, Square, TriangleAlert } from 'lucide-react'
import { IconButton, Spinner } from '../common'
import type { SubagentState } from './useAgentRun'
import { useT } from '../../lib/i18n/useT'

/** A subagent counts as active until it finishes; background agents stay listed while running. */
export function activeSubagents(subs: Record<string, SubagentState>): SubagentState[] {
  return Object.values(subs).filter((s) => !s.finished).sort((a, b) => a.startedAt - b.startedAt)
}

/** Agents that ended in an error since the last run started; shown until dismissed by the next run. */
export function failedSubagents(subs: Record<string, SubagentState>): SubagentState[] {
  return Object.values(subs).filter((s) => s.finished && s.status === 'error')
}

function secs(since: number, now: number): string {
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's'
}

/** Compact "running work" strip above the composer: live subagents with elapsed time and a stop button. */
export function SubagentStrip({ subs, onStop }: { subs: Record<string, SubagentState>; onStop(id: string): void }) {
  const t = useT()
  const active = activeSubagents(subs)
  const failed = failedSubagents(subs)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active.length) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active.length])
  if (!active.length && !failed.length) return null
  return (
    <div className="cd-substrip" role="status" aria-label={t('code.subagent.runningAria')}>
      {active.map((s) => (
        <span key={s.id} className="cd-subchip" title={s.description}>
          <Spinner size={11} />
          <Bot size={12} />
          <span className="cd-subchip-name">{s.name || s.agentType}</span>
          <span className="cd-subchip-desc">{s.description}</span>
          <span className="cd-subchip-time">{s.toolCount === 1 ? t('code.subagent.toolCount', { count: s.toolCount }) : t('code.subagent.toolsCount', { count: s.toolCount })} · {secs(s.startedAt, now)}</span>
          <IconButton label={t('code.subagent.stopAria', { name: s.name || s.agentType })} size="sm" icon={<Square size={11} />} onClick={() => onStop(s.id)} />
        </span>
      ))}
      {failed.map((s) => (
        <span key={s.id} className="cd-subchip is-failed" title={s.result || t('code.subagent.failedTitle')}>
          <TriangleAlert size={12} />
          <span className="cd-subchip-name">{s.name || s.agentType}</span>
          <span className="cd-subchip-desc">{t('code.subagent.failedDesc', { description: s.description })}</span>
        </span>
      ))}
      {active.length > 1 && (
        <button type="button" className="cd-subchip cd-subchip-action" onClick={() => active.forEach((s) => onStop(s.id))}>
          <Square size={11} />
          <span>{t('code.subagent.stopAll')}</span>
        </button>
      )}
    </div>
  )
}
