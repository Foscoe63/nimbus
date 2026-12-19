import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button, Card, EmptyState, ProgressBar, Section, Spinner, formatCompactNumber, formatPercent, formatRelativeTime } from '../../common'
import { api } from '../../../lib/api'
import { providerInfo } from '../../../lib/providers'
import type { Conversation } from '../../../lib/types'
import { Gate, Notice, errMsg, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'
import { getT } from '../../../lib/i18n'

interface Tok { input: number; output: number }
const add = (a: Tok, b: Tok): Tok => ({ input: a.input + b.input, output: a.output + b.output })
const tot = (t: Tok) => t.input + t.output
const ZERO: Tok = { input: 0, output: 0 }

/** Roughly four characters per token when the server did not report usage. */
function estimateMessage(m: Conversation['messages'][number]): Tok {
  const chars = (m.content?.length ?? 0) + (m.thinking?.length ?? 0) + (m.toolCalls ? JSON.stringify(m.toolCalls.map((t) => t.input)).length : 0)
  const n = Math.ceil(chars / 4)
  return m.role === 'assistant' ? { input: 0, output: n } : { input: n, output: 0 }
}

function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export interface UsageStats {
  today: Tok
  week: Tok
  month: Tok
  all: Tok
  days: { start: number; tokens: number }[]
  models: { key: string; provider: string; model: string; convs: number; tokens: Tok; last: number }[]
  largest: { id: string; title: string; provider: string; model: string; tokens: number; updatedAt: number; mode: string; reported: boolean }[]
  estimated: boolean
}

export function computeUsage(convs: Conversation[], now = Date.now()): UsageStats {
  const today0 = startOfDay(now)
  const DAY = 86400000
  const days = Array.from({ length: 7 }, (_, i) => ({ start: today0 - (6 - i) * DAY, tokens: 0 }))
  let today = ZERO, week = ZERO, month = ZERO, all = ZERO
  let estimated = false
  const models = new Map<string, UsageStats['models'][number]>()
  const largest: UsageStats['largest'] = []
  const put = (ts: number, t: Tok) => {
    all = add(all, t)
    if (ts >= today0) today = add(today, t)
    if (ts >= today0 - 6 * DAY) {
      week = add(week, t)
      const d = days.find((x) => ts >= x.start && ts < x.start + DAY)
      if (d) d.tokens += tot(t)
    }
    if (ts >= today0 - 29 * DAY) month = add(month, t)
  }
  for (const c of convs) {
    let t: Tok = ZERO
    const reported = !!c.usage && tot({ input: c.usage.inputTokens, output: c.usage.outputTokens }) > 0
    if (reported) {
      t = { input: c.usage!.inputTokens, output: c.usage!.outputTokens }
      put(c.updatedAt, t)
    } else {
      for (const m of c.messages ?? []) {
        if (m.role === 'system') continue
        const e = estimateMessage(m)
        t = add(t, e)
        put(m.ts ?? c.updatedAt, e)
      }
      if (tot(t) > 0) estimated = true
    }
    if (tot(t) === 0) continue
    const key = c.providerId + '|' + c.model
    const cur = models.get(key) ?? { key, provider: c.providerId, model: c.model || getT()('settings.usage.noModel'), convs: 0, tokens: ZERO, last: 0 }
    cur.convs += 1
    cur.tokens = add(cur.tokens, t)
    cur.last = Math.max(cur.last, c.updatedAt)
    models.set(key, cur)
    largest.push({ id: c.id, title: c.title || getT()('settings.usage.untitled'), provider: c.providerId, model: c.model, tokens: tot(t), updatedAt: c.updatedAt, mode: c.mode ?? 'chat', reported })
  }
  return {
    today, week, month, all, days, estimated,
    models: [...models.values()].sort((a, b) => tot(b.tokens) - tot(a.tokens)),
    largest: largest.sort((a, b) => b.tokens - a.tokens).slice(0, 5)
  }
}

function Stat({ label, tok }: { label: string; tok: Tok }) {
  const t = useT()
  return (
    <Card padding={14} className="st-stat">
      <div className="st-stat-label">{label}</div>
      <div className="st-stat-value">{formatCompactNumber(tot(tok))}</div>
      <div className="st-stat-sub">{formatCompactNumber(tok.input)}{' '}{t('settings.usage.in')}{' '}{formatCompactNumber(tok.output)} {t('settings.usage.out')}</div>
    </Card>
  )
}

export function UsagePage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const [convs, setConvs] = useState<Conversation[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      setConvs(await api.getConversations())
      setError('')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
    let off: (() => void) | undefined
    try { off = api.onConversationsChanged(() => void load()) } catch { /* preload missing */ }
    return () => off?.()
  }, [load])

  const s = useMemo(() => (convs ? computeUsage(convs) : null), [convs])
  void ctx

  if (!s) {
    return error ? (
      <Notice tone="danger" actions={<Button size="sm" onClick={() => void load()}>{t('settings.usage.tryAgain')}</Button>}>{t('settings.usage.couldntReadYourConversations')}{' '}{error}</Notice>
    ) : (
      <div className="st-loading"><Spinner size={18} />{' '}{t('settings.usage.readingConversations')}</div>
    )
  }

  const maxDay = Math.max(1, ...s.days.map((d) => d.tokens))
  const maxModel = Math.max(1, ...s.models.map((m) => tot(m.tokens)))
  const empty = tot(s.all) === 0

  return (
    <>
      <Section
        title={t('settings.usage.usageOnThisMac')}
        description={t('settings.usage.countedFromTheConversationsSaved')}
        action={<Button size="sm" icon={busy ? <Spinner size={13} /> : <RefreshCw size={13} />} onClick={() => void load()}>{t('settings.usage.refresh')}</Button>}
      >
        {error && <Notice tone="warn">{t('settings.usage.couldntRefresh')}{' '}{error}</Notice>}
        <div className="st-stats">
          <Stat label={t('settings.usage.today')} tok={s.today} />
          <Stat label={t('settings.usage.last7Days')} tok={s.week} />
          <Stat label={t('settings.usage.last30Days')} tok={s.month} />
        </div>
        {s.estimated && <div className="st-hint">{t('settings.usage.someNumbersAreEstimatesAbout')}</div>}
      </Section>

      {empty ? (
        <EmptyState title={t('settings.usage.noUsageYet')} description={t('settings.usage.startAChatOrA')} />
      ) : (
        <>
          <Gate text="last 7 days chart daily">
            <Section title={t('settings.usage.last7Days')}>
              <Card padding={16}>
                <div className="st-week-top">
                  <span>{formatCompactNumber(tot(s.week))}{' '}{t('settings.usage.tokensThisWeek')}</span>
                  <span className="st-faint">{formatPercent(tot(s.all) ? tot(s.week) / tot(s.all) : 0)}{' '}{t('settings.usage.ofAllTime')}{formatCompactNumber(tot(s.all))})</span>
                </div>
                <ProgressBar value={tot(s.all) ? tot(s.week) / tot(s.all) : 0} label={t('settings.usage.thisWeekAsAShare')} />
                <div className="st-bars" role="img" aria-label={t('settings.usage.tokensPerDayForThe')}>
                  {s.days.map((d, i) => {
                    const dt = new Date(d.start)
                    return (
                      <div key={d.start} className="st-bar-col" title={t('settings.usage.dayTooltip', { date: dt.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }), tokens: d.tokens.toLocaleString() })}>
                        <div className="st-bar-val">{d.tokens ? formatCompactNumber(d.tokens) : ''}</div>
                        <div className="st-bar-track"><div className={'st-bar' + (i === 6 ? ' is-today' : '')} style={{ height: Math.max(d.tokens ? 4 : 0, (d.tokens / maxDay) * 100) + '%' }} /></div>
                        <div className="st-bar-label">{dt.toLocaleDateString(undefined, { weekday: 'short' })}</div>
                      </div>
                    )
                  })}
                </div>
              </Card>
            </Section>
          </Gate>

          <Gate text="by model provider table">
            <Section title={t('settings.usage.byProviderAndModel')}>
              <div className="st-table" role="table">
                <div className="st-tr st-th" role="row">
                  <span role="columnheader">{t('settings.usage.colModel')}</span>
                  <span role="columnheader" className="is-num">{t('settings.usage.colChats')}</span>
                  <span role="columnheader" className="is-num">{t('settings.usage.colIn')}</span>
                  <span role="columnheader" className="is-num">{t('settings.usage.colOut')}</span>
                  <span role="columnheader" className="is-num">{t('settings.usage.colTotal')}</span>
                </div>
                {s.models.map((m) => (
                  <div key={m.key} className="st-tr" role="row">
                    <span role="cell" className="st-td-model">
                      <span className="st-td-name" title={m.model}>{m.model}</span>
                      <span className="st-faint">{providerInfo(m.provider)?.name ?? m.provider}</span>
                      <ProgressBar value={tot(m.tokens) / maxModel} height={4} color="neutral" />
                    </span>
                    <span role="cell" className="is-num">{m.convs}</span>
                    <span role="cell" className="is-num">{formatCompactNumber(m.tokens.input)}</span>
                    <span role="cell" className="is-num">{formatCompactNumber(m.tokens.output)}</span>
                    <span role="cell" className="is-num st-strong">{formatCompactNumber(tot(m.tokens))}</span>
                  </div>
                ))}
              </div>
            </Section>
          </Gate>

          <Gate text="largest conversations">
            <Section title={t('settings.usage.largestConversations')}>
              <ol className="st-largest">
                {s.largest.map((c, i) => (
                  <li key={c.id}>
                    <span className="st-rank">{i + 1}</span>
                    <span className="st-largest-text">
                      <span className="st-td-name">{c.title}</span>
                      <span className="st-faint">{c.mode === 'code' ? t('settings.usage.modeCode') : t('settings.usage.modeChat')} · {providerInfo(c.provider)?.name ?? c.provider} · {formatRelativeTime(c.updatedAt)}</span>
                    </span>
                    <span className="st-strong">{formatCompactNumber(c.tokens)}{c.reported ? '' : ' ≈'}</span>
                  </li>
                ))}
              </ol>
            </Section>
          </Gate>
        </>
      )}
    </>
  )
}
