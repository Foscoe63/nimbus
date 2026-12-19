// Swift CGEvent helper for computer-use tools: source + compile/cache logic (electron-free).
import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { childEnv } from './env'

export const SWIFT_SOURCE = String.raw`import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import Carbon

let args = CommandLine.arguments
guard args.count >= 2 else { fputs("usage: nimbus-input <subcommand> ...\n", stderr); exit(2) }
let cmd = args[1]
func num(_ i: Int) -> Double { return args.count > i ? (Double(args[i]) ?? 0) : 0 }
func fail(_ message: String, _ code: Int32 = 3) -> Never { fputs(message + "\n", stderr); exit(code) }

func screenLocked() -> Bool {
    guard let dict = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    if let locked = dict["CGSSessionScreenIsLocked"] as? Bool, locked { return true }
    if let onConsole = dict["kCGSSessionOnConsoleKey"] as? Bool, !onConsole { return true }
    return false
}
func secureInput() -> Bool { return IsSecureEventInputEnabled() }
func frontApp() -> NSRunningApplication? { return NSWorkspace.shared.frontmostApplication }
func displayBounds() -> CGRect { return CGDisplayBounds(CGMainDisplayID()) }

struct WindowHit { let pid: pid_t; let owner: String; let title: String; let bounds: CGRect }
func topWindow(at point: CGPoint) -> WindowHit? {
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list {
        guard let boundsDict = w[kCGWindowBounds as String] as? [String: Any],
              let b = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else { continue }
        guard b.contains(point) else { continue }
        let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
        if layer < 0 { continue }
        let pid = pid_t((w[kCGWindowOwnerPID as String] as? Int) ?? 0)
        let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""
        let title = (w[kCGWindowName as String] as? String) ?? ""
        return WindowHit(pid: pid, owner: owner, title: title, bounds: b)
    }
    return nil
}
func ensureUnlocked() {
    if screenLocked() { fail("Refused: the screen is locked or this session is not on the console.") }
}
func ensureKeyboard() {
    ensureUnlocked()
    if secureInput() { fail("Refused: macOS secure keyboard entry is active (password field or secure input). Nothing was typed.") }
    guard let app = frontApp() else { fail("Refused: no frontmost application.") }
    _ = app
}
func ensurePoint(_ x: Double, _ y: Double, allowSystem: Bool = true) {
    ensureUnlocked()
    let bounds = displayBounds()
    let pt = CGPoint(x: x, y: y)
    guard bounds.contains(pt) else { fail("Refused: point (\(Int(x)),\(Int(y))) is outside the main display.") }
    guard let hit = topWindow(at: pt) else { return }
    guard let front = frontApp() else { fail("Refused: no frontmost application.") }
    if hit.pid == getpid() || hit.pid == front.processIdentifier { return }
    if allowSystem {
        let name = hit.owner.lowercased()
        if name == "dock" || name == "window server" || name == "systemuiserver" || name == "control center" { return }
    }
    fail("Refused: the point is over \(hit.owner) (\(hit.title)), not the frontmost app \(front.localizedName ?? "unknown"). Bring the target window forward first. Nothing was sent.")
}
func post(_ e: CGEvent?) { if let e = e { e.post(tap: .cghidEventTap) } }
func moveMouse(_ x: Double, _ y: Double) { post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)) }

switch cmd {
case "permissions":
    let ax = AXIsProcessTrusted() ? "granted" : "denied"
    let sr = CGPreflightScreenCaptureAccess() ? "granted" : "denied"
    let front = frontApp()
    let out: [String: Any] = ["accessibility": ax, "screenRecording": sr, "secureInput": secureInput(), "screenLocked": screenLocked(), "frontApp": front?.localizedName ?? ""]
    let data = try! JSONSerialization.data(withJSONObject: out, options: [])
    print(String(data: data, encoding: .utf8)!)
case "frontmost":
    guard let app = frontApp() else { fail("no frontmost app") }
    let out: [String: Any] = ["app": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "pid": app.processIdentifier]
    let data = try! JSONSerialization.data(withJSONObject: out, options: [])
    print(String(data: data, encoding: .utf8)!)
case "move":
    let x = num(2), y = num(3)
    ensureUnlocked()
    moveMouse(x, y)
case "click":
    let x = num(2), y = num(3)
    let buttonName = args.count > 4 ? args[4] : "left"
    let clicks = min(max(1, args.count > 5 ? (Int(args[5]) ?? 1) : 1), 3)
    ensurePoint(x, y)
    moveMouse(x, y)
    usleep(60000)
    let down: CGEventType = buttonName == "right" ? .rightMouseDown : .leftMouseDown
    let up: CGEventType = buttonName == "right" ? .rightMouseUp : .leftMouseUp
    let btn: CGMouseButton = buttonName == "right" ? .right : .left
    for _ in 0..<clicks {
        post(CGEvent(mouseEventSource: nil, mouseType: down, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: btn))
        usleep(80000)
        post(CGEvent(mouseEventSource: nil, mouseType: up, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: btn))
        usleep(120000)
    }
case "drag":
    let x1 = num(2), y1 = num(3), x2 = num(4), y2 = num(5)
    ensurePoint(x1, y1)
    ensurePoint(x2, y2)
    moveMouse(x1, y1); usleep(60000)
    post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: CGPoint(x: x1, y: y1), mouseButton: .left))
    let steps = 24
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: CGPoint(x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t), mouseButton: .left))
        usleep(12000)
    }
    post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: CGPoint(x: x2, y: y2), mouseButton: .left))
case "scroll":
    let x = num(2), y = num(3), dy = num(4)
    ensurePoint(x, y)
    moveMouse(x, y); usleep(40000)
    if let e = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(max(-10, min(10, dy))), wheel2: 0, wheel3: 0) { e.post(tap: .cghidEventTap) }
case "type":
    ensureKeyboard()
    let text = args.count > 2 ? args[2] : ""
    if text.utf16.count > 4000 { fail("Refused: text exceeds the 4000-character limit.") }
    for scalar in text.unicodeScalars {
        let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true)
        down?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [UniChar(scalar.value)])
        post(down)
        let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
        up?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [UniChar(scalar.value)])
        post(up)
        usleep(4000)
    }
case "key":
    ensureKeyboard()
    let combo = args.count > 2 ? args[2] : ""
    let parts = combo.split(separator: "+").map { $0.lowercased() }
    var flags: CGEventFlags = []
    var keyPart = ""
    for p in parts {
        switch p {
        case "cmd", "command": flags.insert(.maskCommand)
        case "ctrl", "control": flags.insert(.maskControl)
        case "alt", "option": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        default: keyPart = p
        }
    }
    let keycodes: [String: CGKeyCode] = ["a":0,"s":1,"d":2,"f":3,"h":4,"g":5,"z":6,"x":7,"c":8,"v":9,"b":11,"q":12,"w":13,"e":14,"r":15,"y":16,"t":17,"1":18,"2":19,"3":20,"4":21,"6":22,"5":23,"=":24,"9":25,"7":26,"-":27,"8":28,"0":29,"]":30,"o":31,"u":32,"[":33,"i":34,"p":35,"l":37,"j":38,"'":39,"k":40,";":41,"\\":42,",":43,"/":44,"n":45,"m":46,".":47,"return":36,"enter":36,"tab":48,"space":49,"delete":51,"backspace":51,"escape":53,"esc":53,"left":123,"right":124,"down":125,"up":126," ":49]
    guard let kc = keycodes[keyPart] ?? keycodes[String(keyPart.first ?? " ")] else { fail("unknown key: " + keyPart, 2) }
    if let d = CGEvent(keyboardEventSource: nil, virtualKey: kc, keyDown: true) { d.flags = flags; d.post(tap: .cghidEventTap) }
    usleep(80000)
    if let u = CGEvent(keyboardEventSource: nil, virtualKey: kc, keyDown: false) { u.flags = flags; u.post(tap: .cghidEventTap) }
default:
    fail("unknown subcommand: " + cmd, 2)
}
`

export function swiftSourceHash(): string {
  return createHash('sha256').update(SWIFT_SOURCE).digest('hex').slice(0, 16)
}

export interface ComputerHelper {
  binPath: string
  run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>
}

function bundledHelperCandidates(name: string): string[] {
  const out: string[] = []
  try {
    const res = process.resourcesPath
    if (res) out.push(path.join(res, 'helpers', name))
  } catch { /* ignore */ }
  out.push(path.join(__dirname, '../../build/helpers', name))
  return out
}

export async function ensureComputerHelper(binDir: string): Promise<ComputerHelper> {
  if (process.platform !== 'darwin') throw new Error('Computer-use input is only supported on macOS.')
  // Prefer a signed helper shipped inside the app bundle; fall back to compiling on machines with Xcode CLT.
  for (const candidate of bundledHelperCandidates('nimbus-input')) {
    try { fs.accessSync(candidate, fs.constants.X_OK); return { binPath: candidate, run: (args) => runHelper(candidate, args, binDir, 60000) } } catch { /* next */ }
  }
  fs.mkdirSync(binDir, { recursive: true })
  const binPath = path.join(binDir, 'nimbus-input')
  const hashPath = path.join(binDir, 'nimbus-input.hash')
  const hash = swiftSourceHash()
  let cached = ''
  try { cached = fs.readFileSync(hashPath, 'utf8').trim() } catch { /* none */ }
  if (cached !== hash || !fs.existsSync(binPath)) {
    const srcPath = path.join(binDir, 'nimbus-input.swift')
    fs.writeFileSync(srcPath, SWIFT_SOURCE, 'utf8')
    const r = await runHelper('swiftc', ['-O', '-o', binPath, srcPath], binDir, 300000)
    if (r.code !== 0) {
      throw new Error('Could not compile the nimbus-input helper with swiftc: ' + (r.stderr || r.stdout).trim().slice(-500) + '\nInstall Xcode Command Line Tools (xcode-select --install) and try again.')
    }
    try { fs.writeFileSync(hashPath, hash) } catch { /* ignore */ }
  }
  try { fs.chmodSync(binPath, 0o755) } catch { /* ignore */ }
  return { binPath, run: (args) => runHelper(binPath, args, binDir, 60000) }
}

function runHelper(bin: string, args: string[], cwd: string, timeout: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, env: childEnv(), timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}
