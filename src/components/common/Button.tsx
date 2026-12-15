import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Spinner } from './Layout'
import { Tooltip } from './Tooltip'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** default = grey pill (Edit / Manage / Open); primary = accent; ghost = transparent; danger = red. */
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  size?: 'sm' | 'md'
  /** Leading icon node, e.g. <Plus size={14} />. */
  icon?: ReactNode
  /** Trailing icon node. */
  iconRight?: ReactNode
  loading?: boolean
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', icon, iconRight, loading, className, children, disabled, type = 'button', ...rest }, ref
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={'nb-btn nb-btn-' + variant + ' nb-btn-' + size + (loading ? ' is-loading' : '') + ' ' + (className || '')}
      {...rest}
    >
      {loading ? <Spinner size={14} /> : icon}
      {children != null && children !== false && <span className="nb-btn-label">{children}</span>}
      {iconRight}
    </button>
  )
})

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Required: aria-label and tooltip text. */
  label: string
  icon: ReactNode
  active?: boolean
  size?: 'sm' | 'md'
  /** Accelerator shown in the tooltip. */
  shortcut?: string
  /** Set false to suppress the tooltip. */
  tooltip?: boolean
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right'
  danger?: boolean
}

/** 28px (sm) / 32px (md) square icon button with tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, active, size = 'sm', shortcut, tooltip = true, tooltipSide = 'bottom', danger, className, type = 'button', ...rest }, ref
) {
  const btn = (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      className={'nb-iconbtn nb-iconbtn-' + size + (active ? ' is-active' : '') + (danger ? ' is-danger' : '') + ' ' + (className || '')}
      {...rest}
    >
      {icon}
    </button>
  )
  if (!tooltip || rest.disabled) return btn
  return <Tooltip label={label} shortcut={shortcut} side={tooltipSide}>{btn}</Tooltip>
})
