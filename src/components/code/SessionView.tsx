import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Copy, Eye, FolderOpen, Laptop, Pencil, PanelRight, Pin, PinOff, Share, Trash2, LayoutPanelLeft, X, History } from 'lucide-react'
import { Button, ConfirmDialog, IconButton, Menu, Modal, Spinner, toast, type MenuItem } from '../common'
import { Markdown } from '../../lib/markdown'
import { api, uid } from '../../lib/api'
import type { AppConfig, Attachment, ChatMessage, Conversation, Effort, PermissionMode, SkillInfo } from '../../lib/types'
import { accelFor } from '../../../shared/shortcuts'
import { Composer, type ComposerHandle } from './Composer'
import { TaskList } from './Cards'
import { SLASH_META, type SlashCommand } from './slash'
import { runModCommand, useModsInfo } from '../mods/store'
import { ModBand, ModStatusLine } from '../mods/ModsChrome'
import { Transcript } from './Transcript'
import { SubagentStrip } from './SubagentStrip'
import type { ViewLevel } from './ToolLine'
import {
  addNote, applyCowork, compactSession, replaceMessages, effectiveMessages, recoverInterrupted, removeQueued, retryLast, sendMessage, sendQueuedNow,
  setPlanMode, stopRun, stopTask, useLive
} from './useAgentRun'
import { afterLastClear, FEEDBACK_URL, clip, contextBreakdown, copyText, isSshCwd, sessionEnv, transcriptToMarkdown } from './util'

export interface SessionViewProps {
  session: Conversation
  config: AppConfig
  models: Record<string, string[]>
  skills: SkillInfo[]
  mcpTools: number
  view: ViewLevel
  onView(v: ViewLevel): void
  panelOpen: boolean
  onTogglePanel(): void
  onShowDetails(): void
  onShowChanges(): void
  onSessionChange(c: Conversation): void
  onCreateSession(init: { cwd: string; title?: string; worktree?: boolean; prompt?: string }): Conversation
  onDeleteSession?(id: string): void
  onOpenArtifact?(path: string): void
  onOpenSettings(page?: string): void
  onRequestModels(providerId: string): void
}

const VIEW_LABEL: Record<ViewLevel, string> = { normal: 'Normal', focus: 'Focus', thinking: 'Thinking', verbose: 'Verbose' }
const VIEW_DESC: Record<ViewLevel, string> = {
  normal: 'Prose, one-line tool calls, collapsed agents', focus: 'Prose only, tool calls hidden', thinking: 'Adds the model’s reasoning', verbose: 'Everything expanded'
}

interface Btw { q: string; a: string; busy: boolean; error?: string }

export function SessionView(p: SessionViewProps) {
  const { session, config } = p
  const live = useLive(session.id)
  const rawMessages = effectiveMessages(session, live)
  // A /clear divider starts a fresh transcript: earlier messages stay out of the view (and out of the next patch/save).
  const messages = useMemo(() => afterLastClear(rawMessages), [rawMessages])
  const sess = useMemo<Conversation>(() => ({ ...session, messages }), [session, messages])
  const comp = useRef<ComposerHandle>(null)
  const [renaming, setRenaming] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [rewindOpen, setRewindOpen] = useState(false)
  const [restoreFiles, setRestoreFiles] = useState(true)
  const [pendingFiles, setPendingFiles] = useState<Record<number, string[]>>({})
  const [btw, setBtw] = useState<Btw | null>(null)
  const btwCancel = useRef<(() => void) | null>(null)
  const cwd = session.worktreePath || session.cwd || ''

  useEffect(() => { recoverInterrupted(session) }, [session.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Review comments from the Changes pane land in the composer for the user to send
  useEffect(() => {
    const on = (e: Event): void => {
      const text = (e as CustomEvent<{ text: string }>).detail?.text
      if (text) { comp.current?.setText(text); comp.current?.focus() }
    }
    window.addEventListener('nimbus:review-comments', on)
    return () => window.removeEventListener('nimbus:review-comments', on)
  }, [])
  useEffect(() => { setRenaming(false); setBtw(null); btwCancel.current?.(); btwCancel.current = null }, [session.id])

  // Esc stops the run when focus is not inside a text field or overlay
  useEffect(() => {
    if (!live.running) return
    const on = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      if (t?.closest('input,textarea,[contenteditable],.nb-popover,.nb-modal')) return
      stopRun(session.id)
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [live.running, session.id])

  const patch = useCallback((next: Partial<Conversation>) => p.onSessionChange({ ...sess, ...next }), [p.onSessionChange, sess]) // eslint-disable-line react-hooks/exhaustive-deps
  const effort: Effort = session.effort ?? config.defaults.effort
  const perm: PermissionMode = session.permissionMode ?? config.defaults.permissionMode

  const ctx = useMemo(() => contextBreakdown(config, messages, session.providerId, session.model, p.mcpTools), [config, messages, session.providerId, session.model, p.mcpTools])

  // ---- commands ----
  const idleOnly = (): boolean => {
    if (live.running) { toast({ title: 'A run is in progress', body: 'Stop it first (Esc), then try again.', kind: 'warning' }); return false }
    return true
  }
  const startBtw = (q: string): void => {
    if (!q) { toast({ title: 'Add a question', body: 'Type /btw followed by your question.', kind: 'info' }); return }
    btwCancel.current?.()
    setBtw({ q, a: '', busy: true })
    const pc = config.providers[session.providerId]
    const hist: ChatMessage[] = messages
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content)
      .slice(-30)
      .map((m) => ({ role: m.role, content: clip(m.content, 4000) }))
    let acc = ''
    btwCancel.current = api.sendChat(
      {
        providerId: session.providerId, model: session.model, apiKey: pc?.apiKey || undefined, baseURL: pc?.baseURL || undefined,
        messages: [
          { role: 'system', content: 'You are answering a quick side question about the user’s coding session shown in the conversation so far. Answer briefly and directly. You cannot run tools here. This exchange is not saved to the session.' },
          ...hist,
          { role: 'user', content: q }
        ]
      },
      (c) => {
        if (c.type === 'delta') { acc += c.content; setBtw((b) => (b && b.q === q ? { ...b, a: acc } : b)) }
        else if (c.type === 'error') setBtw((b) => (b && b.q === q ? { ...b, busy: false, error: c.error } : b))
        else setBtw((b) => (b && b.q === q ? { ...b, busy: false } : b))
      }
    )
  }
  const fork = (): void => {
    if (!idleOnly()) return
    const created = p.onCreateSession({ cwd: session.cwd || cwd, title: session.title + ' (fork)', worktree: session.worktree })
    p.onSessionChange({
      ...created, mode: 'code', cwd: session.cwd, providerId: session.providerId, model: session.model, effort: session.effort, permissionMode: session.permissionMode,
      worktree: session.worktree, worktreePath: session.worktreePath, branch: session.branch, title: session.title + ' (fork)', autoRenamed: true,
      messages: messages.map((m) => ({ ...m })), status: 'ready'
    })
    toast({ title: 'Forked into a new session', kind: 'success' })
  }
  const send = (text: string, atts: Attachment[], msgId?: string): void => {
    sendMessage(sess, text, atts, msgId ? { msgId } : undefined)
  }
  const setEffortCmd = (e: Effort): void => patch({ effort: e })

  const modInfo = useModsInfo()
  const meta = (n: string, f: (a: string) => void): SlashCommand => ({ ...SLASH_META.find((m) => m.name === n)!, run: f })
  const commands: SlashCommand[] = [
    meta('btw', startBtw),
    meta('ultrareview', () => send('/ultrareview', [], 'cmd:ultrareview:' + uid())),
    meta('rewind', () => { if (idleOnly()) setRewindOpen(true) }),
    meta('fork', fork),
    meta('subtask', (a) => { if (!a) toast({ title: 'Describe the subtask', body: 'Type /subtask followed by what the background agent should do.', kind: 'info' }); else send('/subtask ' + a, [], 'cmd:subtask:' + uid()) }),
    meta('mcp', () => p.onOpenSettings('plugins')),
    meta('plugin', () => p.onOpenSettings('plugins')),
    meta('feedback', () => void api.openExternal(FEEDBACK_URL)),
    meta('model', () => comp.current?.openMenu('model')),
    meta('effort', (a) => { const e = a.trim().toLowerCase(); if (e === 'low' || e === 'medium' || e === 'high') setEffortCmd(e); else comp.current?.openMenu('model') }),
    meta('fast', () => { setEffortCmd(effort === 'low' ? 'medium' : 'low'); toast({ title: effort === 'low' ? 'Fast mode off' : 'Fast mode on', body: effort === 'low' ? 'Effort set to medium.' : 'Effort set to low.', kind: 'info', duration: 2500 }) }),
    meta('focus', () => p.onView(p.view === 'focus' ? config.code.defaultTranscriptView === 'focus' ? 'normal' : config.code.defaultTranscriptView : 'focus')),
    meta('plan', () => setPlanMode(sess, !live.planMode)),
    meta('compact', () => { if (idleOnly()) void doCompact() }),
    meta('clear', () => { if (idleOnly()) replaceMessages(sess, [{ role: 'system', content: 'Context cleared', id: 'clear:' + uid(), ts: Date.now() }]) }),
    ...modInfo.commands.map((c): SlashCommand => ({
      name: c.name,
      description: c.description || 'Mod command',
      // Only commands that take arguments wait for them in the composer; argument-less ones (e.g. /mods) run on pick.
      arg: c.argumentHint ? c.argumentHint : undefined,
      mod: true,
      run: (a: string) => {
        void runModCommand(c.plugin, c.name, a).then((r) => {
          const text = (r.text || '').trim()
          if (text) replaceMessages(sess, [...messages, { role: 'system', id: 'mod:' + uid() + ':' + c.name, content: text, ts: Date.now() }])
        })
      }
    }))
  ]
  const doCompact = async (): Promise<void> => {
    const ok = await compactSession(session.id)
    if (ok) toast({ title: 'Conversation compacted', kind: 'success', duration: 2500 })
    else toast({ title: 'Could not compact', body: 'See the notice in the transcript.', kind: 'error', duration: 4000 })
  }

  const rename = (v: string): void => {
    setRenaming(false)
    const t = v.trim()
    if (t && t !== session.title) patch({ title: t, autoRenamed: false })
  }
  const exportTranscript = async (): Promise<void> => {
    const f = await api.saveTextFile((session.title || 'session').replace(/[\\/:*?"<>|]+/g, '-') + '.md', transcriptToMarkdown(sess))
    if (f) toast({ title: 'Transcript exported', body: f, kind: 'success' })
  }

  const menuItems: MenuItem[] = [
    { id: 'rename', label: 'Rename', icon: <Pencil size={15} />, onSelect: () => { setDraftTitle(session.title); setRenaming(true) } },
    { id: 'popout', label: 'Open in new window', icon: <Share size={15} />, onSelect: () => void api.windowPopoutSession(session.id) },
    { id: 'split', label: 'Open in split view', icon: <Share size={15} />, onSelect: () => window.dispatchEvent(new CustomEvent('nimbus:split-session', { detail: session.id })) },
    { id: 'pin', label: session.pinned ? 'Unpin' : 'Pin', icon: session.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => patch({ pinned: !session.pinned }) },
    { id: 'archive', label: 'Archive', icon: <Archive size={15} />, onSelect: () => { patch({ archived: true }); toast({ title: 'Session archived', kind: 'info', action: { label: 'Undo', onClick: () => p.onSessionChange({ ...sess, archived: false }) } }) } },
    ...(p.onDeleteSession ? [{ id: 'delete', label: 'Delete', icon: <Trash2 size={15} />, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
    { id: 'sep', type: 'separator' },
    { id: 'reveal', label: 'Reveal in Finder', icon: <FolderOpen size={15} />, disabled: !cwd, onSelect: () => void api.revealPath(cwd) },
    { id: 'copy', label: 'Copy session id', icon: <Copy size={15} />, onSelect: () => { copyText(session.id); toast({ title: 'Session id copied', kind: 'info', duration: 1800 }) } },
    { id: 'export', label: 'Export transcript', icon: <Share size={15} />, onSelect: () => void exportTranscript() }
  ]
  const viewItems: MenuItem[] = [
    { id: 'h', type: 'header', label: 'Transcript view' },
    ...(['normal', 'focus', 'thinking', 'verbose'] as ViewLevel[]).map((v) => ({ id: v, label: VIEW_LABEL[v], description: VIEW_DESC[v], checked: p.view === v, onSelect: () => p.onView(v) }))
  ]

  const userMsgs = messages.map((m, i) => ({ m, i })).filter((x) => x.m.role === 'user').reverse()
  // user-message ids from `idx` onward, in order: the turns whose file edits a rewind to `idx` undoes
  const keysFrom = (idx: number): string[] => messages.slice(idx).filter((m) => m.role === 'user' && m.id).map((m) => m.id as string)
  useEffect(() => {
    if (!rewindOpen) return
    let dead = false
    void Promise.all(userMsgs.map(async ({ i }) => [i, await window.nimbus.checkpointPending(session.id, keysFrom(i)).catch(() => [] as string[])] as const))
      .then((rows) => { if (!dead) setPendingFiles(Object.fromEntries(rows)) })
    return () => { dead = true }
  }, [rewindOpen]) // eslint-disable-line react-hooks/exhaustive-deps
  const rewindTo = async (idx: number): Promise<void> => {
    const target = messages[idx]
    const kept = messages.slice(0, idx)
    let note = ''
    if (restoreFiles && (pendingFiles[idx]?.length || 0) > 0) {
      const r = await window.nimbus.checkpointRestore(session.id, keysFrom(idx)).catch(() => null)
      if (r) {
        const n = r.restored.length + r.deleted.length
        note = ' Restored ' + n + ' file' + (n === 1 ? '' : 's') + (r.deleted.length ? ' (' + r.deleted.length + ' created by the agent removed)' : '') + (r.skipped.length ? '; ' + r.skipped.length + ' too large to restore' : '') + (r.failed.length ? '; ' + r.failed.length + ' could not be restored' : '') + '. Changes made by shell commands are not undone.'
      } else note = ' Files could not be restored.'
    } else note = ' File changes on disk were not undone.'
    replaceMessages(sess, [...kept, { role: 'system', id: 'rewind:' + uid(), content: 'Rewound to before “' + clip(target.content.replace(/\s+/g, ' '), 60) + '”.' + note, ts: Date.now() }])
    setRewindOpen(false)
    comp.current?.setText(target.content)
  }

  return (
    <div className="cd-session">
      <header className="cd-header">
        <Laptop size={15} className="cd-header-ico" aria-hidden />
        {renaming ? (
          <input
            className="cd-title-input"
            autoFocus
            value={draftTitle}
            aria-label="Session title"
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={() => rename(draftTitle)}
            onKeyDown={(e) => { if (e.key === 'Enter') rename(draftTitle); if (e.key === 'Escape') setRenaming(false) }}
          />
        ) : (
          <button type="button" className="cd-title" onClick={() => { setDraftTitle(session.title); setRenaming(true) }} title="Rename">
            <span className="nb-truncate">{session.title || sessionEnv(session)}</span>
          </button>
        )}
        <Menu items={menuItems} placement="bottom-start" minWidth={220} trigger={(t) => <IconButton label="Session actions" icon={<span className="cd-dots">···</span>} {...t} />} />
        {isSshCwd(session.cwd) && <span className="cd-badge-ssh" title={session.cwd}>SSH</span>}
        {live.planMode && <span className="cd-modechip">Plan mode</span>}
        <div className="cd-header-spacer" />
        <Menu items={viewItems} placement="bottom-end" minWidth={260} trigger={(t) => <IconButton label={'Transcript view: ' + VIEW_LABEL[p.view]} icon={<Eye size={16} />} active={p.view !== 'normal'} {...t} />} />
        {!p.panelOpen && (
          <>
            <IconButton label="Details" icon={<LayoutPanelLeft size={16} />} onClick={p.onShowDetails} />
            <IconButton label="Export transcript" icon={<Share size={16} />} onClick={() => void exportTranscript()} />
            <IconButton label="Show side panel" shortcut={accelFor('toggle-side-panel', config.desktop.shortcuts)} icon={<PanelRight size={16} />} onClick={p.onTogglePanel} />
          </>
        )}
      </header>

      <Transcript
        session={session}
        messages={messages}
        live={live}
        view={p.view}
        config={config}
        cwd={cwd}
        onViewChanges={p.onShowChanges}
        onRetry={() => retryLast(sess)}
        onOpenPreview={p.onOpenArtifact}
      />

      <div className="cd-composer-dock is-session">
        <div className="cd-dock-inner">
          {session.sandboxed && !session.coworkApplied && (
            <div className="cd-cowork-banner" role="status">
              <span>Sandbox workspace — changes are isolated until you apply them.</span>
              <Button size="sm" variant="primary" disabled={live.running || !!live.prepping} onClick={() => void applyCowork(sess)} title={live.running ? 'Available when the run finishes' : 'Copy the sandbox changes back to the project folder'}>Apply changes</Button>
            </div>
          )}
          {session.sandboxed && session.coworkApplied && <div className="cd-cowork-chip">Sandbox changes applied</div>}
          {(live.todos.length > 0 || live.tasks.length > 0) && <TaskList todos={live.todos} tasks={live.tasks} />}
          {btw && (
            <div className="cd-btw" role="dialog" aria-label="Side question">
              <div className="cd-btw-head">
                <strong>/btw</strong><span className="cd-muted">Side question · not added to the session</span>
                <span className="cd-header-spacer" />
                <IconButton label="Dismiss" icon={<X size={14} />} onClick={() => { btwCancel.current?.(); btwCancel.current = null; setBtw(null) }} />
              </div>
              <div className="cd-btw-q">{btw.q}</div>
              <div className="cd-btw-a cd-prose">
                {btw.a ? <Markdown content={btw.a} /> : btw.busy ? <Spinner size={14} /> : null}
                {btw.error && <div className="cd-pr-err">{btw.error}</div>}
              </div>
            </div>
          )}
          <ModBand />
          <ModStatusLine />
          <SubagentStrip subs={live.subagents} onStop={(id) => stopTask(session.id, id)} />
          <Composer
            ref={comp}
            variant="session"
            config={config}
            models={p.models}
            providerId={session.providerId}
            model={session.model}
            effort={effort}
            permissionMode={perm}
            onModel={(pid, m) => patch({ providerId: pid, model: m })}
            onEffort={(e) => patch({ effort: e })}
            onPermission={(m) => patch({ permissionMode: m })}
            onRequestModels={p.onRequestModels}
            planMode={live.planMode}
            onTogglePlan={() => setPlanMode(sess, !live.planMode)}
            running={live.running || !!live.prepping}
            queue={live.queue}
            onRemoveQueued={(id) => removeQueued(session.id, id)}
            onSendQueued={(id) => sendQueuedNow(session.id, id)}
            onSend={(t, a) => send(t || 'See the attached files.', a)}
            onStop={() => stopRun(session.id)}
            commands={commands}
            skills={p.skills}
            onSkill={(name, args) => send('/' + name + (args ? ' ' + args : ''), [], 'cmd:skill:' + name + ':' + uid())}
            onOpenSettings={p.onOpenSettings}
            placeholder="Type / for commands"
            draftKey={session.id}
            convId={session.id}
            autoFocus
            context={{ used: ctx.used, window: ctx.window, ratio: ctx.ratio, canCompact: !live.running && !live.prepping && messages.some((m) => m.role === 'user'), onCompact: () => void doCompact() }}
          />
        </div>
      </div>

      <Modal open={rewindOpen} onClose={() => setRewindOpen(false)} title="Rewind to an earlier message" width={560} bodyScroll>
        <div className="cd-rewind">
          <p className="cd-hint">Choose a message to go back to. Everything from that message on is removed from the conversation and the message returns to the input. Files the agent edited with its file tools can be restored to how they were before.</p>
          <label className="cd-rewind-opt"><input type="checkbox" checked={restoreFiles} onChange={(e) => setRestoreFiles(e.target.checked)} /> Also restore edited files (overwrites any changes you made to them since)</label>
          {userMsgs.length === 0 && <div className="cd-hint">There are no messages to rewind to.</div>}
          {userMsgs.map(({ m, i }) => (
            <button key={i} type="button" className="cd-rewind-row" onClick={() => void rewindTo(i)}>
              <History size={14} />
              <span className="cd-rewind-text">{clip(m.content.replace(/\s+/g, ' '), 140)}</span>
              {(pendingFiles[i]?.length || 0) > 0 && <span className="cd-muted" title={pendingFiles[i].join('\n')}>{pendingFiles[i].length} file{pendingFiles[i].length === 1 ? '' : 's'}</span>}
              <span className="cd-muted">{m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
            </button>
          ))}
        </div>
      </Modal>
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this session?"
        description={'“' + session.title + '” and its transcript will be permanently deleted.'}
        confirmLabel="Delete"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => { setConfirmDelete(false); p.onDeleteSession?.(session.id) }}
      />
    </div>
  )
}

export { addNote }
