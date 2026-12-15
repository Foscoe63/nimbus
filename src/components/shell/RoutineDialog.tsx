import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import { Button, Modal, Segmented, Select, TextArea, TextField, Toggle } from '../common'
import { api } from '../../lib/api'
import type { RoutineInfo, RoutineSchedule } from '../../lib/types'
import { PROVIDERS_INFO } from '../../lib/providers'
import { WEEKDAY_SHORT, type RoutineTemplate } from './routineTemplates'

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
    <div className="rt-chips" role="group" aria-label="Days">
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
    { value: '', label: 'Default' },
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
    <Modal open={p.open} onClose={p.onClose} title={p.routine ? 'Edit routine' : 'New scheduled task'} width={580}>
      <form
        className="np rt-form"
        onSubmit={(e) => { e.preventDefault(); void save() }}
      >
        <div className="rt-scroll">
          <div className="rt-section"><h3 className="rt-section-title">Routine</h3>
            <TextField label="Name" data-autofocus value={name} onValueChange={setName} placeholder="e.g. Morning briefing" maxLength={120} />
            <TextArea label="Instructions" hint="Nimbus runs this prompt on schedule and leaves the result here." rows={5} value={instructions} onValueChange={setInstructions} placeholder="What should Nimbus do each time this runs?" />
            <div className="rt-field">
              <span className="rt-field-label">Model</span>
              <Select
                variant="field"
                width="100%"
                value={modelKey}
                options={modelOptions}
                onChange={(v) => {
                  setModelKey(v)
                  if (v) setProviderId(v.slice(0, v.indexOf('::')))
                }}
                aria-label="Model"
              />
            </div>
          </div>

          <div className="rt-section"><h3 className="rt-section-title">Trigger</h3>
            <Segmented<TriggerType>
              value={trigger}
              onChange={setTrigger}
              aria-label="Trigger type"
              options={[
                { value: 'daily', label: 'Daily' },
                { value: 'weekly', label: 'Weekly' },
                { value: 'interval', label: 'Interval' },
                { value: 'cron', label: 'Cron' }
              ]}
            />
            <div className="rt-trigger-fields">
              {(trigger === 'daily' || trigger === 'weekly') && (
                <>
                  <label className="rt-time">
                    <span className="rt-field-label">Time</span>
                    <input type="time" className="rt-time-input" value={time} aria-label="Run time" onChange={(e) => setTime(e.target.value)} />
                  </label>
                  <div className="rt-field">
                    <span className="rt-field-label">{trigger === 'weekly' ? 'Day' : 'Days'}</span>
                    <WeekdayChips days={days} selected={weekday} single={trigger === 'weekly'} onToggle={toggleDay} />
                  </div>
                </>
              )}
              {trigger === 'interval' && (
                <TextField label="Every (minutes)" type="number" min={1} value={minutes} onValueChange={setMinutes} aria-label="Interval minutes" />
              )}
              {trigger === 'cron' && (
                <TextField label="Cron expression" mono value={expr} onValueChange={setExpr} placeholder="0 9 * * 1-5" aria-label="Cron expression" />
              )}
            </div>
          </div>

          <div className="rt-section"><h3 className="rt-section-title">Repository</h3>
            <div className="np-folder-row">
              <span className="np-folder-path nb-truncate">{repoPath || 'None'}</span>
              <Button type="button" size="sm" icon={<FolderOpen size={14} />} onClick={async () => { const d = await api.pickFolder(); if (d) setRepoPath(d) }}>
                Choose…
              </Button>
              {repoPath && <Button type="button" size="sm" variant="ghost" icon={<X size={14} />} onClick={() => setRepoPath('')} aria-label="Clear repository" />}
            </div>
          </div>

          <div className="rt-section"><h3 className="rt-section-title">Advanced</h3>
            <div className="rt-field">
              <span className="rt-field-label">Provider</span>
              <Select
                variant="field"
                width="100%"
                value={providerId}
                options={PROVIDERS_INFO.map((pr) => ({ value: pr.id, label: pr.name }))}
                onChange={setProviderId}
                aria-label="Provider"
              />
            </div>
            <div className="rt-enabled-row">
              <span className="rt-field-label">Enabled</span>
              <Toggle checked={enabled} onChange={setEnabled} label="Enabled" />
            </div>
          </div>
        </div>

        <div className="np-actions">
          <Button type="button" variant="ghost" onClick={p.onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!valid || saving} loading={saving}>
            {p.routine ? 'Save changes' : 'Create routine'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}