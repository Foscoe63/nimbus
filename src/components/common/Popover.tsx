import { useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'

export interface AnchorRect { left: number; top: number; right: number; bottom: number; width: number; height: number }
export type Placement =
  | 'bottom-start' | 'bottom' | 'bottom-end'
  | 'top-start' | 'top' | 'top-end'
  | 'right-start' | 'right-end' | 'left-start' | 'left-end'

export function rectOf(el: Element | null | undefined): AnchorRect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
}

export function pointRect(x: number, y: number): AnchorRect {
  return { left: x, top: y, right: x, bottom: y, width: 0, height: 0 }
}

const MARGIN = 8

export interface Position { left: number; top: number; placement: Placement; maxHeight: number }

/** Place a w×h panel around an anchor; flips on the main axis when it would overflow and clamps to the viewport. */
export function computePosition(a: AnchorRect, w: number, h: number, placement: Placement, gap: number): Position {
  const vw = window.innerWidth
  const vh = window.innerHeight
  let [side, align] = placement.split('-') as [string, string | undefined]
  const fits = (s: string): boolean => {
    if (s === 'bottom') return a.bottom + gap + h <= vh - MARGIN
    if (s === 'top') return a.top - gap - h >= MARGIN
    if (s === 'right') return a.right + gap + w <= vw - MARGIN
    return a.left - gap - w >= MARGIN
  }
  const opposite: Record<string, string> = { bottom: 'top', top: 'bottom', right: 'left', left: 'right' }
  if (!fits(side) && fits(opposite[side])) side = opposite[side]
  else if (!fits(side)) {
    // pick the side with more room
    const room = { bottom: vh - a.bottom, top: a.top, right: vw - a.right, left: a.left } as Record<string, number>
    if (room[opposite[side]] > room[side]) side = opposite[side]
  }
  let left = 0
  let top = 0
  if (side === 'bottom' || side === 'top') {
    top = side === 'bottom' ? a.bottom + gap : a.top - gap - h
    if (align === 'end') left = a.right - w
    else if (!align) left = a.left + a.width / 2 - w / 2
    else left = a.left
    // horizontal flip if clipped
    if (left + w > vw - MARGIN && align !== 'end') left = Math.max(MARGIN, a.right - w)
  } else {
    left = side === 'right' ? a.right + gap : a.left - gap - w
    top = align === 'end' ? a.bottom - h : a.top - 5
  }
  left = Math.min(Math.max(MARGIN, left), Math.max(MARGIN, vw - w - MARGIN))
  const maxHeight = vh - MARGIN * 2
  top = Math.min(Math.max(MARGIN, top), Math.max(MARGIN, vh - Math.min(h, maxHeight) - MARGIN))
  return { left, top, placement: (align ? side + '-' + align : side) as Placement, maxHeight }
}

export interface PopoverProps {
  open: boolean
  anchorRect: AnchorRect | null
  placement?: Placement
  /** Distance from the anchor in px (default 6). */
  gap?: number
  /** Make the panel at least as wide as the anchor. */
  matchAnchorWidth?: boolean
  className?: string
  style?: CSSProperties
  children: ReactNode
  /** Extra attributes on the panel, e.g. role, data-*, tabIndex, onKeyDown, onMouseDown. */
  panelProps?: Record<string, unknown>
  panelRef?: Ref<HTMLDivElement>
}

/** Floating, portaled, viewport-aware panel. Visibility/closing is the caller's job (see Menu / MenuSurface). */
export function Popover({ open, anchorRect, placement = 'bottom-start', gap = 6, matchAnchorWidth, className, style, children, panelProps, panelRef }: PopoverProps) {
  const inner = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<Position | null>(null)
  useLayoutEffect(() => {
    if (!open || !anchorRect || !inner.current) { setPos(null); return }
    const el = inner.current
    const r = el.getBoundingClientRect()
    const next = computePosition(anchorRect, r.width, r.height, placement, gap)
    setPos((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.placement === next.placement && prev.maxHeight === next.maxHeight ? prev : next))
  }, [open, anchorRect, placement, gap, children])
  if (!open || !anchorRect) return null
  const set = (n: HTMLDivElement | null): void => {
    inner.current = n
    if (typeof panelRef === 'function') panelRef(n)
    else if (panelRef) (panelRef as MutableRefObject<HTMLDivElement | null>).current = n
  }
  return createPortal(
    <div
      {...(panelProps as object)}
      ref={set}
      className={'nb-popover ' + (className || '')}
      data-placement={pos?.placement || placement}
      style={{
        left: pos ? pos.left : 0,
        top: pos ? pos.top : 0,
        maxHeight: pos ? pos.maxHeight : undefined,
        minWidth: matchAnchorWidth ? anchorRect.width : undefined,
        opacity: pos ? undefined : 0,
        ...style
      }}
    >
      {children}
    </div>,
    document.body
  )
}
