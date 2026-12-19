import { useEffect, useRef, useState } from 'react'
import { Loader2, Mic, Square } from 'lucide-react'
import { IconButton, toast } from '../common'
import { api } from '../../lib/api'
import { startLiveDictation, startRecording, supportsSpeechRecognition, type LiveDictation, type Recorder, type VoiceCfg } from '../../lib/voice'
import { useT } from '../../lib/i18n/useT'

type Mode = 'idle' | 'recording' | 'live' | 'busy'

export function MicButton({ cfg, onText, className }: { cfg: VoiceCfg; onText(text: string): void; className?: string }) {
  const t = useT()
  const [mode, setMode] = useState<Mode>('idle')
  const [engine, setEngine] = useState<string | null>(null)
  const recRef = useRef<Recorder | null>(null)
  const liveRef = useRef<LiveDictation | null>(null)
  const modeRef = useRef(mode)
  modeRef.current = mode
  const cfgRef = useRef(cfg)
  cfgRef.current = cfg

  useEffect(() => {
    let live = true
    api.voiceStatus().then((s) => { if (live) setEngine(s.engine) }).catch(() => { if (live) setEngine('none') })
    return () => { live = false }
  }, [cfg.whisperModel])

  useEffect(() => () => {
    try { recRef.current?.cancel() } catch { /* ignore */ }
    try { liveRef.current?.stop() } catch { /* ignore */ }
  }, [])

  if (!cfg.dictation) return null
  const hasWhisper = !!engine && engine !== 'none'
  const hasSR = supportsSpeechRecognition()
  if (engine === null || (!hasWhisper && !hasSR)) return null

  const fail = (e: unknown): void => {
    const msg = e instanceof Error ? e.message : String(e)
    const denied = /permission|notallowed|denied/i.test(msg) || (e as { name?: string })?.name === 'NotAllowedError'
    toast({
      title: denied ? t('chat.mic.accessDenied') : t('chat.mic.failed'),
      body: denied ? t('chat.mic.accessBody') : msg,
      kind: 'error',
      duration: 9000
    })
  }

  const start = async (): Promise<void> => {
    if (hasWhisper) {
      try {
        recRef.current = await startRecording(cfgRef.current.micDeviceId || undefined)
        setMode('recording')
      } catch (e) { fail(e) }
      return
    }
    try {
      liveRef.current = startLiveDictation(cfgRef.current.language, () => { /* finals are delivered on stop */ })
      setMode('live')
    } catch (e) { fail(e) }
  }

  const stop = async (): Promise<void> => {
    if (modeRef.current === 'live') {
      const text = liveRef.current?.stop() || ''
      liveRef.current = null
      setMode('idle')
      if (text) onText(text)
      return
    }
    const rec = recRef.current
    recRef.current = null
    if (!rec) { setMode('idle'); return }
    setMode('busy')
    try {
      const wav = await rec.stop()
      const c = cfgRef.current
      const { text } = await api.voiceTranscribe(wav, { language: c.language, model: c.whisperModel || undefined })
      if (text) onText(text)
    } catch (e) { fail(e) } finally { setMode('idle') }
  }

  const recording = mode === 'recording' || mode === 'live'
  return (
    <IconButton
      label={mode === 'busy' ? t('chat.mic.transcribing') : recording ? t('chat.mic.stopDictation') : t('chat.mic.dictate')}
      icon={mode === 'busy' ? <Loader2 size={16} className="nb-spin" /> : recording ? <Square size={14} fill="currentColor" /> : <Mic size={16} />}
      onClick={() => { void (recording ? stop() : start()) }}
      disabled={mode === 'busy'}
      className={'cm-mic' + (recording ? ' is-recording' : '') + (className ? ' ' + className : '')}
    />
  )
}