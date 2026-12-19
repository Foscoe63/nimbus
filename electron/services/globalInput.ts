// Native global hotkey helper: detects Option double-tap (release within 500 ms) via CGEventTap.
// Falls back to the Alt+Space globalShortcut when Accessibility permission is unavailable.
import { spawn, execFile, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createHash } from 'crypto'

const SWIFT_SOURCE = String.raw`import Foundation
import CoreGraphics
import ApplicationServices

guard AXIsProcessTrusted() else { fputs("accessibility not granted\n", stderr); exit(3) }

final class State { var optionDown = false; var lastUp = 0.0 }
let state = State()

let mask: CGEventMask = (1 << CGEventType.flagsChanged.rawValue)
guard let tap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .listenOnly,
    eventsOfInterest: mask,
    callback: { _, type, event, refcon in
        if type == .flagsChanged, let refcon = refcon {
            let st = Unmanaged<State>.fromOpaque(refcon).takeUnretainedValue()
            let down = event.flags.contains(.maskAlternate)
            if down && !st.optionDown {
                st.optionDown = true
            } else if !down && st.optionDown {
                st.optionDown = false
                let now = CFAbsoluteTimeGetCurrent()
                if now - st.lastUp < 0.5 {
                    print("option"); fflush(stdout); st.lastUp = 0
                } else {
                    st.lastUp = now
                }
            }
        }
        return Unmanaged.passUnretained(event)
    },
    userInfo: Unmanaged.passUnretained(state).toOpaque()
) else { fputs("event tap unavailable (grant Accessibility permission)\n", stderr); exit(4) }

let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)
print("ready"); fflush(stdout)
CFRunLoopRun()
`

let child: ChildProcess | null = null
let currentOnTap: (() => void) | null = null

export function stopOptionDoubleTap(): void {
  if (child) { try { child.kill('SIGTERM') } catch { /* gone */ } }
  child = null
  currentOnTap = null
}

export async function startOptionDoubleTap(onTap: () => void): Promise<boolean> {
  if (process.platform !== 'darwin') return false
  stopOptionDoubleTap()
  currentOnTap = onTap
  let bin: string
  try {
    const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    const bundled = resPath ? path.join(resPath, 'helpers', 'nimbus-hotkeys') : ''
    if (bundled && fs.existsSync(bundled)) {
      bin = bundled
    } else {
    const dir = path.join(os.tmpdir(), 'nimbus-helpers')
    fs.mkdirSync(dir, { recursive: true })
    const b = path.join(dir, 'nimbus-hotkeys')
    const src = path.join(dir, 'nimbus-hotkeys.swift')
    const hf = path.join(dir, 'nimbus-hotkeys.hash')
    const want = createHash('sha256').update(SWIFT_SOURCE).digest('hex').slice(0, 16)
    let cached = ''
    try { cached = fs.readFileSync(hf, 'utf8').trim() } catch { /* none */ }
    if (cached !== want || !fs.existsSync(b)) {
      fs.writeFileSync(src, SWIFT_SOURCE, 'utf8')
      const r = await new Promise<{ code: number; stderr: string }>((resolve) => {
        execFile('swiftc', ['-O', '-o', b, src], { timeout: 300000 }, (err, _o, stderr) => {
          resolve({ code: err ? 1 : 0, stderr: String(stderr || (err && err.message) || '') })
        })
      })
      if (r.code !== 0) return false
      try { fs.writeFileSync(hf, want) } catch { /* ignore */ }
      try { fs.chmodSync(b, 0o755) } catch { /* ignore */ }
    }
    bin = b
    }
  } catch { return false }
  return await new Promise<boolean>((resolve) => {
    let settled = false
    const done = (ok: boolean): void => { if (!settled) { settled = true; resolve(ok) } }
    try {
      const proc = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] })
      child = proc
      let out = ''
      proc.stdout.setEncoding('utf8')
      proc.stdout.on('data', (d: string) => {
        out += d
        if (out.includes('ready')) { out = out.replace('ready', ''); done(true) }
        if (out.includes('option')) {
          out = out.replace(/option/g, '')
          const cb = currentOnTap
          if (cb) { try { cb() } catch { /* ignore */ } }
        }
      })
      proc.on('error', () => { if (child === proc) child = null; done(false) })
      proc.on('exit', () => { if (child === proc) child = null; done(false) })
      setTimeout(() => done(false), 4000)
    } catch { done(false) }
  })
}
