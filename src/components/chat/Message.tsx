import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Brain, Check, ChevronRight, Clock, Copy, FileText, Loader2, Pencil, RotateCw, Trash2, Volume2, VolumeX, X } from 'lucide-react'
import { Button, IconButton } from '../common'
import type { ChatMessage, ToolCall } from '../../lib/types'
import { ERROR_PREFIX, copyText, isErrorMessage, splitThinking, toolSummary } from './util'
import { canonTool } from '../code/util'
import { NimbusMark } from './NimbusMark'
import { MaskedMarkdown, MaskedText } from '../mods/Masked'
import { useModMask } from '../mods/useModMask'
import { ModTree } from '../mods/ModTree'
import { TypingIndicator } from './TypingIndicator'
import { speakText, stopSpeakingAll, type VoiceCfg } from '../../lib/voice'
import { parseAntArtifacts } from '../../lib/antArtifact'
import { ArtifactChip, ChatArtifactsContext } from './ArtifactPanel'
import { ToolGroup } from './ToolGroup'
import { useT } from '../../lib/i18n/useT'

export interface MessageProps {
  message: ChatMessage
  index: number
  isLast: boolean
  /** This message is the one currently streaming in. */
  streaming: boolean
  /** Some reply is streaming: editing / retrying is paused. */
  busy: boolean
  /** Voice settings for the read-aloud button; absent hides it. */
  voice?: VoiceCfg
  onRetry(index: number): void
  onEdit(index: number, text: string): void
  onDelete(index: number): void
}

function CopyButton({ text }: { text: string }) {
  const t = useT()
  const [done, setDone] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  return (
    <IconButton
      label={done ? t('chat.message.copied') : t('chat.message.copy')}
      icon={done ? <Check size={15} /> : <Copy size={15} />}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true)
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(() => setDone(false), 1500)
        }
      }}
    />
  )
}

function AssistantAnswer({ text, streaming }: { text: string; streaming: boolean }) {
  const artCtx = useContext(ChatArtifactsContext)
  const enabled = artCtx ? artCtx.enabled : true
  const segments = useMemo(() => (enabled ? parseAntArtifacts(text) : null), [text, enabled])
  if (!text) return null
  if (!segments || !segments.some((s) => s.kind === 'artifact')) {
    return <MaskedMarkdown component="AssistantMessage" text={text} enabled={!streaming} className="ch-prose" attrs={{ 'data-selectable': '' }} />
  }
  if (!enabled) {
    const fenced = segments.map((s) => s.kind === 'text' ? s.text : '\n\n```' + (s.artifact.language || '') + '\n' + s.artifact.content + '\n```\n\n').join('')
    return <MaskedMarkdown component="AssistantMessage" text={fenced} enabled={!streaming} className="ch-prose" attrs={{ 'data-selectable': '' }} />
  }
  return (
    <>
      {segments.map((seg, i) => {
        if (seg.kind === 'text') {
          if (!seg.text.trim()) return null
          return <MaskedMarkdown key={i} component="AssistantMessage" text={seg.text} enabled={!streaming} className="ch-prose" attrs={{ 'data-selectable': '' }} />
        }
        const a = seg.artifact
        const entry = artCtx?.registry.get(a.id)
        if (!entry) return null
        let versionIdx = entry.versions.findIndex((v) => v.content === a.content)
        if (versionIdx < 0) versionIdx = entry.versions.length - 1
        return (
          <ArtifactChip
            key={i}
            entry={entry}
            versionIdx={versionIdx}
            creating={!a.closed}
            onOpen={() => artCtx?.open(a.id, versionIdx)}
          />
        )
      })}
    </>
  )
}

function UserMessage({ message, index, busy, onEdit, onDelete }: MessageProps) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) return
    const el = ta.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing])
  useEffect(() => {
    const el = ta.current
    if (!el || !editing) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 360) + 'px'
  }, [draft, editing])

  const atts = message.attachments || []
  const save = (): void => {
    const t = draft.trim()
    if (!t && !atts.length) return
    setEditing(false)
    onEdit(index, t)
  }

  return (
    <div className="ch-msg is-user" data-role="user">
      <div className="ch-user-wrap">
        {atts.length > 0 && (
          <div className="ch-atts">
            {atts.map((a, i) =>
              a.kind === 'image' ? (
                <img key={i} className="ch-att-img" src={a.data} alt={a.name} title={a.name} />
              ) : (
                <span key={i} className="ch-att-file" title={a.name}><FileText size={15} /><span className="nb-truncate">{a.name}</span></span>
              )
            )}
          </div>
        )}
        {editing ? (
          <div className="ch-edit">
            <textarea
              ref={ta}
              value={draft}
              aria-label={t('chat.message.editAria')}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); setDraft(message.content) }
                else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); save() }
              }}
            />
            <div className="ch-edit-actions">
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(message.content) }}>{t('chat.message.cancel')}</Button>
              <Button size="sm" variant="primary" onClick={save}>{t('chat.message.saveResend')}</Button>
            </div>
          </div>
        ) : (
          message.content && <div className="ch-bubble" data-selectable><MaskedText component="UserMessage" text={message.content} /></div>
        )}
        {!editing && (
          <div className="ch-actions is-right">
            <CopyButton text={message.content} />
            <IconButton label={t('chat.message.editAria')} icon={<Pencil size={15} />} disabled={busy} onClick={() => { setDraft(message.content); setEditing(true) }} />
            <IconButton label={t('chat.message.delete')} icon={<Trash2 size={15} />} disabled={busy} onClick={() => onDelete(index)} />
          </div>
        )}
      </div>
    </div>
  )
}

function ListenButton({ text, cfg }: { text: string; cfg: VoiceCfg }) {
  const t = useT()
  const [speaking, setSpeaking] = useState(false)
  useEffect(() => () => { if (speaking) stopSpeakingAll() }, [speaking])
  return (
    <IconButton
      label={speaking ? t('chat.message.stopReading') : t('chat.message.readAloud')}
      icon={speaking ? <VolumeX size={15} /> : <Volume2 size={15} />}
      onClick={() => {
        if (speaking) { stopSpeakingAll(); setSpeaking(false); return }
        setSpeaking(true)
        void speakText(text, cfg).finally(() => setSpeaking(false))
      }}
    />
  )
}

function Thinking({ text, open }: { text: string; open: boolean }) {
  const t = useT()
  return (
    <details className="ch-think" open={open || undefined}>
      <summary>
        <ChevronRight size={14} className="ch-think-chev" />
        <Brain size={14} />
        <span>{open ? t('chat.message.thinking') : t('chat.message.thoughtProcess')}</span>
      </summary>
      <div className="ch-think-body">{text}</div>
    </details>
  )
}

function ToolChip({ tc }: { tc: ToolCall }) {
  const t = useT()
  const settled = tc.status === 'done' || tc.status === 'error' || tc.status === 'denied'
  const { mask, refresh } = useModMask('ToolUse', settled && tc.output ? {
    tool_use_id: tc.id,
    tool: canonTool(tc.name),
    input: tc.input || {},
    output: tc.output,
    isRunning: false,
    isErrored: tc.status === 'error' || tc.status === 'denied',
    isInterrupted: false
  } : null, settled)
  const shownOutput = mask.kind === 'props' && typeof mask.props.output === 'string' ? mask.props.output : tc.output
  const target = toolSummary(tc)
  const icon =
    tc.status === 'done' ? <Check size={13} className="ch-tool-ok" />
    : tc.status === 'error' || tc.status === 'denied' ? <X size={13} className="ch-tool-bad" />
    : tc.status === 'awaiting' ? <Clock size={13} className="ch-tool-wait" />
    : <Loader2 size={13} className="ch-tool-spin" />
  return (
    <div className="ch-tool" title={target}>
      <span className="ch-tool-icon">{icon}</span>
      <span className="ch-tool-name">{tc.name}</span>
      {target && <span className="ch-tool-target nb-truncate">{target}</span>}
      {tc.output && (
        <details className="ch-tool-out">
          <summary>{t('chat.message.output')}</summary>
          {mask.kind === 'tree'
            ? <ModTree node={mask.tree} ctx={{ component: 'ToolUse', requestId: 'msg' }} onAfter={refresh} />
            : <pre>{shownOutput}</pre>}
        </details>
      )}
    </div>
  )
}

function AssistantMessage(p: MessageProps) {
  const t = useT()
  const { message, index, isLast, streaming, busy } = p
  const err = isErrorMessage(message)
  const split = splitThinking(message.content)
  const thinking = [message.thinking, split.thinking].filter(Boolean).join('\n\n')
  const waiting = streaming && !message.content
  const answerText = err ? message.content.slice(ERROR_PREFIX.length) : split.answer

  return (
    <div className={'ch-msg is-assistant' + (isLast ? ' is-last' : '')} data-role="assistant">
      <div className="ch-avatar" aria-hidden="true"><NimbusMark size={20} /></div>
      <div className="ch-assistant-body">
        {waiting && <TypingIndicator />}
        {!err && thinking && <Thinking text={thinking} open={streaming && split.open && !split.answer} />}
        {!err && !message.segments?.length && message.toolCalls && message.toolCalls.length > 0 && (
          <ToolGroup calls={message.toolCalls}>
            <div className="ch-tools">
              {message.toolCalls.map((tc) => <ToolChip key={tc.id} tc={tc} />)}
            </div>
          </ToolGroup>
        )}
        {err ? (
          <div className="ch-error" role="alert">
            <AlertTriangle size={16} />
            <div className="ch-error-text">{answerText}</div>
            <Button size="sm" icon={<RotateCw size={13} />} disabled={busy} onClick={() => p.onRetry(index)}>{t('chat.message.retry')}</Button>
          </div>
        ) : message.segments && message.segments.length > 0 ? (
          <>
            {message.segments.map((s, si) =>
              s.kind === 'text' ? (
                s.text.trim() ? <AssistantAnswer key={si} text={s.text} streaming={streaming} /> : null
              ) : (
                <ToolGroup key={si} calls={s.calls}>
                  <div className="ch-tools">
                    {s.calls.map((tc) => <ToolChip key={tc.id} tc={tc} />)}
                  </div>
                </ToolGroup>
              )
            )}
          </>
        ) : (
          <AssistantAnswer text={answerText} streaming={streaming} />
        )}
        {!streaming && (
          <div className="ch-actions">
            {!err && p.voice && <ListenButton text={answerText} cfg={p.voice} />}
            {!err && <CopyButton text={answerText} />}
            {!err && isLast && <IconButton label={t('chat.message.regenerate')} icon={<RotateCw size={15} />} disabled={busy} onClick={() => p.onRetry(index)} />}
            <IconButton label={t('chat.message.delete')} icon={<Trash2 size={15} />} disabled={busy} onClick={() => p.onDelete(index)} />
          </div>
        )}
      </div>
    </div>
  )
}

function MessageImpl(p: MessageProps) {
  if (p.message.role === 'user') return <UserMessage {...p} />
  if (p.message.role === 'assistant') return <AssistantMessage {...p} />
  return null
}

export const Message = memo(MessageImpl)