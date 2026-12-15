import { useMemo, useState } from 'react'
import { toSplit, type DiffLine } from './diff'

export function DiffLines({ lines, max = 400, split = false, className = '' }: { lines: DiffLine[]; max?: number; split?: boolean; className?: string }) {
  const [all, setAll] = useState(false)
  const shown = all ? lines : lines.slice(0, max)
  const rows = useMemo(() => (split ? toSplit(shown) : null), [shown, split])
  return (
    <div className={'cd-diff ' + (split ? 'is-split ' : '') + className} role="table" aria-label="Diff">
      {split && rows
        ? rows.map((r, i) =>
            r.hunk ? (
              <div key={i} className="cd-dl cd-dl-hunk"><span className="cd-dl-text">{r.hunk.text}</span></div>
            ) : (
              <div key={i} className="cd-split-row">
                <SplitCell l={r.left} side="old" />
                <SplitCell l={r.right} side="new" />
              </div>
            )
          )
        : shown.map((l, i) => <Line key={i} l={l} />)}
      {!all && lines.length > max && (
        <button type="button" className="cd-more" onClick={() => setAll(true)}>Show {lines.length - max} more lines</button>
      )}
    </div>
  )
}

function Line({ l }: { l: DiffLine }) {
  const sign = l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '
  return (
    <div className={'cd-dl cd-dl-' + l.kind} role="row">
      {l.kind !== 'hunk' && l.kind !== 'meta' && (
        <>
          <span className="cd-dl-no">{l.oldNo ?? ''}</span>
          <span className="cd-dl-no">{l.newNo ?? ''}</span>
          <span className="cd-dl-sign" aria-hidden>{sign}</span>
        </>
      )}
      <span className="cd-dl-text">{l.text || ' '}</span>
    </div>
  )
}

function SplitCell({ l, side }: { l?: DiffLine; side: 'old' | 'new' }) {
  if (!l) return <div className="cd-sc cd-sc-empty" />
  const kind = l.kind === 'ctx' ? 'ctx' : l.kind
  return (
    <div className={'cd-sc cd-dl-' + kind}>
      <span className="cd-dl-no">{side === 'old' ? l.oldNo ?? '' : l.newNo ?? ''}</span>
      <span className="cd-dl-text">{l.text || ' '}</span>
    </div>
  )
}
