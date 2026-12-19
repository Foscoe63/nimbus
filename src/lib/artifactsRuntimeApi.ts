// Renderer wrappers for the artifact runtime Phase 2 preload API (additive; does not
// touch src/types/preload.d.ts). The bridge resolves window.nimbus dynamically so the
// renderer still compiles before the preload fragment is wired.

export interface ArtifactAssetInfo { id: string; name: string; type: string; size: number; createdAt: number; url?: string }
export interface ArtifactQueryRow { id: string; value: unknown; updatedAt?: number }
export interface ArtifactQueryResponse { collection: string; rows: ArtifactQueryRow[]; total: number; truncated: boolean }
export interface ArtifactPermissionEntry { capability: string; state: 'granted' | 'denied' | 'prompt'; label: string }
export interface ArtifactSampleEvent { requestId: string; type: 'delta' | 'done' | 'error' | 'status'; content?: string; error?: string; message?: string; cached?: boolean }

function nimbus(): Record<string, any> | undefined {
  return typeof window !== 'undefined' ? ((window as any).nimbus as Record<string, any> | undefined) : undefined
}
function fn(name: string): ((...args: any[]) => any) | null {
  const f = nimbus()?.[name]
  return typeof f === 'function' ? f : null
}
function requireFn(name: string): (...args: any[]) => any {
  const f = fn(name)
  if (!f) throw new Error('Artifact runtime IPC "' + name + '" is not available (wire electron/preload/artifactsRuntime.ts into preload.ts and registerArtifactRuntimeIpc into ipc.ts).')
  return f
}
export function hasArtifactRuntimeIpc(): boolean {
  return typeof (nimbus()?.artifactRuntimeDbQuery) === 'function'
}

export function artifactRuntimePreviewRegister(input: { html: string; baseDir?: string; title?: string; artifactId?: string }): Promise<string | null> {
  try {
    const f = fn('artifactRuntimePreviewRegister') || fn('artifactPreviewRegister')
    if (!f) return Promise.resolve(null)
    return Promise.resolve(f(input)).then((url) => (typeof url === 'string' && url ? url : null)).catch(() => null)
  } catch { return Promise.resolve(null) }
}

export function artifactRuntimeDbQuery(id: string, spec: Record<string, unknown>): Promise<ArtifactQueryResponse> {
  return requireFn('artifactRuntimeDbQuery')(String(id || ''), spec)
}
export function artifactRuntimeDbUpdate(id: string, collection: string, recordId: string, patch: Record<string, unknown>): Promise<{ id: string; value: unknown; updatedAt: number }> {
  return requireFn('artifactRuntimeDbUpdate')(String(id || ''), String(collection || ''), String(recordId || ''), patch)
}
export function artifactRuntimeDbSet(id: string, collection: string, recordId: string, value: unknown, opts?: { merge?: boolean }): Promise<{ id: string; updatedAt: number }> {
  return requireFn('artifactRuntimeDbSet')(String(id || ''), String(collection || ''), String(recordId || ''), value, opts)
}
export function artifactRuntimeDbTx(id: string, ops: unknown[]): Promise<{ applied: number; results: Array<Record<string, unknown>> }> {
  return requireFn('artifactRuntimeDbTx')(String(id || ''), Array.isArray(ops) ? ops : [])
}
export function artifactRuntimeDbDiff(id: string, opts?: { from?: string; to?: string; collection?: string }): Promise<{ from: string; to: string; changes: Array<Record<string, unknown>> }> {
  return requireFn('artifactRuntimeDbDiff')(String(id || ''), opts || {})
}
export function artifactRuntimeDbRestoreCheckpoint(id: string, opts: { historyId?: string; at?: number; collection?: string }): Promise<{ restored: boolean; point: string | number; changed: number; changes: Array<Record<string, unknown>> }> {
  return requireFn('artifactRuntimeDbRestoreCheckpoint')(String(id || ''), opts || {})
}
export function artifactRuntimeAssetUpload(id: string, input: { name?: string; type?: string; data?: unknown }): Promise<ArtifactAssetInfo> {
  return requireFn('artifactRuntimeAssetUpload')(String(id || ''), input)
}
export function artifactRuntimeAssetList(id: string): Promise<ArtifactAssetInfo[]> {
  return requireFn('artifactRuntimeAssetList')(String(id || ''))
}
export function artifactRuntimeAssetDelete(id: string, assetRef: string): Promise<boolean> {
  return requireFn('artifactRuntimeAssetDelete')(String(id || ''), String(assetRef || ''))
}
export function artifactRuntimeProjectList(id: string): Promise<string[]> {
  return requireFn('artifactRuntimeProjectList')(String(id || ''))
}
export function artifactRuntimeProjectRead(id: string, rel: string): Promise<string> {
  return requireFn('artifactRuntimeProjectRead')(String(id || ''), String(rel || ''))
}
export function artifactRuntimePermissionRequest(id: string, capability: string): Promise<boolean> {
  const f = fn('artifactRuntimePermission') || fn('artifactPermission')
  if (!f) return Promise.reject(new Error('Artifact permission IPC is not available.'))
  return f(String(id || ''), String(capability || ''))
}
export function artifactRuntimePermissionState(id: string, capability: string): Promise<'granted' | 'denied' | 'prompt'> {
  return requireFn('artifactRuntimePermissionState')(String(id || ''), String(capability || ''))
}
export function artifactRuntimePermissionList(id: string): Promise<ArtifactPermissionEntry[]> {
  return requireFn('artifactRuntimePermissionList')(String(id || ''))
}

/** Run sample() through IPC, delivering streaming events and supporting AbortSignal cancellation. */
export async function artifactRuntimeSampleRun(
  input: Record<string, unknown>,
  onEvent: (ev: ArtifactSampleEvent) => void,
  signal?: AbortSignal
): Promise<{ text: string; cached?: boolean; model?: string; providerId?: string; effort?: string }> {
  const n = nimbus()
  const run = requireFn('artifactRuntimeSample')
  const requestId = String(input.requestId || '')
  let off: (() => void) | null = null
  const sub = n?.onArtifactRuntimeSampleEvent
  if (typeof sub === 'function') {
    off = sub((ev: ArtifactSampleEvent) => {
      if (ev && String(ev.requestId) === requestId) { try { onEvent(ev) } catch { /* callback error */ } }
    }) as () => void
  }
  const cancel = (): void => { try { const f = n?.artifactRuntimeSampleCancel; if (typeof f === 'function') f(requestId) } catch { /* ignore */ } }
  const onAbort = (): void => cancel()
  if (signal) {
    if (signal.aborted) { cancel(); if (off) off(); const err = new Error('Sample request cancelled'); err.name = 'AbortError'; throw err }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    return await run(input)
  } finally {
    if (off) off()
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}
