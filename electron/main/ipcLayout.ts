// IPC handlers for the multipane window layout bridge.
import type { IpcMain } from 'electron'
import { handleLayoutResponse, pushLayoutSnapshot } from '../services/windowLayout'

export function registerLayoutIpc(ipc: IpcMain): void {
  ipc.handle('layout:update', (e, raw: unknown) => pushLayoutSnapshot(e.sender.id, raw))
  ipc.handle('layout:request-response', (e, raw: unknown) => handleLayoutResponse(e.sender.id, raw))
}
