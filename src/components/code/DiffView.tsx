import { useMemo, useState } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { toSplit, type DiffLine } from './diff'
import { useT } from '../../lib/i18n/useT'

export interface LineComments {
  /** existing comment text by `lineId(line)` */
  byLine: Record<string, string>
  onSave(line: DiffLine, text: string): void
  onRemove(line: DiffLine): void
}

export function lineId(l: DiffLine): string { return l.newNo != null ? 'n' + l.newNo : 'o' + l.oldNo }

export function DiffLines({ lines, max = 400, split = false, className = '', comments }: { lines: DiffLine[]; max?: number; split?: boolean; className?: string; comments?: LineComments }) {
  const t = useT()
  const [all, setAll] = useState(false)
  const shown = all ? lines : lines.slice(0, max)
  const rows = useMemo(() => (split ? toSplit(shown) : null), [shown, split])
  return (
    <div className={'cd-diff ' + (split ? 'is-split ' : '') + className} role="table" aria-label={t('code.diff.aria')}>
      {split && rows
        ? rows.map((r, i) =>
            r.hunk ? (
              <div key={i} className="cd-dl cd-dl-hunk"><span className="cd-dl-text">{r.hunk.text}</span></div>
            ) : (
              <div key={i} className="cd-split-row">
                <SplitCell l={r.left} side="old" comments={comments} />
                <SplitCell l={r.right} side="new" comments={comments} />
              </div>
            )
          )
        : shown.map((l, i) => <Line key={i} l={l} comments={comments} />)}
      {!all && lines.length > max && (
        <button type="button" className="cd-more" onClick={() => setAll(true)}>{t('code.diff.showMore', { count: lines.length - max })}</button>
      )}
    </div>
  )
}

function CommentBox({ l, comments, onClose }: { l: DiffLine; comments: LineComments; onClose(): void }) {
  const tr = useT()
  const [t, setT] = useState(comments.byLine[lineId(l)] || '')
  return (
    <div className="cd-dc-box">
      <textarea autoFocus value={t} rows={2} placeholder={tr('code.diff.commentPlaceholder')} onChange={(e) => setT(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && t.trim()) { comments.onSave(l, t); onClose() } else if (e.key === 'Escape') { e.stopPropagation(); onClose() } }} />
      <div className="cd-dc-actions">
        {comments.byLine[lineId(l)] != null && <button type="button" onClick={() => { comments.onRemove(l); onClose() }}>{tr('code.diff.delete')}</button>}
        <button type="button" onClick={onClose}>{tr('code.diff.cancel')}</button>
        <button type="button" className="is-primary" disabled={!t.trim()} onClick={() => { comments.onSave(l, t); onClose() }}>{tr('code.diff.save')}</button>
      </div>
    </div>
  )
}

function AddBtn({ onClick }: { onClick(): void }) {
  const t = useT()
  return <button type="button" className="cd-dc-add" aria-label={t('code.diff.addComment')} title={t('code.diff.commentOnLine')} onClick={onClick}><MessageSquarePlus size={12} /></button>
}

function Line({ l, comments }: { l: DiffLine; comments?: LineComments }) {
  const [open, setOpen] = useState(false)
  const sign = l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '
  const can = !!comments && (l.kind === 'add' || l.kind === 'del' || l.kind === 'ctx')
  const existing = comments?.byLine[lineId(l)]
  return (
    <>
    <div className={'cd-dl cd-dl-' + l.kind + (existing ? ' has-comment' : '')} role="row">
      {can && <AddBtn onClick={() => setOpen(true)} />}
      {l.kind !== 'hunk' && l.kind !== 'meta' && (
        <>
          <span className="cd-dl-no">{l.oldNo ?? ''}</span>
          <span className="cd-dl-no">{l.newNo ?? ''}</span>
          <span className="cd-dl-sign" aria-hidden>{sign}</span>
        </>
      )}
      <span className="cd-dl-text">{l.text || ' '}</span>
    </div>
    {existing && !open && <button type="button" className="cd-dc-note" onClick={() => setOpen(true)}>{existing}</button>}
    {open && comments && <CommentBox l={l} comments={comments} onClose={() => setOpen(false)} />}
    </>
  )
}

function SplitCell({ l, side, comments }: { l?: DiffLine; side: 'old' | 'new'; comments?: LineComments }) {
  const [open, setOpen] = useState(false)
  if (!l) return <div className="cd-sc cd-sc-empty" />
  const kind = l.kind === 'ctx' ? 'ctx' : l.kind
  return (
    <div className={'cd-sc cd-dl-' + kind + (comments?.byLine[lineId(l)] ? ' has-comment' : '')}>
      {comments && <AddBtn onClick={() => setOpen(true)} />}
      <span className="cd-dl-no">{side === 'old' ? l.oldNo ?? '' : l.newNo ?? ''}</span>
      <span className="cd-dl-text">{l.text || ' '}</span>
      {open && comments && <CommentBox l={l} comments={comments} onClose={() => setOpen(false)} />}
    </div>
  )
}
