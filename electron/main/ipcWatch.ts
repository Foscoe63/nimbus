// IPC handlers for watch-record teach flow (capture, review, trim, generate skill).
import type { IpcMain } from 'electron'
import {
  captureFrame, startWatch, stopWatch, watchDiscardRecording, watchFrameDataUrl, watchGenerateSkill,
  watchListRecordings, watchLoadRecording, watchNarrationStart, watchNarrationStop, watchOpenPermissionSettings,
  watchPermissions, watchStatus, watchUpdateRecording,
  type WatchStartOptions
} from '../services/watchRecord'
import type { WatchPatch } from '../../shared/watchTimeline'
import { hideWatchHud, reviewWatchHud, showWatchHud, watchHudState, type WatchHudPosition } from '../services/watchHud'

const CHANNELS = [
  'watch:start', 'watch:stop', 'watch:status', 'watch:capture-frame', 'watch:list', 'watch:load',
  'watch:update', 'watch:generate-skill', 'watch:discard', 'watch:frame', 'watch:narration-start',
  'watch:narration-stop', 'watch:permissions', 'watch:open-permission-settings',
  'watch:hud-show', 'watch:hud-hide', 'watch:hud-review', 'watch:hud-state'
]

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

let lastError = ''

export function registerWatchIpc(ipcMain: IpcMain): void {
  // Drop any earlier handlers (e.g. the legacy watch:start/stop/status registrations) so re-registering never throws.
  for (const ch of CHANNELS) {
    try { ipcMain.removeHandler(ch) } catch { /* none */ }
  }
  const h = ipcMain.handle.bind(ipcMain)

  h('watch:start', (_e, opts?: WatchStartOptions) => {
    try {
      lastError = ''
      const state = startWatch(opts && typeof opts === 'object' ? opts : {})
      if (state.recording) showWatchHud()
      return state
    } catch (e) {
      lastError = errMsg(e)
      return { ...watchStatus(), errors: [...(watchStatus().errors || []), lastError] }
    }
  })
  h('watch:stop', async (_e, opts?: { keepHud?: boolean }) => {
    try {
      lastError = ''
      const result = await stopWatch()
      if (!opts || opts.keepHud !== true) hideWatchHud()
      return result
    } catch (e) {
      lastError = errMsg(e)
      if (!opts || opts.keepHud !== true) hideWatchHud()
      const s = watchStatus()
      return { id: s.id || '', frames: s.frames || 0, events: s.events || 0, error: lastError }
    }
  })
  h('watch:status', () => {
    try { return watchStatus() } catch (e) {
      return {
        recording: false, frames: 0, startedAt: 0, dir: '', id: '', events: 0, elapsedMs: 0,
        helperStatus: { state: 'error', error: errMsg(e) }, narrationStatus: { state: 'error', error: errMsg(e) },
        secureInput: false, errors: [errMsg(e)]
      }
    }
  })
  h('watch:capture-frame', async () => {
    try { return await captureFrame() } catch { return false }
  })
  h('watch:list', () => {
    try { return watchListRecordings() } catch { return [] }
  })
  h('watch:load', (_e, id: string) => {
    try { return watchLoadRecording(String(id || '')) } catch { return null }
  })
  h('watch:update', (_e, id: string, patch: WatchPatch) => {
    try {
      lastError = ''
      return watchUpdateRecording(String(id || ''), patch && typeof patch === 'object' ? patch : {})
    } catch (e) {
      lastError = errMsg(e)
      throw new Error(lastError)
    }
  })
  h('watch:generate-skill', (_e, id: string) => {
    try {
      lastError = ''
      return watchGenerateSkill(String(id || ''))
    } catch (e) {
      lastError = errMsg(e)
      throw new Error(lastError)
    }
  })
  h('watch:discard', (_e, id: string) => {
    try {
      const ok = watchDiscardRecording(String(id || ''))
      if (!watchStatus().recording) hideWatchHud()
      return ok
    } catch (e) { lastError = errMsg(e); throw new Error(lastError) }
  })
  h('watch:frame', (_e, id: string, file: string) => {
    try { return watchFrameDataUrl(String(id || ''), String(file || '')) } catch { return null }
  })
  h('watch:narration-start', async (_e, opts?: { language?: string }) => {
    try { return await watchNarrationStart(opts && typeof opts === 'object' ? opts : {}) } catch (e) {
      const msg = errMsg(e)
      return { ok: false, status: { state: 'unavailable', error: msg }, error: msg }
    }
  })
  h('watch:narration-stop', async () => {
    try { return await watchNarrationStop() } catch (e) { return { ok: false, status: { state: 'error', error: errMsg(e) } } }
  })
  h('watch:permissions', () => {
    try { return watchPermissions() } catch (e) {
      return { platform: process.platform, screenRecording: 'unknown', accessibility: 'unknown', microphone: 'unknown', speechRecognition: 'unknown', watchHelper: { bundled: false, swiftc: false }, error: errMsg(e) }
    }
  })
  h('watch:open-permission-settings', (_e, kind: string) => {
    try { return watchOpenPermissionSettings(String(kind || '')) } catch { return false }
  })

  // Floating HUD window controls.
  h('watch:hud-show', (_e, opts?: { position?: WatchHudPosition }) => {
    try {
      showWatchHud(opts && typeof opts === 'object' ? opts : undefined)
      return true
    } catch (e) { lastError = errMsg(e); return false }
  })
  h('watch:hud-hide', () => {
    try { hideWatchHud(); return true } catch { return false }
  })
  h('watch:hud-review', (_e, id?: string) => {
    try { reviewWatchHud(typeof id === 'string' ? id : undefined); return true } catch { return false }
  })
  h('watch:hud-state', () => {
    try { return watchHudState() } catch { return { visible: false, position: 'top-right' as const } }
  })
}
