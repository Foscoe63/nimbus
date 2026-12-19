import { Section, Select } from '../../common'
import { SRow, Link, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

export function WellbeingPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const w = ctx.config.wellbeing
  const br = w.breakReminders
  const q = w.quietHours
  const days = q.days.length === 7 ? q.days : [false, false, false, false, false, false, false]
  const anyDay = days.some(Boolean)
  const value = br.enabled ? br.everyMinutes : 0
  const opts = [0, 30, 45, 60, 90]
  if (value && !opts.includes(value)) opts.push(value)

  const setBreak = (m: number) => ctx.patch('wellbeing.breakReminders', m === 0 ? { ...br, enabled: false } : { enabled: true, everyMinutes: m })
  const setDays = (next: boolean[]) => ctx.patch('wellbeing.quietHours.days', next)

  return (
    <Section title={t('settings.wellbeing.timeAndFocus')}>
      <SRow
        title={t('settings.wellbeing.breakReminders')}
        description={t('settings.wellbeing.getANudgeToStep')}
        control={
          <Select<number> width={190} value={value} aria-label={t('settings.wellbeing.breakReminders')} onChange={setBreak}
            options={opts.sort((a, b) => a - b).map((m) => ({ value: m, label: m === 0 ? t('settings.wellbeing.off') : t('settings.wellbeing.everyMin', { m }) }))} />
        }
      />
      <SRow
        title={t('settings.wellbeing.quietHours')}
        description={t('settings.wellbeing.pickTheDaysWhenNimbus')}
        align="start"
      >
        <div className="st-quiet">
          <div className="st-days" role="group" aria-label={t('settings.wellbeing.quietHoursDays')}>
            {DAYS.map((d, i) => (
              // day names are localized via the shared weekdays list
              <button
                key={i}
                type="button"
                className={'st-day' + (days[i] ? ' is-on' : '')}
                aria-pressed={days[i]}
                aria-label={t('settings.wellbeing.day.' + d)}
                title={t('settings.wellbeing.day.' + d)}
                onClick={() => setDays(days.map((v, j) => (j === i ? !v : v)))}
              >
                {t('settings.wellbeing.dayInitial.' + d)}
              </button>
            ))}
          </div>
          <div className="st-presets">
            <Link onClick={() => setDays([false, true, true, true, true, true, false])}>{t('settings.wellbeing.weekdays')}</Link>
            <Link onClick={() => setDays([true, true, true, true, true, true, true])}>{t('settings.wellbeing.everyDay')}</Link>
            <Link onClick={() => setDays([false, false, false, false, false, false, false])}>{t('settings.wellbeing.none')}</Link>
          </div>
          <div className={'st-times' + (anyDay ? '' : ' is-off')}>
            <label>
              <span>{t('settings.wellbeing.from')}</span>
              <input type="time" value={q.from} disabled={!anyDay} onChange={(e) => e.target.value && ctx.patch('wellbeing.quietHours.from', e.target.value)} />
            </label>
            <label>
              <span>{t('settings.wellbeing.to')}</span>
              <input type="time" value={q.to} disabled={!anyDay} onChange={(e) => e.target.value && ctx.patch('wellbeing.quietHours.to', e.target.value)} />
            </label>
            <span className="st-faint">{anyDay ? (q.from > q.to ? t('settings.wellbeing.runsOvernight') : t('settings.wellbeing.sameDay')) : t('settings.wellbeing.selectAtLeastOneDay')}</span>
          </div>
        </div>
      </SRow>
    </Section>
  )
}
