import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp } from 'lucide-react'
import { api } from '../../lib/api'
import { applyAppearance, watchSystemAppearance } from '../../lib/appearance'
import type { AppConfig } from '../../lib/types'
import { NimbusMark } from '../chat/NimbusMark'

/** Small frameless prompt window (global shortcut). Enter sends to a new chat, Esc dismisses. */
export function QuickEntry() {
  const [text, setText] = useState('')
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
    const focus = (): void => { ta.current?.focus() }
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
    if (!t) return
    void api.quickSubmit(t)
    setText('')
  }

  return (
    <div className="qe" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); void api.quickClose() } }}>
      <NimbusMark size={26} className="qe-mark" />
      <textarea
        ref={ta}
        className="qe-input"
        autoFocus
        rows={1}
        value={text}
        placeholder="Ask Nimbus anything…"
        aria-label="Quick prompt"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
        }}
      />
      <button type="button" className="cm-send" onClick={submit} disabled={!text.trim()} aria-label="Send">
        <ArrowUp size={16} strokeWidth={2.4} />
      </button>
    </div>
  )
}