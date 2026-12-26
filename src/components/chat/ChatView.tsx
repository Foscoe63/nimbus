import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, CircleHelp, ClipboardList, Download, Ellipsis, Eraser, Folder, MessagesSquare, ShieldAlert } from 'lucide-react'
import { Button, IconButton, Menu, type MenuItem } from '../common'
import { api } from '../../lib/api'
import { Markdown } from '../../lib/markdown'
import type { AppConfig, Attachment, Conversation, Effort, PermissionMode, PlanRequest, PermissionRequest, Project, QuestionRequest, SkillInfo } from '../../lib/types'
import type { ConvInteraction, InteractionKind } from './useChatEngine'
import { PageHeader } from '../shell/PageHeader'
import { Composer, type ComposerHandle } from './Composer'
import { ModelPicker, PermissionPicker } from './Pickers'
import { Message } from './Message'
import { TypingIndicator } from './TypingIndicator'
import { NimbusMark } from './NimbusMark'
import { ModBand, ModStatusLine } from '../mods/ModsChrome'
import { ArtifactsContext } from './CodeBlock'
import { speakText } from '../../lib/voice'
import { splitThinking, isErrorMessage } from './util'
import { buildArtifactRegistry, contentHash, type ArtifactEntry } from '../../lib/antArtifact'
import { ArtifactPanel, ChatArtifactsContext, EmptyChatArtifact } from './ArtifactPanel'
import { useT } from '../../lib/i18n/useT'

export interface ChatViewProps {
  config: AppConfig
  conv: Conversation
  project?: Project
  streaming: boolean
  models: Record<string, string[]>
  skills: SkillInfo[]
  loadingModels: boolean
  menuItems: MenuItem[]
  sideChatOpen: boolean
  onSend(text: string, attachments: Attachment[]): boolean
  onStop(): void
  onRetry(convId: string, index: number): void
  onEdit(convId: string, index: number, text: string): void
  onDelete(convId: string, index: number): void
  onRename(convId: string, title: string): void
  onExport(): void
  onToggleSideChat(): void
  onPickModel(providerId: string, model: string): void
  onEffort(e: Effort): void
  onPermission(m: PermissionMode): void
  onLoadModels(): void
  onManageProviders(): void
  onAddFolder(): void
  onToggleMemory(on: boolean): void
  onWarn(message: string): void
  interaction?: ConvInteraction | null
  onInteractionDone(kind: InteractionKind): void
}

/** An open Chat conversation: header, transcript, docked composer. */
export const ChatView = forwardRef<ComposerHandle, ChatViewProps>(function ChatView(p, ref) {
  const tr = useT()
  const { conv, config } = p
  const inner = useRef<ComposerHandle>(null)
  useImperativeHandle(ref, () => ({
    focus: () => inner.current?.focus(),
    setText: (t) => inner.current?.setText(t),
    addAttachments: (a) => inner.current?.addAttachments(a),
    pickFiles: async () => { await inner.current?.pickFiles() }
  }), [])

  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)

  const msgs = useMemo(
    () => conv.messages.map((m, i) => ({ m, i })).filter((x) => x.m.role === 'user' || x.m.role === 'assistant' || (x.m.role === 'system' && (x.m.id || '').startsWith('clear:'))),
    [conv.messages]
  )
  const last = conv.messages[conv.messages.length - 1]

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }, [])

  useLayoutEffect(() => {
    stick.current = true
    setAway(false)
    toBottom()
  }, [conv.id, toBottom])

  useLayoutEffect(() => {
    if (stick.current) toBottom()
  }, [conv.messages, p.streaming, toBottom])

  const onScroll = (): void => {
    const el = scroller.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 90
    stick.current = near
    setAway((a) => (a === !near ? a : !near))
  }

  // Keep the viewport pinned to the latest message while content settles
  // (mod masks/fonts re-render asynchronously and can strand the scroll
  // position past the end of the thread, showing a blank panel).
  useEffect(() => {
    const el = scroller.current
    const target = el?.firstElementChild
    if (!target) return undefined
    let raf = 0
    const pin = (): void => { if (stick.current) toBottom() }
    const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(pin) })
    ro.observe(target)
    const timer = setTimeout(pin, 350)
    return () => { ro.disconnect(); cancelAnimationFrame(raf); clearTimeout(timer) }
  }, [conv.id, toBottom])

  // Re-clicking the already-open chat in the sidebar recalls the thread.
  useEffect(() => {
    const h = (): void => { stick.current = true; setAway(false); toBottom(true) }
    window.addEventListener('nimbus:chat-scroll-bottom', h)
    return () => window.removeEventListener('nimbus:chat-scroll-bottom', h)
  }, [toBottom])

  const send = (text: string, atts: Attachment[]): boolean => {
    if (config.appearance.scrollToBottomOnSend) {
      stick.current = true
      requestAnimationFrame(() => toBottom(true))
    }
    // Built-in and mod slash commands are dispatched centrally in the host.
    return p.onSend(text, atts)
  }

  const { onRetry, onEdit, onDelete } = p
  const retry = useCallback((i: number) => onRetry(conv.id, i), [onRetry, conv.id])
  const edit = useCallback((i: number, t: string) => onEdit(conv.id, i, t), [onEdit, conv.id])
  const del = useCallback((i: number) => onDelete(conv.id, i), [onDelete, conv.id])

  // Voice: read the finished reply aloud when the user turned that on.
  const wasStreaming = useRef(false)
  useEffect(() => {
    const was = wasStreaming.current
    wasStreaming.current = p.streaming
    if (!was || p.streaming || !config.capabilities.voice.readAloud) return
    const lastMsg = [...conv.messages].reverse().find((m) => m.role === 'assistant')
    if (!lastMsg) return
    const answer = splitThinking(lastMsg.content).answer.trim()
    if (answer) void speakText(answer, config.capabilities.voice)
  }, [p.streaming, conv.id, conv.messages, config.capabilities.voice])

  // Artifacts: derive the registry from assistant messages (persisted in the
  // message text itself, so history rebuilds it), auto-open new versions, and
  // mirror finished artifacts into the on-disk artifact store (Design page).
  const artifactRegistry = useMemo(() => {
    const answers = conv.messages.flatMap((m, i) =>
      m.role === 'assistant' && !isErrorMessage(m)
        ? [{ msgKey: m.id || String(i), text: splitThinking(m.content).answer }]
        : [])
    return buildArtifactRegistry(answers)
  }, [conv.messages])
  const [openArt, setOpenArt] = useState<{ id: string; version: number } | null>(null)
  const dismissedArt = useRef<Map<string, number>>(new Map())
  const seenArt = useRef<Set<string>>(new Set())
  const savedArt = useRef<Set<string>>(new Set())
  const [entryPaths, setEntryPaths] = useState<Record<string, string>>({})
  useEffect(() => {
    setOpenArt(null)
    dismissedArt.current.clear()
    seenArt.current = new Set([...artifactRegistry.values()].flatMap((e) => e.versions.map((_, i) => e.id + '@' + i)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conv.id])
  useEffect(() => {
    if (!config.capabilities.artifacts) return
    for (const entry of artifactRegistry.values()) {
      const latest = entry.versions.length - 1
      const key = entry.id + '@' + latest
      if (seenArt.current.has(key)) continue
      seenArt.current.add(key)
      const dismissedAt = dismissedArt.current.get(entry.id)
      if (dismissedAt === undefined || latest > dismissedAt) setOpenArt({ id: entry.id, version: latest })
    }
  }, [artifactRegistry, config.capabilities.artifacts])
  useEffect(() => {
    if (!config.capabilities.artifacts) return
    for (const entry of artifactRegistry.values()) {
      entry.versions.forEach((v, i) => {
        if (!v.closed) return
        const key = conv.id + ':' + entry.id + '@' + i + ':' + contentHash(v.content)
        if (savedArt.current.has(key)) return
        savedArt.current.add(key)
        void api.artifactSaveChat({ identifier: entry.id, title: entry.title, type: entry.type, language: entry.language, content: v.content })
          .then((info) => setEntryPaths((m) => (m[entry.id] === info.entry ? m : { ...m, [entry.id]: info.entry })))
          .catch(() => { savedArt.current.delete(key) })
      })
    }
  }, [artifactRegistry, config.capabilities.artifacts, conv.id])
  const artifactsCtx = useMemo(() => ({
    enabled: config.capabilities.artifacts,
    registry: artifactRegistry,
    open: (id: string, version: number) => setOpenArt({ id, version }),
    entryPath: (id: string) => entryPaths[id]
  }), [config.capabilities.artifacts, artifactRegistry, entryPaths])
  const openEntry: ArtifactEntry | null = openArt ? artifactRegistry.get(openArt.id) || null : null
  const closeArtifact = (): void => {
    if (openArt) dismissedArt.current.set(openArt.id, openArt.version)
    setOpenArt(null)
  }

  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(conv.title)
  useEffect(() => { setRenaming(false) }, [conv.id])
  const commitRename = (): void => {
    setRenaming(false)
    const t = draft.trim()
    if (t && t !== conv.title) p.onRename(conv.id, t)
  }

  const lastIdx = msgs.length ? msgs[msgs.length - 1].i : -1
  const waitingForReply = p.streaming && last?.role === 'user'

  return (
    <div className={'ch-view' + (openEntry ? ' has-artifact' : '')}>
      <div className="ch-main">
      <PageHeader
        left={
          <>
            {renaming ? (
              <input
                className="ch-title-input"
                autoFocus
                value={draft}
                aria-label={tr('chat.view.conversationTitleAria')}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename()
                  if (e.key === 'Escape') { e.stopPropagation(); setRenaming(false) }
                }}
              />
            ) : (
              <button type="button" className="ch-title" title={tr('chat.view.rename')} onClick={() => { setDraft(conv.title); setRenaming(true) }}>
                {conv.title}
              </button>
            )}
            {p.project && (
              <span className="ch-project-tag" title={p.project.path || p.project.name}>
                <Folder size={13} /> {p.project.name}
              </span>
            )}
            <Menu
              placement="bottom-start"
              items={p.menuItems}
              trigger={(tp) => <IconButton label={tr('chat.view.conversationActions')} icon={<Ellipsis size={17} />} {...(tp as object)} />}
            />
          </>
        }
        right={
          <>
            <IconButton label={tr('chat.view.exportMarkdown')} icon={<Download size={16} />} onClick={p.onExport} />
            <IconButton label={tr('chat.view.sideChat')} icon={<MessagesSquare size={16} />} active={p.sideChatOpen} shortcut="CommandOrControl+;" onClick={p.onToggleSideChat} />
          </>
        }
      />
      <div className="ch-scroll" ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-label={tr('chat.view.conversationAria')}>
        <ArtifactsContext.Provider value={config.capabilities.artifacts}>
        <ChatArtifactsContext.Provider value={artifactsCtx}>
          <div className="ch-thread">
            {!p.streaming && <EmptyChatArtifact convTitle={conv.title} hasAssistant={msgs.some((x) => x.m.role === 'assistant' || x.m.role === 'system')} />}
            {msgs.map(({ m, i }) => {
              if (m.role === 'system') return <div key={m.id || i} className="ch-divider"><Eraser size={12} /> {tr('chat.view.contextCleared')}</div>
              if (m.role === 'assistant' && !m.content && !(p.streaming && i === lastIdx)) return null
              return (
                <Message
                  key={m.id || i}
                  message={m}
                  index={i}
                  isLast={i === lastIdx}
                  streaming={p.streaming && i === lastIdx && m.role === 'assistant'}
                  busy={p.streaming}
                  voice={config.capabilities.voice}
                  onRetry={retry}
                  onEdit={edit}
                  onDelete={del}
                />
              )
            })}
            {waitingForReply && (
              <div className="ch-msg is-assistant">
                <div className="ch-avatar" aria-hidden="true"><NimbusMark size={20} /></div>
                <div className="ch-assistant-body"><TypingIndicator /></div>
              </div>
            )}
          </div>
        </ChatArtifactsContext.Provider>
        </ArtifactsContext.Provider>
      </div>
      {p.interaction?.notices?.map((n, i) => (
        <div key={i} className="ch-notice">{n}</div>
      ))}
      {p.interaction?.permission && (
        <PermissionCard req={p.interaction.permission} onDone={() => p.onInteractionDone('permission')} />
      )}
      {p.interaction?.question && (
        <QuestionCard req={p.interaction.question} onDone={() => p.onInteractionDone('question')} />
      )}
      {p.interaction?.plan && (
        <PlanCard req={p.interaction.plan} onDone={() => p.onInteractionDone('plan')} />
      )}
      {away && (
        <button type="button" className="ch-jump" onClick={() => { stick.current = true; toBottom(true) }} aria-label={tr('chat.view.scrollToLatest')}>
          <ArrowDown size={16} />
        </button>
      )}
      <div className="ch-dock">
        <div className="ch-dock-inner">
          <ModBand />
          <Composer
            ref={inner}
            convId={conv.id}
            variant="dock"
            placeholder={tr('chat.view.replyPlaceholder')}
            config={config}
            skills={p.skills}
            streaming={p.streaming}
            autoFocus
            onSend={send}
            onStop={p.onStop}
            onAddFolder={p.onAddFolder}
            onToggleMemory={p.onToggleMemory}
            onWarn={p.onWarn}
          />
          <ModStatusLine />
          <div className="cm-row">
            <span className="ch-disclaimer">{tr('chat.view.disclaimer')}</span>
            <span className="nb-spacer" />
            <ModelPicker
              config={config}
              models={p.models}
              providerId={conv.providerId}
              model={conv.model}
              effort={conv.effort || config.defaults.effort}
              loading={p.loadingModels}
              placement="top-end"
              onPick={p.onPickModel}
              onEffort={p.onEffort}
              onLoadModels={p.onLoadModels}
              onManageProviders={p.onManageProviders}
            />
            <PermissionPicker value={conv.permissionMode || config.defaults.permissionMode} allowBypass={config.code.bypassPermissions} onChange={p.onPermission} placement="top-end" />
          </div>
        </div>
      </div>
      </div>
      {openEntry && openArt && (
        <ArtifactPanel
          entry={openEntry}
          versionIdx={openArt.version}
          onVersion={(v) => setOpenArt({ id: openArt.id, version: v })}
          onClose={closeArtifact}
          canDownload={config.capabilities.createFiles}
          entryPath={entryPaths[openEntry.id]}
        />
      )}
    </div>
  )
})

function PermissionCard({ req, onDone }: { req: PermissionRequest; onDone(): void }) {
  const t = useT()
  const act = (decision: 'allow' | 'allow-always' | 'deny'): void => {
    onDone()
    void api.respondPermission(req.id, decision)
  }
  return (
    <div className="ch-ix" role="alertdialog" aria-label={t('chat.permission.aria')}>
      <div className="ch-ix-head">
        <ShieldAlert size={16} className="ch-ix-icon" />
        <span className="ch-ix-title">{t('chat.permission.allowTool', { tool: req.tool })}</span>
      </div>
      <p className="ch-ix-body">{req.summary}</p>
      {req.canRemember === false && <p className="ch-ix-body">{t('code.perm.notSavable')}</p>}
      <div className="ch-ix-actions">
        <Button size="sm" variant="danger" onClick={() => act('deny')}>{t('chat.permission.deny')}</Button>
        <span className="nb-spacer" />
        {req.canRemember !== false && <Button size="sm" onClick={() => act('allow-always')}>{t('chat.permission.alwaysAllow')}</Button>}
        <Button size="sm" variant="primary" onClick={() => act('allow')}>{t('chat.permission.allowOnce')}</Button>
      </div>
    </div>
  )
}

function QuestionCard({ req, onDone }: { req: QuestionRequest; onDone(): void }) {
  const t = useT()
  const [sel, setSel] = useState<Record<number, string[]>>({})
  const [otherOn, setOtherOn] = useState<Record<number, boolean>>({})
  const [otherText, setOtherText] = useState<Record<number, string>>({})

  const answersFor = (qi: number): string[] => {
    const parts = [...(sel[qi] || [])]
    if (otherOn[qi] && (otherText[qi] || '').trim()) parts.push(otherText[qi].trim())
    return parts
  }
  const complete = req.questions.every((_, qi) => answersFor(qi).length > 0)

  const submit = (): void => {
    const answers: Record<string, string> = {}
    req.questions.forEach((q, qi) => {
      const parts = answersFor(qi)
      answers[q.question] = q.multiSelect ? parts.join(', ') : parts[0] || ''
    })
    onDone()
    void api.respondQuestion(req.id, answers)
  }
  const dismiss = (): void => {
    onDone()
    void api.respondQuestion(req.id, null)
  }

  const pick = (qi: number, label: string, multi: boolean): void => {
    setSel((cur) => {
      if (multi) {
        const arr = cur[qi] || []
        return { ...cur, [qi]: arr.includes(label) ? arr.filter((x) => x !== label) : [...arr, label] }
      }
      return { ...cur, [qi]: [label] }
    })
  }

  return (
    <div className="ch-ix" role="group" aria-label={t('chat.question.aria')}>
      <div className="ch-ix-head">
        <CircleHelp size={16} className="ch-ix-icon" />
        <span className="ch-ix-title">{t('chat.question.title')}</span>
        <span className="nb-spacer" />
        <IconButton label={t('chat.question.dismissAria')} icon={<span aria-hidden="true">×</span>} tooltip={false} onClick={dismiss} />
      </div>
      {req.questions.map((q, qi) => (
        <div key={qi} className="ch-ix-q">
          <p className="ch-ix-qtext">{q.question}</p>
          <div className="ch-ix-opts">
            {q.options.map((o) => {
              const on = (sel[qi] || []).includes(o.label)
              return (
                <button
                  key={o.label}
                  type="button"
                  className={'ch-ix-opt' + (on ? ' is-on' : '')}
                  aria-pressed={on}
                  onClick={() => pick(qi, o.label, q.multiSelect)}
                >
                  <span className="ch-ix-opt-label">{o.label}</span>
                  {o.description && <span className="ch-ix-opt-desc">{o.description}</span>}
                </button>
              )
            })}
            <button
              type="button"
              className={'ch-ix-opt' + (otherOn[qi] ? ' is-on' : '')}
              aria-pressed={!!otherOn[qi]}
              onClick={() => setOtherOn((cur) => ({ ...cur, [qi]: !cur[qi] }))}
            >
              <span className="ch-ix-opt-label">{t('chat.question.other')}</span>
            </button>
          </div>
          {otherOn[qi] && (
            <input
              className="ch-ix-other"
              value={otherText[qi] || ''}
              placeholder={t('chat.question.otherPlaceholder')}
              aria-label={t('chat.question.otherAria')}
              onChange={(e) => setOtherText((cur) => ({ ...cur, [qi]: e.target.value }))}
            />
          )}
        </div>
      ))}
      <div className="ch-ix-actions">
        <Button size="sm" variant="ghost" onClick={dismiss}>{t('chat.question.dismiss')}</Button>
        <span className="nb-spacer" />
        <Button size="sm" variant="primary" disabled={!complete} onClick={submit}>{t('chat.question.submit')}</Button>
      </div>
    </div>
  )
}

function PlanCard({ req, onDone }: { req: PlanRequest; onDone(): void }) {
  const t = useT()
  const act = (decision: 'approve' | 'approve-auto' | 'reject'): void => {
    onDone()
    void api.respondPlan(req.id, decision)
  }
  return (
    <div className="ch-ix" role="group" aria-label={t('chat.plan.aria')}>
      <div className="ch-ix-head">
        <ClipboardList size={16} className="ch-ix-icon" />
        <span className="ch-ix-title">{t('chat.plan.ready')}</span>
      </div>
      <div className="ch-ix-plan ch-prose">
        <Markdown content={req.plan} />
      </div>
      <div className="ch-ix-actions">
        <Button size="sm" variant="danger" onClick={() => act('reject')}>{t('chat.plan.reject')}</Button>
        <span className="nb-spacer" />
        <Button size="sm" onClick={() => act('approve-auto')}>{t('chat.plan.approveAuto')}</Button>
        <Button size="sm" variant="primary" onClick={() => act('approve')}>{t('chat.plan.approve')}</Button>
      </div>
    </div>
  )
}
