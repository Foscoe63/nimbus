import type { CSSProperties, ElementType, HTMLAttributes, ReactNode } from 'react'
import { useT } from '../../lib/i18n/useT'

// ---------- Row / Section (settings layout) ----------
export interface RowProps {
  title: ReactNode
  description?: ReactNode
  /** Pill next to the title, e.g. <Badge>Local only</Badge>. */
  badge?: ReactNode
  /** Right-aligned control (Toggle, Select, Button, Segmented…). */
  control?: ReactNode
  /** Full-width content under the text (textarea, list, preview card). */
  children?: ReactNode
  /** Indent level (0–2) for dependent sub-settings. */
  indent?: 0 | 1 | 2
  disabled?: boolean
  /** Leading icon / avatar slot. */
  icon?: ReactNode
  onClick?: () => void
  className?: string
  /** Vertical alignment of control against the text. */
  align?: 'center' | 'start'
}

/** Settings row: title + description left, control right, divider between consecutive rows (≈68px with description). */
export function Row({ title, description, badge, control, children, indent = 0, disabled, icon, onClick, className, align = 'center' }: RowProps) {
  const body = (
    <>
      <div className="nb-row-main">
        {icon != null && <div className="nb-row-icon">{icon}</div>}
        <div className="nb-row-text">
          <div className="nb-row-title">{title}{badge != null && <span className="nb-row-badge">{badge}</span>}</div>
          {description != null && <div className="nb-row-desc">{description}</div>}
        </div>
        {control != null && <div className="nb-row-control">{control}</div>}
      </div>
      {children != null && <div className="nb-row-extra">{children}</div>}
    </>
  )
  return (
    <div
      className={'nb-row nb-row-i' + indent + (disabled ? ' is-disabled' : '') + (onClick ? ' is-clickable' : '') + (align === 'start' ? ' is-start' : '') + ' ' + (className || '')}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } } : undefined}
    >
      {body}
    </div>
  )
}

export interface SectionProps {
  title?: ReactNode
  description?: ReactNode
  /** Right side of the heading (e.g. a Button). */
  action?: ReactNode
  children: ReactNode
  className?: string
}

/** Heading + stack of Rows. Sections are spaced ~36px apart. */
export function Section({ title, description, action, children, className }: SectionProps) {
  return (
    <section className={'nb-section ' + (className || '')}>
      {(title != null || action != null) && (
        <div className="nb-section-head">
          <div>
            {title != null && <h3 className="nb-section-title">{title}</h3>}
            {description != null && <div className="nb-section-desc">{description}</div>}
          </div>
          {action}
        </div>
      )}
      <div className="nb-section-rows">{children}</div>
    </section>
  )
}

// ---------- Card ----------
export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  as?: ElementType
  title?: ReactNode
  /** Right side of the card header. */
  action?: ReactNode
  /** Padding in px (default 16). */
  padding?: number
  /** Hover/pressed styling when clickable. */
  interactive?: boolean
  selected?: boolean
}

export function Card({ as: As = 'div', title, action, padding = 16, interactive, selected, className, style, children, ...rest }: CardProps) {
  const Tag = As as ElementType
  return (
    <Tag
      {...rest}
      className={'nb-card' + (interactive ? ' is-interactive' : '') + (selected ? ' is-selected' : '') + ' ' + (className || '')}
      style={{ padding, ...style } as CSSProperties}
    >
      {(title != null || action != null) && (
        <div className="nb-card-head"><div className="nb-card-title">{title}</div>{action}</div>
      )}
      {children}
    </Tag>
  )
}

// ---------- Divider ----------
export function Divider({ vertical, className, style }: { vertical?: boolean; className?: string; style?: CSSProperties }) {
  return <div role="separator" aria-orientation={vertical ? 'vertical' : 'horizontal'} className={'nb-divider' + (vertical ? ' is-vertical' : '') + ' ' + (className || '')} style={style} />
}

// ---------- ProgressBar ----------
export interface ProgressBarProps {
  /** 0..1 */
  value: number
  /** 0..1 position of a thin marker (e.g. auto-compact threshold). */
  marker?: number
  height?: number
  /** 'accent' (default) | 'warn' | 'danger' | 'success' | 'neutral' | any CSS color. */
  color?: string
  label?: string
  className?: string
}

export function ProgressBar({ value, marker, height = 6, color = 'accent', label, className }: ProgressBarProps) {
  const v = Math.max(0, Math.min(1, isFinite(value) ? value : 0))
  const named: Record<string, string> = { accent: 'var(--c-accent)', warn: 'var(--c-warn)', danger: 'var(--c-danger)', success: 'var(--c-success)', neutral: 'var(--c-btn-strong)' }
  return (
    <div className={'nb-progress ' + (className || '')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} style={{ height }}>
      <div className="nb-progress-fill" style={{ width: v * 100 + '%', background: named[color] || color }} />
      {marker != null && <div className="nb-progress-marker" style={{ left: Math.max(0, Math.min(1, marker)) * 100 + '%' }} />}
    </div>
  )
}

// ---------- Spinner ----------
export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  const t = useT()
  return (
    <svg className={'nb-spinner ' + (className || '')} width={size} height={size} viewBox="0 0 24 24" fill="none" role="status" aria-label={t('common.loading')}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

// ---------- EmptyState ----------
export interface EmptyStateProps {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  /** Smaller padding / type for use inside menus and panes. */
  compact?: boolean
  className?: string
}

export function EmptyState({ icon, title, description, action, compact, className }: EmptyStateProps) {
  return (
    <div className={'nb-empty' + (compact ? ' is-compact' : '') + ' ' + (className || '')}>
      {icon != null && <div className="nb-empty-icon">{icon}</div>}
      <div className="nb-empty-title">{title}</div>
      {description != null && <div className="nb-empty-desc">{description}</div>}
      {action != null && <div className="nb-empty-action">{action}</div>}
    </div>
  )
}

// ---------- Avatar ----------
export interface AvatarProps {
  name?: string
  size?: number
  src?: string
  tone?: 'neutral' | 'accent'
  className?: string
}

/** Circle with the first letter of `name` (or an image). */
export function Avatar({ name = '', size = 28, src, tone = 'neutral', className }: AvatarProps) {
  const initial = (name.trim()[0] || '?').toUpperCase()
  return (
    <span className={'nb-avatar nb-avatar-' + tone + ' ' + (className || '')} style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }} aria-hidden>
      {src ? <img src={src} alt="" /> : initial}
    </span>
  )
}
