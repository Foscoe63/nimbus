import { useMemo, useState, type ReactNode } from 'react'
import { useModMask } from '../mods/useModMask'
import { ModTree } from '../mods/ModTree'
import {
  AlertCircle, Bell, Bot, Camera, Check, ChevronRight, Eye, FileCode2, FilePlus2, FileText, FolderSearch, GitFork, Globe, HelpCircle, Keyboard, ListChecks, Map as MapIcon,
  Monitor, MousePointerClick, Pencil, Plug, Search, Smartphone, Sparkles, Terminal, Users, Workflow, X, Ban, Wrench, BookOpen, Timer
} from 'lucide-react'
import { Spinner } from '../common'
import type { ToolCall } from '../../lib/types'
import { DiffLines } from './DiffView'
import { countDiff, diffLines, editToDiff, type DiffLine } from './diff'
import { IconButton } from '../common'
import { MAX_OUTPUT_CHARS, canonTool, clip, fmtDuration, isHtmlPath, isSvgPath, relPath, str, toolFilePath } from './util'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export type ViewLevel = 'normal' | 'focus' | 'thinking' | 'verbose'

function iconFor(name: string, input?: Record<string, unknown>): ReactNode {
  const c = canonTool(name)
  const p = { size: 14, strokeWidth: 1.9 }
  if (name === 'computer' || name.startsWith('computer_')) {
    const op = name === 'computer' ? str(input?.action || '') : name.slice('computer_'.length)
    if (op.includes('screenshot') || op === 'capture') return <Camera {...p} />
    if (op.includes('click') || op.includes('mouse') || op.includes('scroll') || op.includes('drag') || op === 'move') return <MousePointerClick {...p} />
    if (op.includes('type') || op.includes('key')) return <Keyboard {...p} />
    return <Monitor {...p} />
  }
  if (name.startsWith('browser_')) return <Globe {...p} />
  if (name === 'simulator' || name.startsWith('simulator_')) return <Smartphone {...p} />
  if (name === 'android' || name.startsWith('android_')) return <Smartphone {...p} />
  switch (c) {
    case 'Bash': return <Terminal {...p} />
    case 'Read': return <FileText {...p} />
    case 'Glob': return <FolderSearch {...p} />
    case 'Grep': return <Search {...p} />
    case 'Edit': case 'NotebookEdit': return <Pencil {...p} />
    case 'Write': return <FilePlus2 {...p} />
    case 'WebFetch': case 'WebSearch': return <Globe {...p} />
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': case 'TaskGet': case 'TaskList': case 'TaskStop': return <ListChecks {...p} />
    case 'Skill': case 'ListSkills': return <Sparkles {...p} />
    case 'Agent': case 'SendMessage': return <Bot {...p} />
    case 'AskUserQuestion': return <HelpCircle {...p} />
    case 'EnterPlanMode': case 'ExitPlanMode': return <MapIcon {...p} />
    case 'Monitor': return <Timer {...p} />
    case 'ListAgents': return <Users {...p} />
    case 'PushNotification': return <Bell {...p} />
    case 'LSP': return <FileCode2 {...p} />
    case 'Workflow': return <Workflow {...p} />
    case 'start_session': case 'hand_off_to_session': return <GitFork {...p} />
    case 'list_sessions': return <Users {...p} />
    case 'read_transcript': case 'get_session': return <BookOpen {...p} />
    case 'send_message': return <Bot {...p} />
    case 'stop_session': return <Ban {...p} />
    case 'SimulatorList': case 'SimulatorBoot': case 'SimulatorShutdown': case 'SimulatorErase': case 'SimulatorInstall': case 'SimulatorLaunch': case 'SimulatorScreenshot': case 'SimulatorOpenUrl': return <Smartphone {...p} />
    default: return name.startsWith('mcp__') ? <Plug {...p} /> : <Wrench {...p} />
  }
}

export function Output({ text, className = '', defaultAll = false }: { text: string; className?: string; defaultAll?: boolean }) {
  const t = useT()
  const [all, setAll] = useState(defaultAll)
  const long = text.length > MAX_OUTPUT_CHARS
  return (
    <div className={'cd-output ' + className}>
      <pre>{all || !long ? text : text.slice(0, MAX_OUTPUT_CHARS) + '\n…'}</pre>
      {long && (
        <button type="button" className="cd-more" onClick={() => setAll(!all)}>
          {all ? t('code.output.showLess') : t('code.output.showMore', { count: (text.length - MAX_OUTPUT_CHARS).toLocaleString() })}
        </button>
      )}
    </div>
  )
}

function prettify(s: string): string {
  return s.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function summaryOf(call: ToolCall, cwd?: string): { label: string; detail: string } {
  const t = getT()
  const c = canonTool(call.name)
  const i = call.input || {}
  if (call.name === 'computer' || call.name.startsWith('computer_')) {
    const op = call.name === 'computer' ? str(i.action) : call.name.slice('computer_'.length)
    const label = op === 'screenshot' ? t('code.tool.screenshot') : prettify(op)
    const detail = str(i.text || i.prompt || i.description || (i.keys ? (Array.isArray(i.keys) ? i.keys.join('+') : str(i.keys)) : '') || (i.x != null ? Math.round(Number(i.x)) + ', ' + Math.round(Number(i.y)) : '') || str(i.path || i.file_path || i.app || i.url))
    return { label, detail }
  }
  if (call.name === 'simulator' || call.name.startsWith('simulator_')) {
    const op = call.name === 'simulator' ? str(i.action) : call.name.slice('simulator_'.length)
    const dev = str(i.device || i.deviceName || i.name || '')
    const label = op === 'screenshot' ? t('code.tool.simulatorScreenshot') : t('code.tool.simulatorLabel', { op: prettify(op) + (dev ? ' ' + dev : '') })
    const detail = str(i.appPath || i.path || i.bundleId || i.url || i.udid || dev)
    return { label, detail }
  }
  if (call.name === 'android' || call.name.startsWith('android_')) {
    const op = call.name === 'android' ? str(i.action) : call.name.slice('android_'.length)
    const detail = str(i.serial || i.avd || i.name || i.app_path || i.package || i.cwd || i.project_path || i.url || '')
    return { label: 'Android ' + prettify(op), detail }
  }
  if (call.name.startsWith('browser_')) {
    const op = call.name.slice('browser_'.length)
    const label = t('code.tool.browserLabel', { op: prettify(op) })
    const detail = str(i.url || i.selector || i.text || i.script || i.prompt || i.query || '')
    return { label, detail: clip(detail, 90) }
  }
  switch (c) {
    case 'Bash': return { label: 'Bash', detail: str(i.command) }
    case 'Read': {
      const range = i.offset || i.limit ? ' (' + (i.offset ?? 1) + (i.limit ? '–' + (Number(i.offset ?? 1) + Number(i.limit)) : '+') + ')' : ''
      return { label: 'Read', detail: relPath(toolFilePath(call), cwd) + range }
    }
    case 'Glob': return { label: 'Glob', detail: str(i.pattern) + (i.path ? t('code.tool.inPath', { path: relPath(str(i.path), cwd) }) : '') }
    case 'Grep': return { label: 'Grep', detail: str(i.pattern) + (i.path ? t('code.tool.inPath', { path: relPath(str(i.path), cwd) }) : '') + (i.glob ? ' (' + str(i.glob) + ')' : '') }
    case 'Edit': return { label: 'Edit', detail: relPath(toolFilePath(call), cwd) }
    case 'Write': return { label: 'Write', detail: relPath(toolFilePath(call), cwd) }
    case 'NotebookEdit': return { label: 'Notebook', detail: relPath(toolFilePath(call), cwd) + (i.edit_mode ? ' · ' + str(i.edit_mode) : '') }
    case 'WebFetch': return { label: 'Fetch', detail: str(i.url) }
    case 'WebSearch': return { label: 'Search', detail: str(i.query) }
    case 'TodoWrite': return { label: 'Tasks', detail: t('code.tool.updatedTaskList') + (Array.isArray(i.todos) ? ' (' + i.todos.length + ')' : '') }
    case 'TaskCreate': return { label: 'Task', detail: t('code.tool.created', { subject: str(i.subject) }) }
    case 'TaskUpdate': return { label: 'Task', detail: t('code.tool.updatedTask', { id: str(i.taskId) }) + (i.status ? ' → ' + str(i.status) : '') }
    case 'TaskGet': case 'TaskList': return { label: 'Task', detail: c === 'TaskGet' ? t('code.tool.lookedUp', { id: str(i.taskId) }) : t('code.tool.listedTasks') }
    case 'TaskStop': return { label: 'Stop', detail: str(i.task_id ?? i.shell_id) }
    case 'Skill': return { label: 'Skill', detail: str(i.skill) + (i.args ? ' ' + str(i.args) : '') }
    case 'AskUserQuestion': return { label: 'Question', detail: Array.isArray(i.questions) ? (i.questions.length === 1 ? t('code.tool.questionOne', { count: i.questions.length }) : t('code.tool.questionsMany', { count: i.questions.length })) : t('code.tool.askedYou') }
    case 'EnterPlanMode': return { label: 'Plan mode', detail: t('code.tool.enteredPlanMode') }
    case 'ExitPlanMode': return { label: 'Plan mode', detail: t('code.tool.presentedPlan') }
    case 'SendMessage': return { label: 'Message', detail: t('code.tool.messageTo', { to: str(i.to), message: clip(str(i.message), 80) }) }
    case 'Monitor': return { label: 'Monitor', detail: str(i.description || i.command) }
    case 'ListAgents': return { label: 'Agents', detail: Array.isArray(i.types) ? i.types.join(', ') : t('code.tool.listedSubagents') }
    case 'PushNotification': return { label: 'Notify', detail: str(i.title || i.message || i.body) }
    case 'LSP': return { label: 'LSP', detail: str(i.operation || i.method || '') + (toolFilePath(call) ? ' ' + relPath(toolFilePath(call), cwd) : '') + (i.line ? ':' + str(i.line) : '') }
    case 'SimulatorList': return { label: t('code.tool.simListDevices'), detail: str(i.runtime || '') }
    case 'SimulatorBoot': return { label: t('code.tool.simBoot', { device: str(i.device || i.deviceName || i.name) || t('code.tool.device') }), detail: str(i.udid || '') }
    case 'SimulatorShutdown': return { label: t('code.tool.simShutdown'), detail: str(i.udid || str(i.device || i.deviceName || '')) }
    case 'SimulatorErase': return { label: t('code.tool.simErase'), detail: str(i.udid || '') }
    case 'SimulatorInstall': return { label: t('code.tool.simInstall'), detail: str(i.appPath || i.path || '') }
    case 'SimulatorLaunch': return { label: t('code.tool.simLaunch'), detail: str(i.bundleId || i.bundle_id || '') }
    case 'SimulatorScreenshot': return { label: t('code.tool.simulatorScreenshot'), detail: str(i.udid || '') }
    case 'SimulatorOpenUrl': return { label: t('code.tool.simOpenUrl'), detail: str(i.url || '') }
    case 'Workflow': {
      const name = str(i.name || i.title || i.description || '')
      const phases = (call.output || '').match(/phase/gi)?.length
      return { label: 'Workflow', detail: (name || t('code.tool.ranWorkflow')) + (phases ? t('code.tool.phases', { count: phases }) : '') }
    }
    case 'start_session': return { label: 'Session', detail: str(i.title || i.prompt) }
    case 'hand_off_to_session': return { label: 'Hand off', detail: str(i.title || i.remaining_plan) }
    case 'list_sessions': return { label: 'Sessions', detail: i.linked ? t('code.sidebar.linked') : '' }
    case 'read_transcript': return { label: 'Transcript', detail: str(i.session_id) }
    case 'get_session': return { label: 'Session', detail: str(i.session_id) }
    case 'send_message': return { label: 'Session message', detail: str(i.session_id) + (i.message ? ': ' + clip(str(i.message), 80) : '') }
    case 'stop_session': return { label: 'Stop session', detail: str(i.session_id) }
    default: {
      if (call.name.startsWith('mcp__')) {
        const [, server, ...tool] = call.name.split('__')
        const preview = clip(Object.entries(i).filter(([k]) => !k.startsWith('__')).map(([k, v]) => k + '=' + str(v)).join(' '), 90)
        return { label: server, detail: tool.join('__') + (preview ? ' ' + preview : '') }
      }
      const preview = clip(Object.entries(i).filter(([k]) => !k.startsWith('__')).map(([k, v]) => k + '=' + str(v)).join(' '), 90)
      return { label: c, detail: preview }
    }
  }
}

export function useEditDiff(call: ToolCall): { lines: DiffLine[]; add: number; del: number } | null {
  const c = canonTool(call.name)
  const i = call.input || {}
  const key = c === 'Edit' ? str(i.old_string).length + ':' + str(i.new_string).length + call.id : c === 'Write' ? str(i.content).length + call.id : ''
  return useMemo(() => {
    if (c === 'Edit') {
      const lines = editToDiff(str(i.old_string), str(i.new_string))
      return { lines, ...flat(countDiff(lines)) }
    }
    if (c === 'Write') {
      const content = str(i.content)
      const lines: DiffLine[] = diffLines([], content.split('\n')).map((l, n) => ({ ...l, newNo: n + 1 }))
      return { lines, add: lines.length, del: 0 }
    }
    return null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
}
const flat = (c: { add: number; del: number }) => ({ add: c.add, del: c.del })

export function StatusGlyph({ status }: { status: ToolCall['status'] }) {
  if (status === 'running' || status === 'pending') return <Spinner size={13} />
  const t = getT()
  if (status === 'awaiting') return <span className="cd-tl-await" title={t('code.tool.waitingApproval')}>{t('code.tool.waiting')}</span>
  if (status === 'error') return <X size={14} className="cd-st-err" aria-label={t('code.tool.failed')} />
  if (status === 'denied') return <span className="cd-tl-denied"><Ban size={12} /> {t('code.tool.denied')}</span>
  return <Check size={14} className="cd-st-ok" aria-label={t('code.tool.done')} />
}

export function ToolLine({ call, cwd, view = 'normal', compact, onOpenPreview }: { call: ToolCall; cwd?: string; view?: ViewLevel; compact?: boolean; onOpenPreview?: (path: string) => void }) {
  const t = useT()
  const c = canonTool(call.name)
  // Mods may redraw this row's input/output (e.g. screen-share masking) via ui.render ToolUse.
  const settled = call.status === 'done' || call.status === 'error' || call.status === 'denied'
  const { mask, refresh } = useModMask('ToolUse', settled ? {
    tool_use_id: call.id,
    tool: c,
    input: call.input || {},
    output: call.output || '',
    isRunning: false,
    isErrored: call.status === 'error' || call.status === 'denied',
    isInterrupted: false
  } : null, settled)
  const shownCall: ToolCall = mask.kind === 'props'
    ? { ...call, input: (mask.props.input ?? call.input) as ToolCall['input'], output: typeof mask.props.output === 'string' ? mask.props.output : call.output }
    : call
  const edit = useEditDiff(shownCall)
  const small = edit ? edit.add + edit.del <= 14 : false
  const [open, setOpen] = useState<boolean | null>(null)
  const expanded = open ?? (view === 'verbose' || (edit != null && small && call.status !== 'denied'))
  const { label, detail } = summaryOf(shownCall, cwd)
  const out = shownCall.output || ''
  const hasBody = !!(out || edit || c === 'Bash' || Object.keys(call.input || {}).filter((k) => !k.startsWith('__')).length)
  const dur = fmtDuration(call.durationMs)
  const filePath = toolFilePath(call)
  return (
    <div className={'cd-tl' + (expanded ? ' is-open' : '') + ' st-' + call.status + (compact ? ' is-compact' : '')} data-tool={c}>
      <button
        type="button"
        className="cd-tl-head"
        onClick={() => hasBody && setOpen(!expanded)}
        aria-expanded={hasBody ? expanded : undefined}
        title={str(call.input?.description) || undefined}
      >
        <span className="cd-tl-icon">{iconFor(call.name, call.input)}</span>
        <span className="cd-tl-name">{label}</span>
        <span className={'cd-tl-detail' + (c === 'Bash' ? ' is-mono' : '')}>{detail}</span>
        {edit && (
          <span className="cd-tl-counts">
            {edit.add > 0 && <span className="cd-add">+{edit.add}</span>}
            {edit.del > 0 && <span className="cd-del">−{edit.del}</span>}
          </span>
        )}
        <span className="cd-tl-end">
          {dur && call.status !== 'running' && <span className="cd-tl-dur">{dur}</span>}
          {call.status !== 'done' && <StatusGlyph status={call.status} />}
          {hasBody && <ChevronRight size={13} className="cd-tl-chev" aria-hidden />}
        </span>
      </button>
      {expanded && hasBody && mask.kind === 'tree' && (
        <div className="cd-tl-body">
          <ModTree node={mask.tree} ctx={{ component: 'ToolUse', requestId: 'msg' }} onAfter={refresh} />
        </div>
      )}
      {expanded && hasBody && mask.kind !== 'tree' && (
        <div className="cd-tl-body">
          {c === 'Bash' && <pre className="cd-cmd"><span className="cd-prompt">$</span> {str(shownCall.input?.command)}</pre>}
          {edit && (
            <div className="cd-edit">
              <div className="cd-edit-path" title={filePath}>
                <span className="nb-truncate">{relPath(filePath, cwd)}</span>
                {onOpenPreview && filePath && isHtmlPath(filePath) && (
                  <IconButton label={t('code.tool.openPreview')} icon={<Eye size={13} />} onClick={() => onOpenPreview(filePath)} />
                )}
              </div>
              <DiffLines lines={edit.lines} max={160} />
            </div>
          )}
          {c === 'Write' && isSvgPath(filePath) && str(call.input?.content).length < 8000 && str(call.input?.content).includes('<svg') && (
            <img className="cd-svg-thumb" src={'data:image/svg+xml;utf8,' + encodeURIComponent(str(call.input.content))} alt={relPath(filePath, cwd)} title={relPath(filePath, cwd)} />
          )}
          {!edit && c !== 'Bash' && c !== 'Read' && c !== 'Grep' && c !== 'Glob' && (
            <InputPreview call={shownCall} />
          )}
          {out && (!edit || call.status === 'error' || call.status === 'denied') && <Output text={out} className={call.status === 'error' ? 'is-error' : ''} defaultAll={view === 'verbose' && out.length < 6000} />}
          {call.status === 'running' && !out && <div className="cd-muted-line">{t('code.tool.running')}</div>}
        </div>
      )}
    </div>
  )
}

function InputPreview({ call }: { call: ToolCall }) {
  const entries = Object.entries(call.input || {}).filter(([k]) => !k.startsWith('__'))
  if (!entries.length) return null
  return (
    <dl className="cd-kv">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{clip(typeof v === 'string' ? v : JSON.stringify(v, null, 1), 600)}</dd>
        </div>
      ))}
    </dl>
  )
}

export { AlertCircle, BookOpen }
