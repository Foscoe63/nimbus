import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Minus } from 'lucide-react'

// ---------- Toggle ----------
export interface ToggleProps {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  /** Accessible name (use the row title). */
  label?: string
  id?: string
  className?: string
}

/** 44×26 switch; accent when on. */
export function Toggle({ checked, onChange, disabled, label, id, className }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={'nb-toggle ' + (checked ? 'is-on ' : '') + (className || '')}
      onClick={() => onChange(!checked)}
    >
      <span className="nb-toggle-knob" />
    </button>
  )
}

// ---------- Segmented ----------
export interface SegmentedOption<T extends string = string> {
  value: T
  label?: ReactNode
  icon?: ReactNode
  /** Tooltip + aria-label (needed for icon-only options). */
  title?: string
  disabled?: boolean
}
export interface SegmentedProps<T extends string = string> {
  options: SegmentedOption<T>[]
  value: T
  onChange: (v: T) => void
  size?: 'sm' | 'md'
  'aria-label'?: string
  className?: string
  disabled?: boolean
}

/** Pill group; selected option is a lighter pill. Works for icon-only (theme) and text (Normal/Focus/Thinking/Verbose). */
export function Segmented<T extends string = string>({ options, value, onChange, size = 'md', className, disabled, ...rest }: SegmentedProps<T>) {
  const ref = useRef<HTMLDivElement | null>(null)
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    const en = options.filter((o) => !o.disabled)
    const i = en.findIndex((o) => o.value === value)
    const next = en[(i + dir + en.length) % en.length]
    if (next) {
      onChange(next.value)
      requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus())
    }
  }
  return (
    <div ref={ref} role="radiogroup" aria-label={rest['aria-label']} className={'nb-seg nb-seg-' + size + ' ' + (className || '')} onKeyDown={onKey}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.title ?? (typeof o.label === 'string' ? o.label : undefined)}
            title={o.title}
            tabIndex={on ? 0 : -1}
            disabled={disabled || o.disabled}
            className={'nb-seg-item' + (on ? ' is-on' : '') + (o.label == null ? ' is-icon' : '')}
            onClick={() => onChange(o.value)}
          >
            {o.icon}
            {o.label != null && <span>{o.label}</span>}
          </button>
        )
      })}
    </div>
  )
}

// ---------- Tabs ----------
export interface TabItem<T extends string = string> { id: T; label: ReactNode; icon?: ReactNode; count?: number; disabled?: boolean }
export interface TabsProps<T extends string = string> {
  tabs: TabItem<T>[]
  value: T
  onChange: (id: T) => void
  size?: 'sm' | 'md'
  className?: string
  'aria-label'?: string
}

/** Pill tabs (All · Chats · Code). Active = row-selected pill. Arrow keys move. */
export function Tabs<T extends string = string>({ tabs, value, onChange, size = 'md', className, ...rest }: TabsProps<T>) {
  const ref = useRef<HTMLDivElement | null>(null)
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    const en = tabs.filter((t) => !t.disabled)
    const i = en.findIndex((t) => t.id === value)
    const next = en[(i + dir + en.length) % en.length]
    if (next) {
      onChange(next.id)
      requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
    }
  }
  return (
    <div ref={ref} role="tablist" aria-label={rest['aria-label']} className={'nb-tabs nb-tabs-' + size + ' ' + (className || '')} onKeyDown={onKey}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          disabled={t.disabled}
          className={'nb-tab' + (t.id === value ? ' is-on' : '')}
          onClick={() => onChange(t.id)}
        >
          {t.icon}
          <span>{t.label}</span>
          {t.count != null && <span className="nb-tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

// ---------- Checkbox ----------
export interface CheckboxProps {
  checked: boolean
  onChange: (next: boolean) => void
  label?: ReactNode
  disabled?: boolean
  indeterminate?: boolean
  className?: string
  id?: string
  'aria-label'?: string
}

/** 16px rounded checkbox with optional inline label. */
export function Checkbox({ checked, onChange, label, disabled, indeterminate, className, id, ...rest }: CheckboxProps) {
  return (
    <label className={'nb-check ' + (disabled ? 'is-disabled ' : '') + (className || '')}>
      <input
        id={id}
        type="checkbox"
        className="nb-check-input"
        checked={checked}
        disabled={disabled}
        aria-label={rest['aria-label']}
        ref={(n) => { if (n) n.indeterminate = !!indeterminate }}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={'nb-check-box' + (checked || indeterminate ? ' is-on' : '')} aria-hidden>
        {indeterminate ? <Minus size={12} strokeWidth={3} /> : checked ? <Check size={12} strokeWidth={3} /> : null}
      </span>
      {label != null && <span className="nb-check-label">{label}</span>}
    </label>
  )
}
