import type { ReactNode } from 'react'
import { Markdown } from '../../lib/markdown'
import { ModTree } from './ModTree'
import { useModMask } from './useModMask'

/** Plain-text transcript row, drawn through the mods' ui.render hooks when any hook them. */
export function MaskedText({ component, text, enabled = true, className, style, modProps }: {
  component: string
  text: string
  enabled?: boolean
  className?: string
  style?: React.CSSProperties
  /** Extra contract props for the mod render hook (e.g. CommandOutput's command/isErrored). */
  modProps?: Record<string, unknown>
}): ReactNode {
  const { mask, refresh } = useModMask(component, text ? { ...(modProps || {}), text } : null, enabled)
  if (mask.kind === 'tree') return <ModTree node={mask.tree} ctx={{ component, requestId: 'msg' }} onAfter={refresh} />
  const shown = mask.kind === 'text' ? mask.text : text
  return <span className={className} style={style} data-selectable>{shown}</span>
}

/** Markdown transcript row (assistant messages), masked the same way. */
export function MaskedMarkdown({ component, text, enabled = true, className, attrs }: {
  component: string
  text: string
  enabled?: boolean
  className?: string
  attrs?: Record<string, string>
}): ReactNode {
  const { mask, refresh } = useModMask(component, text ? { text, isFirstOfReply: false } : null, enabled)
  if (mask.kind === 'tree') {
    return <div className={className} {...attrs}><ModTree node={mask.tree} ctx={{ component, requestId: 'msg' }} onAfter={refresh} /></div>
  }
  const shown = mask.kind === 'text' ? mask.text : text
  return <div className={className} {...attrs}><Markdown content={shown} /></div>
}