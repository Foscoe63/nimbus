import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Columns2, GitBranch, RefreshCw, Rows2 } from 'lucide-react'
import { Badge, EmptyState, IconButton, Segmented, Spinner } from '../common'
import { api } from '../../lib/api'
import type { Conversation, GitFileChange, GitStatus } from '../../lib/types'
import { DiffLines, lineId, type LineComments } from './DiffView'
import { commentKey, formatComments, type DiffComment } from '../../lib/diffComments'
import { diffLines, parseUnifiedDiff, type DiffFile } from './diff'
import { basename, dirname } from './util'
import { outsideFiles } from './outsideFiles'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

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

const STATUS_LABEL_KEY: Record<string, string> = { M: 'code.changes.modified', A: 'code.changes.added', D: 'code.changes.deleted', R: 'code.changes.renamed', '?': 'code.changes.untracked', U: 'code.changes.conflict', C: 'code.changes.copied' }

export function StatusChip({ s }: { s: string }) {
  const k = s === '??' ? '?' : s[0] || 'M'
  return <span className={'cd-fs cd-fs-' + (k === '?' ? 'u' : k.toLowerCase())} title={STATUS_LABEL_KEY[k] ? getT()(STATUS_LABEL_KEY[k]) : k}>{k === '?' ? 'U' : k}</span>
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

export function ChangesPane({ cwd, tick, messages, onOpenFile }: { cwd: string; tick: number; messages: Conversation['messages']; onOpenFile(path: string): void }) {
  const t = useT()
  const { status, loading, error, refresh } = useGitStatus(cwd, tick)
  const [sel, setSel] = useState<GitFileChange | null>(null)
  const [split, setSplit] = useState(false)
  const outside = useMemo(() => outsideFiles(messages, cwd), [messages, cwd])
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
              <GitBranch size={13} /> <span className="nb-truncate">{status.branch || t('code.changes.detached')}</span>
              {status.files.length > 0 && <span className="cd-file-counts"><span className="cd-add">+{total.add}</span><span className="cd-del">−{total.del}</span></span>}
            </>
          ) : null}
        </div>
        <IconButton label={t('code.changes.refresh')} icon={loading ? <Spinner size={14} /> : <RefreshCw size={14} />} onClick={refresh} />
      </div>
      <div className="cd-pane-scroll">
        {error && <EmptyState compact title={t('code.changes.statusReadFailed')} description={error} />}
        {!error && status && !status.isRepo && <EmptyState compact title={t('code.changes.notRepoTitle')} description={t('code.changes.notRepoDesc')} />}
        {!error && status?.isRepo && status.files.length === 0 && outside.length === 0 && <EmptyState compact title={t('code.changes.noChangesTitle')} description={t('code.changes.noChangesDesc')} />}
        {!status && !error && <div className="cd-pane-loading"><Spinner /></div>}
        {staged.length > 0 && <Group title={t('code.changes.staged')} files={staged} onPick={setSel} />}
        {unstaged.length > 0 && <Group title={t('code.changes.changes')} files={unstaged} onPick={setSel} />}
        {outside.length > 0 && (
          <section className="cd-group">
            <h4>{t('code.changes.outsideFolder')} <span>{outside.length}</span></h4>
            {outside.map((path) => (
              <button key={path} type="button" className="cd-file" title={path} onClick={() => onOpenFile(path)}>
                <span className="cd-file-name">{basename(path)}</span>
                <span className="cd-file-dir">{dirname(path)}</span>
              </button>
            ))}
          </section>
        )}
        {status?.isRepo && (status.ahead || status.behind) ? (
          <div className="cd-pane-foot"><Badge size="sm">{status.ahead ? '↑' + status.ahead : ''} {status.behind ? '↓' + status.behind : ''}</Badge> {t('code.changes.vsUpstream')}</div>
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
  const t = useT()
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
        <IconButton label={t('code.changes.backToFiles')} icon={<ArrowLeft size={15} />} onClick={onBack} />
        <div className="cd-pane-summary cd-diff-title" title={file.path}>
          <StatusChip s={file.status} />
          <span className="nb-truncate">{file.path}</span>
        </div>
        <Segmented
          size="sm"
          aria-label={t('code.changes.diffLayoutAria')}
          value={split ? 'split' : 'unified'}
          onChange={(v) => onSplit(v === 'split')}
          options={[{ value: 'unified', icon: <Rows2 size={14} />, title: t('code.changes.unified') }, { value: 'split', icon: <Columns2 size={14} />, title: t('code.changes.split') }]}
        />
        <IconButton label={t('code.changes.refresh')} icon={<RefreshCw size={14} />} onClick={() => void load()} />
      </div>
      <div className="cd-pane-scroll is-diff">
        {!files && <div className="cd-pane-loading"><Spinner /></div>}
        {err && <EmptyState compact title={t('code.changes.diffLoadFailed')} description={err} />}
        {files && !err && (!d || d.lines.length === 0) && <EmptyState compact title={t('code.changes.noTextualChanges')} description={d?.binary ? t('code.changes.binaryFile') : t('code.changes.nothingToShow')} />}
        {total > 0 && (
          <div className="cd-dc-bar">
            <span>{total === 1 ? t('code.changes.reviewCommentOne', { count: total }) : t('code.changes.reviewComments', { count: total })}</span>
            <button type="button" onClick={() => sync({})}>{t('code.changes.clear')}</button>
            <button type="button" className="is-primary" onClick={() => { window.dispatchEvent(new CustomEvent('nimbus:review-comments', { detail: { text: formatComments(Object.values(notes)) } })); sync({}) }}>{t('code.changes.sendToAgent')}</button>
          </div>
        )}
        {d && d.lines.length > 0 && <DiffLines lines={d.lines} split={split} max={1500} className="is-pane" comments={comments} />}
      </div>
    </div>
  )
}
