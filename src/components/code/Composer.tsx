import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, FolderPlus, Map as MapIcon, Paperclip, Plug, Plus, Send, Slash, Square, X, Sparkles } from 'lucide-react'
import { Button, IconButton, Menu, Tooltip, type MenuItem } from '../common'
import { api } from '../../lib/api'
import type { AppConfig, Attachment, Effort, PermissionMode, SkillInfo } from '../../lib/types'
import { ModelPicker, PermissionPicker } from './Pickers'
import { filterCommands, resolveSlashCommand, slashQuery, type SlashCommand } from './slash'
import type { QueuedMessage } from './useAgentRun'
import { basename, fmtTokens, readAsDataURL, readAsText } from './util'
import { MicButton } from '../chat/MicButton'
import { SkillPresetPicker } from '../chat/SkillPresetPicker'
import { appendDictation } from '../../lib/voice'
import { useT } from '../../lib/i18n/useT'

export interface ComposerHandle {
  focus(): void
  setText(t: string): void
  openMenu(k: 'model' | 'permission'): void
  addAttachments(a: Attachment[]): void
}

export interface ComposerProps {
  variant: 'new' | 'session'
  config: AppConfig
  models: Record<string, string[]>
  providerId: string
  model: string
  effort: Effort
  permissionMode: PermissionMode
  onModel(providerId: string, model: string): void
  onEffort(e: Effort): void
  onPermission(m: PermissionMode): void
  onRequestModels(providerId: string): void
  planMode: boolean
  onTogglePlan(): void
  running: boolean
  busy?: boolean
  queue?: QueuedMessage[]
  onRemoveQueued?(id: string): void
  onSendQueued?(id: string): void
  onSend(text: string, attachments: Attachment[], o: { queue?: boolean }): void
  onStop(): void
  commands: SlashCommand[]
  skills: SkillInfo[]
  onSkill(name: string, args: string, attachments?: Attachment[]): void
  onOpenSettings(page?: string): void
  placeholder: string
  disabled?: boolean
  disabledReason?: string
  context?: { used: number; window: number; ratio: number; canCompact: boolean; onCompact(): void }
  footerLeft?: ReactNode
  autoFocus?: boolean
  draftKey?: string
  /** session id, so mod prompt hand-backs only land in their own conversation */
  convId?: string
}

const MAX_TEXT = 1_000_000

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(p, ref) {
  const tr = useT()
  const [text, setText] = useState('')
  const [atts, setAtts] = useState<Attachment[]>([])
  const [menuIdx, setMenuIdx] = useState(0)
  const [slashClosed, setSlashClosed] = useState(false)
  const [drag, setDrag] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [permOpen, setPermOpen] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  const comp = useRef(false)

  // per-session drafts
  useEffect(() => {
    if (!p.draftKey) return
    try { setText(sessionStorage.getItem('nimbus.code.draft.' + p.draftKey) || '') } catch { setText('') }
    setAtts([])
  }, [p.draftKey])
  useEffect(() => {
    if (!p.draftKey) return
    try { sessionStorage.setItem('nimbus.code.draft.' + p.draftKey, text) } catch { /* ignore */ }
  }, [text, p.draftKey])

  const addAttachments = useCallback((a: Attachment[]) => { if (a.length) setAtts((x) => [...x, ...a]) }, [])
  useImperativeHandle(ref, () => ({
    focus: () => ta.current?.focus(),
    setText: (t) => { setText(t); requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(t.length, t.length) } }) },
    openMenu: (k) => { if (k === 'model') setModelOpen(true); else setPermOpen(true) },
    addAttachments
  }), [addAttachments])

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 220) + 'px'
  }, [text])
  useEffect(() => { if (p.autoFocus) ta.current?.focus() }, [p.autoFocus, p.draftKey])

  // ---- slash menu ----
  const allCmds = useMemo(() => {
    const names = new Set(p.commands.map((c) => c.name.toLowerCase()))
    const skillCmds: SlashCommand[] = p.skills.filter((s) => s.enabled && s.userInvocable !== false && !names.has(s.name.toLowerCase())).map((s) => ({ name: s.name, description: s.description || tr('code.composer.runSkill'), arg: tr('code.composer.arguments'), skill: true, run: () => undefined }))
    return [...p.commands, ...skillCmds]
  }, [p.commands, p.skills, tr])
  const q = slashQuery(text)
  const matches = useMemo(() => (q === undefined ? [] : filterCommands(allCmds, q)), [allCmds, q])
  const slashOpen = q !== undefined && !slashClosed && matches.length > 0
  useEffect(() => { setMenuIdx(0); setSlashClosed(false) }, [q])
  useEffect(() => {
    if (!slashOpen) return
    document.querySelector('.cd-slash-item.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [menuIdx, slashOpen])

  const runCommand = (cmd: SlashCommand, arg: string): void => {
    if (cmd.skill) {
      setText('')
      setAtts([])
      p.onSkill(cmd.name, arg, atts)
      return
    }
    setText('')
    cmd.run(arg)
  }
  const pickCommand = (cmd: SlashCommand): void => {
    if (cmd.arg) { setText('/' + cmd.name + ' '); ta.current?.focus() }
    else runCommand(cmd, '')
  }

  const submit = (queue = false): void => {
    const t = text.trim()
    // Slash commands run even when sending a prompt is disabled (e.g. settings/model commands before choosing an environment).
    const hit = resolveSlashCommand(allCmds, t)
    if (hit) { runCommand(hit.cmd, hit.args); return }
    if (p.disabled) return
    if (!t && !atts.length) return
    p.onSend(t, atts, { queue })
    setText('')
    setAtts([])
  }

  // Mods handing text back: fill puts it in the box, send submits it as the next message.
  const submitRef = useRef(submit)
  submitRef.current = submit
  const pendingModSend = useRef(false)
  const textRef = useRef(text)
  textRef.current = text
  const runningRef = useRef(!!p.running)
  runningRef.current = !!p.running
  const [suggestText, setSuggestText] = useState('')
  const suggestRef = useRef('')
  suggestRef.current = suggestText
  useEffect(() => {
    const apply = (detail: any, sendIt: boolean): void => {
      if (!detail?.text) return
      if (detail.convId && detail.convId !== p.convId) return
      const incoming = String(detail.text)
      const cur = textRef.current
      const cursor = ta.current?.selectionStart ?? cur.length
      const mode = String(detail.mode || 'replace')
      const next = mode === 'append' ? cur + incoming : mode === 'insert' ? cur.slice(0, cursor) + incoming + cur.slice(cursor) : incoming
      setText(next)
      setSuggestText('')
      requestAnimationFrame(() => { const el = ta.current; if (el) { el.focus(); const pos = mode === 'insert' ? cursor + incoming.length : next.length; try { el.setSelectionRange(pos, pos) } catch { /* ignore */ } } })
      if (sendIt) pendingModSend.current = true
    }
    const onPrefill = (e: Event): void => apply((e as CustomEvent).detail, false)
    const onSend = (e: Event): void => apply((e as CustomEvent).detail, true)
    const onSuggest = (e: Event): void => {
      const detail = (e as CustomEvent).detail
      if (!detail?.text) return
      if (detail.convId && detail.convId !== p.convId) return
      if (textRef.current || runningRef.current) return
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
    if (pendingModSend.current) { pendingModSend.current = false; submitRef.current() }
  }, [text])

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('nimbus:prompt-box', { detail: { text, cursor: ta.current?.selectionStart ?? text.length, mounted: true } }))
  }, [text])
  useEffect(() => () => { window.dispatchEvent(new CustomEvent('nimbus:prompt-box', { detail: { text: '', cursor: 0, mounted: false } })) }, [])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (comp.current || e.nativeEvent.isComposing) return
    if (e.key === 'Tab' && suggestRef.current && !textRef.current) { e.preventDefault(); setText(suggestRef.current); setSuggestText(''); return }
    if (slashOpen) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMenuIdx((i) => (i + 1) % matches.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMenuIdx((i) => (i - 1 + matches.length) % matches.length); return }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); pickCommand(matches[menuIdx] || matches[0]); return }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSlashClosed(true); return }
    }
    if (e.key === 'Escape') {
      if (p.running) { e.preventDefault(); p.onStop() }
      return
    }
    if (e.key === 'Enter') {
      const mod = e.metaKey || e.ctrlKey
      if (e.altKey && e.shiftKey && mod) { e.preventDefault(); submit(true); return }
      const sends = p.config.desktop.enterSendsMessage ? !e.shiftKey && !e.altKey : mod
      if (sends) { e.preventDefault(); submit(false) }
    }
  }

  const pickFiles = async (): Promise<void> => {
    try { addAttachments(await api.pickFiles()) } catch { /* cancelled */ }
  }
  useEffect(() => {
    const h = (): void => { void pickFiles() }
    window.addEventListener('nimbus:attach-files', h)
    return () => window.removeEventListener('nimbus:attach-files', h)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const addFolder = async (): Promise<void> => {
    const f = await api.pickFolder()
    if (f) addAttachments([{ name: basename(f) + '/', kind: 'text', mime: 'inode/directory', data: 'Folder: ' + f, path: f }])
  }

  const ingestFiles = async (files: FileList | File[]): Promise<void> => {
    const out: Attachment[] = []
    for (const f of Array.from(files)) {
      try {
        if (f.type.startsWith('image/')) out.push({ name: f.name || 'image.png', kind: 'image', mime: f.type, data: await readAsDataURL(f) })
        else if (f.size <= MAX_TEXT) out.push({ name: f.name, kind: 'text', mime: f.type || 'text/plain', data: await readAsText(f) })
      } catch { /* ignore unreadable */ }
    }
    addAttachments(out)
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = Array.from(e.clipboardData.files || [])
    if (files.length) { e.preventDefault(); void ingestFiles(files) }
  }
  const onDrop = (e: DragEvent): void => {
    e.preventDefault(); setDrag(false)
    if (e.dataTransfer.files?.length) void ingestFiles(e.dataTransfer.files)
  }

  const plusItems: MenuItem[] = [
    { id: 'files', label: tr('code.composer.addFiles'), icon: <Paperclip size={15} />, shortcut: 'CommandOrControl+U', onSelect: () => void pickFiles() },
    { id: 'folder', label: tr('code.composer.addFolder'), icon: <FolderPlus size={15} />, onSelect: () => void addFolder() },
    { id: 'slash', label: tr('code.composer.slashCommands'), icon: <Slash size={15} />, onSelect: () => { setText('/'); setTimeout(() => ta.current?.focus(), 0) } },
    {
      id: 'plugins', label: tr('code.composer.plugins'), icon: <Plug size={15} />,
      submenu: [
        ...p.skills.filter((s) => s.enabled && s.userInvocable !== false).slice(0, 12).map((s) => ({ id: 'sk-' + s.id, label: '/' + s.name, description: s.description ? s.description.slice(0, 80) : undefined, icon: <Sparkles size={14} />, onSelect: () => { setText('/' + s.name + ' '); setTimeout(() => ta.current?.focus(), 0) } })),
        { id: 'plug-manage', label: tr('code.composer.managePlugins'), onSelect: () => p.onOpenSettings('plugins') }
      ]
    }
  ]

  const hasText = text.trim().length > 0 || atts.length > 0
  const disabled = !!p.disabled
  const ctx = p.context
  const pct = ctx ? Math.round(ctx.ratio * 100) : 0

  return (
    <div className={'cd-composer is-' + p.variant}>
      {p.queue && p.queue.length > 0 && (
        <div className="cd-queue" aria-label={tr('code.composer.queuedMessagesAria')}>
          {p.queue.map((q) => (
            <div key={q.id} className="cd-queue-item">
              <span className="cd-queue-label">{tr('code.composer.queued')}</span>
              <span className="cd-queue-text">{q.text}</span>
              <Button size="sm" variant="ghost" onClick={() => p.onSendQueued?.(q.id)} title={tr('code.composer.sendNowTitle')}>{tr('code.composer.sendNow')}</Button>
              <IconButton label={tr('code.composer.remove')} size="sm" icon={<X size={13} />} onClick={() => p.onRemoveQueued?.(q.id)} />
            </div>
          ))}
        </div>
      )}
      {ctx && (
        <div className="cd-ctxbar">
          <Tooltip label={tr('code.composer.ctxTooltip', { used: fmtTokens(ctx.used), window: fmtTokens(ctx.window) })} side="top">
            <span className="cd-ctx-meter" tabIndex={0}>
              <Ring ratio={ctx.ratio} />
              <strong>{pct}%</strong> {tr('code.composer.context')}
            </span>
          </Tooltip>
          <button type="button" className="cd-compact" disabled={!ctx.canCompact} onClick={ctx.onCompact} title={tr('code.composer.compactTitle')}>{tr('code.composer.compact')}</button>
        </div>
      )}
      <div
        className={'cd-input-box' + (drag ? ' is-drag' : '') + (disabled ? ' is-disabled' : '')}
        onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        {slashOpen && (
          <div className="cd-slash" role="listbox" aria-label={tr('code.composer.slashCommands')}>
            <div className="cd-slash-list">
              {matches.map((c, i) => (
                <div
                  key={c.name}
                  role="option"
                  aria-selected={i === menuIdx}
                  className={'cd-slash-item' + (i === menuIdx ? ' is-active' : '')}
                  onMouseEnter={() => setMenuIdx(i)}
                  onMouseDown={(e) => { e.preventDefault(); pickCommand(c) }}
                >
                  <span className="cd-slash-name">{c.name}</span>
                  {c.skill && <span className="cd-slash-tag">{tr('chat.composer.tagSkill')}</span>}
                  {c.mod && <span className="cd-slash-tag">{tr('chat.composer.tagMod')}</span>}
                </div>
              ))}
            </div>
            {matches[menuIdx] && (
              <div className="cd-slash-tip" role="tooltip">
                {matches[menuIdx].description}
                {matches[menuIdx].arg && <div className="cd-slash-arg">/{matches[menuIdx].name} &lt;{matches[menuIdx].arg}&gt;</div>}
              </div>
            )}
          </div>
        )}
        {atts.length > 0 && (
          <div className="cd-att-list">
            {atts.map((a, i) => (
              <span key={i} className="cd-att" title={a.path || a.name}>
                {a.kind === 'image' ? <img src={a.data} alt="" /> : <Paperclip size={12} />}
                <span className="cd-att-name">{a.name}</span>
                <button type="button" aria-label={tr('code.composer.removeAttachment', { name: a.name })} onClick={() => setAtts((x) => x.filter((_, j) => j !== i))}><X size={12} /></button>
              </span>
            ))}
          </div>
        )}
        <div className="cd-input-row">
          <Menu
            placement="top-start"
            minWidth={230}
            items={plusItems}
            trigger={(tp) => (
              <button type="button" className="cd-plus" aria-label={tr('code.composer.add')} {...tp}><Plus size={18} /></button>
            )}
          />
          <textarea
            ref={ta}
            className="cd-textarea"
            rows={1}
            value={text}
            placeholder={disabled && p.disabledReason ? p.disabledReason : suggestText && !text ? suggestText : p.placeholder}
            aria-label={p.placeholder}
            disabled={false}
            onChange={(e) => setText(e.target.value)}
            onSelect={() => { const el = ta.current; if (el) window.dispatchEvent(new CustomEvent('nimbus:prompt-box', { detail: { text: el.value, cursor: el.selectionStart ?? el.value.length, mounted: true } })) }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onCompositionStart={() => { comp.current = true }}
            onCompositionEnd={() => { comp.current = false }}
            spellCheck
          />
          <div className="cd-send-group">
            <MicButton cfg={p.config.capabilities.voice} onText={(t) => { setText((cur) => appendDictation(cur, t)); requestAnimationFrame(() => ta.current?.focus()) }} />
            {p.running && (
              <Tooltip label={tr('code.composer.stop')} shortcut="Escape" side="top">
                <button type="button" className="cd-send is-stop" aria-label={tr('code.composer.stop')} onClick={p.onStop}><Square size={12} fill="currentColor" /></button>
              </Tooltip>
            )}
            {(!p.running || hasText) && (
              <Tooltip label={p.running ? tr('code.composer.queueMessage') : tr('code.composer.send')} shortcut={p.running ? 'Alt+Shift+CommandOrControl+Enter' : p.config.desktop.enterSendsMessage ? 'Enter' : 'CommandOrControl+Enter'} side="top">
                <button type="button" className="cd-send" aria-label={p.running ? tr('code.composer.queueMessage') : tr('code.composer.send')} disabled={!hasText || disabled} onClick={() => submit(p.running)}>
                  {p.running ? <Send size={14} /> : <ArrowUp size={16} />}
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
      <div className="cd-footer">
        <div className="cd-footer-left">{p.footerLeft}</div>
        <div className="cd-footer-right">
          <Tooltip label={p.planMode ? tr('code.composer.planModeOnTitle') : tr('code.composer.planModeTitle')} side="top">
            <button type="button" className={'cd-chip-btn' + (p.planMode ? ' is-on' : '')} aria-pressed={p.planMode} onClick={p.onTogglePlan}>
              <MapIcon size={13} /> {tr('code.composer.plan')}
            </button>
          </Tooltip>
          <SkillPresetPicker />
          <ModelPicker
            config={p.config} models={p.models} providerId={p.providerId} model={p.model} effort={p.effort}
            onChange={p.onModel} onEffort={p.onEffort} onRequestModels={p.onRequestModels} open={modelOpen} onOpenChange={setModelOpen}
          />
          <PermissionPicker value={p.permissionMode} allowBypass={p.config.code.bypassPermissions} onChange={p.onPermission} open={permOpen} onOpenChange={setPermOpen} />
        </div>
      </div>
    </div>
  )
})

function Ring({ ratio }: { ratio: number }) {
  const r = 8
  const c = 2 * Math.PI * r
  const color = ratio > 0.9 ? 'var(--c-danger)' : ratio > 0.7 ? 'var(--c-warn)' : 'var(--c-text-2)'
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" className="cd-ring" aria-hidden>
      <circle cx="10" cy="10" r={r} fill="none" stroke="var(--c-border-strong)" strokeWidth="2.4" />
      <circle cx="10" cy="10" r={r} fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.02, ratio))} transform="rotate(-90 10 10)" />
    </svg>
  )
}
