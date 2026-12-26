import { useEffect, useRef, useState } from 'react'
import {
  Check, ChevronDown, ChevronRight, Circle, CircleDot, Globe, HelpCircle, ListChecks, Lock, Map as MapIcon, Monitor, Plug, ShieldQuestion, Smartphone, Terminal, Pencil, FileSearch, Lock as LockIcon
} from 'lucide-react'
import { Button, Spinner, TextArea } from '../common'
import { Markdown } from '../../lib/markdown'
import type { PermissionRequest, PlanRequest, QuestionRequest, TaskItem, TodoItem } from '../../lib/types'
import { clip } from './util'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

const KIND_LABEL_KEY: Record<string, string> = {
  bash: 'code.perm.kind.bash', write: 'code.perm.kind.write', edit: 'code.perm.kind.edit', 'read-outside': 'code.perm.kind.readOutside',
  network: 'code.perm.kind.network', mcp: 'code.perm.kind.mcp', app: 'code.perm.kind.app', plan: 'code.perm.kind.plan', computer: 'code.perm.kind.computer',
  simulator: 'code.perm.kind.simulator', android: 'code.perm.kind.android'
}
const kindLabel = (k: string): string => KIND_LABEL_KEY[k] ? getT()(KIND_LABEL_KEY[k]) : getT()('code.perm.kind.default')
function kindIcon(k: PermissionRequest['kind']) {
  const p = { size: 16 }
  if ((k as string) === 'android') return <Smartphone {...p} />
  switch (k) {
    case 'bash': return <Terminal {...p} />
    case 'write': case 'edit': return <Pencil {...p} />
    case 'read-outside': return <FileSearch {...p} />
    case 'network': return <Globe {...p} />
    case 'mcp': return <Plug {...p} />
    case 'plan': return <MapIcon {...p} />
    case 'simulator': return <Smartphone {...p} />
    case 'computer': return <Monitor {...p} />
    default: return <ShieldQuestion {...p} />
  }
}

export function PermissionCard({ req, onAnswer, autoFocus }: { req: PermissionRequest; onAnswer(d: 'allow' | 'allow-always' | 'deny'): void; autoFocus?: boolean }) {
  const t = useT()
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (autoFocus) ref.current?.focus({ preventScroll: true }) }, [autoFocus])
  return (
    <div className="cd-card cd-perm" role="alertdialog" aria-label={t('code.perm.aria', { kind: kindLabel(req.kind) })}>
      <div className="cd-card-head">
        <span className="cd-card-icon is-warn">{kindIcon(req.kind)}</span>
        <div className="cd-card-title">
          <strong>{req.tool}</strong> {t('code.perm.wantsTo', { action: kindLabel(req.kind).toLowerCase() })}
        </div>
      </div>
      <pre className="cd-perm-sum">{clip(req.summary, 1200)}</pre>
      {req.canRemember === false && <p className="cd-perm-note">{t('code.perm.notSavable')}</p>}
      <div className="cd-card-actions">
        <Button ref={ref} variant="primary" size="sm" onClick={() => onAnswer('allow')}>{t('code.perm.allowOnce')}</Button>
        {req.canRemember !== false && <Button size="sm" onClick={() => onAnswer('allow-always')} title={t('code.perm.alwaysAllowTitle')}>{t('code.perm.alwaysAllow')}</Button>}
        <Button size="sm" variant="ghost" onClick={() => onAnswer('deny')}>{t('code.perm.deny')}</Button>
      </div>
    </div>
  )
}

export function QuestionCard({ req, onSubmit }: { req: QuestionRequest; onSubmit(a: Record<string, string> | null): void }) {
  const t = useT()
  const [sel, setSel] = useState<Record<number, string[]>>({})
  const [other, setOther] = useState<Record<number, string>>({})
  const [otherOn, setOtherOn] = useState<Record<number, boolean>>({})
  const answerFor = (qi: number): string => {
    const q = req.questions[qi]
    const picks = sel[qi] || []
    const o = otherOn[qi] ? (other[qi] || '').trim() : ''
    const all = o ? [...picks, o] : picks
    return q.multiSelect ? all.join(', ') : all[0] || ''
  }
  const complete = req.questions.every((_, i) => answerFor(i))
  const submit = (): void => {
    const out: Record<string, string> = {}
    req.questions.forEach((q, i) => { out[q.question] = answerFor(i) })
    onSubmit(out)
  }
  return (
    <div className="cd-card cd-question" role="group" aria-label={t('code.question.aria')}>
      <div className="cd-card-head">
        <span className="cd-card-icon"><HelpCircle size={16} /></span>
        <div className="cd-card-title">{req.questions.length === 1 ? t('code.question.titleOne') : t('code.question.titleMany', { count: req.questions.length })}</div>
      </div>
      {req.questions.map((q, qi) => {
        const multi = q.multiSelect
        const picks = sel[qi] || []
        return (
          <fieldset key={qi} className="cd-q">
            <legend><span className="cd-chip">{q.header}</span> {q.question}</legend>
            {q.options.map((o) => {
              const on = picks.includes(o.label)
              return (
                <label key={o.label} className={'cd-opt' + (on ? ' is-on' : '')}>
                  <input
                    type={multi ? 'checkbox' : 'radio'}
                    name={'q' + qi}
                    checked={on}
                    onChange={() => {
                      setSel((s) => {
                        const cur = s[qi] || []
                        return { ...s, [qi]: multi ? (cur.includes(o.label) ? cur.filter((x) => x !== o.label) : [...cur, o.label]) : [o.label] }
                      })
                      if (!multi) setOtherOn((s) => ({ ...s, [qi]: false }))
                    }}
                  />
                  <span className="cd-opt-text"><span>{o.label}</span>{o.description && <small>{o.description}</small>}</span>
                </label>
              )
            })}
            <label className={'cd-opt' + (otherOn[qi] ? ' is-on' : '')}>
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={'q' + qi}
                checked={!!otherOn[qi]}
                onChange={() => {
                  setOtherOn((s) => ({ ...s, [qi]: multi ? !s[qi] : true }))
                  if (!multi) setSel((s) => ({ ...s, [qi]: [] }))
                }}
              />
              <span className="cd-opt-text">
                <span>{t('code.question.other')}</span>
                {otherOn[qi] && (
                  <input
                    className="cd-other-input"
                    autoFocus
                    value={other[qi] || ''}
                    placeholder={t('code.question.placeholder')}
                    onChange={(e) => setOther((s) => ({ ...s, [qi]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter' && complete) { e.preventDefault(); submit() } }}
                  />
                )}
              </span>
            </label>
          </fieldset>
        )
      })}
      <div className="cd-card-actions">
        <Button variant="primary" size="sm" disabled={!complete} onClick={submit}>{t('code.question.submit')}</Button>
        <Button variant="ghost" size="sm" onClick={() => onSubmit(null)}>{t('code.question.skip')}</Button>
      </div>
    </div>
  )
}

export function PlanCard({ req, onDecide }: { req: PlanRequest; onDecide(d: 'approve' | 'approve-auto' | 'reject', feedback?: string): void }) {
  const t = useT()
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [fb, setFb] = useState('')
  return (
    <div className="cd-card cd-plan" role="group" aria-label={t('code.plan.aria')}>
      <div className="cd-card-head">
        <span className="cd-card-icon"><MapIcon size={16} /></span>
        <div className="cd-card-title">{t('code.plan.ready')}</div>
      </div>
      <div className="cd-plan-body cd-prose"><Markdown content={req.plan} /></div>
      {feedbackOpen && (
        <TextArea
          autoFocus
          rows={3}
          value={fb}
          placeholder={t('code.plan.feedbackPlaceholder')}
          onValueChange={setFb}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onDecide('reject', fb.trim() || undefined) } }}
        />
      )}
      <div className="cd-card-actions">
        <Button variant="primary" size="sm" onClick={() => onDecide('approve')}>{t('code.plan.approve')}</Button>
        <Button size="sm" onClick={() => onDecide('approve-auto')} title={t('code.plan.approveAutoTitle')}>{t('code.plan.approveAuto')}</Button>
        {feedbackOpen ? (
          <Button size="sm" variant="ghost" onClick={() => onDecide('reject', fb.trim() || undefined)}>{t('code.plan.sendFeedback')}</Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setFeedbackOpen(true)}>{t('code.plan.keepPlanning')}</Button>
        )}
      </div>
    </div>
  )
}

export function TaskList({ todos, tasks, defaultOpen = true }: { todos: TodoItem[]; tasks: TaskItem[]; defaultOpen?: boolean }) {
  const t = useT()
  const [open, setOpen] = useState(defaultOpen)
  const liveTasks = tasks.filter((t) => t.status !== 'deleted')
  const items: Array<{ key: string; text: string; status: TodoItem['status']; active?: string; note?: string }> = [
    ...liveTasks.map((tk) => ({
      key: 't' + tk.id, text: tk.subject, status: tk.status as TodoItem['status'], active: tk.activeForm,
      note: [tk.blockedBy?.length ? t('code.tasks.blockedBy', { ids: tk.blockedBy.map((b) => '#' + b).join(', ') }) : '', tk.owner ? '@' + tk.owner : ''].filter(Boolean).join(' · ')
    })),
    ...todos.map((tk, i) => ({ key: 'd' + i, text: tk.content, status: tk.status, active: tk.activeForm }))
  ]
  if (!items.length) return null
  const done = items.filter((i) => i.status === 'completed').length
  const current = items.find((i) => i.status === 'in_progress')
  return (
    <div className="cd-tasks">
      <button type="button" className="cd-tasks-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <ListChecks size={14} />
        <span className="cd-tasks-title">{t('code.tasks.title')}</span>
        <span className="cd-tasks-count">{done}/{items.length}</span>
        {!open && current && <span className="cd-tasks-current">{current.active || current.text}</span>}
        {done === items.length && <Check size={14} className="cd-st-ok" />}
      </button>
      {open && (
        <ul className="cd-tasks-list">
          {items.map((i) => (
            <li key={i.key} className={'is-' + i.status}>
              <span className="cd-task-glyph">
                {i.status === 'completed' ? <Check size={14} /> : i.status === 'in_progress' ? <Spinner size={13} /> : <Circle size={13} />}
              </span>
              <span className="cd-task-text">{i.status === 'in_progress' && i.active ? i.active : i.text}</span>
              {i.note && <span className="cd-task-note">{i.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export { CircleDot, Lock, LockIcon }
