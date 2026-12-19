import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Lock, Mic, MicOff, Play, X } from 'lucide-react'
import { api } from '../../lib/api'
import { applyAppearance, watchSystemAppearance } from '../../lib/appearance'
import type { AppConfig } from '../../lib/types'
import { formatClock } from '../../../shared/watchTimeline'
import { watchApi, type WatchStateInfo } from '../../lib/watchApi'
import '../../styles/watch-hud.css'

const FRAME_WARN_MS = 3_000
const FIFTEEN_MIN = 15 * 60 * 1000
const THIRTY_MIN = 30 * 60 * 1000

type Phase = 'idle' | 'active' | 'processing' | 'done' | 'error'
type Tone = 'normal' | 'warn' | 'error' | 'ok'
interface Notice { text: string; tone: Tone }

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Floating always-on-top Watch-record HUD (view=watch-hud). Polls watchStatus every 500 ms. */
export function WatchHud() {
  const [status, setStatus] = useState<WatchStateInfo | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [busyText, setBusyText] = useState('')
  const [resultText, setResultText] = useState('')
  const [resultTone, setResultTone] = useState<Tone>('normal')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [micBusy, setMicBusy] = useState(false)
  const [bridgeError, setBridgeError] = useState('')
  const phaseRef = useRef<Phase>('idle')
  phaseRef.current = phase
  const cfgRef = useRef<AppConfig | null>(null)
  const aliveRef = useRef(true)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flash = useCallback((text: string, tone: Tone = 'normal'): void => {
    setNotice({ text, tone })
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => {
      if (aliveRef.current) setNotice(null)
    }, 4000)
  }, [])

  const scheduleHide = useCallback((ms: number): void => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      void watchApi.hudHide()
        .catch(() => undefined)
        .finally(() => {
          if (!aliveRef.current) return
          setPhase('idle')
          setResultText('')
          setResultTone('normal')
          setBusyText('')
          setNotice(null)
        })
    }, ms)
  }, [])

  // Appearance + document class (the HUD route bypasses MainWindow).
  useEffect(() => {
    aliveRef.current = true
    document.documentElement.classList.add('is-watch-hud')
    void api.getConfig()
      .then((c) => { cfgRef.current = c; applyAppearance(c) })
      .catch(() => undefined)
    const offCfg = api.onConfigUpdated((c) => { cfgRef.current = c; applyAppearance(c) })
    const offSys = watchSystemAppearance(() => cfgRef.current)
    return () => {
      aliveRef.current = false
      offCfg?.()
      offSys()
      document.documentElement.classList.remove('is-watch-hud')
      if (hideTimer.current) clearTimeout(hideTimer.current)
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    }
  }, [])

  // Reflect the real recording state from the main process; never start a second recording here.
  useEffect(() => {
    let cancelled = false
    let inFlight = false
    const poll = async (): Promise<void> => {
      if (inFlight || cancelled) return
      inFlight = true
      try {
        const s = await watchApi.status()
        if (cancelled) return
        setBridgeError('')
        const ph = phaseRef.current
        if (ph === 'idle' || ph === 'active') {
          setStatus(s)
          if (s.recording) {
            if (ph !== 'active') { setPhase('active'); setNotice(null) }
          } else if (ph === 'active') {
            setPhase('idle')
          }
        } else if ((ph === 'done' || ph === 'error') && s.recording) {
          // A new recording started while the HUD still showed a previous result.
          if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null }
          setStatus(s)
          setResultText('')
          setResultTone('normal')
          setBusyText('')
          setNotice(null)
          setPhase('active')
        }
      } catch (e) {
        if (!cancelled && phaseRef.current === 'idle') setBridgeError(errMsg(e))
      } finally {
        inFlight = false
      }
    }
    void poll()
    const id = setInterval(() => { void poll() }, 500)
    return () => { cancelled = true; clearInterval(id) }
  }, [])

  // When the window is shown again after a finished/error state, start fresh from live status.
  useEffect(() => {
    const onVis = (): void => {
      const ph = phaseRef.current
      if (document.visibilityState === 'visible' && (ph === 'done' || ph === 'error')) {
        if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null }
        setPhase('idle')
        setResultText('')
        setResultTone('normal')
        setBusyText('')
        setNotice(null)
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const active = phase === 'active'
  const busy = phase === 'processing'
  const recording = active && !!status?.recording
  const elapsedMs = status
    ? (active && status.startedAt ? Math.max(status.elapsedMs || 0, Date.now() - status.startedAt) : status.elapsedMs || 0)
    : 0
  const elapsed = formatClock(elapsedMs)
  const frames = status?.frames || 0
  const events = status?.events || 0

  const helperBad = status?.helperStatus?.state === 'unavailable' || status?.helperStatus?.state === 'error'
  const helperError = status?.helperStatus?.error || 'Input capture is off.'
  const narrationState = status?.narrationStatus?.state || 'idle'
  const narrationOn = narrationState === 'listening'
  const narrationBad = narrationState === 'unavailable' || narrationState === 'error'
  const narrationError = status?.narrationStatus?.error || 'Narration is unavailable.'
  const framesMissing = recording && frames === 0 && elapsedMs >= FRAME_WARN_MS
  const secure = recording && Boolean(status?.secureInput)
  const fifteen = recording && elapsedMs >= FIFTEEN_MIN
  const thirty = recording && elapsedMs >= THIRTY_MIN

  const warnings: Array<{ text: string; tone: Tone }> = []
  if (thirty) warnings.push({ text: '30 min limit — stop, save or discard', tone: 'error' })
  if (framesMissing) warnings.push({ text: 'No frames yet — check Screen Recording', tone: 'error' })
  if (secure) warnings.push({ text: 'Secure input is on — keystrokes are hidden', tone: 'warn' })
  if (helperBad) warnings.push({ text: 'Input capture off', tone: 'warn' })
  if (fifteen && !thirty) warnings.push({ text: '15 min — approaching the 30 min limit', tone: 'warn' })
  if (narrationBad) warnings.push({ text: 'Narration unavailable', tone: 'warn' })
  const hasAlert = framesMissing || helperBad || fifteen || thirty
  const alertTone: Tone = thirty || framesMissing ? 'error' : 'warn'
  const warningTitle = warnings.length
    ? warnings.map((w) => w.text).join('\n') + (helperBad ? '\n' + helperError : '') + (narrationBad ? '\n' + narrationError : '')
    : ''

  let rowText = ''
  let rowTone: Tone = 'normal'
  if (phase === 'processing') {
    rowText = busyText || 'Working…'
  } else if (phase === 'done' || phase === 'error') {
    rowText = resultText
    rowTone = phase === 'error' ? 'error' : resultTone
  } else if (active) {
    if (notice) { rowText = notice.text; rowTone = notice.tone }
    else if (warnings.length) { rowText = warnings.map((w) => w.text).join(' · '); rowTone = warnings[0].tone }
    else rowText = 'Recording — click Done when finished'
  } else if (bridgeError) {
    rowText = 'Cannot reach Nimbus — restart the app'
    rowTone = 'error'
  } else if (notice) {
    rowText = notice.text
    rowTone = notice.tone
  } else {
    rowText = 'Ready to record a workflow'
  }

  const clearTimers = (): void => {
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null }
  }

  const onStart = async (): Promise<void> => {
    if (phaseRef.current !== 'idle') return
    clearTimers()
    setNotice(null)
    setBusyText('Starting recording…')
    setPhase('processing')
    try {
      const s = await watchApi.start()
      if (!aliveRef.current) return
      if (s.recording) {
        setStatus(s)
        setResultText('')
        setPhase('active')
      } else {
        setStatus(s)
        setPhase('idle')
        flash((s.errors && s.errors[0]) || 'Could not start recording', 'error')
      }
    } catch (e) {
      if (!aliveRef.current) return
      setPhase('idle')
      flash(errMsg(e), 'error')
    }
  }

  const onDone = async (): Promise<void> => {
    if (phaseRef.current !== 'active') return
    clearTimers()
    setNotice(null)
    setBusyText('Stopping recording…')
    setPhase('processing')
    try {
      const res = await watchApi.stop({ keepHud: true })
      if (!aliveRef.current) return
      if (!res.id || res.error === 'Not recording') throw new Error(res.error || 'Could not stop the recording.')
      setStatus((prev) => prev ? { ...prev, recording: false, id: res.id, frames: res.frames, events: res.events } : prev)
      setBusyText('Generating skill…')
      const gen = await watchApi.generateSkill(res.id)
      if (!aliveRef.current) return
      setResultText('Skill saved: ' + gen.skill)
      setResultTone('ok')
      setPhase('done')
      scheduleHide(1500)
    } catch (e) {
      if (!aliveRef.current) return
      setResultText(errMsg(e))
      setPhase('error')
    }
  }

  const onDiscard = async (): Promise<void> => {
    if (phaseRef.current !== 'active') return
    clearTimers()
    setNotice(null)
    setBusyText('Stopping recording…')
    setPhase('processing')
    try {
      const res = await watchApi.stop({ keepHud: true })
      if (!aliveRef.current) return
      if (!res.id || res.error === 'Not recording') throw new Error(res.error || 'Could not stop the recording.')
      setBusyText('Discarding recording…')
      await watchApi.discardRecording(res.id)
      if (!aliveRef.current) return
      setStatus((prev) => prev ? { ...prev, recording: false, frames: 0, events: 0, id: '', dir: '', elapsedMs: 0 } : prev)
      setResultText('Recording discarded')
      setResultTone('normal')
      setPhase('done')
      scheduleHide(650)
    } catch (e) {
      if (!aliveRef.current) return
      setResultText(errMsg(e))
      setPhase('error')
    }
  }

  const onReview = async (): Promise<void> => {
    if (phaseRef.current === 'processing') return
    clearTimers()
    let id = status?.id || ''
    if (phaseRef.current === 'active') {
      setNotice(null)
      setBusyText('Stopping recording…')
      setPhase('processing')
      try {
        const res = await watchApi.stop({ keepHud: true })
        if (res.id) id = res.id
      } catch { /* open review anyway */ }
      if (!aliveRef.current) return
    }
    try {
      const ok = await watchApi.hudReview(id || undefined)
      if (ok === false) throw new Error('Could not open the review window.')
    } catch (e) {
      if (!aliveRef.current) return
      setResultText(errMsg(e))
      setPhase('error')
    }
  }

  const onToggleNarration = async (): Promise<void> => {
    if (!recording || micBusy) return
    setMicBusy(true)
    try {
      if (narrationOn) {
        await watchApi.narrationStop()
      } else {
        const res = await watchApi.narrationStart()
        if (!res.ok) flash(res.error || res.status?.error || 'Narration is unavailable.', 'error')
      }
      const s = await watchApi.status()
      if (aliveRef.current && (phaseRef.current === 'active' || phaseRef.current === 'idle')) setStatus(s)
    } catch (e) {
      if (aliveRef.current) flash(errMsg(e), 'error')
    } finally {
      if (aliveRef.current) setMicBusy(false)
    }
  }

  const onHide = (): void => {
    void watchApi.hudHide()
      .catch(() => undefined)
      .finally(() => {
        if (!aliveRef.current) return
        const ph = phaseRef.current
        if (ph === 'done' || ph === 'error') {
          setPhase('idle')
          setResultText('')
          setResultTone('normal')
          setBusyText('')
          setNotice(null)
        }
      })
  }

  const counts = frames + 'f · ' + events + 'e'

  return (
    <div className="wh-root">
      <div className="wh-pill" role="region" aria-label="Watch record HUD">
        <div className="wh-row wh-row-top">
          {busy
            ? <span className="wh-spinner" aria-hidden="true" />
            : <span className={'wh-dot' + (active ? '' : ' is-idle')} aria-hidden="true" />}
          {active || busy ? (
            <>
              <span className="wh-time" aria-label="Elapsed time">{elapsed}</span>
              <span className="wh-counts" title={frames + ' frames · ' + events + ' events'}>{counts}</span>
            </>
          ) : (
            <span className="wh-title">Watch record</span>
          )}
          <span className="wh-spacer" />
          {active && hasAlert && (
            <span className={'wh-warn-ico' + (alertTone === 'error' ? ' is-error' : ' is-warn')} title={warningTitle} aria-label="Recording warning">
              <AlertTriangle size={13} />
            </span>
          )}
          {active && secure && (
            <span className="wh-warn-ico is-warn" title="Secure input is on — keystrokes are hidden" aria-label="Secure input is on">
              <Lock size={12} />
            </span>
          )}
          {active && (
            <button
              type="button"
              className={'wh-iconbtn wh-mic' + (narrationOn ? ' is-on' : '')}
              disabled={micBusy}
              aria-label={narrationOn ? 'Stop narration' : 'Start narration'}
              aria-pressed={narrationOn}
              title={narrationOn ? 'Narration on — click to mute' : narrationBad ? narrationError : 'Narration off — click to start narration'}
              onClick={() => void onToggleNarration()}
            >
              {narrationOn ? <Mic size={13} /> : <MicOff size={13} />}
            </button>
          )}
          {!busy && (
            <button
              type="button"
              className="wh-iconbtn"
              aria-label="Hide recording HUD"
              title={active ? 'Hide HUD — recording continues' : 'Hide HUD'}
              onClick={onHide}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <div className="wh-row wh-row-bottom">
          <span className={'wh-msg is-' + rowTone} title={rowText}>{rowText}</span>
          <div className="wh-actions">
            {phase === 'idle' && (
              <>
                <button type="button" className="wh-btn is-primary" onClick={() => void onStart()} title="Start recording a workflow">
                  <Play size={10} aria-hidden="true" />Start recording
                </button>
                <button type="button" className="wh-btn" onClick={() => void onReview()} title="Open review in Nimbus">
                  Review
                </button>
              </>
            )}
            {active && (
              <>
                <button type="button" className="wh-btn is-primary" onClick={() => void onDone()} title="Stop and save as a skill">
                  Done
                </button>
                <button type="button" className="wh-btn is-danger" onClick={() => void onDiscard()} title="Stop and discard this recording">
                  Discard
                </button>
                <button type="button" className="wh-btn" onClick={() => void onReview()} title="Stop and review in Nimbus">
                  Review
                </button>
              </>
            )}
            {phase === 'error' && (
              <>
                <button type="button" className="wh-btn is-primary" onClick={() => void onReview()} title="Open review in Nimbus">
                  Review
                </button>
                <button type="button" className="wh-btn" onClick={onHide}>
                  Hide
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
