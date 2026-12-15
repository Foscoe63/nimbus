import type { ReactNode } from 'react'
import { formatAcceleratorParts } from './format'

export interface KbdProps {
  /** Electron accelerator; each key renders in its own box (⇧ ⌘ K). */
  accelerator?: string
  /** Literal content, e.g. <Kbd>Esc</Kbd>. */
  children?: ReactNode
  /** 'inverse' for use inside tooltips. */
  tone?: 'default' | 'inverse'
  className?: string
}

/** Keyboard key cap(s). */
export function Kbd({ accelerator, children, tone = 'default', className }: KbdProps) {
  const parts = accelerator ? formatAcceleratorParts(accelerator) : []
  if (!parts.length) return <kbd className={'nb-kbd ' + (tone === 'inverse' ? 'is-inverse ' : '') + (className || '')}>{children}</kbd>
  return (
    <span className={'nb-kbd-group ' + (className || '')}>
      {parts.map((p, i) => <kbd key={i} className={'nb-kbd' + (tone === 'inverse' ? ' is-inverse' : '')}>{p}</kbd>)}
    </span>
  )
}
