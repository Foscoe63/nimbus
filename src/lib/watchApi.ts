// Typed renderer wrapper around the watch-record methods exposed on window.nimbus.
// Kept separate from src/lib/api.ts so the shared preload types do not need to change first.
import type { WatchEvent, WatchFrame, WatchPatch, WatchRecordingSummary, WatchSession, WatchTrim } from '../../shared/watchTimeline'

export type { WatchEvent, WatchFrame, WatchPatch, WatchRecordingSummary, WatchSession, WatchTrim }

export interface WatchStartOptions {
  title?: string
  description?: string
  frameIntervalMs?: number
  captureInput?: boolean
  captureKeys?: boolean
  captureMoves?: boolean
  narration?: boolean
  language?: string
}

export interface WatchHelperStatus {
  state: 'idle' | 'running' | 'unavailable' | 'error' | 'stopped'
  error?: string
  code?: string
}

export interface NarrationStatusInfo {
  state: 'idle' | 'listening' | 'unavailable' | 'error' | 'stopped'
  error?: string
}

export interface WatchStateInfo {
  recording: boolean
  frames: number
  startedAt: number
  dir: string
  id: string
  events: number
  elapsedMs: number
  helperStatus: WatchHelperStatus
  narrationStatus: NarrationStatusInfo
  secureInput: boolean
  errors: string[]
}

export interface WatchStopInfo {
  id: string
  frames: number
  events: number
  skill?: string
  file?: string
  session?: WatchSession
  error?: string
}

export interface WatchPermissionsInfo {
  platform: string
  screenRecording: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
  accessibility: 'granted' | 'denied' | 'unknown'
  microphone: string
  speechRecognition: string
  watchHelper: { bundled: boolean; swiftc: boolean }
}

export interface WatchHudStateInfo {
  visible: boolean
  position: 'top-right' | 'bottom-center'
}

export interface VoiceStatusLite {
  engine: string
  enginePath: string | null
  ggmlModel: string | null
  say: boolean
  mic: string
}

function bridge(): Record<string, (...args: unknown[]) => unknown> {
  const n = (window as unknown as { nimbus?: Record<string, (...args: unknown[]) => unknown> }).nimbus
  return n || {}
}

function call<T>(name: string, ...args: unknown[]): Promise<T> {
  const fn = bridge()[name]
  if (typeof fn !== 'function') return Promise.reject(new Error('Watch recording is unavailable in this window. Restart Nimbus.'))
  try { return Promise.resolve(fn(...args) as T | Promise<T>) } catch (e) { return Promise.reject(e) }
}

export const watchApi = {
  start: (opts?: WatchStartOptions): Promise<WatchStateInfo> => call<WatchStateInfo>('watchStart', opts),
  stop: (opts?: { keepHud?: boolean }): Promise<WatchStopInfo> => call<WatchStopInfo>('watchStop', opts),
  status: (): Promise<WatchStateInfo> => call<WatchStateInfo>('watchStatus'),
  captureFrame: (): Promise<boolean> => call<boolean>('watchCaptureFrame'),
  listRecordings: (): Promise<WatchRecordingSummary[]> => call<WatchRecordingSummary[]>('watchListRecordings'),
  loadRecording: (id: string): Promise<WatchSession | null> => call<WatchSession | null>('watchLoadRecording', id),
  updateRecording: (id: string, patch: WatchPatch): Promise<WatchSession> => call<WatchSession>('watchUpdateRecording', id, patch),
  generateSkill: (id: string): Promise<{ skill: string; file: string; session: WatchSession }> => call('watchGenerateSkill', id),
  discardRecording: (id: string): Promise<boolean> => call<boolean>('watchDiscardRecording', id),
  frameDataUrl: (id: string, file: string): Promise<string | null> => call<string | null>('watchFrameDataUrl', id, file),
  narrationStart: (opts?: { language?: string }): Promise<{ ok: boolean; status: NarrationStatusInfo; error?: string }> => call('watchNarrationStart', opts),
  narrationStop: (): Promise<{ ok: boolean; status: NarrationStatusInfo }> => call('watchNarrationStop'),
  permissions: (): Promise<WatchPermissionsInfo> => call<WatchPermissionsInfo>('watchPermissions'),
  openPermissionSettings: (kind: 'screen' | 'accessibility' | 'microphone' | 'speech'): Promise<boolean> => call<boolean>('watchOpenPermissionSettings', kind),
  hudShow: (opts?: { position?: 'top-right' | 'bottom-center' }): Promise<boolean> => call<boolean>('watchHudShow', opts),
  hudHide: (): Promise<boolean> => call<boolean>('watchHudHide'),
  hudReview: (id?: string): Promise<boolean> => call<boolean>('watchHudReview', id),
  hudState: (): Promise<WatchHudStateInfo> => call<WatchHudStateInfo>('watchHudState'),
  voiceStatus: (): Promise<VoiceStatusLite> => call<VoiceStatusLite>('voiceStatus')
}
