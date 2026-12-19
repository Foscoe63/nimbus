import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { IconButton, useEscape } from '../common'
import { useT } from '../../lib/i18n/useT'

export interface FindSignal {
  type: 'open' | 'next' | 'prev'
  nonce: number
}

function find(q: string, backwards: boolean): boolean {
  if (!q) return false
  // window.find is non-standard but supported by Chromium / Electron.
  return !!(window as unknown as { find(s: string, cs: boolean, b: boolean, wrap: boolean): boolean }).find(q, false, backwards, true)
}

/** In-window find bar (⌘F). Uses window.find(); ⌘G / ⇧⌘G step through matches. */
export function FindBar({ open, signal, onClose }: { open: boolean; signal: FindSignal | null; onClose(): void }) {
  const t = useT()
  const [q, setQ] = useState('')
  const [miss, setMiss] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const qRef = useRef(q)
  qRef.current = q
  useEscape(open, onClose)

  useEffect(() => {
    if (!open || !signal) return
    if (signal.type === 'open') {
      input.current?.focus()
      input.current?.select()
      const sel = window.getSelection()?.toString().trim()
      if (sel && sel.length < 80 && !sel.includes('\n')) setQ(sel)
    } else if (qRef.current) {
      setMiss(!find(qRef.current, signal.type === 'prev'))
    }
  }, [signal, open])

  useEffect(() => {
    if (!open) {
      window.getSelection()?.removeAllRanges()
      setMiss(false)
    }
  }, [open])

  if (!open) return null

  const step = (back: boolean): void => setMiss(!find(q, back))
  return (
    <div className="fb" role="search" aria-label={t('shell.findBar.findInPage')}>
      <input
        ref={input}
        autoFocus
        className={'fb-input' + (miss ? ' is-miss' : '')}
        value={q}
        placeholder={t('shell.findBar.findInPage')}
        aria-label={t('shell.findBar.find')}
        spellCheck={false}
        onChange={(e) => {
          const v = e.target.value
          setQ(v)
          window.getSelection()?.removeAllRanges()
          setMiss(v ? !find(v, false) : false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey) }
        }}
      />
      {miss && <span className="fb-miss">{t('shell.findBar.noResults')}</span>}
      <IconButton label={t('shell.findBar.previousMatch')} icon={<ChevronUp size={16} />} shortcut="CommandOrControl+Shift+G" onClick={() => step(true)} disabled={!q} />
      <IconButton label={t('shell.findBar.nextMatch')} icon={<ChevronDown size={16} />} shortcut="CommandOrControl+G" onClick={() => step(false)} disabled={!q} />
      <IconButton label={t('shell.findBar.closeFind')} icon={<X size={16} />} onClick={onClose} />
    </div>
  )
}