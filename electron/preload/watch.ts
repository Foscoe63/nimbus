// Watch-record bridge exposed on window.nimbus (merged into preload.ts).
import { ipcRenderer } from 'electron'
import type { WatchPatch, WatchRecordingSummary, WatchSession } from '../../shared/watchTimeline'

export interface WatchStartOptionsApi {
  title?: string
  description?: string
  frameIntervalMs?: number
  captureInput?: boolean
  captureKeys?: boolean
  captureMoves?: boolean
  narration?: boolean
  language?: string
}

export interface WatchStateApi {
  recording: boolean
  frames: number
  startedAt: number
  dir: string
  id: string
  events: number
  elapsedMs: number
  helperStatus: { state: 'idle' | 'running' | 'unavailable' | 'error' | 'stopped'; error?: string; code?: string }
  narrationStatus: { state: 'idle' | 'listening' | 'unavailable' | 'error' | 'stopped'; error?: string }
  secureInput: boolean
  errors: string[]
}

export interface WatchStopResultApi {
  id: string
  frames: number
  events: number
  skill?: string
  file?: string
  session?: WatchSession
  error?: string
}

export interface WatchPermissionsApi {
  platform: string
  screenRecording: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
  accessibility: 'granted' | 'denied' | 'unknown'
  microphone: string
  speechRecognition: string
  watchHelper: { bundled: boolean; swiftc: boolean }
}

const invoke = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

export const watchApi = {
  watchStart: (opts?: WatchStartOptionsApi): Promise<WatchStateApi> => invoke<WatchStateApi>('watch:start', opts),
  watchStop: (opts?: { keepHud?: boolean }): Promise<WatchStopResultApi> => invoke<WatchStopResultApi>('watch:stop', opts),
  watchStatus: (): Promise<WatchStateApi> => invoke<WatchStateApi>('watch:status'),
  watchCaptureFrame: (): Promise<boolean> => invoke<boolean>('watch:capture-frame'),
  watchListRecordings: (): Promise<WatchRecordingSummary[]> => invoke<WatchRecordingSummary[]>('watch:list'),
  watchLoadRecording: (id: string): Promise<WatchSession | null> => invoke<WatchSession | null>('watch:load', id),
  watchUpdateRecording: (id: string, patch: WatchPatch): Promise<WatchSession> => invoke<WatchSession>('watch:update', id, patch),
  watchGenerateSkill: (id: string): Promise<{ skill: string; file: string; session: WatchSession }> => invoke('watch:generate-skill', id),
  watchDiscardRecording: (id: string): Promise<boolean> => invoke<boolean>('watch:discard', id),
  watchFrameDataUrl: (id: string, file: string): Promise<string | null> => invoke<string | null>('watch:frame', id, file),
  watchNarrationStart: (opts?: { language?: string }): Promise<{ ok: boolean; status: { state: string; error?: string }; error?: string }> => invoke('watch:narration-start', opts),
  watchNarrationStop: (): Promise<{ ok: boolean; status: { state: string; error?: string } }> => invoke('watch:narration-stop'),
  watchPermissions: (): Promise<WatchPermissionsApi> => invoke<WatchPermissionsApi>('watch:permissions'),
  watchOpenPermissionSettings: (kind: string): Promise<boolean> => invoke<boolean>('watch:open-permission-settings', kind),
  watchHudShow: (opts?: { position?: 'top-right' | 'bottom-center' }): Promise<boolean> => invoke<boolean>('watch:hud-show', opts),
  watchHudHide: (): Promise<boolean> => invoke<boolean>('watch:hud-hide'),
  watchHudReview: (id?: string): Promise<boolean> => invoke<boolean>('watch:hud-review', id),
  watchHudState: (): Promise<{ visible: boolean; position: 'top-right' | 'bottom-center' }> => invoke('watch:hud-state')
}
