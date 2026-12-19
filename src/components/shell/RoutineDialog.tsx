import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import { Button, Modal, Segmented, Select, TextArea, TextField, Toggle } from '../common'
import { api } from '../../lib/api'
import type { RoutineInfo, RoutineSchedule } from '../../lib/types'
import { PROVIDERS_INFO } from '../../lib/providers'
import { WEEKDAY_SHORT, type RoutineTemplate } from './routineTemplates'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export type RoutineCreateInput = Omit<RoutineInfo, 'id' | 'createdAt' | 'lastRunAt' | 'lastStatus' | 'lastConversationId'>

type TriggerType = RoutineSchedule['type']

export interface RoutineDialogProps {
  open: boolean
  routine: RoutineInfo | null
  preset: RoutineTemplate | null
  models: Record<string, string[]>
  defaultProviderId: string
  onClose(): void
  /** Return true when saved (dialog closes). */
  onSave(input: RoutineCreateInput, existingId?: string): Promise<boolean>
}

function scheduleParts(s: RoutineSchedule): { type: TriggerType; time: string; days: number[]; weekday: number; minutes: number; expr: string } {
  if (s.type === 'daily') return { type: 'daily', time: s.time || '09:00', days: s.days?.length ? s.days : [1, 2, 3, 4, 5], weekday: 1, minutes: 15, expr: '' }
  if (s.type === 'weekly') return { type: 'weekly', time: s.time || '09:00', days: [1, 2, 3, 4, 5], weekday: s.weekday, minutes: 15, expr: '' }
  if (s.type === 'interval') return { type: 'interval', time: '09:00', days: [1, 2, 3, 4, 5], weekday: 1, minutes: s.minutes || 15, expr: '' }
  return { type: 'cron', time: '09:00', days: [1, 2, 3, 4, 5], weekday: 1, minutes: 15, expr: s.expr || '' }
}

function WeekdayChips(p: { days: number[]; onToggle(d: number): void; single?: boolean; selected?: number }) {
  return (
    <div className="rt-chips" role="group" aria-label={getT()('routine.daysAria')}>
      {WEEKDAY_SHORT.map((label, d) => {
        const on = p.single ? p.selected === d : p.days.includes(d)
        return (
          <button
            key={label + d}
            type="button"
            className={'rt-chip' + (on ? ' is-on' : '')}
            aria-pressed={on}
            title={label}
            onClick={() => p.onToggle(d)}
          >
            {label[0]}
          </button>
        )
      })}
    </div>
  )
}

export function RoutineDialog(p: RoutineDialogProps) {
  const t = useT()
  const [name, setName] = useState('')
  const [instructions, setInstructions] = useState('')
  const [modelKey, setModelKey] = useState('')
  const [providerId, setProviderId] = useState('')
  const [trigger, setTrigger] = useState<TriggerType>('daily')
  const [time, setTime] = useState('09:00')
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5])
  const [weekday, setWeekday] = useState(1)
  const [minutes, setMinutes] = useState('15')
  const [expr, setExpr] = useState('')
  const [repoPath, setRepoPath] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!p.open) return
    const r = p.routine
    const t = p.preset
    setName(r?.title || t?.name || '')
    setInstructions(r?.instructions || t?.instructions || '')
    const prov = r?.providerId || p.defaultProviderId || 'lmstudio'
    setProviderId(prov)
    setModelKey(r?.model ? prov + '::' + r.model : '')
    const sched = r?.schedule || t?.schedule || ({ type: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] } as RoutineSchedule)
    const parts = scheduleParts(sched)
    setTrigger(parts.type)
    setTime(parts.time)
    setDays(parts.days)
    setWeekday(parts.weekday)
    setMinutes(String(parts.minutes))
    setExpr(parts.expr)
    setRepoPath(r?.repoPath || '')
    setEnabled(r ? r.enabled : true)
    setSaving(false)
  }, [p.open, p.routine, p.preset, p.defaultProviderId])

  const modelOptions = [
    { value: '', label: t('routine.default') },
    ...PROVIDERS_INFO.flatMap((prov) =>
      (p.models[prov.id] || []).map((m) => ({ value: prov.id + '::' + m, label: m + ' (' + prov.name + ')' }))
    )
  ]

  const valid =
    name.trim().length > 0 &&
    instructions.trim().length > 0 &&
    (trigger !== 'cron' || expr.trim().length > 0) &&
    (trigger !== 'interval' || (parseInt(minutes, 10) || 0) >= 1) &&
    (trigger !== 'daily' || days.length > 0)

  const save = async (): Promise<void> => {
    if (!valid || saving) return
    let schedule: RoutineSchedule
    if (trigger === 'daily') schedule = { type: 'daily', time: time || '09:00', days: days.slice().sort((a, b) => a - b) }
    else if (trigger === 'weekly') schedule = { type: 'weekly', weekday, time: time || '09:00' }
    else if (trigger === 'interval') schedule = { type: 'interval', minutes: Math.max(1, parseInt(minutes, 10) || 1) }
    else schedule = { type: 'cron', expr: expr.trim() }

    const model = modelKey ? modelKey.slice(modelKey.indexOf('::') + 2) : undefined
    const pickedProvider = modelKey ? modelKey.slice(0, modelKey.indexOf('::')) : providerId
    setSaving(true)
    const ok = await p.onSave(
      {
        title: name.trim(),
        instructions: instructions.trim(),
        schedule,
        providerId: pickedProvider || undefined,
        model,
        repoPath: repoPath || undefined,
        enabled
      },
      p.routine?.id
    )
    if (ok) p.onClose()
    else setSaving(false)
  }

  const toggleDay = (d: number): void => {
    if (trigger === 'weekly') setWeekday(d)
    else setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]))
  }

  return (
    <Modal open={p.open} onClose={p.onClose} title={p.routine ? t('routine.editTitle') : t('routine.newTitle')} width={580}>
      <form
        className="np rt-form"
        onSubmit={(e) => { e.preventDefault(); void save() }}
      >
        <div className="rt-scroll">
          <div className="rt-section"><h3 className="rt-section-title">{t('routine.section')}</h3>
            <TextField label={t('routine.name')} data-autofocus value={name} onValueChange={setName} placeholder={t('routine.namePlaceholder')} maxLength={120} />
            <TextArea label={t('routine.instructions')} hint={t('routine.instructionsHint')} rows={5} value={instructions} onValueChange={setInstructions} placeholder={t('routine.instructionsPlaceholder')} />
            <div className="rt-field">
              <span className="rt-field-label">{t('routine.model')}</span>
              <Select
                variant="field"
                width="100%"
                value={modelKey}
                options={modelOptions}
                onChange={(v) => {
                  setModelKey(v)
                  if (v) setProviderId(v.slice(0, v.indexOf('::')))
                }}
                aria-label={t('routine.model')}
              />
            </div>
          </div>

          <div className="rt-section"><h3 className="rt-section-title">{t('routine.trigger')}</h3>
            <Segmented<TriggerType>
              value={trigger}
              onChange={setTrigger}
              aria-label={t('routine.triggerAria')}
              options={[
                { value: 'daily', label: t('routine.daily') },
                { value: 'weekly', label: t('routine.weekly') },
                { value: 'interval', label: t('routine.interval') },
                { value: 'cron', label: t('routine.cron') }
              ]}
            />
            <div className="rt-trigger-fields">
              {(trigger === 'daily' || trigger === 'weekly') && (
                <>
                  <label className="rt-time">
                    <span className="rt-field-label">{t('routine.time')}</span>
                    <input type="time" className="rt-time-input" value={time} aria-label={t('routine.runTimeAria')} onChange={(e) => setTime(e.target.value)} />
                  </label>
                  <div className="rt-field">
                    <span className="rt-field-label">{trigger === 'weekly' ? t('routine.day') : t('routine.days')}</span>
                    <WeekdayChips days={days} selected={weekday} single={trigger === 'weekly'} onToggle={toggleDay} />
                  </div>
                </>
              )}
              {trigger === 'interval' && (
                <TextField label={t('routine.everyMinutes')} type="number" min={1} value={minutes} onValueChange={setMinutes} aria-label={t('routine.intervalMinutesAria')} />
              )}
              {trigger === 'cron' && (
                <TextField label={t('routine.cronExpression')} mono value={expr} onValueChange={setExpr} placeholder="0 9 * * 1-5" aria-label={t('routine.cronExpressionAria')} />
              )}
            </div>
          </div>

          <div className="rt-section"><h3 className="rt-section-title">{t('routine.repository')}</h3>
            <div className="np-folder-row">
              <span className="np-folder-path nb-truncate">{repoPath || t('routine.none')}</span>
              <Button type="button" size="sm" icon={<FolderOpen size={14} />} onClick={async () => { const d = await api.pickFolder(); if (d) setRepoPath(d) }}>
                {t('routine.choose')}
              </Button>
              {repoPath && <Button type="button" size="sm" variant="ghost" icon={<X size={14} />} onClick={() => setRepoPath('')} aria-label={t('routine.clearRepository')} />}
            </div>
          </div>

          <div className="rt-section"><h3 className="rt-section-title">{t('routine.advanced')}</h3>
            <div className="rt-field">
              <span className="rt-field-label">{t('routine.provider')}</span>
              <Select
                variant="field"
                width="100%"
                value={providerId}
                options={PROVIDERS_INFO.map((pr) => ({ value: pr.id, label: pr.name }))}
                onChange={setProviderId}
                aria-label={t('routine.providerAria')}
              />
            </div>
            <div className="rt-enabled-row">
              <span className="rt-field-label">{t('routine.enabled')}</span>
              <Toggle checked={enabled} onChange={setEnabled} label={t('routine.enabled')} />
            </div>
          </div>
        </div>

        <div className="np-actions">
          <Button type="button" variant="ghost" onClick={p.onClose}>{t('routine.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!valid || saving} loading={saving}>
            {p.routine ? t('routine.saveChanges') : t('routine.create')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}