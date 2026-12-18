// "Attach the file open in the other app" for Quick Entry.
// A tiny Swift helper (compiled on demand, like computerSwift.ts) asks Accessibility for the
// frontmost non-Nimbus app's focused window document attribute and prints its path.
import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { childEnv } from '../agent/env'
import { log } from './log'

export const FRONT_FILE_SWIFT = "import Foundation\nimport AppKit\nimport ApplicationServices\nfunc axDoc(_ pid: pid_t) -> String? {\n    let appEl = AXUIElementCreateApplication(pid)\n    var winRef: CFTypeRef?\n    guard AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &winRef) == .success, let win = winRef else { return nil }\n    var docRef: CFTypeRef?\n    guard AXUIElementCopyAttributeValue(win as! AXUIElement, kAXDocumentAttribute as CFString, &docRef) == .success, let s = docRef as? String, !s.isEmpty, let u = URL(string: s), u.isFileURL else { return nil }\n    let p = u.path\n    return FileManager.default.fileExists(atPath: p) ? p : nil\n}\nif !AXIsProcessTrusted() { fputs(\"accessibility not granted\\n\", stderr); exit(3) }\nif let app = NSWorkspace.shared.frontmostApplication {\n    let bid = app.bundleIdentifier ?? \"\"\n    let name = app.localizedName ?? \"\"\n    if bid == \"app.nimbus.chat\" || name == \"Nimbus\" || name == \"Electron\" { exit(4) }\n    if let p = axDoc(app.processIdentifier) { print(p); exit(0) }\n}\nexit(1)\n"

let helperPromise: Promise<string> | null = null

async function compileHelper(): Promise<string> {
  const { app } = await import('electron')
  const dir = path.join(app.getPath('userData'), 'helpers')
  fs.mkdirSync(dir, { recursive: true })
  const bin = path.join(dir, 'nimbus-frontfile')
  const src = path.join(dir, 'nimbus-frontfile.swift')
  const hashFile = path.join(dir, 'nimbus-frontfile.hash')
  const hash = createHash('sha256').update(FRONT_FILE_SWIFT).digest('hex').slice(0, 16)
  let cached = ''
  try { cached = fs.readFileSync(hashFile, 'utf8').trim() } catch { /* none */ }
  if (cached === hash && fs.existsSync(bin)) return bin
  fs.writeFileSync(src, FRONT_FILE_SWIFT, 'utf8')
  await new Promise<void>((resolve, reject) => {
    execFile('swiftc', ['-O', '-o', bin, src], { env: childEnv(), timeout: 300000 }, (err, _out, stderr) => {
      if (err) reject(new Error('swiftc failed: ' + String(stderr || err.message).slice(-300)))
      else resolve()
    })
  })
  try { fs.writeFileSync(hashFile, hash) } catch { /* ignore */ }
  try { fs.chmodSync(bin, 0o755) } catch { /* ignore */ }
  return bin
}

function ensureHelper(): Promise<string> {
  if (!helperPromise) helperPromise = compileHelper().catch((e) => { helperPromise = null; throw e })
  return helperPromise
}

export function prewarmFrontFile(): void {
  if (process.platform !== 'darwin') return
  void ensureHelper().catch((e) => log.warn('frontFile helper unavailable', e instanceof Error ? e.message : e))
}

/** Path of the file open in the frontmost app, or null when unavailable / not permitted. */
export async function captureFrontFile(): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const bin = await ensureHelper()
  return await new Promise((resolve) => {
    execFile(bin, [], { timeout: 1500 }, (err, stdout) => {
      const p = String(stdout || '').trim()
      if (err || !p) { resolve(null); return }
      try { resolve(fs.statSync(p).isFile() ? p : null) } catch { resolve(null) }
    })
  })
}
