import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, FileText, FolderPlus, Brain, Paperclip, Plus, Square, X } from 'lucide-react'
import { IconButton, Menu, type MenuItem } from '../common'
import { useModsInfo } from '../mods/store'
import { api } from '../../lib/api'
import type { AppConfig, Attachment, SkillInfo } from '../../lib/types'
import { fileToAttachment } from './util'
import { CHAT_SLASH_COMMANDS, slashQuery } from './slash'
import { MicButton } from './MicButton'
import { SkillPresetPicker } from './SkillPresetPicker'
import { appendDictation } from '../../lib/voice'
import { useT } from '../../lib/i18n/useT'

export interface ComposerHandle {
  focus(): void
  setText(t: string): void
  addAttachments(a: Attachment[]): void
  pickFiles(): Promise<void>
}

interface SlashChoice {
  key: string
  name: string
  description: string
  argumentHint: string
  plugin: string
  builtin: boolean
  skill: boolean
}

export interface ComposerProps {
  variant: 'home' | 'dock'
  placeholder: string
  streaming?: boolean
  skills?: SkillInfo[]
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
  const t = useT()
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
      propsRef.current.onWarn((e as Error).message || t('chat.composer.addFilesFailed'))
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
    if (!canSend) return
    // Slash commands are dispatched by the host; it decides whether they can run during a streaming reply.
    if (p.streaming && !/^\s*\//.test(text)) return
    const res = await p.onSend(text.trim(), files)
    if (res === false) return
    setText('')
    setFiles([])
  }

  // ---- slash menu (built-in Chat commands + enabled mods' commands, e.g. /clear, /mods, /shape) ----
  const modInfo = useModsInfo()
  const [menuIdx, setMenuIdx] = useState(0)
  const [slashClosed, setSlashClosed] = useState(false)
  const slashChoices = useMemo<SlashChoice[]>(() => {
    const builtins = CHAT_SLASH_COMMANDS.map((c) => ({
      key: 'chat:' + c.name,
      name: c.name,
      description: c.name === 'clear' ? t('chat.slash.clearDescription') : t('code.slash.plugin.desc'),
      argumentHint: c.arg || '',
      plugin: '',
      builtin: true,
      skill: false
    }))
    const builtinNames = new Set(CHAT_SLASH_COMMANDS.map((c) => c.name.toLowerCase()))
    const mods = modInfo.commands.filter((m) => !builtinNames.has(m.name.toLowerCase())).map((m) => ({
      key: 'mod:' + m.plugin + ':' + m.name,
      name: m.name,
      description: m.description,
      argumentHint: m.argumentHint,
      plugin: m.plugin,
      builtin: false,
      skill: false
    }))
    const taken = new Set([...builtins.map((c) => c.name.toLowerCase()), ...mods.map((c) => c.name.toLowerCase())])
    const skills = (p.skills || []).filter((s) => s.enabled && s.userInvocable !== false && !taken.has(s.name.toLowerCase())).map((s) => ({
      key: 'skill:' + s.name,
      name: s.name,
      description: s.description || t('chat.composer.runSkill'),
      argumentHint: t('chat.composer.arguments'),
      plugin: '',
      builtin: false,
      skill: true
    }))
    return [...builtins, ...mods, ...skills]
  }, [modInfo.commands, p.skills, t])
  const slashQ = slashQuery(text)
  const slashMatches = slashQ === undefined ? [] : slashChoices.filter((cd) => {
    const q = slashQ.toLowerCase()
    return cd.name.toLowerCase().startsWith(q) || cd.name.toLowerCase().includes(q) || (cd.description || '').toLowerCase().includes(q)
  })
  const slashOpen = slashQ !== undefined && !slashClosed && slashMatches.length > 0
  useEffect(() => { setMenuIdx(0); setSlashClosed(false) }, [slashQ])
  useEffect(() => {
    if (!slashOpen) return
    document.querySelector('.cm-slash-item.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [menuIdx, slashOpen])
  const runSlash = (name: string): void => {
    const atts = files
    setText('')
    setSlashClosed(true)
    const restore = (): void => {
      setText('/' + name)
      requestAnimationFrame(() => area.current?.focus())
    }
    void Promise.resolve(propsRef.current.onSend('/' + name, atts)).then((res) => {
      if (res === false) restore()
      else setFiles([])
    }).catch(restore)
  }
  const pickSlash = (cd: SlashChoice): void => {
    if (cd.argumentHint) {
      setText('/' + cd.name + ' ')
      setSlashClosed(true)
      requestAnimationFrame(() => area.current?.focus())
    } else runSlash(cd.name)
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
        if (cd) pickSlash(cd)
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
    { id: 'upload', label: t('chat.composer.uploadOrAddFiles'), icon: <Paperclip size={16} />, shortcut: 'CommandOrControl+U', onSelect: () => void pickFiles() }
  ]
  if (p.onAddFolder) plus.push({ id: 'folder', label: t('chat.composer.addFolder'), icon: <FolderPlus size={16} />, onSelect: p.onAddFolder })
  plus.push({ id: 'sep', type: 'separator' })
  plus.push({ id: 'memory', label: t('chat.composer.memory'), icon: <Brain size={16} />, checked: memoryOn, keepOpen: true, onSelect: () => p.onToggleMemory(!memoryOn) })

  return (
    <div className={'cm cm-' + p.variant + (dragging ? ' is-dragging' : '')}>
      {slashOpen && (
        <div className="cm-slash" role="listbox" aria-label={t('chat.composer.slashCommands')}>
          {slashMatches.map((cd, i) => (
            <button
              key={cd.key}
              type="button"
              role="option"
              aria-selected={i === menuIdx}
              className={'cm-slash-item' + (i === menuIdx ? ' is-active' : '')}
              onMouseEnter={() => setMenuIdx(i)}
              onMouseDown={(e) => { e.preventDefault(); pickSlash(cd) }}
            >
              <span className="cm-slash-name">/{cd.name}</span>
              {!cd.builtin && <span className="cm-slash-tag">{cd.skill ? t('chat.composer.tagSkill') : t('chat.composer.tagMod')}</span>}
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
              <button type="button" aria-label={t('chat.composer.removeAttachment', { name: f.name })} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}>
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
        aria-label={t('chat.composer.messageAria')}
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
          trigger={(tp) => (
            <IconButton label={t('chat.composer.add')} icon={<Plus size={18} />} tooltip={false} className="cm-plus" {...(tp as object)} />
          )}
        />
        <span className="nb-spacer" />
        <MicButton cfg={p.config.capabilities.voice} onText={(t) => { setText((cur) => appendDictation(cur, t)); requestAnimationFrame(() => area.current?.focus()) }} />
        <SkillPresetPicker />
        {p.streaming ? (
          <button type="button" className="cm-send is-stop" onClick={p.onStop} aria-label={t('chat.composer.stopResponse')} title={t('chat.composer.stopResponseTitle')}>
            <Square size={13} fill="currentColor" />
          </button>
        ) : (
          <button type="button" className="cm-send" onClick={() => void submit()} disabled={!canSend} aria-label={t('chat.composer.sendMessage')} title={p.config.desktop.enterSendsMessage ? t('chat.composer.sendEnter') : t('chat.composer.sendModEnter')}>
            <ArrowUp size={17} strokeWidth={2.4} />
          </button>
        )}
      </div>
      {dragging && <div className="cm-drop">{t('chat.composer.dropFiles')}</div>}
    </div>
  )
})