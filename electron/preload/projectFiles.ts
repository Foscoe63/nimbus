// Preload API for file-backed appifact project files (Studio slides/design).
// WIRING (electron/preload/preload.ts):
//   import { projectFilesApi } from './projectFiles'
//   const api: NimbusApi = { ...projectFilesApi, ... }
import { ipcRenderer } from 'electron'

export const projectFilesApi = {
  artifactProjectFilesList: (id: string) => ipcRenderer.invoke('artifact:project-files-list', String(id || '')),
  artifactProjectFilesRead: (id: string, rel?: string) => ipcRenderer.invoke('artifact:project-files-read', String(id || ''), rel === undefined ? undefined : String(rel)),
  artifactProjectFilesWrite: (id: string, files: Record<string, string>) => ipcRenderer.invoke('artifact:project-files-write', String(id || ''), files),
  artifactProjectFilesPick: () => ipcRenderer.invoke('artifact:project-files-pick')
}
