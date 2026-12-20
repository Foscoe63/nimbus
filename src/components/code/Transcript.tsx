import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ChevronRight, Copy, FileDiff, GitPullRequest, Info, Paperclip, RotateCcw, TriangleAlert, Check, History, Minimize2, Eraser } from 'lucide-react'
import { Badge, Button, IconButton, Spinner } from '../common'
import { Markdown } from '../../lib/markdown'
import type { AppConfig, ChatMessage, Conversation, ToolCall } from '../../lib/types'
import { AgentCard, Thinking, subagentFromSnapshot } from './AgentCard'
import { WorkflowCard } from './WorkflowCard'
import { PermissionCard, PlanCard, QuestionCard } from './Cards'
import { ToolLine, type ViewLevel } from './ToolLine'
import { answerPermission, answerPlan, answerQuestion, stopTask, type LiveState, type SubagentState } from './useAgentRun'
import { canonTool, copyText, fmtDuration, isEditTool, str, toolFilePath } from './util'
import { MaskedMarkdown, MaskedText } from '../mods/Masked'
import { useModMask } from '../mods/useModMask'
import { ModTree } from '../mods/ModTree'
import { ToolGroup } from '../chat/ToolGroup'
import { foldToolOnlyMessages } from '../../lib/segments'
import { parseAntArtifacts } from '../../lib/antArtifact'
import { useT } from '../../lib/i18n/useT'

function stripArtifactBlocks(text: string): string {
  if (!text.includes('<antArtifact')) return text
  return parseAntArtifacts(text)
    .map((s) => s.kind === 'text' ? s.text : '\n\n*[artifact: ' + s.artifact.title + ']*\n\n')
    .join('')
}

const PR_RE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g

function prUrlsOf(m: ChatMessage): string[] {
  const out: string[] = []
  for (const c of m.toolCalls || []) {
    if (c.status !== 'done' || canonTool(c.name) !== 'Bash') continue
    if (!/gh\s+pr|git\s+push/.test(str(c.input?.command))) continue
    for (const u of (c.output || '').match(PR_RE) || []) if (!out.includes(u)) out.push(u)
  }
  return out
}

export function linkAgents(messages: ChatMessage[], subs: Record<string, SubagentState>): { byCall: Record<string, SubagentState>; byWorkflow: Record<string, SubagentState[]>; orphans: SubagentState[] } {
  const all = Object.values(subs)
  const used = new Set<string>()
  const byCall: Record<string, SubagentState> = {}
  const byWorkflow: Record<string, SubagentState[]> = {}
  const calls: ToolCall[] = []
  for (const m of messages) for (const c of m.toolCalls || []) {
    const nm = canonTool(c.name)
    if (nm === 'Agent' || nm === 'Workflow') calls.push(c)
  }
  const agentCalls = calls.filter((c) => canonTool(c.name) === 'Agent')
  for (const c of agentCalls) {
    const s = subs[c.id] || all.find((x) => x.parentId === c.id)
    if (s) { byCall[c.id] = s; used.add(s.id) }
  }
  for (const c of agentCalls) {
    if (byCall[c.id] || (c.input as any)?.__sub) continue
    const s = all.find((x) => !used.has(x.id) && x.description === str(c.input?.description))
    if (s) { byCall[c.id] = s; used.add(s.id) }
  }
  for (const c of calls) {
    if (canonTool(c.name) !== 'Workflow') continue
    const list: SubagentState[] = []
    for (const s of all) {
      if (s.callId === c.id) { list.push(s); used.add(s.id) }
    }
    for (const s of all) {
      if (!used.has(s.id) && s.parentId === c.id) { list.push(s); used.add(s.id) }
    }
    const persisted = (c.input && typeof (c.input as any).__subs === 'object' && (c.input as any).__subs) || {}
    for (const [id, snap] of Object.entries(persisted)) {
      if (subs[id] || !snap || typeof snap !== 'object') continue
      list.push(subagentFromSnapshot(id, c, snap))
    }
    byWorkflow[c.id] = list.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0))
  }
  return { byCall, byWorkflow, orphans: all.filter((s) => !used.has(s.id) && !s.finished) }
}

interface MsgProps {
  m: ChatMessage
  view: ViewLevel
  cwd?: string
  agentSubs?: Record<string, SubagentState>
  agentWf?: Record<string, SubagentState[]>
  streaming: boolean
  onStopTask(id: string): void
  onOpenPreview?(path: string): void
}

function Attach({ m }: { m: ChatMessage }) {
  if (!m.attachments?.length) return null
  return (
    <div className="cd-attach-row">
      {m.attachments.map((a, i) =>
        a.kind === 'image' ? <img key={i} className="cd-attach-img" src={a.data} alt={a.name} /> : (
          <span key={i} className="cd-attach-chip" title={a.path || a.name}><Paperclip size={12} />{a.name}</span>
        )
      )}
    </div>
  )
}

function CopyBtn({ text }: { text: string }) {
  const t = useT()
  const [done, setDone] = useState(false)
  return (
    <IconButton label={done ? t('code.transcript.copied') : t('code.transcript.copy')} icon={done ? <Check size={14} /> : <Copy size={14} />} onClick={() => { copyText(text); setDone(true); setTimeout(() => setDone(false), 1400) }} tooltipSide="top" />
  )
}

const MessageView = memo(function MessageView({ m, view, cwd, agentSubs, agentWf, streaming, onStopTask, onOpenPreview }: MsgProps) {
  useT()
  if (m.role === 'user') {
    if ((m.id || '').startsWith('side-note:')) {
      const plain = (m.content || '').replace(/^<side-sessions-event>\s*/, '').replace(/\s*<\/side-sessions-event>$/, '')
      return <div className="cd-notice cd-side-note"><Info size={13} /><MaskedText component="CommandOutput" text={plain} modProps={{ command: '', args: '', isErrored: false }} /></div>
    }
    const cmd = (m.id || '').startsWith('cmd:') ? (m.id || '').split(':')[1] : ''
    return (
      <div className="cd-msg cd-user">
        <div className="cd-bubble">
          {cmd && <span className="cd-cmd-chip">{cmd}</span>}
          <Attach m={m} />
          {m.content && <div className="cd-user-text"><MaskedText component="UserMessage" text={m.content} /></div>}
        </div>
        <div className="cd-msg-actions"><CopyBtn text={m.content} /></div>
      </div>
    )
  }
  if (m.role === 'system') return <SystemLine m={m} />
  if (m.role !== 'assistant') return null
  const calls = m.toolCalls || []
  const prs = prUrlsOf(m)
  const showThink = (view === 'thinking' || view === 'verbose') && !!m.thinking
  const renderCalls = (cs: typeof calls): React.ReactNode => (
    <div className="cd-tools">
      {cs.map((c) => {
        const nm = canonTool(c.name)
        if (nm === 'Agent') return <AgentCard key={c.id} call={c} sub={agentSubs?.[c.id]} view={view} cwd={cwd} onStop={onStopTask} onOpenPreview={onOpenPreview} />
        if (nm === 'Workflow') return <WorkflowCard key={c.id} call={c} subs={agentWf?.[c.id] || []} view={view} cwd={cwd} onStop={onStopTask} onOpenPreview={onOpenPreview} />
        return <ToolLine key={c.id} call={c} cwd={cwd} view={view} onOpenPreview={onOpenPreview} />
      })}
    </div>
  )
  return (
    <div className="cd-msg cd-assistant">
      {showThink && <Thinking text={m.thinking!} defaultOpen={view === 'verbose'} />}
      {m.segments && m.segments.length > 0 ? (
        <>
          {m.segments.map((s, si) =>
            s.kind === 'text' ? (
              s.text.trim() ? <MaskedMarkdown key={si} component="AssistantMessage" text={stripArtifactBlocks(s.text)} enabled={!streaming} className="cd-prose cd-response" /> : null
            ) : (
              <ToolGroup key={si} calls={s.calls} defaultOpen={view === 'verbose'}>{renderCalls(s.calls)}</ToolGroup>
            )
          )}
        </>
      ) : (
        <>
          {m.content && (
            <MaskedMarkdown component="AssistantMessage" text={stripArtifactBlocks(m.content)} enabled={!streaming} className="cd-prose cd-response" />
          )}
          {calls.length > 0 && (
            <ToolGroup calls={calls} defaultOpen={view === 'verbose'}>{renderCalls(calls)}</ToolGroup>
          )}
        </>
      )}
      {prs.map((u) => <PrChip key={u} url={u} />)}
      {m.content && !streaming && (
        <div className="cd-msg-actions"><CopyBtn text={m.content} /></div>
      )}
    </div>
  )
})

export function PrChip({ url }: { url: string }) {
  const n = /\/pull\/(\d+)/.exec(url)?.[1]
  return (
    <a className="cd-pr" href={url} onClick={(e) => { e.preventDefault(); void window.nimbus.openExternal(url) }} title={url}>
      <GitPullRequest size={14} />#{n ?? 'PR'} <span className="cd-pr-url">{url.replace('https://github.com/', '')}</span>
    </a>
  )
}

function SystemLine({ m }: { m: ChatMessage }) {
  const t = useT()
  const id = m.id || ''
  const [open, setOpen] = useState(false)
  if (id.startsWith('clear:')) return <div className="cd-divider"><Eraser size={12} /> {t('code.transcript.contextCleared')}</div>
  if (id.startsWith('compact:'))
    return (
      <div className="cd-divider-wrap">
        <button type="button" className="cd-divider is-btn" onClick={() => setOpen(!open)} aria-expanded={open}><Minimize2 size={12} /> {t('code.transcript.compacted')} <ChevronRight size={12} className="cd-tl-chev" /></button>
        {open && <div className="cd-compact-body cd-prose"><Markdown content={m.content} /></div>}
      </div>
    )
  if (id.startsWith('rewind:')) return <div className="cd-divider"><History size={12} /> {m.content}</div>
  if (id.startsWith('pr:')) return <PrChip url={m.content} />
  if (id.startsWith('error:')) return null // rendered by the Transcript (with retry) when last
  const warn = id.startsWith('notice:warn:')
  return (
    <div className={'cd-notice' + (warn ? ' is-warn' : '')}>
      {warn ? <TriangleAlert size={13} /> : <Info size={13} />}
      <MaskedText component="CommandOutput" text={m.content} modProps={{ command: '', args: '', isErrored: warn }} />
    </div>
  )
}

function Elapsed({ since }: { since: number | null }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  return <>{since ? fmtDuration(Date.now() - since) : ''}</>
}

export interface TranscriptProps {
  session: Conversation
  messages: ChatMessage[]
  live: LiveState
  view: ViewLevel
  config: AppConfig
  cwd: string
  onViewChanges(): void
  onRetry(): void
  onOpenPreview?(path: string): void
  header?: ReactNode
}

const PAGE = 120

function ErrorCard({ text, onRetry }: { text: string; onRetry(): void }) {
  const t = useT()
  const { mask, refresh } = useModMask('CommandOutput', text ? { text, command: '', args: '', isErrored: true } : null)
  return (
    <div className="cd-card cd-error" role="alert">
      <div className="cd-card-head"><span className="cd-card-icon is-danger"><TriangleAlert size={16} /></span><div className="cd-card-title">{t('code.transcript.somethingWrong')}</div></div>
      {mask.kind === 'tree'
        ? <ModTree node={mask.tree} ctx={{ component: 'CommandOutput', requestId: 'msg' }} onAfter={refresh} />
        : <pre className="cd-perm-sum">{mask.kind === 'text' ? mask.text : text}</pre>}
      <div className="cd-card-actions"><Button size="sm" icon={<RotateCcw size={13} />} onClick={onRetry}>{t('code.transcript.retry')}</Button></div>
    </div>
  )
}

export function Transcript({ session, messages, live, view, config, cwd, onViewChanges, onRetry, onOpenPreview }: TranscriptProps) {
  const t = useT()
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => { setLimit(PAGE); stick.current = true; setAway(false) }, [session.id])

  const { byCall, byWorkflow, orphans } = useMemo(() => linkAgents(messages, live.subagents), [messages, live.subagents])
  const start = Math.max(0, messages.length - limit)
  const visible = foldToolOnlyMessages(messages.slice(start))

  const onScroll = (): void => {
    const el = scroller.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    stick.current = near
    setAway(!near)
  }
  const toBottom = (smooth = false): void => {
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }
  const last = messages[messages.length - 1]
  useLayoutEffect(() => {
    if (config.appearance.scrollToBottomOnSend && last?.role === 'user') stick.current = true
    if (stick.current) toBottom()
  }, [messages, live.permissions.length, live.question, live.plan, live.running, live.subagents, config.appearance.scrollToBottomOnSend, last])

  const stop = (id: string): void => stopTask(session.id, id)

  // group-end banners (View changes)
  const nodes: ReactNode[] = []
  let edited = new Set<string>()
  let bashed = false
  const flushBanner = (key: string): void => {
    if (edited.size > 0 || bashed) {
      nodes.push(<ChangesBanner key={'b' + key} count={edited.size} onClick={onViewChanges} />)
    }
    edited = new Set(); bashed = false
  }
  visible.forEach((m, vi) => {
    const idx = start + vi
    if (m.role === 'user') flushBanner(String(idx))
    if (m.role === 'assistant') {
      for (const c of m.toolCalls || []) {
        if (isEditTool(c.name) && c.status === 'done') edited.add(toolFilePath(c))
        else if (canonTool(c.name) === 'Bash' && c.status === 'done' && /\b(git (apply|checkout|restore|stash)|sed -i|mv |rm |cp |tee|>>?\s)/.test(str(c.input?.command))) bashed = true
      }
    }
    const isErr = m.role === 'system' && (m.id || '').startsWith('error:')
    if (isErr) {
      if (idx === messages.length - 1 && !live.running) {
        nodes.push(<ErrorCard key={m.id || idx} text={m.content} onRetry={onRetry} />)
      } else {
        nodes.push(<div key={m.id || idx} className="cd-notice is-warn"><TriangleAlert size={13} /><MaskedText component="CommandOutput" text={m.content} modProps={{ command: '', args: '', isErrored: true }} /></div>)
      }
      return
    }
    const hasAgents = (m.toolCalls || []).some((c) => { const nm = canonTool(c.name); return nm === 'Agent' || nm === 'Workflow' })
    const isLastAssistant = m.role === 'assistant' && idx === messages.length - 1
    nodes.push(
      <MessageView
        key={m.id || idx}
        m={m}
        view={view}
        cwd={cwd}
        agentSubs={hasAgents ? byCall : undefined}
        agentWf={hasAgents ? byWorkflow : undefined}
        streaming={live.running && isLastAssistant}
        onStopTask={stop}
        onOpenPreview={onOpenPreview}
      />
    )
  })
  if (!live.running) flushBanner('end')
  else if (edited.size > 0) nodes.push(<ChangesBanner key="bl" count={edited.size} onClick={onViewChanges} live />)

  return (
    <div className="cd-transcript-wrap">
      <div className="cd-transcript" ref={scroller} onScroll={onScroll} role="log" aria-live="off" aria-label={t('code.transcript.sessionAria')}>
        <div className="cd-transcript-inner">
          {start > 0 && (
            <button type="button" className="cd-more cd-more-top" onClick={() => setLimit((l) => l + PAGE)}>{t('code.transcript.showEarlier', { count: Math.min(PAGE, start), hidden: start })}</button>
          )}
          {nodes.map((n, i) => <Fragment key={i}>{n}</Fragment>)}
          {orphans.length > 0 && (
            <div className="cd-tools cd-orphans">
              {orphans.map((s) => (
                <AgentCard
                  key={s.id}
                  call={{ id: s.id, name: 'Agent', status: 'running', input: { description: s.description, subagent_type: s.agentType } }}
                  sub={s} view={view} cwd={cwd} onStop={stop} onOpenPreview={onOpenPreview}
                />
              ))}
            </div>
          )}
          {live.permissions.map((p, i) => <PermissionCard key={p.id} req={p} autoFocus={i === 0} onAnswer={(d) => answerPermission(session.id, p.id, d)} />)}
          {live.question && <QuestionCard key={live.question.id} req={live.question} onSubmit={(a) => answerQuestion(session.id, live.question!.id, a)} />}
          {live.plan && <PlanCard key={live.plan.id} req={live.plan} onDecide={(d, fb) => answerPlan(session.id, live.plan!.id, d, fb)} />}
          {(live.running || live.prepping) && !live.permissions.length && !live.question && !live.plan && (
            <div className="cd-working" role="status">
              <Spinner size={14} />
              <span>{live.prepping || (live.planMode ? t('code.transcript.planning') : t('code.transcript.working'))}{live.stepLabel ? ' · ' + live.stepLabel : ''}</span>
              {live.running && <span className="cd-working-time"><Elapsed since={live.startedAt} /></span>}
            </div>
          )}
          {messages.length === 0 && !live.running && <div className="cd-muted-line cd-empty-t">{t('code.transcript.empty')}</div>}
        </div>
      </div>
      {away && (
        <button type="button" className="cd-jump" onClick={() => { stick.current = true; toBottom(true); setAway(false) }} aria-label={t('code.transcript.scrollToLatest')}>
          <ArrowDown size={15} />
        </button>
      )}
    </div>
  )
}

function ChangesBanner({ count, onClick, live }: { count: number; onClick(): void; live?: boolean }) {
  const t = useT()
  return (
    <button type="button" className="cd-banner" onClick={onClick}>
      <FileDiff size={15} />
      <span className="cd-banner-title">{t('code.transcript.viewChanges')}</span>
      <span className="cd-banner-sub">
        {count > 0 ? (live
          ? (count === 1 ? t('code.transcript.fileSoFar', { count }) : t('code.transcript.filesSoFar', { count }))
          : (count === 1 ? t('code.transcript.fileChanged', { count }) : t('code.transcript.filesChanged', { count }))) : ''}
        {t('code.transcript.someChanges')}
      </span>
      <ChevronRight size={14} />
    </button>
  )
}

export { Badge }
