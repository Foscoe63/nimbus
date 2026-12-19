// Preload API for offline artifact libraries / protocol previews.
// WIRING (electron/preload/preload.ts):
//   import { artifactLibsApi } from './artifactLibs'
//   const api: NimbusApi = { ...artifactLibsApi, ... }
import { ipcRenderer } from 'electron'

export const artifactLibsApi = {
  artifactLibsInfo: () => ipcRenderer.invoke('artifact-libs:info'),
  artifactLibsAsset: (rel: string) => ipcRenderer.invoke('artifact-libs:asset', String(rel || '')),
  artifactPreviewRegister: (input: { html: string; baseDir?: string; title?: string }) => ipcRenderer.invoke('artifact-preview:register', input),
  artifactExportStandalone: (id: string) => ipcRenderer.invoke('artifact:export-standalone', String(id || '')),
  artifactStandaloneHtml: (html: string) => ipcRenderer.invoke('artifact:standalone-html', String(html ?? ''))
}
