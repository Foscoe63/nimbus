import type { NimbusApi, UpdaterStatus } from '../types/preload'

export const api: NimbusApi = new Proxy({} as NimbusApi, {
  get: (_t, prop: string) => (window.nimbus as any)[prop]
})

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

// ---- updates (thin wrappers over the preload bridge; status changes also arrive via onUpdaterStatus) ----
export const updaterCheck = (): Promise<UpdaterStatus> => api.updaterCheck()
export const updaterDownload = (): Promise<UpdaterStatus> => api.updaterDownload()
export const updaterQuitInstall = (): Promise<UpdaterStatus> => api.updaterQuitInstall()
export const updaterStatus = (): Promise<UpdaterStatus> => api.updaterStatus()
export const onUpdaterStatus = (cb: (s: UpdaterStatus) => void): (() => void) => api.onUpdaterStatus(cb)