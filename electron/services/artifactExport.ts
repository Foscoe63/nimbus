// PDF / PPTX export for artifacts.
// PDF: hidden BrowserWindow loads the artifact's index.html and printToPDF renders it.
// PPTX: slides.json (or the model sent by the editor / parsed from HTML) -> buildPptxBuffer.
import { BrowserWindow, dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import { readArtifact } from '../agent/artifacts'
import { artifactsDir, artifactGet } from './artifacts'
import { parseSlidesHtml } from '../../shared/artifactStudio'
import { buildPptxBuffer } from '../agent/pptxModel'

export interface ExportResult { saved: boolean; path?: string; error?: string }

function safeName(title: string): string {
  return String(title || 'artifact').replace(/[\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'artifact'
}

async function askSave(win: BrowserWindow | null, defaultName: string, filterName: string, ext: string): Promise<string | null> {
  const opts: Electron.SaveDialogOptions = {
    title: 'Export artifact',
    defaultPath: path.join(process.env.HOME ? path.join(process.env.HOME, 'Downloads') : '', defaultName + '.' + ext),
    filters: [{ name: filterName, extensions: [ext] }]
  }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  return r.canceled || !r.filePath ? null : r.filePath
}

export async function artifactExportPdf(id: string, win: BrowserWindow | null): Promise<ExportResult> {
  try {
    const info = artifactGet(id)
    if (!info) return { saved: false, error: 'Artifact not found: ' + id }
    const w = new BrowserWindow({ show: false, width: 1100, height: 800, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    try {
      await w.loadFile(info.entry)
      await new Promise((r) => setTimeout(r, 120))
      const isSlides = info.kind === 'slides'
      const pdf = await w.webContents.printToPDF({
        printBackground: true,
        landscape: false,
        pageSize: isSlides ? { width: 338667, height: 190500 } : 'A4',
        margins: { top: 0, bottom: 0, left: 0, right: 0 }
      })
      const target = await askSave(win, safeName(info.title), 'PDF document', 'pdf')
      if (!target) return { saved: false }
      fs.writeFileSync(target, pdf)
      return { saved: true, path: target }
    } finally { if (!w.isDestroyed()) w.destroy() }
  } catch (e) {
    return { saved: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function artifactExportPptx(id: string, win: BrowserWindow | null, model?: unknown): Promise<ExportResult> {
  try {
    const info = artifactGet(id)
    if (!info) return { saved: false, error: 'Artifact not found: ' + id }
    let doc: unknown = model || null
    if (!doc) {
      const sidecar = path.join(info.dir, 'slides.json')
      if (fs.existsSync(sidecar)) {
        try { doc = JSON.parse(fs.readFileSync(sidecar, 'utf8')) } catch { doc = null }
      }
    }
    if (!doc) {
      try { doc = parseSlidesHtml(fs.readFileSync(info.entry, 'utf8')) } catch { doc = null }
    }
    const buf = await buildPptxBuffer(doc, info.title)
    const target = await askSave(win, safeName(info.title), 'PowerPoint presentation', 'pptx')
    if (!target) return { saved: false }
    fs.writeFileSync(target, buf)
    return { saved: true, path: target }
  } catch (e) {
    return { saved: false, error: e instanceof Error ? e.message : String(e) }
  }
}

void readArtifact
void artifactsDir
