import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Columns2, GitBranch, RefreshCw, Rows2 } from 'lucide-react'
import { Badge, EmptyState, IconButton, Segmented, Spinner } from '../common'
import { api } from '../../lib/api'
import type { GitFileChange, GitStatus } from '../../lib/types'
import { DiffLines, lineId, type LineComments } from './DiffView'
import { commentKey, formatComments, type DiffComment } from '../../lib/diffComments'
import { diffLines, parseUnifiedDiff, type DiffFile } from './diff'
import { basename, dirname } from './util'

export function useGitStatus(cwd: string, tick: number): { status: GitStatus | null; loading: boolean; error: string | null; refresh(): void } {
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!cwd) { setStatus(null); return }
    let dead = false
    setLoading(true)
    api.gitStatus(cwd)
      .then((s) => { if (!dead) { setStatus(s); setError(null) } })
      .catch((e) => { if (!dead) setError(String(e?.message || e)) })
      .finally(() => { if (!dead) setLoading(false) })
    return () => { dead = true }
  }, [cwd, tick, n])
  useEffect(() => {
    const on = (): void => setN((x) => x + 1)
    window.addEventListener('focus', on)
    return () => window.removeEventListener('focus', on)
  }, [])
  return { status, loading, error, refresh: () => setN((x) => x + 1) }
}

const STATUS_LABEL: Record<string, string> = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', '?': 'Untracked', U: 'Conflict', C: 'Copied' }

export function StatusChip({ s }: { s: string }) {
  const k = s === '??' ? '?' : s[0] || 'M'
  return <span className={'cd-fs cd-fs-' + (k === '?' ? 'u' : k.toLowerCase())} title={STATUS_LABEL[k] || k}>{k === '?' ? 'U' : k}</span>
}

export function FileRow({ f, onClick }: { f: GitFileChange; onClick(): void }) {
  return (
    <button type="button" className="cd-file" onClick={onClick}>
      <StatusChip s={f.status} />
      <span className="cd-file-name">{basename(f.path)}</span>
      <span className="cd-file-dir">{dirname(f.path) === '/' || dirname(f.path) === f.path ? '' : dirname(f.path)}</span>
      <span className="cd-file-counts">
        {!!f.additions && <span className="cd-add">+{f.additions}</span>}
        {!!f.deletions && <span className="cd-del">−{f.deletions}</span>}
      </span>
    </button>
  )
}

/** Review comments survive switching between files in the same window session. */
let reviewNotes: Record<string, DiffComment> = {}

export function ChangesPane({ cwd, tick }: { cwd: string; tick: number }) {
  const { status, loading, error, refresh } = useGitStatus(cwd, tick)
  const [sel, setSel] = useState<GitFileChange | null>(null)
  const [split, setSplit] = useState(false)
  const staged = useMemo(() => (status?.files || []).filter((f) => f.staged), [status])
  const unstaged = useMemo(() => (status?.files || []).filter((f) => !f.staged), [status])
  const total = (status?.files || []).reduce((a, f) => ({ add: a.add + (f.additions || 0), del: a.del + (f.deletions || 0) }), { add: 0, del: 0 })

  if (sel) return <DiffDetail cwd={cwd} file={sel} split={split} onSplit={setSplit} onBack={() => setSel(null)} tick={tick} />
  return (
    <div className="cd-pane-body">
      <div className="cd-pane-tools">
        <div className="cd-pane-summary">
          {status?.isRepo ? (
            <>
              <GitBranch size={13} /> <span className="nb-truncate">{status.branch || 'detached'}</span>
              {status.files.length > 0 && <span className="cd-file-counts"><span className="cd-add">+{total.add}</span><span className="cd-del">−{total.del}</span></span>}
            </>
          ) : null}
        </div>
        <IconButton label="Refresh" icon={loading ? <Spinner size={14} /> : <RefreshCw size={14} />} onClick={refresh} />
      </div>
      <div className="cd-pane-scroll">
        {error && <EmptyState compact title="Could not read git status" description={error} />}
        {!error && status && !status.isRepo && <EmptyState compact title="Not a git repository" description="Changes appear here once this folder is tracked by git." />}
        {!error && status?.isRepo && status.files.length === 0 && <EmptyState compact title="No changes" description="The working tree is clean." />}
        {!status && !error && <div className="cd-pane-loading"><Spinner /></div>}
        {staged.length > 0 && <Group title="Staged" files={staged} onPick={setSel} />}
        {unstaged.length > 0 && <Group title="Changes" files={unstaged} onPick={setSel} />}
        {status?.isRepo && (status.ahead || status.behind) ? (
          <div className="cd-pane-foot"><Badge size="sm">{status.ahead ? '↑' + status.ahead : ''} {status.behind ? '↓' + status.behind : ''}</Badge> vs upstream</div>
        ) : null}
      </div>
    </div>
  )
}

function Group({ title, files, onPick }: { title: string; files: GitFileChange[]; onPick(f: GitFileChange): void }) {
  return (
    <section className="cd-group">
      <h4>{title} <span>{files.length}</span></h4>
      {files.map((f) => <FileRow key={(f.staged ? 's:' : 'u:') + f.path} f={f} onClick={() => onPick(f)} />)}
    </section>
  )
}

function DiffDetail({ cwd, file, split, onSplit, onBack, tick }: { cwd: string; file: GitFileChange; split: boolean; onSplit(v: boolean): void; onBack(): void; tick: number }) {
  const [files, setFiles] = useState<DiffFile[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, DiffComment>>(() => reviewNotes)
  const sync = (n: Record<string, DiffComment>): void => { reviewNotes = n; setNotes(n) }
  const load = useCallback(async () => {
    try {
      const text = await api.gitDiff(cwd, file.path, file.staged)
      let parsed = parseUnifiedDiff(text)
      if (!text.trim() && (file.status === '?' || file.status === '??' || file.status === 'A')) {
        const abs = cwd.replace(/\/$/, '') + '/' + file.path
        const content = await api.readTextFile(abs, 400_000)
        const lines = diffLines([], content.split('\n')).map((l, i) => ({ ...l, newNo: i + 1 }))
        parsed = [{ path: file.path, lines, additions: lines.length, deletions: 0 }]
      }
      setFiles(parsed); setErr(null)
    } catch (e) { setErr(String((e as Error)?.message || e)); setFiles([]) }
  }, [cwd, file])
  useEffect(() => { void load() }, [load, tick])
  const d = files?.[0]
  const mine = Object.values(notes).filter((c) => c.path === file.path)
  const comments: LineComments = {
    byLine: Object.fromEntries(mine.map((c) => [(c.side === 'new' ? 'n' : 'o') + c.line, c.text])),
    onSave: (l, text) => {
      const side = l.newNo != null ? 'new' : 'old'
      const line = (l.newNo ?? l.oldNo) as number
      sync({ ...notes, [commentKey(file.path, side, line)]: { path: file.path, line, side, code: l.text, text: text.trim() } })
    },
    onRemove: (l) => {
      const side = l.newNo != null ? 'new' : 'old'
      const n = { ...notes }
      delete n[commentKey(file.path, side, (l.newNo ?? l.oldNo) as number)]
      sync(n)
    }
  }
  void lineId
  const total = Object.keys(notes).length
  return (
    <div className="cd-pane-body">
      <div className="cd-pane-tools">
        <IconButton label="Back to files" icon={<ArrowLeft size={15} />} onClick={onBack} />
        <div className="cd-pane-summary cd-diff-title" title={file.path}>
          <StatusChip s={file.status} />
          <span className="nb-truncate">{file.path}</span>
        </div>
        <Segmented
          size="sm"
          aria-label="Diff layout"
          value={split ? 'split' : 'unified'}
          onChange={(v) => onSplit(v === 'split')}
          options={[{ value: 'unified', icon: <Rows2 size={14} />, title: 'Unified' }, { value: 'split', icon: <Columns2 size={14} />, title: 'Split' }]}
        />
        <IconButton label="Refresh" icon={<RefreshCw size={14} />} onClick={() => void load()} />
      </div>
      <div className="cd-pane-scroll is-diff">
        {!files && <div className="cd-pane-loading"><Spinner /></div>}
        {err && <EmptyState compact title="Could not load diff" description={err} />}
        {files && !err && (!d || d.lines.length === 0) && <EmptyState compact title="No textual changes" description={d?.binary ? 'Binary file.' : 'Nothing to show for this file.'} />}
        {total > 0 && (
          <div className="cd-dc-bar">
            <span>{total} review comment{total === 1 ? '' : 's'}</span>
            <button type="button" onClick={() => sync({})}>Clear</button>
            <button type="button" className="is-primary" onClick={() => { window.dispatchEvent(new CustomEvent('nimbus:review-comments', { detail: { text: formatComments(Object.values(notes)) } })); sync({}) }}>Send to agent</button>
          </div>
        )}
        {d && d.lines.length > 0 && <DiffLines lines={d.lines} split={split} max={1500} className="is-pane" comments={comments} />}
      </div>
    </div>
  )
}
