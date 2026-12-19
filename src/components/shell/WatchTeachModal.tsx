import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, AppWindow, Check, Circle, Eye, EyeOff, Keyboard, Lock, Mic, MicOff, MousePointer2, Move,
  Pause, Play, Plus, RefreshCw, Save, SkipBack, SkipForward, Sparkles, Square, Trash2, Volume2
} from 'lucide-react'
import { Badge, Button, ConfirmDialog, Modal, TextArea, TextField, Toggle, toast } from '../common'
import { watchApi, type WatchPermissionsInfo, type WatchStateInfo, type VoiceStatusLite } from '../../lib/watchApi'
import {
  clampTrim, coalesceTypingBursts, dropHiddenEvents, filterEventsByTrim, filterFramesByTrim, formatClock, frameAtTime,
  isEventInTrim, newWatchEventId,
  type WatchEvent, type WatchFrame, type WatchPatch, type WatchRecordingSummary, type WatchSession
} from '../../../shared/watchTimeline'
import '../../styles/watch-teach.css'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const MOD_LABELS: Record<string, string> = { cmd: '⌘', command: '⌘', meta: '⌘', shift: '⇧', alt: '⌥', option: '⌥', ctrl: '⌃', control: '⌃', fn: 'fn' }

function keyCombo(ev: WatchEvent): string {
  const mods = (ev.modifiers || []).map((m) => MOD_LABELS[m.toLowerCase()] || m).join('')
  const key = ev.key || (ev.keyCode !== undefined ? 'key ' + ev.keyCode : 'key')
  return (mods ? mods + ' ' : '') + key
}

function eventKindLabel(ev: WatchEvent): string {
  const t = getT()
  switch (ev.type) {
    case 'click': return t('watch.kind.click')
    case 'drag': return t('watch.kind.drag')
    case 'move': return t('watch.kind.move')
    case 'key': return t('watch.kind.key')
    case 'typing': return t('watch.kind.typing')
    case 'app': return t('watch.kind.app')
    case 'window': return t('watch.kind.window')
    case 'voice': return t('watch.kind.voice')
    case 'note': return t('watch.kind.note')
    case 'secure': return t('watch.kind.secure')
    case 'error': return t('watch.kind.error')
    default: return ev.type
  }
}

function eventText(ev: WatchEvent): string {
  const t = getT()
  switch (ev.type) {
    case 'click':
      return t('watch.ev.click', { x: ev.x ?? 0, y: ev.y ?? 0 }) + (ev.button && ev.button !== 'left' ? ' · ' + ev.button : '') + (ev.app ? ' · ' + ev.app : '')
    case 'drag':
      return t('watch.ev.drag', { x: ev.x ?? 0, y: ev.y ?? 0, x2: ev.toX ?? 0, y2: ev.toY ?? 0 }) + (ev.button && ev.button !== 'left' ? ' · ' + ev.button : '')
    case 'move':
      return t('watch.ev.move', { x: ev.x ?? 0, y: ev.y ?? 0 })
    case 'key':
      return t('watch.ev.press', { combo: keyCombo(ev) }) + (ev.secure ? t('watch.ev.redacted') : '')
    case 'typing':
      return t('watch.ev.types', { text: ev.text || '' })
    case 'app':
      return (ev.app || t('watch.ev.unknownApp')) + (ev.bundleId ? ' (' + ev.bundleId + ')' : '')
    case 'window':
      return (ev.app ? ev.app + ' — ' : '') + (ev.window || t('watch.ev.untitledWindow'))
    case 'voice':
      return '"' + (ev.text || '') + '"'
    case 'note':
      return '"' + (ev.text || '') + '"'
    case 'secure':
      return ev.active === false ? t('watch.ev.secureEnded') : t('watch.ev.secureActive')
    case 'error':
      return (ev.text || t('watch.ev.captureError')) + (ev.code ? ' (' + ev.code + ')' : '')
    default:
      return ev.text || ev.type
  }
}

function eventIcon(ev: WatchEvent) {
  switch (ev.type) {
    case 'click': return <MousePointer2 size={13} />
    case 'drag': return <Move size={13} />
    case 'move': return <Move size={13} />
    case 'key': case 'typing': return <Keyboard size={13} />
    case 'app': case 'window': return <AppWindow size={13} />
    case 'voice': case 'note': return <Volume2 size={13} />
    case 'secure': return <Lock size={13} />
    case 'error': return <AlertTriangle size={13} />
    default: return <Circle size={13} />
  }
}

function permText(state: string): string {
  const t = getT()
  switch (state) {
    case 'granted': return t('watch.perm.granted')
    case 'denied': return t('watch.perm.denied')
    case 'restricted': return t('watch.perm.restricted')
    case 'not-determined': return t('watch.perm.notSet')
    case 'unknown': return t('watch.perm.unknown')
    default: return state || t('watch.perm.unknown')
  }
}

function PermPill({ label, state, onOpen }: { label: string; state: string; onOpen: () => void }) {
  const t = useT()
  const ok = state === 'granted'
  const cls = ok ? 'wt-perm-ok' : (state === 'denied' || state === 'restricted') ? 'wt-perm-no' : 'wt-perm-unknown'
  return (
    <button
      type="button"
      className={'wt-perm ' + cls}
      disabled={ok}
      title={ok ? t('watch.perm.grantedTitle', { label }) : t('watch.perm.openSettings', { label })}
      onClick={() => { if (!ok) onOpen() }}
    >
      {ok ? <Check size={11} /> : <AlertTriangle size={11} />}
      {label}: {permText(state)}
    </button>
  )
}

export function WatchTeachModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  const [status, setStatus] = useState<WatchStateInfo | null>(null)
  const [perms, setPerms] = useState<WatchPermissionsInfo | null>(null)
  const [voice, setVoice] = useState<VoiceStatusLite | null>(null)
  const [recordings, setRecordings] = useState<WatchRecordingSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [session, setSession] = useState<WatchSession | null>(null)
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [startTitle, setStartTitle] = useState('')
  const [startNarration, setStartNarration] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [descDraft, setDescDraft] = useState('')
  const [trimStart, setTrimStart] = useState(0)
  const [trimEnd, setTrimEnd] = useState(0)
  const [hiddenIds, setHiddenIds] = useState<string[]>([])
  const [currentMs, setCurrentMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [showMoves, setShowMoves] = useState(false)
  const [frameUrls, setFrameUrls] = useState<Record<string, string | null>>({})
  const [voiceDraft, setVoiceDraft] = useState('')
  const [voiceEditId, setVoiceEditId] = useState<string | null>(null)
  const [voiceEditText, setVoiceEditText] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  const wasRecording = useRef(false)
  const frameIdRef = useRef('')
  const framesCacheRef = useRef<Record<string, string | null>>({})
  const pendingFrames = useRef<Set<string>>(new Set())

  const applySession = useCallback((next: WatchSession) => {
    setSession(next)
    setTitleDraft(next.title)
    setDescDraft(next.description)
    const tr = clampTrim(next.trim, next.durationMs)
    setTrimStart(tr.startMs)
    setTrimEnd(tr.endMs)
    setHiddenIds(next.hiddenEventIds.slice())
    setCurrentMs((c) => Math.min(Math.max(c, tr.startMs), tr.endMs))
  }, [])

  const selectRecording = useCallback(async (id: string): Promise<void> => {
    setSelectedId(id)
    setLoadingId(id)
    setError('')
    setNotice('')
    setPlaying(false)
    setVoiceEditId(null)
    setVoiceDraft('')
    try {
      const s = await watchApi.loadRecording(id)
      if (!s) {
        setSession(null)
        setError(t('watch.recordingNotFound'))
        return
      }
      applySession(s)
      const tr = clampTrim(s.trim, s.durationMs)
      setCurrentMs(tr.startMs)
    } catch (e) {
      setSession(null)
      setError(errMsg(e))
    } finally {
      setLoadingId(null)
    }
  }, [applySession])

  const refreshList = useCallback(async (): Promise<void> => {
    try { setRecordings(await watchApi.listRecordings()) } catch (e) { setError(errMsg(e)) }
  }, [])

  const refreshPerms = useCallback(async (): Promise<void> => {
    try {
      const p = await watchApi.permissions()
      setPerms(p)
      try { setVoice(await watchApi.voiceStatus()) } catch { /* optional */ }
    } catch (e) { setError(errMsg(e)) }
  }, [])

  // Load state when the modal opens, then poll recording status while it is open.
  useEffect(() => {
    if (!open) {
      setPlaying(false)
      return
    }
    let alive = true
    setError('')
    setNotice('')
    void (async () => {
      try {
        const [st, p, recs] = await Promise.all([watchApi.status(), watchApi.permissions(), watchApi.listRecordings()])
        if (!alive) return
        setStatus(st); setPerms(p); setRecordings(recs)
        wasRecording.current = st.recording
      } catch (e) { if (alive) setError(errMsg(e)) }
      try { const v = await watchApi.voiceStatus(); if (alive) setVoice(v) } catch { /* optional */ }
    })()
    const timer = setInterval(() => {
      void (async () => {
        try {
          const st = await watchApi.status()
          if (!alive) return
          setStatus(st)
          const was = wasRecording.current
          wasRecording.current = st.recording
          if (was && !st.recording) {
            const recs = await watchApi.listRecordings()
            if (!alive) return
            setRecordings(recs)
            if (st.id) void selectRecording(st.id)
          }
        } catch { /* ignore poll errors */ }
      })()
    }, 800)
    return () => { alive = false; clearInterval(timer) }
  }, [open, selectRecording])

  // Reset frame cache when the selected session changes.
  useEffect(() => {
    frameIdRef.current = session?.id || ''
    framesCacheRef.current = {}
    pendingFrames.current.clear()
    setFrameUrls({})
  }, [session?.id])

  const ensureFrame = useCallback((file: string): void => {
    const id = frameIdRef.current
    if (!id || !file) return
    if (file in framesCacheRef.current) return
    if (pendingFrames.current.has(file)) return
    pendingFrames.current.add(file)
    void watchApi.frameDataUrl(id, file).then((url) => {
      if (frameIdRef.current !== id) return
      framesCacheRef.current[file] = url
      setFrameUrls((prev) => ({ ...prev, [file]: url }))
    }).catch(() => {
      if (frameIdRef.current !== id) return
      framesCacheRef.current[file] = null
      setFrameUrls((prev) => ({ ...prev, [file]: null }))
    }).finally(() => { pendingFrames.current.delete(file) })
  }, [])

  const trim = useMemo(() => ({ startMs: trimStart, endMs: trimEnd }), [trimStart, trimEnd])

  const framesInTrim = useMemo<WatchFrame[]>(() => {
    if (!session) return []
    return filterFramesByTrim(session.frames, trim).slice().sort((a, b) => a.t - b.t)
  }, [session, trim])

  const currentFrame = useMemo<WatchFrame | null>(() => frameAtTime(framesInTrim, currentMs), [framesInTrim, currentMs])

  const rawInTrim = useMemo<WatchEvent[]>(() => {
    if (!session) return []
    return filterEventsByTrim(session.events, trim).slice().sort((a, b) => a.t - b.t)
  }, [session, trim])

  const visibleEvents = useMemo<WatchEvent[]>(() => {
    return coalesceTypingBursts(dropHiddenEvents(rawInTrim, hiddenIds))
  }, [rawInTrim, hiddenIds])

  const displayEvents = useMemo<WatchEvent[]>(() => {
    return showMoves ? visibleEvents : visibleEvents.filter((e) => e.type !== 'move')
  }, [visibleEvents, showMoves])

  const hiddenSet = useMemo(() => new Set(hiddenIds), [hiddenIds])
  const hiddenEvents = useMemo<WatchEvent[]>(() => {
    if (!session) return []
    return session.events.filter((e) => hiddenSet.has(e.id)).slice().sort((a, b) => a.t - b.t)
  }, [session, hiddenSet])

  const outsideEventCount = useMemo(() => {
    if (!session) return 0
    const tr = { startMs: trimStart, endMs: trimEnd }
    return session.events.filter((e) => !isEventInTrim(e, tr)).length
  }, [session, trimStart, trimEnd])

  // Load thumbnails for frames in the trimmed range (capped) and the preview frame.
  useEffect(() => {
    for (const f of framesInTrim.slice(0, 60)) ensureFrame(f.file)
  }, [framesInTrim, ensureFrame])
  useEffect(() => {
    if (currentFrame) ensureFrame(currentFrame.file)
  }, [currentFrame, ensureFrame])

  // Playback clock.
  useEffect(() => {
    if (!playing || !session) return
    const end = trimEnd
    const id = setInterval(() => {
      setCurrentMs((prev) => {
        const next = prev + 100
        if (next >= end) { setPlaying(false); return end }
        return next
      })
    }, 100)
    return () => clearInterval(id)
  }, [playing, session, trimEnd])

  const dirty = useMemo(() => {
    if (!session) return false
    const tr = clampTrim({ startMs: trimStart, endMs: trimEnd }, session.durationMs)
    const sameHidden = hiddenIds.slice().sort().join(',') === session.hiddenEventIds.slice().sort().join(',')
    return titleDraft.trim() !== session.title || descDraft !== session.description || tr.startMs !== session.trim.startMs || tr.endMs !== session.trim.endMs || !sameHidden
  }, [session, titleDraft, descDraft, trimStart, trimEnd, hiddenIds])

  const startRecording = async (): Promise<void> => {
    setBusy('start'); setError(''); setNotice('')
    try {
      const st = await watchApi.start({ title: startTitle.trim() || undefined, narration: startNarration })
      setStatus(st)
      wasRecording.current = st.recording
      if (st.recording) {
        setSelectedId(null); setSession(null); setPlaying(false)
        setNotice(t('watch.msg.recordingStarted'))
      } else if (st.errors && st.errors.length) {
        setError(st.errors.join(' '))
      }
    } catch (e) { setError(errMsg(e)) } finally { setBusy('') }
  }

  const stopRecording = async (): Promise<void> => {
    setBusy('stop'); setError(''); setNotice('')
    try {
      const res = await watchApi.stop()
      wasRecording.current = false
      try { setStatus(await watchApi.status()) } catch { /* ignore */ }
      const recs = await watchApi.listRecordings()
      setRecordings(recs)
      if (res.id) {
        await selectRecording(res.id)
        setNotice(t('watch.msg.recordingStoppedReview') + (res.error ? ' ' + res.error : ''))
      } else {
        setNotice(t('watch.msg.recordingStopped'))
      }
      if (res.error) setError(res.error)
    } catch (e) { setError(errMsg(e)) } finally { setBusy('') }
  }

  const toggleNarration = async (): Promise<void> => {
    if (!status?.recording) return
    setBusy('narration'); setError('')
    try {
      if (status.narrationStatus?.state === 'listening') {
        const r = await watchApi.narrationStop()
        setStatus((s) => (s ? { ...s, narrationStatus: r.status } : s))
      } else {
        const r = await watchApi.narrationStart()
        setStatus((s) => (s ? { ...s, narrationStatus: r.status, errors: r.error ? [...(s.errors || []), r.error] : s.errors } : s))
        if (r.error) setError(r.error)
        else setNotice(t('watch.msg.narrationListening'))
      }
    } catch (e) { setError(errMsg(e)) } finally { setBusy('') }
  }

  const save = async (extra?: WatchPatch): Promise<WatchSession | null> => {
    if (!session) return null
    setBusy('save'); setError('')
    try {
      const patch: WatchPatch = {
        title: titleDraft.trim() || session.title,
        description: descDraft,
        trim: { startMs: Math.round(trimStart), endMs: Math.round(trimEnd) },
        hiddenEventIds: hiddenIds,
        ...(extra || {})
      }
      const next = await watchApi.updateRecording(session.id, patch)
      applySession(next)
      await refreshList()
      setNotice(t('watch.msg.saved'))
      return next
    } catch (e) {
      setError(errMsg(e))
      return null
    } finally { setBusy('') }
  }

  const generateSkill = async (): Promise<void> => {
    if (!session) return
    const current = session
    setBusy('skill'); setError(''); setNotice('')
    try {
      if (dirty) {
        const saved = await save()
        if (!saved) return
      }
      const res = await watchApi.generateSkill(current.id)
      applySession(res.session)
      setNotice(t('watch.msg.skillCreatedNotice', { skill: res.skill, file: res.file }))
      toast({ title: t('watch.msg.skillCreated'), body: res.skill, kind: 'success', duration: 4000 })
      await refreshList()
    } catch (e) { setError(errMsg(e)) } finally { setBusy('') }
  }

  const discard = async (): Promise<void> => {
    if (!session) return
    setBusy('discard'); setError('')
    try {
      await watchApi.discardRecording(session.id)
      setConfirmDiscard(false)
      setSelectedId(null)
      setSession(null)
      setPlaying(false)
      setNotice(t('watch.msg.recordingDiscarded'))
      await refreshList()
    } catch (e) { setError(errMsg(e)); setConfirmDiscard(false) } finally { setBusy('') }
  }

  const toggleHidden = (ev: WatchEvent): void => {
    const ids = ev.keyIds && ev.keyIds.length ? ev.keyIds : [ev.id]
    setHiddenIds((prev) => {
      const set = new Set(prev)
      const anyVisible = ids.some((id) => !set.has(id))
      if (anyVisible) ids.forEach((id) => set.add(id))
      else ids.forEach((id) => set.delete(id))
      return Array.from(set)
    })
  }

  const addVoiceNote = async (): Promise<void> => {
    if (!session) return
    const text = voiceDraft.trim()
    if (!text) return
    const at = Math.max(0, Math.min(session.durationMs, Math.round(currentMs)))
    const ev: WatchEvent = { id: newWatchEventId('voice'), t: at, type: 'voice', text, source: 'manual' }
    const next = await save({ addEvents: [ev] })
    if (next) {
      setVoiceDraft('')
      setNotice(t('watch.msg.voiceNoteAdded', { time: formatClock(at) }))
    }
  }

  const saveVoiceEdit = async (id: string): Promise<void> => {
    if (!session) return
    const text = voiceEditText.trim()
    if (!text) return
    setBusy('voice-edit'); setError('')
    try {
      const next = await watchApi.updateRecording(session.id, { updateEvents: [{ id, text }] })
      // Keep unsaved title/trim/hidden edits; only merge the updated events.
      setSession((cur) => (cur ? { ...cur, events: next.events } : next))
      setVoiceEditId(null)
      setVoiceEditText('')
      setNotice(t('watch.msg.narrationUpdated'))
      await refreshList()
    } catch (e) { setError(errMsg(e)) } finally { setBusy('') }
  }

  const stepFrame = (dir: number): void => {
    setPlaying(false)
    if (!framesInTrim.length) return
    const idx = currentFrame ? framesInTrim.findIndex((f) => f.file === currentFrame.file) : -1
    const nextIdx = Math.min(framesInTrim.length - 1, Math.max(0, idx + dir))
    const target = framesInTrim[nextIdx]
    if (target) setCurrentMs(target.t)
  }

  const renderEventRow = (ev: WatchEvent) => {
    if (!session) return null
    const isNow = ev.type === 'typing'
      ? currentMs >= (ev.startMs ?? ev.t) && currentMs <= (ev.endMs ?? ev.t)
      : Math.abs(currentMs - ev.t) <= 600
    const canEdit = (ev.type === 'voice' || ev.type === 'note') && session.events.some((r) => r.id === ev.id)
    const editing = voiceEditId === ev.id
    return (
      <div
        key={ev.id}
        className={'wt-ev wt-ev-' + ev.type + (isNow ? ' is-now' : '') + (ev.type === 'secure' ? ' wt-ev-secure' : '') + (ev.type === 'move' ? ' wt-ev-move' : '')}
        onClick={() => { setPlaying(false); setCurrentMs(Math.min(Math.max(ev.t, trimStart), trimEnd)) }}
      >
        <span className="wt-ev-icon" aria-hidden>{eventIcon(ev)}</span>
        <span className="wt-ev-time">{formatClock(ev.t)}</span>
        <div className="wt-ev-body">
          <div className="wt-ev-text">{eventText(ev)}</div>
          {ev.type === 'typing' && ev.keyCount ? <div className="wt-ev-kind">{t('watch.keystrokesCount', { count: ev.keyCount })}</div> : null}
          {editing && (
            <div className="wt-voice-edit" onClick={(e) => e.stopPropagation()}>
              <TextField value={voiceEditText} onValueChange={setVoiceEditText} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveVoiceEdit(ev.id) } }} />
              <Button size="sm" variant="primary" disabled={!voiceEditText.trim() || !!busy} onClick={() => void saveVoiceEdit(ev.id)}>{t('watch.save')}</Button>
              <Button size="sm" variant="ghost" onClick={() => setVoiceEditId(null)}>{t('watch.cancel')}</Button>
            </div>
          )}
        </div>
        <div className="wt-ev-actions" onClick={(e) => e.stopPropagation()}>
          {canEdit && !editing && (
            <Button size="sm" variant="ghost" onClick={() => { setVoiceEditId(ev.id); setVoiceEditText(ev.text || '') }}>{t('watch.edit')}</Button>
          )}
          <Button size="sm" variant="ghost" icon={<EyeOff size={12} />} aria-label={t('watch.hideEventAria', { kind: eventKindLabel(ev) })} title={t('watch.hideEventTitle')} onClick={() => toggleHidden(ev)} />
        </div>
      </div>
    )
  }

  const micState = voice && voice.mic && voice.mic !== 'unknown' ? voice.mic : perms?.microphone || 'unknown'

  return (
    <>
      <Modal open={open} onClose={onClose} title={t('watch.title')} width={1040} height="min(880px, calc(100vh - 64px))" className="wt-modal" bodyScroll={false}>
        <div className="wt-root">
          <div className="wt-top">
            {status?.recording ? (
              <div className="wt-rec">
                <span className="wt-rec-dot" aria-hidden />
                <span className="wt-rec-title">{t('watch.recording')}</span>
                <span className="wt-rec-meta">{t('watch.rec.meta', { time: formatClock(status.elapsedMs), frames: status.frames, events: status.events })}</span>
                {status.secureInput && <Badge variant="danger" size="md">{t('watch.badge.secureInput')}</Badge>}
                {status.helperStatus?.state === 'unavailable' && <Badge variant="warning" size="md">{t('watch.badge.inputOff')}</Badge>}
                {status.narrationStatus?.state === 'listening' && <Badge variant="success" size="md">{t('watch.badge.narrationOn')}</Badge>}
                <span className="wt-spacer" />
                <Button
                  size="sm"
                  variant={status.narrationStatus?.state === 'listening' ? 'default' : 'ghost'}
                  icon={status.narrationStatus?.state === 'listening' ? <MicOff size={13} /> : <Mic size={13} />}
                  loading={busy === 'narration'}
                  onClick={() => void toggleNarration()}
                >
                  {status.narrationStatus?.state === 'listening' ? t('watch.stopNarration') : t('watch.narrate')}
                </Button>
                <Button size="sm" variant="danger" icon={<Square size={13} />} loading={busy === 'stop'} onClick={() => void stopRecording()}>{t('watch.stopRecording')}</Button>
              </div>
            ) : (
              <div className="wt-start">
                <TextField label={t('watch.start.titleLabel')} placeholder={t('watch.start.titlePlaceholder')} value={startTitle} onValueChange={setStartTitle} />
                <div className="wt-rec" style={{ paddingBottom: 4 }}>
                  <Toggle checked={startNarration} label={t('watch.start.narrationToggle')} onChange={setStartNarration} />
                  <span className="wt-muted">{t('watch.start.narrationLabel')}</span>
                  <Button variant="primary" icon={<Circle size={12} fill="currentColor" />} loading={busy === 'start'} onClick={() => void startRecording()}>{t('watch.start.startRecording')}</Button>
                </div>
              </div>
            )}
            {!status?.recording && (
              <div className="wt-start-hint">
                {t('watch.start.hint')}
              </div>
            )}
            {perms && (
              <div className="wt-perms">
                <span className="wt-perms-label">{t('watch.permissions')}</span>
                <PermPill label={t('watch.perm.screenRecording')} state={perms.screenRecording} onOpen={() => void watchApi.openPermissionSettings('screen')} />
                <PermPill label={t('watch.perm.accessibility')} state={perms.accessibility} onOpen={() => void watchApi.openPermissionSettings('accessibility')} />
                <PermPill label={t('watch.perm.microphone')} state={micState} onOpen={() => void watchApi.openPermissionSettings('microphone')} />
                <PermPill label={t('watch.perm.speech')} state={perms.speechRecognition} onOpen={() => void watchApi.openPermissionSettings('speech')} />
                {voice && <span className="wt-muted">{t('watch.speechEngine', { engine: voice.engine })}{voice.engine === 'none' ? t('watch.speechNoEngine') : ''}</span>}
                {perms.platform !== 'darwin' && <span className="wt-muted">{t('watch.platformNeedsMac')}</span>}
                {perms.platform === 'darwin' && !perms.watchHelper.bundled && !perms.watchHelper.swiftc && <Badge variant="warning">{t('watch.helperNeedsXcode')}</Badge>}
                <Button size="sm" variant="ghost" icon={<RefreshCw size={12} />} onClick={() => void refreshPerms()}>{t('watch.check')}</Button>
              </div>
            )}
          </div>

          {error && (
            <div className="wt-banner wt-banner-err">
              <AlertTriangle size={14} />
              <span style={{ flex: 1 }}>{error}</span>
              <Button size="sm" variant="ghost" onClick={() => setError('')}>{t('watch.dismiss')}</Button>
            </div>
          )}
          {notice && !error && (
            <div className="wt-banner wt-banner-ok">
              <Check size={14} />
              <span style={{ flex: 1 }}>{notice}</span>
              <Button size="sm" variant="ghost" onClick={() => setNotice('')}>{t('watch.dismiss')}</Button>
            </div>
          )}
          {status?.recording && status.helperStatus?.state === 'unavailable' && (
            <div className="wt-banner wt-banner-warn">
              <AlertTriangle size={14} />
              <span style={{ flex: 1 }}>{t('watch.inputUnavailable', { error: status.helperStatus.error || t('watch.accessibilityRequired') })}</span>
              <Button size="sm" variant="ghost" onClick={() => void watchApi.openPermissionSettings('accessibility')}>{t('watch.openSettings')}</Button>
            </div>
          )}
          {status?.recording && status.narrationStatus?.state === 'unavailable' && (
            <div className="wt-banner wt-banner-warn">
              <AlertTriangle size={14} />
              <span style={{ flex: 1 }}>{t('watch.narrationUnavailable', { error: status.narrationStatus.error || t('watch.speechUnavailable') })}</span>
            </div>
          )}
          {status?.recording && status.errors && status.errors.length > 0 && status.helperStatus?.state !== 'unavailable' && status.narrationStatus?.state !== 'unavailable' && (
            <div className="wt-banner wt-banner-warn">
              <AlertTriangle size={14} />
              <span style={{ flex: 1 }}>{status.errors[status.errors.length - 1]}</span>
            </div>
          )}

          <div className="wt-body">
            <aside className="wt-side">
              <div className="wt-side-head">
                <span>{t('watch.recordings')}</span>
                <Button size="sm" variant="ghost" icon={<RefreshCw size={12} />} aria-label={t('watch.refreshRecordings')} title={t('watch.refreshRecordings')} onClick={() => void refreshList()} />
              </div>
              <div className="wt-list">
                {recordings.length === 0 && (
                  <div className="wt-list-empty">{t('watch.list.empty')}</div>
                )}
                {recordings.map((r) => (
                  <button key={r.id} type="button" className={'wt-list-item' + (selectedId === r.id ? ' is-active' : '')} onClick={() => void selectRecording(r.id)}>
                    <span className="wt-list-title">{r.title || t('watch.untitledRecording')}</span>
                    <span className="wt-list-meta">
                      <span>{new Date(r.startedAt).toLocaleString()}</span>
                      <span>{formatClock(r.durationMs)}</span>
                      <span>{r.frames}f · {r.events}e</span>
                      {r.hasSkill && <Badge variant="success">{r.skillName || t('watch.skillFallback')}</Badge>}
                    </span>
                  </button>
                ))}
              </div>
            </aside>
            <main className="wt-main">
              {loadingId ? (
                <div className="wt-empty">{t('watch.loadingRecording')}</div>
              ) : !session ? (
                <div className="wt-empty">
                  <strong>{t('watch.emptyReviewTitle')}</strong>
                  <span>{t('watch.emptyReviewDesc')}</span>
                </div>
              ) : (
                <>
                  <div className="wt-head">
                    <div className="wt-title-row">
                      <TextField label={t('watch.field.title')} value={titleDraft} onValueChange={setTitleDraft} />
                      <div className="wt-actions">
                        <Button size="sm" variant="primary" icon={<Save size={13} />} disabled={!dirty || !!busy} loading={busy === 'save'} onClick={() => void save()}>{t('watch.save')}</Button>
                        <Button size="sm" icon={<Sparkles size={13} />} disabled={!!busy} loading={busy === 'skill'} onClick={() => void generateSkill()}>{t('watch.generateSkill')}</Button>
                        <Button size="sm" variant="danger" icon={<Trash2 size={13} />} disabled={!!busy} onClick={() => setConfirmDiscard(true)}>{t('watch.discard')}</Button>
                      </div>
                    </div>
                    <TextArea label={t('watch.field.description')} rows={2} value={descDraft} onValueChange={setDescDraft} placeholder={t('watch.field.descriptionPlaceholder')} />
                    <div className="wt-meta">
                      <span>{new Date(session.startedAt).toLocaleString()}</span>
                      <span>{t('watch.meta.duration', { time: formatClock(session.durationMs) })}</span>
                      <span>{t('watch.meta.frames', { count: session.frames.length })}</span>
                      <span>{t('watch.meta.events', { count: session.events.length })}</span>
                      {session.skillName && <Badge variant="success">{t('watch.meta.skillName', { name: session.skillName })}</Badge>}
                      {session.ocrStatus === 'error' && <Badge variant="warning" title={session.ocrError}>{t('watch.meta.ocrUnavailable')}</Badge>}
                      {session.helperStatus?.state === 'unavailable' && <Badge variant="warning" title={session.helperStatus.error}>{t('watch.meta.inputOff')}</Badge>}
                      {session.hiddenEventIds.length > 0 && <span>{t('watch.meta.hiddenCount', { count: session.hiddenEventIds.length })}</span>}
                      {dirty && <Badge variant="warning">{t('watch.meta.unsaved')}</Badge>}
                    </div>
                    {session.skillFile && (
                      <div className="wt-skill-note"><Sparkles size={14} /><span>{t('watch.skillSavedTo', { file: session.skillFile })}</span></div>
                    )}
                  </div>

                  <div className="wt-grid">
                    <div className="wt-preview">
                      <div className="wt-frame-box">
                        {currentFrame && frameUrls[currentFrame.file] ? (
                          <img src={frameUrls[currentFrame.file] || ''} alt={t('watch.frame.alt', { time: formatClock(currentFrame.t) })} />
                        ) : (
                          <div className="wt-frame-empty">{currentFrame ? t('watch.frame.loading') : t('watch.frame.none')}</div>
                        )}
                        <span className="wt-frame-time">{formatClock(currentMs)}{currentFrame ? t('watch.frame.timeSuffix', { time: formatClock(currentFrame.t) }) : ''}</span>
                      </div>
                      <div className="wt-transport">
                        <Button size="sm" variant="ghost" icon={<SkipBack size={13} />} onClick={() => stepFrame(-1)} aria-label={t('watch.transport.previousFrame')} title={t('watch.transport.previousFrame')}>{t('watch.transport.prev')}</Button>
                        <Button
                          size="sm"
                          variant="primary"
                          icon={playing ? <Pause size={13} /> : <Play size={13} />}
                          onClick={() => { if (!playing && currentMs >= trimEnd) setCurrentMs(trimStart); setPlaying((p) => !p) }}
                        >
                          {playing ? t('watch.transport.pause') : t('watch.transport.play')}
                        </Button>
                        <Button size="sm" variant="ghost" icon={<SkipForward size={13} />} onClick={() => stepFrame(1)} aria-label={t('watch.transport.nextFrame')} title={t('watch.transport.nextFrame')}>{t('watch.transport.next')}</Button>
                        <input
                          className="wt-scrub"
                          type="range"
                          aria-label={t('watch.transport.scrubAria')}
                          min={trimStart}
                          max={Math.max(trimStart, trimEnd)}
                          step={100}
                          value={Math.min(Math.max(currentMs, trimStart), trimEnd)}
                          onChange={(e) => { setPlaying(false); setCurrentMs(Number(e.target.value)) }}
                        />
                        <span className="wt-time">{formatClock(currentMs)} / {formatClock(trimEnd)}</span>
                      </div>
                      <div className="wt-trim-row">
                        <label className="wt-trim-field">
                          {t('watch.trim.start')}
                          <input
                            type="range"
                            aria-label={t('watch.trim.start')}
                            min={0}
                            max={Math.max(0, session.durationMs)}
                            step={100}
                            value={trimStart}
                            onChange={(e) => { const v = Math.min(Number(e.target.value), trimEnd); setTrimStart(v); setCurrentMs((c) => Math.min(Math.max(c, v), trimEnd)); setPlaying(false) }}
                          />
                          <span>{formatClock(trimStart)}</span>
                        </label>
                        <label className="wt-trim-field">
                          {t('watch.trim.end')}
                          <input
                            type="range"
                            aria-label={t('watch.trim.end')}
                            min={0}
                            max={Math.max(0, session.durationMs)}
                            step={100}
                            value={trimEnd}
                            onChange={(e) => { const v = Math.max(Number(e.target.value), trimStart); setTrimEnd(v); setCurrentMs((c) => Math.min(Math.max(c, trimStart), v)); setPlaying(false) }}
                          />
                          <span>{formatClock(trimEnd)}</span>
                        </label>
                        <span className="wt-muted">{t('watch.trim.keeping', { kept: formatClock(Math.max(0, trimEnd - trimStart)), total: formatClock(session.durationMs) })}</span>
                      </div>
                    </div>

                    <div className="wt-timeline">
                      <div className="wt-tl-head">
                        <strong>{t('watch.timeline')}</strong>
                        <div className="wt-actions">
                          <Toggle checked={showMoves} label={t('watch.showPointerMoves')} onChange={setShowMoves} />
                          <span className="wt-muted">{t('watch.pointerMoves')}</span>
                        </div>
                      </div>
                      {framesInTrim.length > 0 && (
                        <div className="wt-thumbs">
                          {framesInTrim.slice(0, 60).map((f) => {
                            const url = frameUrls[f.file]
                            return (
                              <button
                                key={f.file}
                                type="button"
                                className={'wt-thumb' + (currentFrame?.file === f.file ? ' is-active' : '')}
                                title={t('watch.thumb.jump', { time: formatClock(f.t) })}
                                onClick={() => { setPlaying(false); setCurrentMs(f.t) }}
                              >
                                {url ? <img src={url} alt={t('watch.thumb.frameAlt', { time: formatClock(f.t) })} /> : <span>{formatClock(f.t)}</span>}
                                <span className="wt-thumb-time">{formatClock(f.t)}</span>
                              </button>
                            )
                          })}
                          {framesInTrim.length > 60 && <span className="wt-muted" style={{ alignSelf: 'center' }}>{t('watch.thumb.moreFrames', { count: framesInTrim.length - 60 })}</span>}
                        </div>
                      )}
                      <div className="wt-voice-add">
                        <TextField
                          placeholder={t('watch.voiceNotePlaceholder', { time: formatClock(currentMs) })}
                          value={voiceDraft}
                          onValueChange={setVoiceDraft}
                          onKeyDown={(e) => { if (e.key === 'Enter' && voiceDraft.trim()) { e.preventDefault(); void addVoiceNote() } }}
                        />
                        <Button size="sm" icon={<Plus size={13} />} disabled={!voiceDraft.trim() || !!busy} onClick={() => void addVoiceNote()}>{t('watch.addVoiceNote')}</Button>
                      </div>
                      <div className="wt-events">
                        {displayEvents.length === 0 && (
                          <div className="wt-list-empty">
                            {t('watch.events.empty')}{outsideEventCount > 0 ? t('watch.events.outside', { count: outsideEventCount }) : ''}
                          </div>
                        )}
                        {displayEvents.map(renderEventRow)}
                      </div>
                      <div className="wt-meta">
                        <span>{visibleEvents.length === 1 ? t('watch.events.visibleOne', { count: visibleEvents.length }) : t('watch.events.visibleMany', { count: visibleEvents.length })}</span>
                        {outsideEventCount > 0 && <span>{t('watch.events.outsideTrim', { count: outsideEventCount })}</span>}
                        {hiddenIds.length > 0 && <span>{t('watch.meta.hiddenCount', { count: hiddenIds.length })}</span>}
                        {session.frames.length > framesInTrim.length && <span>{t('watch.events.framesOutsideTrim', { count: session.frames.length - framesInTrim.length })}</span>}
                      </div>
                      {hiddenEvents.length > 0 && (
                        <div className="wt-hidden">
                          <div className="wt-muted">{t('watch.hidden.title', { count: hiddenEvents.length })}</div>
                          {hiddenEvents.slice(0, 40).map((ev) => (
                            <div key={ev.id} className="wt-hidden-item">
                              <span className="wt-ev-time">{formatClock(ev.t)}</span>
                              <span className="wt-hidden-text">{eventKindLabel(ev)} · {eventText(ev)}</span>
                              <Button size="sm" variant="ghost" icon={<Eye size={12} />} onClick={() => toggleHidden(ev)}>{t('watch.show')}</Button>
                            </div>
                          ))}
                          {hiddenEvents.length > 40 && <span className="wt-muted">{t('watch.hidden.more', { count: hiddenEvents.length - 40 })}</span>}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </main>
          </div>
        </div>
      </Modal>
      <ConfirmDialog
        open={confirmDiscard}
        title={t('watch.discardTitle')}
        description={t('watch.discardDesc')}
        confirmLabel={t('watch.discardConfirm')}
        danger
        onConfirm={() => void discard()}
        onCancel={() => setConfirmDiscard(false)}
      />
    </>
  )
}
