// Swift CGEvent helper for computer-use tools: source + compile/cache logic (electron-free).
import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { childEnv } from './env'

export const SWIFT_SOURCE = "import Foundation\nimport AppKit\nimport CoreGraphics\nlet args = CommandLine.arguments\nguard args.count >= 2 else { fputs(\"usage: nimbus-input <subcommand> ...\\n\", stderr); exit(2) }\nlet cmd = args[1]\nfunc num(_ i: Int) -> Double { return args.count > i ? (Double(args[i]) ?? 0) : 0 }\nfunc post(_ e: CGEvent?) { if let e = e { e.post(tap: .cghidEventTap) } }\nfunc moveMouse(_ x: Double, _ y: Double) { post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)) }\nswitch cmd {\ncase \"permissions\":\n    let ax = AXIsProcessTrusted() ? \"granted\" : \"denied\"\n    let sr = CGPreflightScreenCaptureAccess() ? \"granted\" : \"denied\"\n    print(\"{\\\"accessibility\\\":\\\"\" + ax + \"\\\",\\\"screenRecording\\\":\\\"\" + sr + \"\\\"}\")\ncase \"move\":\n    moveMouse(num(2), num(3))\ncase \"click\":\n    let x = num(2), y = num(3)\n    let buttonName = args.count > 4 ? args[4] : \"left\"\n    let clicks = args.count > 5 ? (Int(args[5]) ?? 1) : 1\n    moveMouse(x, y)\n    usleep(60000)\n    let down: CGEventType = buttonName == \"right\" ? .rightMouseDown : .leftMouseDown\n    let up: CGEventType = buttonName == \"right\" ? .rightMouseUp : .leftMouseUp\n    let btn: CGMouseButton = buttonName == \"right\" ? .right : .left\n    for _ in 0..<max(1, clicks) {\n        post(CGEvent(mouseEventSource: nil, mouseType: down, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: btn))\n        usleep(80000)\n        post(CGEvent(mouseEventSource: nil, mouseType: up, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: btn))\n        usleep(120000)\n    }\ncase \"drag\":\n    let x1 = num(2), y1 = num(3), x2 = num(4), y2 = num(5)\n    moveMouse(x1, y1); usleep(60000)\n    post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: CGPoint(x: x1, y: y1), mouseButton: .left))\n    let steps = 24\n    for i in 1...steps {\n        let t = Double(i) / Double(steps)\n        post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: CGPoint(x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t), mouseButton: .left))\n        usleep(12000)\n    }\n    post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: CGPoint(x: x2, y: y2), mouseButton: .left))\ncase \"scroll\":\n    let x = num(2), y = num(3), dy = num(4)\n    moveMouse(x, y); usleep(40000)\n    if let e = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(dy), wheel2: 0, wheel3: 0) { e.post(tap: .cghidEventTap) }\ncase \"type\":\n    let text = args.count > 2 ? args[2] : \"\"\n    for scalar in text.unicodeScalars {\n        let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true)\n        down?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [UniChar(scalar.value)])\n        post(down)\n        let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)\n        up?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [UniChar(scalar.value)])\n        post(up)\n        usleep(4000)\n    }\ncase \"key\":\n    let combo = args.count > 2 ? args[2] : \"\"\n    let parts = combo.split(separator: \"+\").map { $0.lowercased() }\n    var flags: CGEventFlags = []\n    var keyPart = \"\"\n    for p in parts {\n        switch p {\n        case \"cmd\", \"command\": flags.insert(.maskCommand)\n        case \"ctrl\", \"control\": flags.insert(.maskControl)\n        case \"alt\", \"option\": flags.insert(.maskAlternate)\n        case \"shift\": flags.insert(.maskShift)\n        default: keyPart = p\n        }\n    }\n    let keycodes: [String: CGKeyCode] = [\"a\":0,\"s\":1,\"d\":2,\"f\":3,\"h\":4,\"g\":5,\"z\":6,\"x\":7,\"c\":8,\"v\":9,\"b\":11,\"q\":12,\"w\":13,\"e\":14,\"r\":15,\"y\":16,\"t\":17,\"1\":18,\"2\":19,\"3\":20,\"4\":21,\"6\":22,\"5\":23,\"=\":24,\"9\":25,\"7\":26,\"-\":27,\"8\":28,\"0\":29,\"]\":30,\"o\":31,\"u\":32,\"[\":33,\"i\":34,\"p\":35,\"l\":37,\"j\":38,\"'\":39,\"k\":40,\";\":41,\"\\\\\":42,\",\":43,\"/\":44,\"n\":45,\"m\":46,\".\":47,\"return\":36,\"enter\":36,\"tab\":48,\"space\":49,\"delete\":51,\"backspace\":51,\"escape\":53,\"esc\":53,\"left\":123,\"right\":124,\"down\":125,\"up\":126,\" \":49]\n    guard let kc = keycodes[keyPart] ?? keycodes[String(keyPart.first ?? \" \")] else { fputs(\"unknown key: \" + keyPart + \"\\n\", stderr); exit(2) }\n    if let d = CGEvent(keyboardEventSource: nil, virtualKey: kc, keyDown: true) { d.flags = flags; d.post(tap: .cghidEventTap) }\n    usleep(80000)\n    if let u = CGEvent(keyboardEventSource: nil, virtualKey: kc, keyDown: false) { u.flags = flags; u.post(tap: .cghidEventTap) }\ndefault:\n    fputs(\"unknown subcommand: \" + cmd + \"\\n\", stderr); exit(2)\n}\n"

export function swiftSourceHash(): string {
  return createHash('sha256').update(SWIFT_SOURCE).digest('hex').slice(0, 16)
}

export interface ComputerHelper {
  binPath: string
  run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>
}

export async function ensureComputerHelper(binDir: string): Promise<ComputerHelper> {
  if (process.platform !== 'darwin') throw new Error('Computer-use input is only supported on macOS.')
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
