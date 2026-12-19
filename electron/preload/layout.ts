// Preload bridge for the multipane window layout (merged into window.nimbus.layout).
import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { LayoutRequest, LayoutResponse } from '../../shared/windowLayout'

type LayoutRequestHandler = (req: LayoutRequest) => LayoutResponse | Promise<LayoutResponse>

export const layoutBridge = {
  update(state: unknown): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke('layout:update', state) as Promise<{ ok: boolean; error?: string }>
  },
  onRequest(cb: LayoutRequestHandler): () => void {
    const listener = (_e: IpcRendererEvent, req: LayoutRequest): void => {
      if (!req || typeof req.requestId !== 'string') return
      Promise.resolve()
        .then(() => cb(req))
        .then(
          (res) => {
            const payload = { requestId: req.requestId, ok: res?.ok === true, state: res?.state, error: res?.error }
            void ipcRenderer.invoke('layout:request-response', payload).catch(() => undefined)
          },
          (err: unknown) => {
            const error = err instanceof Error ? err.message : String(err)
            void ipcRenderer.invoke('layout:request-response', { requestId: req.requestId, ok: false, error }).catch(() => undefined)
          }
        )
    }
    ipcRenderer.on('layout:request', listener)
    return () => ipcRenderer.removeListener('layout:request', listener)
  }
}
