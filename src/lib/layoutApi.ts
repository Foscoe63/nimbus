// Renderer-side typed wrapper over the preload layout bridge (window.nimbus.layout).
import type { LayoutPushResult, LayoutRequest, LayoutResponse, WindowLayout } from '../../shared/windowLayout'

export interface LayoutBridge {
  update(state: WindowLayout): Promise<LayoutPushResult>
  onRequest(cb: (req: LayoutRequest) => LayoutResponse | Promise<LayoutResponse>): () => void
}

function bridge(): LayoutBridge | null {
  try {
    const b = (window as any)?.nimbus?.layout
    if (b && typeof b.update === 'function' && typeof b.onRequest === 'function') return b as LayoutBridge
  } catch { /* preload not ready */ }
  return null
}

/** Push the current layout snapshot to the main process (no-op without the preload bridge). */
export function pushLayoutToMain(state: WindowLayout): void {
  const b = bridge()
  if (!b) return
  try {
    const p = b.update(state)
    if (p && typeof (p as Promise<unknown>).catch === 'function') void (p as Promise<unknown>).catch(() => undefined)
  } catch { /* ignore */ }
}

/** Handle state/command requests coming from the main process. Returns an unsubscribe function. */
export function onMainLayoutRequest(cb: (req: LayoutRequest) => LayoutResponse | Promise<LayoutResponse>): () => void {
  const b = bridge()
  if (!b) return () => undefined
  try { return b.onRequest(cb) } catch { return () => undefined }
}
