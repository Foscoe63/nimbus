import { useEffect, useMemo, useState } from 'react'
import { Box, Brain, ChevronRight, FolderOpen, GitBranch, GitPullRequest, Laptop, Plug, Settings2 } from 'lucide-react'
import { Button, Select, Spinner } from '../common'
import { api } from '../../lib/api'
import type { AppConfig, Conversation, McpServerState } from '../../lib/types'
import { FileRow, useGitStatus } from './ChangesPane'
import { PrChip } from './Transcript'
import { TaskList } from './Cards'
import { applyCowork, getAutoCompact, setAutoCompact, type LiveState } from './useAgentRun'
import { basename, connectorsLabel, contextBreakdown, fmtTokens, lastUserText, shortPath, sessionEnv } from './util'
import { useT } from '../../lib/i18n/useT'

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="cd-dsec">
      <div className="cd-dsec-head"><h3>{title}</h3>{action}</div>
      {children}
    </section>
  )
}

function DRow({ icon, children, onClick, trailing, title }: { icon: React.ReactNode; children: React.ReactNode; onClick?: () => void; trailing?: React.ReactNode; title?: string }) {
  const body = (
    <>
      <span className="cd-drow-ico">{icon}</span>
      <span className="cd-drow-text">{children}</span>
      {trailing != null && <span className="cd-drow-trail">{trailing}</span>}
    </>
  )
  return onClick ? <button type="button" className="cd-drow is-btn" onClick={onClick} title={title}>{body}</button> : <div className="cd-drow" title={title}>{body}</div>
}

export function DetailsPane(p: {
  session: Conversation
  config: AppConfig
  live: LiveState
  messages: Conversation['messages']
  cwd: string
  tick: number
  onOpenSettings(page?: string): void
  onOpenChanges(): void
  onPrCreated(url: string): void
}) {
  const t = useT()
  const { session, config, messages, cwd } = p
  const { status, refresh } = useGitStatus(cwd, p.tick)
  const [mcp, setMcp] = useState<McpServerState[] | null>(null)
  const [pr, setPr] = useState<{ busy: boolean; url?: string; error?: string }>({ busy: false })
  const [auto, setAuto] = useState(getAutoCompact())
  useEffect(() => { let d = false; api.mcpList().then((m) => { if (!d) setMcp(m) }).catch(() => { if (!d) setMcp([]) }); return () => { d = true } }, [session.id])

  // ---- context breakdown (estimates) ----
  const mcpTools = (mcp || []).filter((m) => m.status === 'ready').reduce((n, m) => n + m.tools.length, 0)
  const parts = useMemo(() => contextBreakdown(config, messages, session.providerId, session.model, mcpTools), [config, messages, session.providerId, session.model, mcpTools])
  const windowSize = parts.window
  const pct = (n: number): string => (windowSize ? ((n / windowSize) * 100).toFixed(1) + '%' : '—')

  const files = status?.files || []
  const seen = new Set<string>()
  const uniq = files.filter((f) => (seen.has(f.path) ? false : (seen.add(f.path), true)))
  const branch = status?.isRepo ? status.branch : session.branch

  const createPr = async (): Promise<void> => {
    setPr({ busy: true })
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant' && m.content)?.content || ''
    const body = (lastAssistant ? lastAssistant.slice(0, 1500) + '\n\n' : '') + '## Files changed\n' + uniq.map((f) => '- ' + f.path).join('\n') + '\n\n_Created with Nimbus._'
    const title = session.title && session.title !== 'New session' ? session.title : lastUserText(messages).slice(0, 70) || t('code.details.changesFromNimbus')
    try {
      const r = await api.createPullRequest(cwd, title, body, config.code.prAsDraft)
      if (r.url) { setPr({ busy: false, url: r.url }); p.onPrCreated(r.url) }
      else setPr({ busy: false, error: r.error || t('code.details.createPrFailed') })
    } catch (e) { setPr({ busy: false, error: String((e as Error)?.message || e) }) }
    refresh()
  }

  return (
    <div className="cd-details">
      <Section title={t('code.details.environment')}>
        <DRow icon={<Laptop size={15} />} trailing={<Settings2 size={14} />} onClick={() => p.onOpenSettings('code')} title={t('code.details.codeSettings')}>{sessionEnv(session)}</DRow>
        <DRow icon={<FolderOpen size={15} />} onClick={() => cwd && void api.revealPath(cwd)} title={cwd ? t('code.details.revealInFinder', { path: cwd }) : undefined}>
          {basename(cwd) || t('code.details.noFolder')} <span className="cd-muted">· {shortPath(cwd, 26)}</span>
        </DRow>
        <DRow icon={<Box size={15} />} trailing={session.sandboxed ? t('code.details.sandboxCowork') : <span className="cd-muted">{cwd ? t('code.details.folder') : '—'}</span>} title={session.sandboxed ? t('code.details.isolatedSandbox') : cwd}>{t('code.details.workspace')}</DRow>
        {session.sandboxed && (
          <>
            <DRow icon={<FolderOpen size={15} />} title={session.coworkDir}>{session.coworkDir ? <span className="cd-mono-sm">{session.coworkDir}</span> : t('code.details.sandboxFolderNotSet')}</DRow>
            <div className="cd-apply-row"><Button size="sm" variant="primary" disabled={p.live.running || !!p.live.prepping || session.coworkApplied} onClick={() => void applyCowork(session)}>{session.coworkApplied ? t('code.details.changesApplied') : t('code.details.applyChanges')}</Button></div>
          </>
        )}
        {session.worktree && session.worktreePath && (
          <DRow icon={<GitBranch size={15} />} title={session.worktreePath}>{t('code.details.worktree')} <span className="cd-muted">· {basename(session.worktreePath)}</span></DRow>
        )}
        <DRow icon={<GitBranch size={15} />}>{branch || <span className="cd-muted">{t('code.details.noBranch')}</span>}</DRow>
        <DRow icon={<ChevronRight size={15} />} onClick={() => p.onOpenSettings('your-nimbus')} title={t('code.details.editInstructions')}>{t('code.details.instructions')} {config.yourNimbus.instructions.trim() ? '' : <span className="cd-muted">{t('code.details.none')}</span>}</DRow>
        <DRow icon={<Brain size={15} />} onClick={() => p.onOpenSettings('your-nimbus')} trailing={config.yourNimbus.memory.useMemory ? config.yourNimbus.memory.items.length : t('code.details.off')}>{t('code.details.memory')}</DRow>
      </Section>

      {(p.live.todos.length > 0 || p.live.tasks.length > 0) && (
        <Section title={t('code.details.tasks')}><TaskList todos={p.live.todos} tasks={p.live.tasks} defaultOpen /></Section>
      )}

      <Section title={t('code.details.context')}>
        <div className="cd-ctx-head"><strong>{t('code.details.pctUsed', { pct: Math.round((parts.used / windowSize) * 100) })}</strong><span className="cd-muted">≈ {fmtTokens(parts.used)} / {fmtTokens(windowSize)}</span></div>
        <div className="cd-stack" role="img" aria-label={t('code.details.contextUseAria', { pct: Math.round((parts.used / windowSize) * 100) })}>
          {parts.list.map((x) => <span key={x.key} style={{ width: Math.max(0.5, (x.tokens / windowSize) * 100) + '%', background: x.color }} title={x.label} />)}
        </div>
        {(() => {
          const u = session.usage
          const cacheRead = u?.cacheReadTokens || 0
          if (!u || cacheRead <= 0) return null
          const fresh = Math.max(0, u.inputTokens - cacheRead)
          const created = u.cacheCreationTokens || 0
          const pctIn = u.inputTokens > 0 ? Math.round((cacheRead / u.inputTokens) * 100) : 0
          return (
            <p className="cd-hint cd-cache-line" title={t('code.details.cacheTitle', { pct: pctIn }) + (created > 0 ? t('code.details.cacheWritten', { tokens: fmtTokens(created) }) : '')}>
              {t('code.details.cachedNew', { cached: fmtTokens(cacheRead), fresh: fmtTokens(fresh) })}
            </p>
          )
        })()}
        <div className="cd-auto">
          <span>{t('code.details.autoCompactAt')}</span>
          <Select
            variant="plain"
            size="sm"
            aria-label={t('code.details.autoCompactAria')}
            value={auto ? 'auto' : 'off'}
            options={[{ value: 'auto', label: t('code.details.auto') }, { value: 'off', label: t('code.details.off') }]}
            onChange={(v) => { setAuto(v === 'auto'); setAutoCompact(v === 'auto') }}
          />
        </div>
        <p className="cd-hint">{auto ? t('code.details.autoHint', { threshold: config.desktop.compactionThreshold ?? 80 }) : t('code.details.manualHint')}</p>
        <ul className="cd-legend">
          {parts.list.map((x) => (
            <li key={x.key}><i style={{ background: x.color }} /><span>{x.label}</span><em>{fmtTokens(x.tokens)}</em><b>{pct(x.tokens)}</b></li>
          ))}
          <li><i className="is-free" /><span>{t('code.details.freeSpace')}</span><em>{fmtTokens(parts.free)}</em><b>{pct(parts.free)}</b></li>
        </ul>
        <p className="cd-hint">{t('code.details.estimateHint')}</p>
      </Section>

      <Section title={t('code.details.connectors')}>
        <DRow icon={<Plug size={15} />} onClick={() => p.onOpenSettings('plugins')} trailing={mcp == null ? <Spinner size={12} /> : connectorsLabel(mcp)}>
          {t('code.details.connectors')}
        </DRow>
      </Section>

      <Section
        title={t('code.details.changes')}
        action={status?.isRepo ? <Button size="sm" icon={<GitPullRequest size={13} />} loading={pr.busy} onClick={() => void createPr()} disabled={!status?.isRepo} title={config.code.prAsDraft ? t('code.details.draftPrTitle') : t('code.details.prTitle')}>{t('code.details.createPr')}</Button> : undefined}
      >
        {pr.url && <div className="cd-pr-line"><PrChip url={pr.url} /></div>}
        {pr.error && <div className="cd-pr-err" role="alert">{pr.error}</div>}
        {!status?.isRepo && <div className="cd-hint">{status ? t('code.details.notRepo') : t('code.details.loading')}</div>}
        {status?.isRepo && uniq.length === 0 && <div className="cd-hint">{t('code.details.noChanges')}</div>}
        {uniq.slice(0, 8).map((f) => <FileRow key={f.path} f={f} onClick={p.onOpenChanges} />)}
        {uniq.length > 8 && <button type="button" className="cd-linkbtn" onClick={p.onOpenChanges}>{t('code.details.viewAllChanges', { count: uniq.length })}</button>}
      </Section>
    </div>
  )
}
