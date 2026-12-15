import { Section, Select } from '../../common'
import { SRow, Link, type PageCtx } from '../kit'

const DAYS = [
  { l: 'S', name: 'Sunday' }, { l: 'M', name: 'Monday' }, { l: 'T', name: 'Tuesday' }, { l: 'W', name: 'Wednesday' },
  { l: 'T', name: 'Thursday' }, { l: 'F', name: 'Friday' }, { l: 'S', name: 'Saturday' }
]

export function WellbeingPage({ ctx }: { ctx: PageCtx }) {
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
    <Section title="Time and focus">
      <SRow
        title="Break reminders"
        description="Get a nudge to step away from the screen. Reminders are paused during quiet hours."
        control={
          <Select<number> width={190} value={value} aria-label="Break reminders" onChange={setBreak}
            options={opts.sort((a, b) => a - b).map((m) => ({ value: m, label: m === 0 ? 'Off' : 'Every ' + m + ' min' }))} />
        }
      />
      <SRow
        title="Quiet hours"
        description="Pick the days when Nimbus stays silent. No notifications or sounds play between the start and end times."
        align="start"
      >
        <div className="st-quiet">
          <div className="st-days" role="group" aria-label="Quiet hours days">
            {DAYS.map((d, i) => (
              <button
                key={i}
                type="button"
                className={'st-day' + (days[i] ? ' is-on' : '')}
                aria-pressed={days[i]}
                aria-label={d.name}
                title={d.name}
                onClick={() => setDays(days.map((v, j) => (j === i ? !v : v)))}
              >
                {d.l}
              </button>
            ))}
          </div>
          <div className="st-presets">
            <Link onClick={() => setDays([false, true, true, true, true, true, false])}>Weekdays</Link>
            <Link onClick={() => setDays([true, true, true, true, true, true, true])}>Every day</Link>
            <Link onClick={() => setDays([false, false, false, false, false, false, false])}>None</Link>
          </div>
          <div className={'st-times' + (anyDay ? '' : ' is-off')}>
            <label>
              <span>From</span>
              <input type="time" value={q.from} disabled={!anyDay} onChange={(e) => e.target.value && ctx.patch('wellbeing.quietHours.from', e.target.value)} />
            </label>
            <label>
              <span>To</span>
              <input type="time" value={q.to} disabled={!anyDay} onChange={(e) => e.target.value && ctx.patch('wellbeing.quietHours.to', e.target.value)} />
            </label>
            <span className="st-faint">{anyDay ? (q.from > q.to ? 'Runs overnight, ending the next morning.' : 'Same day.') : 'Select at least one day to turn quiet hours on.'}</span>
          </div>
        </div>
      </SRow>
    </Section>
  )
}
