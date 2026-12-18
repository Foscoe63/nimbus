// Screen watch-record -> OCR timeline -> reusable skill (Vision helper compiled on demand).
import { app, desktopCapturer, screen } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { createSkillFile } from '../agent/skills'

const OCR_SWIFT = `import Foundation
import Vision
import AppKit
let args = CommandLine.arguments
guard args.count > 1, let img = NSImage(contentsOfFile: args[1]), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fputs("cannot open image\\n", stderr); exit(2) }
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesLanguageCorrection = true
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
try handler.perform([req])
for obs in (req.results ?? []) { if let c = obs.topCandidates(1).first { print(c.string) } }
`
let ocrBin: string | null = null
async function ensureOcr(): Promise<string> {
  if (ocrBin && fs.existsSync(ocrBin)) return ocrBin
  const dir = path.join(os.tmpdir(), 'nimbus-helpers'); fs.mkdirSync(dir, { recursive: true })
  const bin = path.join(dir, 'nimbus-ocr'); const src = path.join(dir, 'nimbus-ocr.swift'); const hf = path.join(dir, 'nimbus-ocr.hash')
  const hash = createHash('sha256').update(OCR_SWIFT).digest('hex').slice(0, 16)
  let cached = ''; try { cached = fs.readFileSync(hf, 'utf8').trim() } catch { /* none */ }
  if (cached !== hash || !fs.existsSync(bin)) {
    fs.writeFileSync(src, OCR_SWIFT, 'utf8')
    await new Promise<void>((resolve, reject) => execFile('swiftc', ['-O', '-o', bin, src], { timeout: 300000 }, (e, _o, se) => e ? reject(new Error(String(se || e.message).slice(-300))) : resolve()))
    try { fs.writeFileSync(hf, hash) } catch { /* ignore */ }
  }
  ocrBin = bin; return bin
}
function ocrImage(bin: string, file: string): Promise<string[]> {
  return new Promise((resolve) => execFile(bin, [file], { timeout: 20000, maxBuffer: 1024 * 1024 }, (_e, stdout) => resolve(String(stdout || '').split('\n').map((x) => x.trim()).filter(Boolean))))
}
export interface WatchState { recording: boolean; frames: number; startedAt: number; dir: string }
let state: WatchState = { recording: false, frames: 0, startedAt: 0, dir: '' }
let timer: ReturnType<typeof setInterval> | null = null
export function watchStatus(): WatchState { return { ...state } }
export async function captureFrame(): Promise<boolean> {
  if (!state.recording || !state.dir) return false
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1440, height: 900 } })
    const primary = screen.getPrimaryDisplay()
    const src = sources.find((s) => s.display_id === String(primary.id)) || sources[0]
    if (!src || src.thumbnail.isEmpty()) return false
    const n = String(state.frames + 1).padStart(4, '0')
    fs.writeFileSync(path.join(state.dir, 'frame-' + n + '.png'), src.thumbnail.toPNG())
    state.frames++
    return true
  } catch { return false }
}
export function startWatch(): WatchState {
  if (state.recording) return watchStatus()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimbus-watch-'))
  state = { recording: true, frames: 0, startedAt: Date.now(), dir }
  void captureFrame()
  timer = setInterval(() => { void captureFrame() }, 2000)
  return watchStatus()
}
export async function stopWatch(): Promise<{ skill?: string; file?: string; frames: number; error?: string }> {
  if (!state.recording) return { frames: 0, error: 'Not recording' }
  state.recording = false
  if (timer) { clearInterval(timer); timer = null }
  const { dir, frames } = state
  const files = frames ? fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort() : []
  if (!files.length) return { frames: 0, error: 'No screen frames were captured. Grant Screen Recording permission and try again.' }
  try {
    const bin = await ensureOcr()
    const steps: string[] = []
    let last = ''
    for (let i = 0; i < files.length; i++) {
      const lines = await ocrImage(bin, path.join(dir, files[i]))
      const sig = lines.slice(0, 12).join(' | ')
      if (sig && sig !== last) { steps.push('## Step ' + (steps.length + 1) + ' (~' + Math.round(i * 2) + 's)\n' + lines.slice(0, 30).map((l) => '- ' + l.replace(/^[-*]/, '')).join('\n')); last = sig }
    }
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
    const name = 'Recorded workflow ' + stamp
    const body = '# ' + name + '\n\nRecorded on this Mac from ' + files.length + ' screen observations. Text was extracted with macOS Vision; use it as a guide and confirm exact labels before acting.\n\n' + (steps.join('\n\n') || 'No readable text was detected in the captured frames.')
    const file = createSkillFile(path.join(app.getPath('userData'), 'skills'), { name, description: 'Recorded screen workflow from ' + stamp + ' (' + files.length + ' frames, OCR timeline).', body })
    return { skill: name, file, frames: files.length }
  } catch (e) { return { frames: files.length, error: e instanceof Error ? e.message : String(e) } }
  finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } }
}
