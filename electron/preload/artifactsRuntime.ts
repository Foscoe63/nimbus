// Preload API for artifact runtime Phase 2 (DB queries/tx, assets, permissions, sample()).
// WIRING (electron/preload/preload.ts):
//   import { artifactsRuntimeApi } from './artifactsRuntime'
//   const api: NimbusApi = { ...artifactLibsApi, ...artifactsRuntimeApi, ... }
import { ipcRenderer, type IpcRendererEvent } from 'electron'

const invoke = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>
function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, handler)
  return () => { ipcRenderer.removeListener(channel, handler) }
}

export interface ArtifactSampleEvent {
  requestId: string
  type: 'delta' | 'done' | 'error' | 'status'
  content?: string
  error?: string
  message?: string
  cached?: boolean
}

export const artifactsRuntimeApi = {
  artifactRuntimeDbQuery: (id: string, spec: unknown) => invoke('artifact-runtime:db-query', String(id || ''), spec),
  artifactRuntimeDbUpdate: (id: string, collection: string, recordId: string, patch: unknown) => invoke('artifact-runtime:db-update', String(id || ''), String(collection || ''), String(recordId || ''), patch),
  artifactRuntimeDbSet: (id: string, collection: string, recordId: string, value: unknown, opts?: { merge?: boolean }) => invoke('artifact-runtime:db-set', String(id || ''), String(collection || ''), String(recordId || ''), value, opts),
  artifactRuntimeDbTx: (id: string, ops: unknown[]) => invoke('artifact-runtime:db-tx', String(id || ''), Array.isArray(ops) ? ops : []),
  artifactRuntimeDbDiff: (id: string, opts?: { from?: string; to?: string; collection?: string }) => invoke('artifact-runtime:db-diff', String(id || ''), opts),
  artifactRuntimeDbRestoreCheckpoint: (id: string, opts: { historyId?: string; at?: number; collection?: string }) => invoke('artifact-runtime:db-restore-checkpoint', String(id || ''), opts),
  artifactRuntimeAssetUpload: (id: string, input: { name?: string; type?: string; data?: unknown }) => invoke('artifact-runtime:asset-upload', String(id || ''), input),
  artifactRuntimeAssetList: (id: string) => invoke('artifact-runtime:asset-list', String(id || '')),
  artifactRuntimeAssetDelete: (id: string, assetRef: string) => invoke('artifact-runtime:asset-delete', String(id || ''), String(assetRef || '')),
  artifactRuntimeProjectList: (id: string) => invoke('artifact-runtime:project-list', String(id || '')),
  artifactRuntimeProjectRead: (id: string, rel: string) => invoke('artifact-runtime:project-read', String(id || ''), String(rel || '')),
  artifactRuntimePermission: (id: string, capability: string) => invoke('artifact-runtime:permission', String(id || ''), String(capability || '')),
  artifactRuntimePermissionState: (id: string, capability: string) => invoke('artifact-runtime:permission-state', String(id || ''), String(capability || '')),
  artifactRuntimePermissionList: (id: string) => invoke('artifact-runtime:permission-list', String(id || '')),
  artifactRuntimePreviewRegister: (input: { html: string; baseDir?: string; title?: string; artifactId?: string }) => invoke('artifact-preview:register', input),
  artifactRuntimeSample: (input: Record<string, unknown>) => invoke('artifact-runtime:sample', input),
  artifactRuntimeSampleCancel: (requestId: string) => { ipcRenderer.send('artifact-runtime:sample-cancel', String(requestId || '')) },
  onArtifactRuntimeSampleEvent: (cb: (ev: ArtifactSampleEvent) => void) => subscribe<[ArtifactSampleEvent]>('artifact-runtime:sample-event', cb)
}
