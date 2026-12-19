import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ToolCall } from '../../lib/types'
import { summarizeToolCalls } from '../../lib/toolSummary'
import { useT } from '../../lib/i18n/useT'

/** Collapsed one-line summary of a run of tool calls (OpenCode style). Hover reveals the caret; clicking expands the full rows. */
export function ToolGroup({ calls, defaultOpen, children }: { calls: ToolCall[]; defaultOpen?: boolean; children: ReactNode }) {
  const t = useT()
  const [open, setOpen] = useState(!!defaultOpen)
  if (!calls.length) return null
  const failed = calls.some((c) => c.status === 'error')
  return (
    <div className="cd-toolgroup">
      <button type="button" className="cd-toolgroup-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="cd-toolgroup-label">
          {summarizeToolCalls(calls)}
          {failed && <span className="cd-st-err">{t('chat.toolGroup.someFailed')}</span>}
        </span>
        <span className="cd-toolgroup-caret">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
      </button>
      {open && <div className="cd-toolgroup-body">{children}</div>}
    </div>
  )
}
