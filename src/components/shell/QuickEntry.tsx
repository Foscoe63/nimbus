import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Camera, Paperclip, X } from 'lucide-react'
import { api } from '../../lib/api'
import { applyAppearance, watchSystemAppearance } from '../../lib/appearance'
import type { AppConfig } from '../../lib/types'
import { NimbusMark } from '../chat/NimbusMark'
import { useT } from '../../lib/i18n/useT'

/** Small frameless prompt window (global shortcut). Enter sends to a new chat, Esc dismisses. */
export function QuickEntry() {
  const t = useT()
  const [text, setText] = useState('')
  const [front, setFront] = useState<string | null>(null)
  const [shot, setShot] = useState<string | null>(null)
  const [cfg, setCfg] = useState<AppConfig | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const cfgRef = useRef<AppConfig | null>(null)
  cfgRef.current = cfg

  useEffect(() => {
    document.documentElement.classList.add('is-quick')
    let off: (() => void) | undefined
    void api.getConfig().then((c) => { setCfg(c); applyAppearance(c) })
    const offCfg = api.onConfigUpdated((c) => { setCfg(c); applyAppearance(c) })
    off = watchSystemAppearance(() => cfgRef.current)
    return () => { offCfg?.(); off?.() }
  }, [])

  useEffect(() => {
    const refreshFront = (): void => { api.quickFrontFile().then((p) => setFront(p || null)).catch(() => setFront(null)) }
    const focus = (): void => { ta.current?.focus(); refreshFront() }
    focus()
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [])

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 150) + 'px'
  }, [text])

  const submit = (): void => {
    const t = text.trim()
    if (!t && !front && !shot) return
    void api.quickSubmit(t, front || undefined, shot || undefined)
    setText('')
    setFront(null)
    setShot(null)
  }

  return (
    <div className="qe" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); void api.quickClose() } }}>
      <NimbusMark size={26} className="qe-mark" />
      {front && (
        <span title={front} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 150, fontSize: 11, opacity: 0.8, flexShrink: 0 }}>
          <Paperclip size={12} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{front.split('/').pop()}</span>
          <button type="button" aria-label={t('shell.quickEntry.removeAttachment')} onClick={() => setFront(null)} style={{ background: 'none', border: 0, color: 'inherit', padding: 0, cursor: 'pointer', display: 'inline-flex' }}><X size={11} /></button>
        </span>
      )}
      {shot && (
        <span title={t('shell.quickEntry.screenshotAttached')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, opacity: 0.85, flexShrink: 0 }}>
          <Camera size={12} /><span>{t('shell.quickEntry.screenshot')}</span>
          <button type="button" aria-label={t('shell.quickEntry.removeScreenshot')} onClick={() => setShot(null)} style={{ background: 'none', border: 0, color: 'inherit', padding: 0, cursor: 'pointer', display: 'inline-flex' }}><X size={11} /></button>
        </span>
      )}
      <button type="button" className="qe-attach" aria-label={t('shell.quickEntry.captureScreenshot')} title={t('shell.quickEntry.captureScreenshot')} onClick={() => { void api.quickScreenshot().then((s) => { if (s) setShot(s) }).catch(() => undefined) }} style={{ background: 'none', border: 0, color: 'inherit', padding: 4, cursor: 'pointer', display: 'inline-flex', opacity: 0.75 }}>
        <Camera size={15} />
      </button>
      <textarea
        ref={ta}
        className="qe-input"
        autoFocus
        rows={1}
        value={text}
        placeholder={t('shell.quickEntry.placeholder')}
        aria-label={t('shell.quickEntry.promptAria')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
        }}
      />
      <button type="button" className="cm-send" onClick={submit} disabled={!text.trim() && !front && !shot} aria-label="Send">
        <ArrowUp size={16} strokeWidth={2.4} />
      </button>
    </div>
  )
}