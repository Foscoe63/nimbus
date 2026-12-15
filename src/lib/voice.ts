// Renderer voice helpers: microphone recording -> 16 kHz WAV for local Whisper,
// and read-aloud via the main-process macOS `say` with a speechSynthesis fallback.
import { api } from './api'

export interface VoiceCfg {
  dictation: boolean
  readAloud: boolean
  language: string
  voiceName: string
  speed: 'slow' | 'normal' | 'fast'
  whisperModel: string
  micDeviceId: string
}

export interface MicDevice { deviceId: string; label: string }

/** Microphones known to the system. Labels are only available after mic permission was granted. */
export async function listMicrophones(): Promise<MicDevice[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    return devices
      .filter((d) => d.kind === 'audioinput' && d.deviceId)
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || 'Microphone ' + (i + 1) }))
  } catch { return [] }
}

export function cleanSpeakText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' code omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[(.+?)\]\(.+?\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/[#>*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const RATES: Record<VoiceCfg['speed'], number> = { slow: 0.85, normal: 1, fast: 1.25 }

export async function speakText(text: string, cfg: VoiceCfg): Promise<boolean> {
  const clean = cleanSpeakText(text)
  if (!clean) return false
  try {
    await api.voiceSpeak(clean, { voiceName: cfg.voiceName || undefined, speed: cfg.speed })
    return true
  } catch {
    // Fall back to the renderer speechSynthesis (no local `say`).
    try {
      const synth = window.speechSynthesis
      if (!synth) return false
      synth.cancel()
      const utter = new SpeechSynthesisUtterance(clean)
      utter.rate = RATES[cfg.speed] || 1
      if (cfg.language && cfg.language !== 'auto') utter.lang = cfg.language
      if (cfg.voiceName) {
        const v = synth.getVoices().find((x) => x.name === cfg.voiceName)
        if (v) utter.voice = v
      }
      await new Promise<void>((resolve) => {
        utter.onend = () => resolve()
        utter.onerror = () => resolve()
        synth.speak(utter)
      })
      return true
    } catch { return false }
  }
}

export function stopSpeakingAll(): void {
  try { void api.voiceStop() } catch { /* ignore */ }
  try { window.speechSynthesis?.cancel() } catch { /* ignore */ }
}

export function appendDictation(current: string, dictated: string): string {
  const t = dictated.trim()
  if (!t) return current
  if (!current.trim()) return t
  return current.replace(/\s+$/, '') + ' ' + t
}

function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const writeStr = (off: number, s: string): void => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)) }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return buffer
}

export interface Recorder {
  stop(): Promise<ArrayBuffer>
  cancel(): void
}

export async function startRecording(deviceId?: string): Promise<Recorder> {
  const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true }
  if (deviceId) audio.deviceId = { exact: deviceId }
  const stream = await navigator.mediaDevices.getUserMedia({ audio })
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) || ''
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
  const chunks: Blob[] = []
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
  rec.start(250)
  let cancelled = false
  const stopTracks = (): void => { stream.getTracks().forEach((t) => t.stop()) }
  return {
    cancel: () => { cancelled = true; try { rec.stop() } catch { /* ignore */ } stopTracks() },
    stop: () => new Promise<ArrayBuffer>((resolve, reject) => {
      rec.onstop = async () => {
        stopTracks()
        if (cancelled) { reject(new Error('Recording cancelled')); return }
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' })
          const raw = await blob.arrayBuffer()
          const ctx = new AudioContext()
          const decoded = await ctx.decodeAudioData(raw.slice(0))
          void ctx.close()
          const targetRate = 16000
          const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * targetRate)), targetRate)
          const src = offline.createBufferSource()
          src.buffer = decoded
          src.connect(offline.destination)
          src.start()
          const rendered = await offline.startRendering()
          resolve(encodeWav(rendered.getChannelData(0), targetRate))
        } catch (e) { reject(e instanceof Error ? e : new Error(String(e))) }
      }
      try { rec.stop() } catch (e) { stopTracks(); reject(e instanceof Error ? e : new Error(String(e))) }
    })
  }
}

export function supportsSpeechRecognition(): boolean {
  return typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)
}

export interface LiveDictation {
  stop(): string
}

export function startLiveDictation(language: string, onFinal: (accumulated: string) => void): LiveDictation {
  const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
  const rec = new Ctor()
  rec.continuous = true
  rec.interimResults = true
  if (language && language !== 'auto') rec.lang = language
  let finals = ''
  rec.onresult = (e: any) => {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]
      if (r.isFinal) finals += r[0].transcript
      else interim += r[0].transcript
    }
    void interim
    onFinal(finals.trim())
  }
  rec.onerror = () => { /* surfaces as empty transcript on stop */ }
  rec.start()
  return { stop: () => { try { rec.stop() } catch { /* ignore */ } return finals.trim() } }
}