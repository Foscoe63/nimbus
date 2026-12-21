import { useId, useRef, useState } from 'react'
import { ChevronDown, TriangleAlert, Users, X } from 'lucide-react'
import type { AgentTeamOptions } from '../../lib/types'
import { useT } from '../../lib/i18n/useT'
import { Button, Checkbox, IconButton, Popover, rectOf, Segmented, useClickOutside, useEscape } from '../common'
import './team.css'

const primary = ['specialize', 'verify', 'retry', 'merge', 'adaptive', 'incremental', 'sandbox'] as const
const advanced = ['concurrency', 'watchdog', 'checkpoints', 'routing', 'context', 'evidence'] as const
const switches = ['schedule', ...primary, ...advanced] as const
const limits = [
  { toggle: 'concurrency', key: 'providerLimit', min: 1, max: 32 },
  { toggle: 'watchdog', key: 'stallSeconds', min: 30, max: 3600 },
  { toggle: 'context', key: 'contextTokens', min: 2048, max: Number.MAX_SAFE_INTEGER },
] as const
const fields = ['max_tokens', 'max_usd', 'model', 'input_usd_per_million', 'output_usd_per_million'] as const

interface Props {
  value?: AgentTeamOptions
  model?: string
  onChange(value?: AgentTeamOptions): void
}

export function TeamOptions({ value, model, onChange }: Props) {
  const t = useT()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => { setOpen(false); trigger.current?.focus() }
  useEscape(open, close)
  useClickOutside([trigger, panel], () => setOpen(false), open)
  const mismatch = !!(model && value?.budget?.model && model !== value.budget.model)
  const enabled = value && (switches.some((k) => value[k]) || value.budget || (value.memory && value.memory !== 'off'))
  return <>
    <button ref={trigger} type="button" className={'cd-chip-btn cd-team-trigger' + (enabled ? ' is-on' : '')}
      aria-label={t('code.team.title')} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
      {mismatch ? <TriangleAlert size={15} className="cd-st-warn" aria-label={t('code.team.warning')} /> : <Users size={15} />}
      <span>{t('code.team.title')}</span><ChevronDown size={12} />
    </button>
    <Popover open={open} anchorRect={open ? rectOf(trigger.current) : null} placement="bottom-end" panelRef={panel}
      panelProps={{ role: 'dialog', 'aria-label': t('code.team.title') }} className="cd-team-pop">
      <TeamForm value={value} model={model} onClose={close} onChange={(v) => { onChange(v); close() }} />
    </Popover>
  </>
}

function TeamForm({ value, model, onChange, onClose }: Props & { onClose(): void }) {
  const t = useT()
  const [options, setOptions] = useState<AgentTeamOptions>(value ?? {})
  const checksHint = useId()
  const [checks, setChecks] = useState(() => value?.checks?.join('\n') ?? '')
  const commands = checks.trim().split('\n').map((line) => line.trim())
  const invalidChecks = commands.length > 8 || commands.some((line) => !line || line.length > 1024 || /[\0\r]/.test(line))
  const [numbers, setNumbers] = useState<Record<string, string>>(() =>
    Object.fromEntries(limits.map(({ key }) => [key, String(value?.[key] ?? '')])))
  const [budget, setBudget] = useState<Record<string, string>>(() => {
    const saved = value?.budget
    // Never silently transfer another model's rates to the current selection.
    const mismatch = model && saved?.model && model !== saved.model
    return Object.fromEntries(fields.map((key) =>
      [key, mismatch && key.endsWith('_per_million') ? '' : String(saved?.[key] ?? '')]))
  })
  const priced = !!(budget.max_usd || budget.input_usd_per_million || budget.output_usd_per_million)
  const priceModel = model || budget.model || ''
  function save() {
    const next: AgentTeamOptions = {}
    for (const key of switches) if (options[key]) next[key] = true
    if (options.schedule && options.decompose) next.decompose = true
    for (const { toggle, key } of limits) {
      if (options[toggle] && numbers[key]) next[key] = Number(numbers[key])
    }
    if (options.evidence) {
      if (invalidChecks) return
      next.checks = commands
    }
    if (options.memory && options.memory !== 'off') next.memory = options.memory
    if (priced || budget.max_tokens) {
      next.budget = {}
      for (const key of fields) {
        if (key === 'model') {
          if (priced) next.budget.model = priceModel.trim()
        } else if (budget[key]) next.budget[key] = Number(budget[key])
      }
    }
    onChange(Object.keys(next).length ? next : undefined)
  }
  function toggle(key: typeof switches[number] | 'decompose') {
    return <Checkbox key={key} label={t('code.team.' + key)} checked={!!options[key]}
      onChange={(checked) => setOptions({ ...options, [key]: checked })} />
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); save() }}>
      <div className="cd-team-bar">
        <Users size={16} /><strong>{t('code.team.title')}</strong>
        <IconButton autoFocus size="sm" icon={<X size={14} />} label={t('common.close')} onClick={onClose} />
      </div>
      <div className="cd-team-scroll">
        <p>{t('code.team.hint')}</p>
        <div className="cd-team-option">
          {toggle('schedule')}
          {options.schedule && <div className="cd-team-detail">{toggle('decompose')}</div>}
        </div>
        {primary.map(toggle)}
        <details className="cd-team-advanced" open={advanced.some((key) => value?.[key])}
          onInvalidCapture={(e) => { e.currentTarget.open = true }}>
          <summary>{t('code.team.advanced')}</summary>
          {advanced.map((key) => {
            const limit = limits.find((item) => item.toggle === key)
            return <div key={key} className="cd-team-option">
              {toggle(key)}
              {options[key] && limit && <label className="cd-team-detail cd-team-limit">
                {t('code.team.' + limit.key)}
                <input type="number" min={limit.min} max={limit.max} step={1}
                  value={numbers[limit.key] ?? ''}
                  onChange={(e) => setNumbers({ ...numbers, [limit.key]: e.target.value })} />
              </label>}
              {key === 'evidence' && options.evidence && <div className="cd-team-detail">
                <label>{t('code.team.checks')}
                  <textarea required rows={3} dir="ltr" spellCheck={false} autoCapitalize="off" autoCorrect="off"
                    ref={(node) => { node?.setCustomValidity(invalidChecks ? t('code.team.checksLimit') : '') }}
                    aria-describedby={checksHint} value={checks} onChange={(e) => setChecks(e.target.value)} />
                </label>
                <p id={checksHint}><span className={invalidChecks && checks ? 'cd-team-invalid' : undefined}>
                  {t('code.team.checksLimit')}</span> {t('code.team.checksHint')}</p>
              </div>}
            </div>
          })}
        </details>
        <strong>{t('code.team.memory')}</strong>
        <Segmented size="sm" aria-label={t('code.team.memory')} value={options.memory ?? 'off'}
          options={(['off', 'project', 'global'] as const).map((v) => ({ value: v, label: t('code.team.' + v) }))}
          onChange={(memory) => setOptions({ ...options, memory })} />
        <strong>{t('code.team.budget')}</strong>
        <p>{t('code.team.warning')}</p>
        <div className="cd-team-fields">
          {fields.map((key) => (
            <label key={key}>
              {t('code.team.' + key)}
              <input {...(key === 'model'
                ? { type: 'text', readOnly: !!model, pattern: '.*\\S.*' }
                : { type: 'number', min: key === 'max_tokens' ? 1 : Number.MIN_VALUE, max: key === 'max_tokens' ? Number.MAX_SAFE_INTEGER : undefined, step: key === 'max_tokens' ? 1 : 'any' })}
                required={priced && key !== 'max_tokens' && (key !== 'max_usd' || !budget.max_tokens)}
                value={key === 'model' ? priceModel : budget[key] ?? ''} onChange={(e) => setBudget({ ...budget, [key]: e.target.value })} />
            </label>
          ))}
        </div>
      </div>
      <div className="cd-team-bar">
        <Button size="sm" variant="ghost" onClick={() => { setOptions({}); setBudget({}); setChecks(''); setNumbers({}) }}>{t('settings.capabilities.reset')}</Button>
        <Button size="sm" variant="primary" type="submit">{t('code.diff.save')}</Button>
      </div>
    </form>
  )
}
