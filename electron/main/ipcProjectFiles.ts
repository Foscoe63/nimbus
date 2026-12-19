// IPC for file-backed appifact project files (Studio slides/design).
// WIRING (electron/main/ipc.ts):
//   import { registerProjectFilesIpc } from './ipcProjectFiles'
//   registerProjectFilesIpc(ipcMain)   // inside registerIpc(), next to registerWatchIpc(ipcMain)
import { BrowserWindow, dialog, ipcMain, type IpcMain } from 'electron'
import fs from 'fs'
import path from 'path'
import { projectFilesList, projectFilesRead, projectFilesWrite } from '../services/artifactProjects'

const MAX_BUNDLE_BYTES = 40 * 1024 * 1024

export function registerProjectFilesIpc(ipc: IpcMain = ipcMain): void {
  ipc.handle('artifact:project-files-list', (_e, id: string) => projectFilesList(String(id || '')))
  ipc.handle('artifact:project-files-read', (_e, id: string, rel?: string) => projectFilesRead(String(id || ''), rel === undefined || rel === null ? undefined : String(rel)))
  ipc.handle('artifact:project-files-write', (_e, id: string, files: Record<string, string>) => projectFilesWrite(String(id || ''), files))
  ipc.handle('artifact:project-files-pick', async (e) => {
    const parent = BrowserWindow.fromWebContents(e.sender) || undefined
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'Nimbus project bundle', extensions: ['json'] }, { name: 'All files', extensions: ['*'] }]
    }
    const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    const file = r.filePaths[0]
    const st = fs.statSync(file)
    if (!st.isFile()) throw new Error('Choose a project JSON file.')
    if (st.size > MAX_BUNDLE_BYTES) throw new Error('Project bundle exceeds the 40 MB limit.')
    return { name: path.basename(file), path: file, content: fs.readFileSync(file, 'utf8') }
  })
}
