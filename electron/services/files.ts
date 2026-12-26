// Dialogs and file helpers exposed to the renderer.
import { app, BrowserWindow, dialog, shell } from 'electron'
import os from 'os'
import fs from 'fs'
import path from 'path'
import type { AppConfig, Attachment, Conversation, FsEntry } from '../../shared/types'
import type { AppInfo } from '../../src/types/preload'
import { dataDir, loadConversations, getConfigSync } from '../store'
import { DOC_EXT, extractDocument } from '../agent/docExtract'

const MAX_TEXT = 200 * 1024
const MAX_IMAGE = 8 * 1024 * 1024
const MAX_DOC = 12 * 1024 * 1024
const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

function parentOf(win: BrowserWindow | null): BrowserWindow | undefined {
  return win && !win.isDestroyed() ? win : undefined
}

export async function pickFolder(win: BrowserWindow | null): Promise<string | null> {
  const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
  const parent = parentOf(win)
  const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts)
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
}

export async function pickFiles(win: BrowserWindow | null, opts?: { images?: boolean }): Promise<Attachment[]> {
  const o: Electron.OpenDialogOptions = {
    properties: ['openFile', 'multiSelections'],
    filters: opts?.images ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] : undefined
  }
  const parent = parentOf(win)
  const r = parent ? await dialog.showOpenDialog(parent, o) : await dialog.showOpenDialog(o)
  if (r.canceled) return []
  return filesToAttachments(r.filePaths, win)
}

export async function filesToAttachments(paths: string[], win: BrowserWindow | null): Promise<Attachment[]> {
  const out: Attachment[] = []
  const rejected: string[] = []
  for (const p of paths) {
    try {
      const st = fs.statSync(p)
      const name = path.basename(p)
      const ext = path.extname(p).toLowerCase()
      if (IMAGE_MIME[ext]) {
        if (st.size > MAX_IMAGE) { rejected.push(name + ' (image larger than 8 MB)'); continue }
        out.push({ name, kind: 'image', mime: IMAGE_MIME[ext], data: 'data:' + IMAGE_MIME[ext] + ';base64,' + fs.readFileSync(p).toString('base64'), path: p })
        continue
      }
      if (DOC_EXT.has(ext)) {
        if (st.size > MAX_DOC) { rejected.push(name + ' (document larger than 12 MB)'); continue }
        try {
          const doc = await extractDocument(p)
          const text = doc.text
          if (!text.trim()) { rejected.push(name + ' (no extractable text)'); continue }
          out.push({ name, kind: 'text', mime: ext === '.pdf' ? 'application/pdf' : 'text/plain', data: '[Extracted ' + doc.kind.toUpperCase() + ' text from ' + name + ']\n' + text, path: p })
          continue
        } catch (e) { rejected.push(name + ' (' + (e instanceof Error ? e.message : String(e)) + ')'); continue }
      }
      if (st.size > MAX_TEXT) { rejected.push(name + ' (larger than 200 KB)'); continue }
      const buf = fs.readFileSync(p)
      if (buf.subarray(0, 8000).includes(0)) { rejected.push(name + ' (binary file)'); continue }
      out.push({ name, kind: 'text', mime: 'text/plain', data: buf.toString('utf8'), path: p })
    } catch {
      rejected.push(path.basename(p) + ' (unreadable)')
    }
  }
  if (rejected.length) {
    const parent = parentOf(win)
    const o: Electron.MessageBoxOptions = { type: 'warning', message: 'Some files were not attached', detail: rejected.join('\n'), buttons: ['OK'] }
    if (parent) await dialog.showMessageBox(parent, o)
    else await dialog.showMessageBox(o)
  }
  return out
}

export function listDir(dir: string): FsEntry[] {
  const out: FsEntry[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).slice(0, 5000)) {
    if (e.name === '.DS_Store' || e.name === '.git') continue
    const p = path.join(dir, e.name)
    let isDir = e.isDirectory()
    let size: number | undefined
    try {
      const st = fs.statSync(p)
      isDir = st.isDirectory()
      if (!isDir) size = st.size
    } catch { /* broken symlink */ }
    out.push({ name: e.name, path: p, isDir, size })
  }
  out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
  return out
}

export function readTextFile(p: string, maxBytes = 1024 * 1024): string {
  const fd = fs.openSync(p.replace(/^~(?=\/)/, os.homedir()), 'r')
  try {
    const size = fs.fstatSync(fd).size
    const len = Math.min(size, maxBytes)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, 0)
    if (buf.subarray(0, 8000).includes(0)) throw new Error('This looks like a binary file.')
    return buf.toString('utf8') + (size > len ? '\n… (file truncated)' : '')
  } finally {
    fs.closeSync(fd)
  }
}

export async function saveTextFile(win: BrowserWindow | null, defaultName: string, content: string): Promise<string | null> {
  const o: Electron.SaveDialogOptions = { defaultPath: path.join(app.getPath('documents'), defaultName) }
  const parent = parentOf(win)
  const r = parent ? await dialog.showSaveDialog(parent, o) : await dialog.showSaveDialog(o)
  if (r.canceled || !r.filePath) return null
  fs.writeFileSync(r.filePath, content, 'utf8')
  return r.filePath
}

export function revealPath(p: string): void {
  if (!p) return
  let target = p
  while (target && target !== '/' && !fs.existsSync(target)) target = path.dirname(target)
  if (!fs.existsSync(target)) return
  if (fs.statSync(target).isDirectory() && target === p) void shell.openPath(target)
  else shell.showItemInFolder(target)
}

export async function openExternal(url: string): Promise<void> {
  let u: URL
  try { u = new URL(url) } catch { return }
  if (!['http:', 'https:', 'mailto:', 'x-apple.systempreferences:'].includes(u.protocol)) return
  await shell.openExternal(u.toString())
}

function dirSize(dir: string, depth = 0): number {
  let total = 0
  let entries: fs.Dirent[] = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return 0 }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    try {
      if (e.isDirectory()) { if (depth < 3) total += dirSize(p, depth + 1) } else total += fs.statSync(p).size
    } catch { /* ignore */ }
  }
  return total
}

export function storageUsage(): { bytes: number; path: string } {
  const dir = dataDir()
  let bytes = 0
  try {
    for (const f of fs.readdirSync(dir)) {
      if (/^nimbus-.*\.json$/.test(f) || f === 'conversations-index.json') bytes += fs.statSync(path.join(dir, f)).size
    }
  } catch { /* ignore */ }
  bytes += dirSize(path.join(dir, 'conversations'))
  const ud = app.getPath('userData')
  for (const f of ['nimbus-config.json', 'nimbus-schedules.json']) {
    try { if (path.join(ud, f) !== path.join(dir, f)) bytes += fs.statSync(path.join(ud, f)).size } catch { /* ignore */ }
  }
  bytes += dirSize(path.join(ud, 'skills'))
  return { bytes, path: dir }
}

export async function exportData(win: BrowserWindow | null, kind: 'conversations' | 'memory'): Promise<string | null> {
  const cfg: AppConfig = getConfigSync()
  if (kind === 'conversations') {
    const list: Conversation[] = await loadConversations()
    return saveTextFile(win, 'nimbus-conversations.json', JSON.stringify(list, null, 2))
  }
  const items = cfg.yourNimbus.memory.items
  const md = '# Nimbus memory\n\n' + (items.length ? items.map((m) => '- ' + m.text.replace(/\n/g, ' ')).join('\n') : '_No memory items._') + '\n'
  return saveTextFile(win, 'nimbus-memory.md', md)
}

export function getAppInfo(): AppInfo {
  return {
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform + ' ' + process.arch,
    userData: app.getPath('userData'),
    dataDir: dataDir(),
    logsPath: app.getPath('logs'),
    isPackaged: app.isPackaged
  }
}

/** Delete config + conversations + projects (userData and the custom storage folder), then relaunch. */
export function wipeAppData(): void {
  const dirs = new Set([app.getPath('userData'), dataDir()])
  for (const d of dirs) {
    try {
      for (const f of fs.readdirSync(d)) {
        if (/^nimbus-.*\.json$/.test(f) || f === 'conversations-index.json' || f === 'window-state.json') { try { fs.unlinkSync(path.join(d, f)) } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
    try { fs.rmSync(path.join(d, 'conversations'), { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
