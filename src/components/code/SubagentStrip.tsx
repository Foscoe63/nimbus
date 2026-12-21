import { useEffect, useId, useState } from 'react'
import { ArrowRight, Check, ChevronDown, ChevronRight, Circle, MessageSquare, Network, Square, TriangleAlert } from 'lucide-react'
import type { TaskItem } from '../../lib/types'
import { api } from '../../lib/api'
import { fmtDuration, fmtTokens } from './util'
import { Button, IconButton, Spinner, toast } from '../common'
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

export function usd(value: number): string {
  return value > 0 && value < 0.0001 ? '<$0.0001' : '$' + value.toFixed(value < 0.01 ? 4 : 2)
}

function WorkerMessage({ runId, id, name }: { runId: string; id: string; name: string }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const label = t('code.team.message', { name })
  async function send() {
    if (!draft.trim() || busy) return
    setBusy(true)
    try {
      await api.sendToAgent(runId, id, draft.trim())
      setDraft('')
      setOpen(false)
    } catch (e) {
      toast({ title: t('code.tool.failed'), body: String(e), kind: 'error' })
    } finally { setBusy(false) }
  }
  return <>
    <IconButton size="sm" label={label} icon={<MessageSquare size={13} />} active={open} onClick={() => setOpen(!open)} />
    {open && <form className="cd-team-message" onSubmit={(e) => { e.preventDefault(); void send() }}>
      <input autoFocus aria-label={label} placeholder={label} value={draft} disabled={busy} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false) } }} />
      <Button type="submit" variant="primary" size="sm" disabled={!draft.trim()} loading={busy}>{t('code.composer.send')}</Button>
    </form>}
  </>
}

interface StripProps {
  subs: Record<string, SubagentState>
  tasks?: TaskItem[]
  costUsd?: number
  runId?: string | null
  onStop(id: string): void
}

export function SubagentStrip({ subs, tasks = [], costUsd, runId, onStop }: StripProps) {
  const t = useT()
  const agents = Object.values(subs).sort((a, b) => a.startedAt - b.startedAt)
  const active = agents.filter((s) => !s.finished)
  const stoppable = active.filter(canStopAgent)
  const visible = tasks.filter((task) => task.status !== 'deleted')
  const complete = visible.filter((task) => task.status === 'completed').length
  const warning = agents.some((s) => s.status === 'error' || s.reason === 'max_steps') || visible.some((task) => task.failure)
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const [now, setNow] = useState(Date.now())
  const open = expanded ?? (!!active.length || complete < visible.length || warning)
  const uid = useId()
  useEffect(() => { if (runId) setExpanded(null) }, [runId])
  useEffect(() => {
    if (!active.length || !open) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active.length, open])
  if (!agents.length && !visible.length) return costUsd == null ? null :
    <div className="cd-team-meta">{t('code.team.cost')} · {usd(costUsd)}</div>

  const byId = new Map(visible.map((task) => [task.id, task]))
  const assignments = new Map<string, TaskItem[]>()
  for (const task of visible) {
    if (!task.agentId) continue
    const list = assignments.get(task.agentId) ?? []
    list.push(task)
    assignments.set(task.agentId, list)
  }
  const dependencies = new Map(visible.map((task) => [task.id, new Set(task.blockedBy)]))
  for (const task of visible) for (const id of task.blocks || []) dependencies.get(id)?.add(task.id)

  function taskRow(task: TaskItem) {
    const text = task.status === 'in_progress' && task.activeForm || task.subject
    const from = [...(dependencies.get(task.id) || [])]
    return (
      <li key={'task-' + task.id} id={uid + task.id} tabIndex={-1} className="cd-team-node">
        <div className="cd-team-line">
          {task.failure ? <TriangleAlert size={13} className="cd-st-err" /> : task.status === 'completed' ? <Check size={13} className="cd-st-ok" />
            : task.status === 'in_progress' ? <Spinner size={12} /> : <Circle size={11} />}
          <strong>#{task.id}</strong>
          <span className="cd-team-desc" title={task.subject}>{text}</span>
          {task.owner && <span>@{task.owner}</span>}
        </div>
        {!!from.length && <div className="cd-team-edges" aria-label={t('code.tasks.blockedBy', { ids: from.join(', ') })}>
          {from.map((id) => <button key={id} type="button" disabled={!dependencies.has(id)} title={byId.get(id)?.subject}
            onClick={() => document.getElementById(uid + id)?.focus()}>#{id}</button>)}
          <ArrowRight size={12} />#{task.id}
        </div>}
        {task.failure && <div className="cd-team-failure">{task.failure}</div>}
      </li>
    )
  }

  const children = new Map<string, SubagentState[]>()
  for (const s of agents) {
    if (!s.parentId || !subs[s.parentId]) continue
    const list = children.get(s.parentId) ?? []
    list.push(s)
    children.set(s.parentId, list)
  }
  const seen = new Set<string>()
  function branch(s: SubagentState): React.ReactNode {
    if (seen.has(s.id)) return null
    seen.add(s.id)
    const name = s.name || s.agentType
    const partial = s.reason === 'max_steps'
    const stopped = s.status === 'aborted' || s.reason === 'aborted'
    const failed = s.status === 'error' && !partial && !stopped
    const status = !s.finished ? stageLabel(t, s.stage) : partial ? t('code.agent.stepLimit') : stopped ? t('plugins.status.stopped') : failed ? t('code.tool.failed') : t('code.tool.done')
    const assigned = assignments.get(s.id) || []
    const nested = children.get(s.id) || []
    return (
      <li key={s.executionId || s.id} className="cd-team-node" data-agent-id={s.id} data-execution-id={s.executionId} data-stage={s.stage}>
        <div className="cd-team-line" title={agentDiagnostics(s)}>
          {!s.finished ? <Spinner size={12} /> : failed || partial ? <TriangleAlert size={13} className={failed ? 'cd-st-err' : 'cd-st-warn'} />
            : stopped ? <Square size={11} /> : <Check size={13} className="cd-st-ok" />}
          <strong>{name}</strong>
          <span className="cd-team-desc" title={s.description}>{s.description}</span>
          {canStopAgent(s) && runId && s.acceptsMessages && <WorkerMessage runId={runId} id={s.id} name={name} />}
          {canStopAgent(s) && <IconButton label={t('code.subagent.stopAria', { name })} size="sm" icon={<Square size={11} />} onClick={() => onStop(s.id)} />}
        </div>
        <div className="cd-team-meta">
          <span className={failed ? 'cd-st-err' : ''}>{s.resumed && t('code.agent.resumed') + ' · '}{status}</span>
          <span>{t(s.toolCount === 1 ? 'code.subagent.toolCount' : 'code.subagent.toolsCount', { count: s.toolCount })}</span>
          {!s.finished ? <span>{secs(s.startedAt, now)}</span> : s.durationMs != null && <span>{fmtDuration(s.durationMs)}</span>}
          {(s.inputTokens != null || s.outputTokens != null) && <span>{t('code.agent.tokens', { tokens: fmtTokens((s.inputTokens || 0) + (s.outputTokens || 0)) })}</span>}
          {s.quality != null && <span>{t('code.team.quality', { score: s.quality })}</span>}
          {s.costUsd != null && <span title={t('code.team.cost')}>{usd(s.costUsd)}</span>}
        </div>
        {failed && s.result && <div className="cd-team-failure" title={s.result}>{s.result}</div>}
        {(assigned.length > 0 || nested.length > 0) && <ul>{assigned.map(taskRow)}{nested.map(branch)}</ul>}
      </li>
    )
  }
  // Walk roots first, then any disconnected cycles; each worker is drawn once.
  return (
    <section className="cd-tasks cd-team-graph" aria-label={t('code.team.graph')}>
      <div className="cd-team-summary">
        <button type="button" className="cd-tasks-head" aria-expanded={open} onClick={() => setExpanded(!open)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Network size={14} />
          {agents.length > 0 && <span>{t('code.team.agents')} {agents.length - active.length}/{agents.length}</span>}
          {visible.length > 0 && <span>{t('code.tasks.title')} {complete}/{visible.length}</span>}
          {warning && <TriangleAlert size={13} className="cd-st-warn" />}
          {costUsd != null && <span title={t('code.team.cost')}>{usd(costUsd)}</span>}
        </button>
        {stoppable.length > 1 && <Button size="sm" variant="ghost" icon={<Square size={11} />} onClick={() => stoppable.forEach((s) => onStop(s.id))}>{t('code.subagent.stopAll')}</Button>}
      </div>
      {open && <ul className="cd-team-tree">
        {agents.filter((s) => !s.parentId || !subs[s.parentId]).map(branch)}
        {agents.filter((s) => !seen.has(s.id)).map(branch)}
        {visible.filter((task) => !task.agentId || !subs[task.agentId]).map(taskRow)}
      </ul>}
    </section>
  )
}
