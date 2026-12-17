import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, FileText, FolderPlus, Brain, Paperclip, Plus, Square, X } from 'lucide-react'
import { IconButton, Menu, toast, type MenuItem } from '../common'
import { runModCommand, useModsInfo } from '../mods/store'
import { api } from '../../lib/api'
import type { AppConfig, Attachment } from '../../lib/types'
import { fileToAttachment } from './util'
import { MicButton } from './MicButton'
import { SkillPresetPicker } from './SkillPresetPicker'
import { appendDictation } from '../../lib/voice'

export interface ComposerHandle {
  focus(): void
  setText(t: string): void
  addAttachments(a: Attachment[]): void
  pickFiles(): Promise<void>
}

export interface ComposerProps {
  variant: 'home' | 'dock'
  placeholder: string
  streaming?: boolean
  config: AppConfig
  /** When `seedKey` changes the text box is replaced with `seedText`. */
  seedText?: string
  seedKey?: number
  /** conversation id, so mod prompt hand-backs only land in their own chat */
  convId?: string
  /** Return false to keep what the user typed (e.g. no model selected). */
  onSend(text: string, attachments: Attachment[]): boolean | void | Promise<boolean | void>
  onStop(): void
  onAddFolder?(): void
  onToggleMemory(on: boolean): void
  onWarn(message: string): void
  autoFocus?: boolean
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(p, ref) {
  const [text, setText] = useState(p.seedText || '')
  const [files, setFiles] = useState<Attachment[]>([])
  const [dragging, setDragging] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const propsRef = useRef(p)
  propsRef.current = p

  const addAttachments = useCallback((list: Attachment[]) => {
    if (!list.length) return
    setFiles((cur) => [...cur, ...list.filter((a) => !cur.some((c) => c.name === a.name && c.data === a.data))])
  }, [])

  const ingest = useCallback(
    async (fl: File[]) => {
      for (const f of fl) {
        try {
          addAttachments([await fileToAttachment(f)])
        } catch (e) {
          propsRef.current.onWarn((e as Error).message)
        }
      }
      area.current?.focus()
    },
    [addAttachments]
  )

  const pickFiles = useCallback(async () => {
    try {
      addAttachments(await api.pickFiles())
    } catch (e) {
      propsRef.current.onWarn((e as Error).message || 'Could not add files.')
    }
    area.current?.focus()
  }, [addAttachments])

  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    setText: (t: string) => { setText(t); requestAnimationFrame(() => area.current?.focus()) },
    addAttachments,
    pickFiles
  }), [addAttachments, pickFiles])

  useEffect(() => {
    if (p.seedKey === undefined) return
    setText(p.seedText || '')
    requestAnimationFrame(() => {
      const el = area.current
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length) }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.seedKey])

  useEffect(() => {
    if (p.autoFocus) area.current?.focus()
  }, [p.autoFocus])

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, p.variant === 'home' ? 320 : 240) + 'px'
  }, [text, p.variant])

  // Window-wide drag & drop of files.
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')
    const enter = (e: DragEvent): void => { if (hasFiles(e)) { depth++; setDragging(true) } }
    const over = (e: DragEvent): void => { if (hasFiles(e)) e.preventDefault() }
    const leave = (e: DragEvent): void => { if (hasFiles(e)) { depth = Math.max(0, depth - 1); if (!depth) setDragging(false) } }
    const drop = (e: DragEvent): void => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      void ingest(Array.from(e.dataTransfer?.files || []))
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [ingest])

  const canSend = !!text.trim() || files.length > 0
  const submit = async (): Promise<void> => {
    if (!canSend || p.streaming) return
    const res = await p.onSend(text.trim(), files)
    if (res === false) return
    setText('')
    setFiles([])
  }

  // ---- mod slash menu (enabled mods' commands, e.g. /mods, /shape) ----
  const modInfo = useModsInfo()
  const [menuIdx, setMenuIdx] = useState(0)
  const [slashClosed, setSlashClosed] = useState(false)
  const slashQ = /^\/([\w-]*)$/.exec(text)?.[1]
  const slashMatches = slashQ === undefined ? [] : modInfo.commands.filter((cd) => {
    const q = slashQ.toLowerCase()
    return cd.name.toLowerCase().startsWith(q) || cd.name.toLowerCase().includes(q) || (cd.description || '').toLowerCase().includes(q)
  })
  const slashOpen = slashQ !== undefined && !slashClosed && slashMatches.length > 0
  useEffect(() => { setMenuIdx(0); setSlashClosed(false) }, [slashQ])
  useEffect(() => {
    if (!slashOpen) return
    document.querySelector('.cm-slash-item.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [menuIdx, slashOpen])
  const runModSlash = (cd: { plugin: string; name: string }, args: string): void => {
    setText('')
    void runModCommand(cd.plugin, cd.name, args).then((r) => {
      if (r.text.trim()) toast({ title: '/' + cd.name, body: r.text, kind: 'info', duration: 8000 })
    })
  }
  const pickModSlash = (cd: { plugin: string; name: string; argumentHint: string }): void => {
    if (cd.argumentHint) {
      setText('/' + cd.name + ' ')
      setSlashClosed(true)
      requestAnimationFrame(() => area.current?.focus())
    } else runModSlash(cd, '')
  }

  // Mods handing text back: fill puts it in the box, send submits it as the next message.
  const submitRef = useRef(submit)
  submitRef.current = submit
  const pendingModSend = useRef(false)
  const textRef = useRef(text)
  textRef.current = text
  const streamingRef = useRef(p.streaming)
  streamingRef.current = p.streaming
  const [suggestText, setSuggestText] = useState('')
  const suggestRef = useRef('')
  suggestRef.current = suggestText
  useEffect(() => {
    const apply = (detail: any, sendIt: boolean): void => {
      if (!detail?.text) return
      if (detail.convId && detail.convId !== p.convId) return
      const incoming = String(detail.text)
      const cur = textRef.current
      const cursor = area.current?.selectionStart ?? cur.length
      const mode = String(detail.mode || 'replace')
      const next = mode === 'append' ? cur + incoming : mode === 'insert' ? cur.slice(0, cursor) + incoming + cur.slice(cursor) : incoming
      setText(next)
      setSuggestText('')
      requestAnimationFrame(() => { const ta = area.current; if (ta) { ta.focus(); const pos = mode === 'insert' ? cursor + incoming.length : next.length; try { ta.setSelectionRange(pos, pos) } catch { /* ignore */ } } })
      if (sendIt) pendingModSend.current = true
    }
    const onPrefill = (e: Event): void => apply((e as CustomEvent).detail, false)
    const onSend = (e: Event): void => apply((e as CustomEvent).detail, true)
    const onSuggest = (e: Event): void => {
      const detail = (e as CustomEvent).detail
      if (!detail?.text) return
      if (detail.convId && detail.convId !== p.convId) return
      if (textRef.current || streamingRef.current) return
      setSuggestText(String(detail.text))
    }
    window.addEventListener('nimbus:mod-prefill', onPrefill)
    window.addEventListener('nimbus:mod-send', onSend)
    window.addEventListener('nimbus:mod-suggest', onSuggest)
    return () => {
      window.removeEventListener('nimbus:mod-prefill', onPrefill)
      window.removeEventListener('nimbus:mod-send', onSend)
      window.removeEventListener('nimbus:mod-suggest', onSuggest)
    }
  }, [p.convId])
  useEffect(() => {
    if (pendingModSend.current) { pendingModSend.current = false; void submitRef.current() }
  }, [text])

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('nimbus:prompt-box', { detail: { text, cursor: area.current?.selectionStart ?? text.length, mounted: true } }))
  }, [text])
  useEffect(() => () => { window.dispatchEvent(new CustomEvent('nimbus:prompt-box', { detail: { text: '', cursor: 0, mounted: false } })) }, [])

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Tab' && suggestRef.current && !textRef.current) { e.preventDefault(); setText(suggestRef.current); setSuggestText(''); return }
    if (slashOpen) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMenuIdx((i) => (i + 1) % slashMatches.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMenuIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length); return }
      if (e.key === 'Tab' || (e.key === 'Enter' && !(p.config.desktop.enterSendsMessage && e.shiftKey))) {
        e.preventDefault()
        const cd = slashMatches[menuIdx] || slashMatches[0]
        if (cd) pickModSlash(cd)
        return
      }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSlashClosed(true); return }
    }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    const enterSends = p.config.desktop.enterSendsMessage
    const mod = e.metaKey || e.ctrlKey
    if (enterSends ? !e.shiftKey : mod) {
      e.preventDefault()
      void submit()
    }
  }

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const fl = Array.from(e.clipboardData.files || [])
    if (fl.length) {
      e.preventDefault()
      void ingest(fl)
    }
  }

  const memoryOn = p.config.yourNimbus.memory.useMemory
  const plus: MenuItem[] = [
    { id: 'upload', label: 'Upload or add files', icon: <Paperclip size={16} />, shortcut: 'CommandOrControl+U', onSelect: () => void pickFiles() }
  ]
  if (p.onAddFolder) plus.push({ id: 'folder', label: 'Add folder', icon: <FolderPlus size={16} />, onSelect: p.onAddFolder })
  plus.push({ id: 'sep', type: 'separator' })
  plus.push({ id: 'memory', label: 'Memory', icon: <Brain size={16} />, checked: memoryOn, keepOpen: true, onSelect: () => p.onToggleMemory(!memoryOn) })

  return (
    <div className={'cm cm-' + p.variant + (dragging ? ' is-dragging' : '')}>
      {slashOpen && (
        <div className="cm-slash" role="listbox" aria-label="Mod commands">
          {slashMatches.map((cd, i) => (
            <button
              key={cd.plugin + ':' + cd.name}
              type="button"
              role="option"
              aria-selected={i === menuIdx}
              className={'cm-slash-item' + (i === menuIdx ? ' is-active' : '')}
              onMouseEnter={() => setMenuIdx(i)}
              onMouseDown={(e) => { e.preventDefault(); pickModSlash(cd) }}
            >
              <span className="cm-slash-name">/{cd.name}</span>
              <span className="cm-slash-tag">mod</span>
              <span className="cm-slash-desc">{cd.description}</span>
              {cd.argumentHint ? <span className="cm-slash-arg">{cd.argumentHint}</span> : null}
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="cm-chips">
          {files.map((f, i) => (
            <span className="cm-chip" key={f.name + i} title={f.name}>
              {f.kind === 'image' ? <img src={f.data} alt="" /> : <FileText size={15} />}
              <span className="nb-truncate">{f.name}</span>
              <button type="button" aria-label={'Remove ' + f.name} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}>
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={area}
        className="cm-input"
        data-composer-input
        value={text}
        rows={p.variant === 'home' ? 2 : 1}
        placeholder={suggestText && !text ? suggestText : p.placeholder}
        spellCheck
        aria-label="Message"
        onChange={(e) => setText(e.target.value)}
        onSelect={() => { const ta = area.current; if (ta) window.dispatchEvent(new CustomEvent('nimbus:prompt-box', { detail: { text: ta.value, cursor: ta.selectionStart ?? ta.value.length, mounted: true } })) }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      <div className="cm-bar">
        <Menu
          placement="bottom-start"
          minWidth={250}
          items={plus}
          trigger={(t) => (
            <IconButton label="Add" icon={<Plus size={18} />} tooltip={false} className="cm-plus" {...(t as object)} />
          )}
        />
        <span className="nb-spacer" />
        <MicButton cfg={p.config.capabilities.voice} onText={(t) => { setText((cur) => appendDictation(cur, t)); requestAnimationFrame(() => area.current?.focus()) }} />
        <SkillPresetPicker />
        {p.streaming ? (
          <button type="button" className="cm-send is-stop" onClick={p.onStop} aria-label="Stop response" title="Stop response (Esc)">
            <Square size={13} fill="currentColor" />
          </button>
        ) : (
          <button type="button" className="cm-send" onClick={() => void submit()} disabled={!canSend} aria-label="Send message" title={p.config.desktop.enterSendsMessage ? 'Send (Enter)' : 'Send (⌘Enter)'}>
            <ArrowUp size={17} strokeWidth={2.4} />
          </button>
        )}
      </div>
      {dragging && <div className="cm-drop">Drop files to attach</div>}
    </div>
  )
})