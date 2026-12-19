import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Eraser, Square, X } from 'lucide-react'
import { IconButton } from '../common'
import { api, uid } from '../../lib/api'
import { Markdown } from '../../lib/markdown'
import { buildSystemPrompt } from '../../lib/systemPrompt'
import type { AppConfig, ChatMessage, Conversation } from '../../lib/types'
import { ERROR_PREFIX, stripThinking } from './util'
import { TypingIndicator } from './TypingIndicator'
import { ArtifactsContext } from './CodeBlock'
import { useT } from '../../lib/i18n/useT'

interface Turn { id: string; role: 'user' | 'assistant'; content: string }

function transcriptOf(c: Conversation | null): string {
  if (!c) return ''
  const lines: string[] = []
  let total = 0
  for (let i = c.messages.length - 1; i >= 0; i--) {
    const m = c.messages[i]
    if ((m.role !== 'user' && m.role !== 'assistant') || !m.content.trim() || m.content.startsWith(ERROR_PREFIX)) continue
    const line = (m.role === 'user' ? 'User: ' : 'Assistant: ') + stripThinking(m.content).slice(0, 1500)
    total += line.length
    if (total > 12000) break
    lines.unshift(line)
  }
  return lines.join('\n\n')
}

/** Floating side chat: ask a quick question about the open conversation without touching it. Not saved. */
export function SideChat(p: {
  config: AppConfig
  context: Conversation | null
  providerId: string
  model: string
  nonce: number
  onClose(): void
  onNeedModel(): void
}) {
  const t = useT()
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const cancel = useRef<(() => void) | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const sessionKey = useRef(0)

  const stop = (): void => {
    cancel.current?.()
    cancel.current = null
    setBusy(false)
  }

  useEffect(() => {
    // "New side chat" clears the thread.
    stop()
    sessionKey.current++
    setTurns([])
    setText('')
    input.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.nonce])
  useEffect(() => () => cancel.current?.(), [])
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }) }, [turns, busy])

  const send = (): void => {
    const t = text.trim()
    if (!t || busy) return
    if (!p.model) { p.onNeedModel(); return }
    const user: Turn = { id: uid(), role: 'user', content: t }
    const reply: Turn = { id: uid(), role: 'assistant', content: '' }
    const next = [...turns, user]
    setTurns([...next, reply])
    setText('')
    setBusy(true)
    const pc = p.config.providers[p.providerId]
    const ctx = transcriptOf(p.context)
    const sys =
      buildSystemPrompt(p.config, { mode: 'chat' }) +
      '\n\nThe user opened a side chat to ask a quick question without interrupting their main conversation. Answer concisely.' +
      (ctx ? '\n\nThe main conversation so far' + (p.context ? ' ("' + p.context.title + '")' : '') + ':\n' + ctx : '')
    const msgs: ChatMessage[] = [{ role: 'system', content: sys }, ...next.map((x) => ({ role: x.role, content: x.content }))]
    const key = sessionKey.current
    cancel.current = api.sendChat({ providerId: p.providerId, model: p.model, messages: msgs, apiKey: pc?.apiKey, baseURL: pc?.baseURL }, (c) => {
      if (key !== sessionKey.current) return
      if (c.type === 'delta') setTurns((cur) => cur.map((x) => (x.id === reply.id ? { ...x, content: x.content + c.content } : x)))
      else if (c.type === 'error') {
        setTurns((cur) => cur.map((x) => (x.id === reply.id ? { ...x, content: ERROR_PREFIX + c.error } : x)))
        setBusy(false)
      } else setBusy(false)
    })
  }

  return (
    <aside className="sc" role="complementary" aria-label={t('chat.side.aria')}>
      <div className="sc-head">
        <div className="sc-title">
          <strong>{t('chat.side.title')}</strong>
          <span className="nb-truncate">{p.context ? p.context.title : t('chat.side.askAnything')}</span>
        </div>
        <IconButton label={t('chat.side.clear')} icon={<Eraser size={15} />} onClick={() => { stop(); sessionKey.current++; setTurns([]) }} disabled={!turns.length} />
        <IconButton label={t('chat.side.close')} icon={<X size={16} />} shortcut="CommandOrControl+;" onClick={p.onClose} />
      </div>
      <div className="sc-body" ref={scroller}>
        {!turns.length && <p className="sc-empty">{t('chat.side.empty')}</p>}
        <ArtifactsContext.Provider value={false}>
          {turns.map((t) =>
            t.role === 'user' ? (
              <div key={t.id} className="sc-user" data-selectable>{t.content}</div>
            ) : (
              <div key={t.id} className="sc-assistant ch-prose" data-selectable>
                {t.content ? (
                  t.content.startsWith(ERROR_PREFIX) ? <span className="sc-error">{t.content.slice(ERROR_PREFIX.length)}</span> : <Markdown content={stripThinking(t.content)} />
                ) : (
                  <TypingIndicator />
                )}
              </div>
            )
          )}
        </ArtifactsContext.Provider>
      </div>
      <div className="sc-foot">
        <textarea
          ref={input}
          value={text}
          rows={2}
          placeholder={t('chat.side.placeholder')}
          aria-label={t('chat.side.questionAria')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
          }}
        />
        {busy ? (
          <button type="button" className="cm-send is-stop" onClick={stop} aria-label={t('chat.side.stop')}><Square size={12} fill="currentColor" /></button>
        ) : (
          <button type="button" className="cm-send" onClick={send} disabled={!text.trim()} aria-label={t('chat.side.send')}><ArrowUp size={16} strokeWidth={2.4} /></button>
        )}
      </div>
    </aside>
  )
}