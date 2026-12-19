// Accessibility-tree helper (compiled on demand) for computer_ax.
import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'

export const AX_SWIFT = `import Foundation
import AppKit
import ApplicationServices
guard AXIsProcessTrusted() else { fputs("accessibility not granted", stderr); exit(3) }
guard let app = NSWorkspace.shared.frontmostApplication else { fputs("no frontmost app", stderr); exit(4) }
let maxNodes = CommandLine.arguments.count > 1 ? (Int(CommandLine.arguments[1]) ?? 80) : 80
let appEl = AXUIElementCreateApplication(app.processIdentifier)
func attr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func str(_ el: AXUIElement, _ name: String) -> String {
  guard let v = attr(el, name) else { return "" }
  if CFGetTypeID(v) == CFStringGetTypeID() { return v as! String }
  if CFGetTypeID(v) == CFNumberGetTypeID() { return "\(v)" }
  return ""
}
func children(_ el: AXUIElement) -> [AXUIElement] {
  guard let v = attr(el, "AXChildren") else { return [] }
  return v as? [AXUIElement] ?? []
}
var count = 0
func walk(_ el: AXUIElement, _ depth: Int) -> [String: Any] {
  count += 1
  var d: [String: Any] = [
    "role": str(el, "AXRole"),
    "title": str(el, "AXTitle"),
    "desc": str(el, "AXDescription"),
    "value": String(str(el, "AXValue").prefix(160))
  ]
  if depth < 6 && count < maxNodes {
    let kids = Array(children(el).prefix(20))
    if !kids.isEmpty { d["children"] = kids.map { walk($0, depth + 1) } }
  }
  return d
}
let out: [String: Any] = ["app": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "pid": app.processIdentifier, "tree": walk(appEl, 0)]
let data = try! JSONSerialization.data(withJSONObject: out, options: [])
print(String(data: data, encoding: .utf8)!)
`

let helper: Promise<string> | null = null
export function axBinDir(userData: string): string { return path.join(userData, 'helpers') }
export async function ensureAxHelper(binDir: string): Promise<string> {
  if (!helper) {
    helper = (async () => {
      const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
      const bundled = resPath ? path.join(resPath, 'helpers', 'nimbus-ax') : ''
      if (bundled && fs.existsSync(bundled)) return bundled
      fs.mkdirSync(binDir, { recursive: true })
      const bin = path.join(binDir, 'nimbus-ax')
      const src = path.join(binDir, 'nimbus-ax.swift')
      const hf = path.join(binDir, 'nimbus-ax.hash')
      const hash = createHash('sha256').update(AX_SWIFT).digest('hex').slice(0, 16)
      let cached = ''
      try { cached = fs.readFileSync(hf, 'utf8').trim() } catch { /* none */ }
      if (cached !== hash || !fs.existsSync(bin)) {
        fs.writeFileSync(src, AX_SWIFT, 'utf8')
        await new Promise<void>((resolve, reject) => {
          execFile('swiftc', ['-O', '-o', bin, src], { timeout: 300000 }, (err, _o, stderr) => {
            if (err) reject(new Error('swiftc failed: ' + String(stderr || err.message).slice(-300)))
            else resolve()
          })
        })
        try { fs.writeFileSync(hf, hash) } catch { /* ignore */ }
      }
      return bin
    })().catch((e) => { helper = null; throw e })
  }
  return helper
}
export async function runAxTree(binDir: string, maxNodes: number): Promise<string> {
  const bin = await ensureAxHelper(binDir)
  return new Promise((resolve, reject) => {
    execFile(bin, [String(maxNodes)], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().slice(-400)))
      else resolve(String(stdout || '').trim())
    })
  })
}
