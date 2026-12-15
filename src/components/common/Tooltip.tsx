import { cloneElement, useEffect, useId, useRef, useState, type FocusEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { Kbd } from './Kbd'
import { Popover, rectOf, type AnchorRect, type Placement } from './Popover'

export interface TooltipProps {
  label: ReactNode
  /** Accelerator ('CommandOrControl+B') or glyphs, rendered as Kbd. */
  shortcut?: string
  side?: 'top' | 'bottom' | 'left' | 'right'
  /** ms before showing (default 400). */
  delay?: number
  disabled?: boolean
  /** A single element that accepts mouse/focus handlers. */
  children: ReactElement<Record<string, any>>
}

/** Hover/focus tooltip. Wrap exactly one element. */
export function Tooltip({ label, shortcut, side = 'bottom', delay = 400, disabled, children }: TooltipProps) {
  const [rect, setRect] = useState<AnchorRect | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const id = useId()
  const clear = (): void => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }
  useEffect(() => clear, [])
  const show = (el: Element): void => {
    if (disabled || !label) return
    clear()
    timer.current = setTimeout(() => setRect(rectOf(el)), delay)
  }
  const hide = (): void => { clear(); setRect(null) }
  const p = children.props
  const placement: Placement = side === 'top' ? 'top' : side === 'bottom' ? 'bottom' : side === 'left' ? 'left-start' : 'right-start'
  return (
    <>
      {cloneElement(children, {
        onMouseEnter: (e: MouseEvent) => { p.onMouseEnter?.(e); show(e.currentTarget as Element) },
        onMouseLeave: (e: MouseEvent) => { p.onMouseLeave?.(e); hide() },
        onFocus: (e: FocusEvent) => { p.onFocus?.(e); if ((e.currentTarget as HTMLElement).matches(':focus-visible')) show(e.currentTarget as Element) },
        onBlur: (e: FocusEvent) => { p.onBlur?.(e); hide() },
        onMouseDown: (e: MouseEvent) => { p.onMouseDown?.(e); hide() },
        'aria-describedby': rect ? id : p['aria-describedby']
      })}
      {rect && createTooltip(id, rect, placement, label, shortcut)}
    </>
  )
}

function createTooltip(id: string, rect: AnchorRect, placement: Placement, label: ReactNode, shortcut?: string): ReactNode {
  return (
    <Popover open anchorRect={rect} placement={placement} gap={6} className="nb-tooltip" panelProps={{ role: 'tooltip', id }}>
      <span>{label}</span>
      {shortcut && <Kbd accelerator={shortcut} tone="inverse" />}
    </Popover>
  )
}
