import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Copy, Eye, FolderOpen, GitFork, Laptop, Pencil, PanelRight, Pin, PinOff, Share, Trash2, LayoutPanelLeft, X, History } from 'lucide-react'
import { Button, ConfirmDialog, IconButton, Menu, Modal, Spinner, toast, type MenuItem } from '../common'
import { Markdown } from '../../lib/markdown'
import { api, uid } from '../../lib/api'
import { runPluginCommand } from '../../lib/pluginCommand'
import type { AppConfig, Attachment, ChatMessage, Conversation, Effort, PermissionMode, SkillInfo } from '../../lib/types'
import { accelFor } from '../../../shared/shortcuts'
import { Composer, type ComposerHandle } from './Composer'
import { TaskList } from './Cards'
import { buildSlashCommands, type CodeSlashHandler, type CodeSlashName, type SlashCommand } from './slash'
import { runModCommand, useModsInfo } from '../mods/store'
import { ModBand, ModStatusLine } from '../mods/ModsChrome'
import { Transcript } from './Transcript'
import { TeamOptions } from './TeamOptions'
import { SubagentStrip } from './SubagentStrip'
import type { ViewLevel } from './ToolLine'
import {
  addNote, applyCowork, compactSession, dismissInterrupted, replaceMessages, effectiveMessages, recoverInterrupted, removeQueued,
  resumeInterrupted, retryLast, sendMessage, sendQueuedNow,
  setPlanMode, stopRun, stopTask, useLive
} from './useAgentRun'
import { afterLastClear, FEEDBACK_URL, clip, contextBreakdown, copyText, isSshCwd, sessionEnv, transcriptToMarkdown } from './util'
import { useT } from '../../lib/i18n/useT'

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

const VIEW_LABEL_KEY: Record<ViewLevel, string> = { normal: 'code.view.normal', focus: 'code.view.focus', thinking: 'code.view.thinking', verbose: 'code.view.verbose' }
const VIEW_DESC_KEY: Record<ViewLevel, string> = {
  normal: 'code.view.desc.normal', focus: 'code.view.desc.focus', thinking: 'code.view.desc.thinking', verbose: 'code.view.desc.verbose'
}

interface Btw { q: string; a: string; busy: boolean; error?: string }

export function SessionView(p: SessionViewProps) {
  const tr = useT()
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
  const sideBusy = session.sideSession === true && session.sideState === 'running' && !live.running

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
    if (live.running) { toast({ title: tr('code.session.runInProgress'), body: tr('code.session.runInProgressBody'), kind: 'warning' }); return false }
    return true
  }
  const startBtw = (q: string): void => {
    if (!q) { toast({ title: tr('code.session.addQuestion'), body: tr('code.session.addQuestionBody'), kind: 'info' }); return }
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
    const forkTitle = session.title + tr('code.session.forkSuffix')
    const created = p.onCreateSession({ cwd: session.cwd || cwd, title: forkTitle, worktree: session.worktree })
    p.onSessionChange({
      ...created, mode: 'code', cwd: session.cwd, providerId: session.providerId, model: session.model, effort: session.effort,
      permissionMode: session.permissionMode === 'bypassPermissions' ? undefined : session.permissionMode,
      worktree: session.worktree, worktreePath: session.worktreePath, branch: session.branch, title: forkTitle, autoRenamed: true,
      messages: messages.map((m) => ({ ...m })), status: 'ready'
    })
    toast({ title: tr('code.session.forked'), kind: 'success' })
  }
  const send = (text: string, atts: Attachment[], msgId?: string): void => {
    sendMessage(sess, text, atts, msgId ? { msgId } : undefined)
  }
  const setEffortCmd = (e: Effort): void => patch({ effort: e })

  const modInfo = useModsInfo()
  const handlers: Record<CodeSlashName, CodeSlashHandler> = {
    btw: startBtw,
    ultrareview: () => send('/ultrareview', [], 'cmd:ultrareview:' + uid()),
    rewind: () => { if (idleOnly()) setRewindOpen(true) },
    fork,
    subtask: (a) => { if (!a) toast({ title: tr('code.session.describeSubtask'), body: tr('code.session.describeSubtaskBody'), kind: 'info' }); else send('/subtask ' + a, [], 'cmd:subtask:' + uid()) },
    mcp: () => p.onOpenSettings('plugins'),
    plugin: (a) => { runPluginCommand(a, p.onOpenSettings) },
    feedback: () => void api.openExternal(FEEDBACK_URL),
    model: () => comp.current?.openMenu('model'),
    effort: (a) => { const e = a.trim().toLowerCase(); if (e === 'low' || e === 'medium' || e === 'high') setEffortCmd(e); else comp.current?.openMenu('model') },
    fast: () => { setEffortCmd(effort === 'low' ? 'medium' : 'low'); toast({ title: effort === 'low' ? tr('code.session.fastOff') : tr('code.session.fastOn'), body: effort === 'low' ? tr('code.session.effortMedium') : tr('code.session.effortLow'), kind: 'info', duration: 2500 }) },
    focus: () => p.onView(p.view === 'focus' ? config.code.defaultTranscriptView === 'focus' ? 'normal' : config.code.defaultTranscriptView : 'focus'),
    plan: () => setPlanMode(sess, !live.planMode),
    compact: () => { if (idleOnly()) void doCompact() },
    clear: () => { if (idleOnly()) replaceMessages(sess, [{ role: 'system', content: 'Context cleared', id: 'clear:' + uid(), ts: Date.now() }]) }
  }
  const commands: SlashCommand[] = buildSlashCommands(handlers, modInfo.commands.map((c): SlashCommand => ({
    name: c.name,
    description: c.description || tr('code.session.modCommand'),
    // Only commands that take arguments wait for them in the composer; argument-less ones (e.g. /mods) run on pick.
    arg: c.argumentHint ? c.argumentHint : undefined,
    mod: true,
    run: (a: string) => {
      void runModCommand(c.plugin, c.name, a).then((r) => {
        const text = (r.text || '').trim()
        if (text) addNote(sess, text, 'mod:' + c.name + ':')
      })
    }
  })))
  const doCompact = async (): Promise<void> => {
    const ok = await compactSession(session.id)
    if (ok) toast({ title: tr('code.session.compacted'), kind: 'success', duration: 2500 })
    else toast({ title: tr('code.session.couldNotCompact'), body: tr('code.session.compactNoticeBody'), kind: 'error', duration: 4000 })
  }

  const rename = (v: string): void => {
    setRenaming(false)
    const t = v.trim()
    if (t && t !== session.title) patch({ title: t, autoRenamed: false })
  }
  const exportTranscript = async (): Promise<void> => {
    const f = await api.saveTextFile((session.title || 'session').replace(/[\\/:*?"<>|]+/g, '-') + '.md', transcriptToMarkdown(sess))
    if (f) toast({ title: tr('code.session.transcriptExported'), body: f, kind: 'success' })
  }

  const menuItems: MenuItem[] = [
    { id: 'rename', label: tr('code.session.rename'), icon: <Pencil size={15} />, onSelect: () => { setDraftTitle(session.title); setRenaming(true) } },
    { id: 'popout', label: tr('code.session.openNewWindow'), icon: <Share size={15} />, onSelect: () => void api.windowPopoutSession(session.id) },
    { id: 'split', label: tr('code.session.openSplitView'), icon: <Share size={15} />, onSelect: () => window.dispatchEvent(new CustomEvent('nimbus:split-session', { detail: session.id })) },
    { id: 'pin', label: session.pinned ? tr('code.session.unpin') : tr('code.session.pin'), icon: session.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => patch({ pinned: !session.pinned }) },
    { id: 'archive', label: tr('code.session.archive'), icon: <Archive size={15} />, onSelect: () => { patch({ archived: true }); toast({ title: tr('code.session.archived'), kind: 'info', action: { label: tr('code.session.undo'), onClick: () => p.onSessionChange({ ...sess, archived: false }) } }) } },
    ...(p.onDeleteSession ? [{ id: 'delete', label: tr('code.session.delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
    { id: 'sep', type: 'separator' },
    { id: 'reveal', label: tr('code.session.revealInFinder'), icon: <FolderOpen size={15} />, disabled: !cwd, onSelect: () => void api.revealPath(cwd) },
    { id: 'copy', label: tr('code.session.copyId'), icon: <Copy size={15} />, onSelect: () => { copyText(session.id); toast({ title: tr('code.session.idCopied'), kind: 'info', duration: 1800 }) } },
    { id: 'export', label: tr('code.session.exportTranscript'), icon: <Share size={15} />, onSelect: () => void exportTranscript() }
  ]
  const viewItems: MenuItem[] = [
    { id: 'h', type: 'header', label: tr('code.session.transcriptView') },
    ...(['normal', 'focus', 'thinking', 'verbose'] as ViewLevel[]).map((v) => ({ id: v, label: tr(VIEW_LABEL_KEY[v]), description: tr(VIEW_DESC_KEY[v]), checked: p.view === v, onSelect: () => p.onView(v) }))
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
        note = (n === 1 ? tr('code.session.restoredOne', { count: n }) : tr('code.session.restoredMany', { count: n })) + (r.deleted.length ? tr('code.session.createdRemoved', { count: r.deleted.length }) : '') + (r.skipped.length ? tr('code.session.tooLarge', { count: r.skipped.length }) : '') + (r.failed.length ? tr('code.session.couldNotRestore', { count: r.failed.length }) : '') + tr('code.session.shellNotUndone')
      } else note = tr('code.session.filesNotRestored')
    } else note = tr('code.session.diskNotUndone')
    replaceMessages(sess, [...kept, { role: 'system', id: 'rewind:' + uid(), content: tr('code.session.rewoundTo', { text: clip(target.content.replace(/\s+/g, ' '), 60) }) + note, ts: Date.now() }])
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
            aria-label={tr('code.session.titleAria')}
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={() => rename(draftTitle)}
            onKeyDown={(e) => { if (e.key === 'Enter') rename(draftTitle); if (e.key === 'Escape') setRenaming(false) }}
          />
        ) : (
          <button type="button" className="cd-title" onClick={() => { setDraftTitle(session.title); setRenaming(true) }} title={tr('code.session.rename')}>
            <span className="nb-truncate">{session.title || sessionEnv(session)}</span>
          </button>
        )}
        <Menu items={menuItems} placement="bottom-start" minWidth={220} trigger={(tp) => <IconButton label={tr('code.session.sessionActions')} icon={<span className="cd-dots">···</span>} {...tp} />} />
        {session.startedBy && <span className="cd-badge-linked" title={tr('code.session.linkedTitle', { id: session.startedBy })}><GitFork size={12} /> {session.linkedName ? '@' + session.linkedName : tr('code.session.linkedBadge')}</span>}
        {isSshCwd(session.cwd) && <span className="cd-badge-ssh" title={session.cwd}>SSH</span>}
        {live.planMode && <span className="cd-modechip">{tr('code.session.planMode')}</span>}
        <div className="cd-header-spacer" />
        <TeamOptions key={session.id} value={session.team} model={session.model} onChange={(team) => patch({ team })} />
        <Menu items={viewItems} placement="bottom-end" minWidth={260} trigger={(tp) => <IconButton label={tr('code.session.transcriptViewAria', { view: tr(VIEW_LABEL_KEY[p.view]) })} icon={<Eye size={16} />} active={p.view !== 'normal'} {...tp} />} />
        {!p.panelOpen && (
          <>
            <IconButton label={tr('code.session.details')} icon={<LayoutPanelLeft size={16} />} onClick={p.onShowDetails} />
            <IconButton label={tr('code.session.exportTranscript')} icon={<Share size={16} />} onClick={() => void exportTranscript()} />
            <IconButton label={tr('code.session.showSidePanel')} shortcut={accelFor('toggle-side-panel', config.desktop.shortcuts)} icon={<PanelRight size={16} />} onClick={p.onTogglePanel} />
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
          {live.recoveryAvailable && !live.running && !live.prepping && !sideBusy && (
            <div className="cd-cowork-banner" role="status" style={{ flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 280px' }}>
                {live.recoveryCount > 0 && <strong style={{ display: 'block' }}>{tr('code.session.interruptedActions', { count: live.recoveryCount })}</strong>}
                {tr('code.session.recoveryInfo')}
              </div>
              <div style={{ display: 'flex', gap: 6, marginInlineStart: 'auto' }}>
                <Button size="sm" variant="ghost" onClick={() => void dismissInterrupted(sess)}>{tr('code.session.dismiss')}</Button>
                <Button size="sm" variant="primary" onClick={() => void resumeInterrupted(sess)}>{tr('code.session.continue')}</Button>
              </div>
            </div>
          )}
          {session.sandboxed && !session.coworkApplied && (
            <div className="cd-cowork-banner" role="status">
              <span>{tr('code.session.coworkBanner')}</span>
              <Button size="sm" variant="primary" disabled={live.running || !!live.prepping} onClick={() => void applyCowork(sess)} title={live.running ? tr('code.session.applyUnavailableTitle') : tr('code.session.applyTitle')}>{tr('code.session.applyChanges')}</Button>
            </div>
          )}
          {session.sandboxed && session.coworkApplied && <div className="cd-cowork-chip">{tr('code.session.sandboxApplied')}</div>}
          {live.todos.length > 0 && <TaskList todos={live.todos} tasks={[]} />}
          {btw && (
            <div className="cd-btw" role="dialog" aria-label={tr('code.session.sideQuestionAria')}>
              <div className="cd-btw-head">
                <strong>/btw</strong><span className="cd-muted">{tr('code.session.sideQuestionNote')}</span>
                <span className="cd-header-spacer" />
                <IconButton label={tr('code.session.dismiss')} icon={<X size={14} />} onClick={() => { btwCancel.current?.(); btwCancel.current = null; setBtw(null) }} />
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
          <SubagentStrip key={session.id} subs={live.subagents} tasks={live.tasks} runId={live.runId} costUsd={live.teamCostUsd} onStop={(id) => stopTask(session.id, id)} />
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
            running={live.running || !!live.prepping || sideBusy}
            queue={live.queue}
            onRemoveQueued={(id) => removeQueued(session.id, id)}
            onSendQueued={(id) => sendQueuedNow(session.id, id)}
            onSend={(txt, a) => send(txt || tr('code.new.attachedFilesFallback'), a)}
            onStop={() => { if (sideBusy) { if (session.sideRunId) void api.abortAgent(session.sideRunId).catch(() => undefined) } else stopRun(session.id) }}
            commands={commands}
            skills={p.skills}
            onSkill={(name, args, atts) => send('/' + name + (args ? ' ' + args : ''), atts || [], 'cmd:skill:' + name + ':' + uid())}
            onOpenSettings={p.onOpenSettings}
            placeholder={tr('code.session.placeholder')}
            draftKey={session.id}
            convId={session.id}
            autoFocus
            context={{ used: ctx.used, window: ctx.window, ratio: ctx.ratio, canCompact: !live.running && !live.prepping && messages.some((m) => m.role === 'user'), onCompact: () => void doCompact() }}
          />
        </div>
      </div>

      <Modal open={rewindOpen} onClose={() => setRewindOpen(false)} title={tr('code.session.rewindTitle')} width={560} bodyScroll>
        <div className="cd-rewind">
          <p className="cd-hint">{tr('code.session.rewindHint')}</p>
          <label className="cd-rewind-opt"><input type="checkbox" checked={restoreFiles} onChange={(e) => setRestoreFiles(e.target.checked)} /> {tr('code.session.restoreFilesLabel')}</label>
          {userMsgs.length === 0 && <div className="cd-hint">{tr('code.session.noMessagesToRewind')}</div>}
          {userMsgs.map(({ m, i }) => (
            <button key={i} type="button" className="cd-rewind-row" onClick={() => void rewindTo(i)}>
              <History size={14} />
              <span className="cd-rewind-text">{clip(m.content.replace(/\s+/g, ' '), 140)}</span>
              {(pendingFiles[i]?.length || 0) > 0 && <span className="cd-muted" title={pendingFiles[i].join('\n')}>{pendingFiles[i].length === 1 ? tr('code.session.fileOne', { count: pendingFiles[i].length }) : tr('code.session.filesMany', { count: pendingFiles[i].length })}</span>}
              <span className="cd-muted">{m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
            </button>
          ))}
        </div>
      </Modal>
      <ConfirmDialog
        open={confirmDelete}
        title={tr('code.session.deleteTitle')}
        description={tr('code.session.deleteDesc', { title: session.title })}
        confirmLabel={tr('code.session.delete')}
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => { setConfirmDelete(false); p.onDeleteSession?.(session.id) }}
      />
    </div>
  )
}

export { addNote }
