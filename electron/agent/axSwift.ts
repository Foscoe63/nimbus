// Accessibility-tree helper (compiled on demand) for computer_ax and app-targeted AX actions.
import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import type { AxActionRequest, AxActionResult } from './computerSwift'

export const AX_SWIFT = `import Foundation
import AppKit
import ApplicationServices

let cli = CommandLine.arguments
func emit(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else { fputs("could not encode JSON\\n", stderr); exit(2) }
    print(String(data: data, encoding: .utf8)!)
}
let mode = cli.count > 1 ? cli[1] : "tree"
if mode == "ping" {
    emit(["ok": true, "version": 2])
    exit(0)
}
if !AXIsProcessTrusted() {
    if mode == "action" { emit(["ok": false, "error": "accessibility not granted"]); exit(0) }
    fputs("accessibility not granted", stderr); exit(3)
}
func attr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func str(_ el: AXUIElement, _ name: String) -> String {
    guard let v = attr(el, name) else { return "" }
    if CFGetTypeID(v) == CFStringGetTypeID() { return v as! String }
    if CFGetTypeID(v) == CFNumberGetTypeID() { return "\\(v)" }
    if CFGetTypeID(v) == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) ? "true" : "false" }
    return ""
}
func boolAttr(_ el: AXUIElement, _ name: String) -> Bool {
    guard let v = attr(el, name), CFGetTypeID(v) == CFBooleanGetTypeID() else { return false }
    return CFBooleanGetValue((v as! CFBoolean))
}
func children(_ el: AXUIElement) -> [AXUIElement] {
    guard let v = attr(el, "AXChildren") else { return [] }
    return v as? [AXUIElement] ?? []
}
func frameOf(_ el: AXUIElement) -> [String: Double]? {
    guard let pv = attr(el, "AXPosition"), let sv = attr(el, "AXSize") else { return nil }
    guard CFGetTypeID(pv) == AXValueGetTypeID(), CFGetTypeID(sv) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    var s = CGSize.zero
    AXValueGetValue(pv as! AXValue, .cgPoint, &p)
    AXValueGetValue(sv as! AXValue, .cgSize, &s)
    if !p.x.isFinite || !p.y.isFinite || !s.width.isFinite || !s.height.isFinite { return nil }
    return ["x": p.x, "y": p.y, "width": s.width, "height": s.height]
}
func isSecure(_ el: AXUIElement) -> Bool {
    let role = str(el, "AXRole")
    let sub = str(el, "AXSubrole")
    if role == "AXSecureTextField" || sub == "AXSecureTextField" { return true }
    if boolAttr(el, "AXIsSecure") { return true }
    return false
}
func nodeInfo(_ el: AXUIElement) -> [String: Any] {
    var d: [String: Any] = [
        "role": str(el, "AXRole"),
        "subrole": str(el, "AXSubrole"),
        "title": str(el, "AXTitle"),
        "desc": str(el, "AXDescription"),
        "value": String(str(el, "AXValue").prefix(160)),
        "enabled": boolAttr(el, "AXEnabled"),
        "secure": isSecure(el)
    ]
    let ident = str(el, "AXIdentifier")
    if !ident.isEmpty { d["identifier"] = ident }
    if let f = frameOf(el) { d["frame"] = f }
    return d
}
func findApp(_ spec: String) -> NSRunningApplication? {
    if spec.isEmpty || spec == "-" || spec == "front" || spec == "frontmost" { return NSWorkspace.shared.frontmostApplication }
    let s = spec.lowercased()
    let apps = NSWorkspace.shared.runningApplications
    if let pid = Int32(spec), pid > 0, let a = apps.first(where: { $0.processIdentifier == pid }) { return a }
    if let a = apps.first(where: { ($0.bundleIdentifier ?? "").lowercased() == s }) { return a }
    if let a = apps.first(where: { ($0.localizedName ?? "").lowercased() == s }) { return a }
    if let a = apps.first(where: { ($0.bundleIdentifier ?? "").lowercased().hasPrefix(s + ".") }) { return a }
    return nil
}
func isPressableRole(_ role: String) -> Bool {
    switch role {
    case "AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXPopUpButton", "AXLink", "AXTab", "AXSwitch", "AXDisclosureTriangle", "AXRow", "AXCell", "AXMenuButton", "AXToolbarButton", "AXRadioGroup": return true
    default: return false
    }
}
var treeCount = 0
var treeCap = 80
func walkTree(_ el: AXUIElement, _ depth: Int) -> [String: Any] {
    treeCount += 1
    var d = nodeInfo(el)
    let kids = children(el)
    if depth < 8 && treeCount < treeCap && !kids.isEmpty {
        var arr: [[String: Any]] = []
        for k in kids.prefix(30) {
            if treeCount >= treeCap { break }
            arr.append(walkTree(k, depth + 1))
        }
        if !arr.isEmpty { d["children"] = arr }
    }
    return d
}
func runAction() -> Never {
    guard cli.count > 2, let data = cli[2].data(using: .utf8), let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        emit(["ok": false, "error": "invalid action request"])
        exit(0)
    }
    let appSpec = (req["app"] as? String) ?? ""
    let action = (req["action"] as? String) ?? "press"
    let match = (req["match"] as? [String: Any]) ?? [:]
    let newValue = req["value"] as? String
    guard let app = findApp(appSpec) else {
        emit(["ok": false, "error": "app not found: " + appSpec])
        exit(0)
    }
    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(appEl, 1.0)
    let qRole = (match["role"] as? String) ?? ""
    let qTitle = (match["title"] as? String) ?? ""
    let qDesc = (match["description"] as? String) ?? ""
    let qValue = (match["value"] as? String) ?? ""
    let qIdent = (match["identifier"] as? String) ?? ""
    let indexReq = max(0, (match["index"] as? Int) ?? 0)
    if qRole.isEmpty && qTitle.isEmpty && qDesc.isEmpty && qValue.isEmpty && qIdent.isEmpty {
        emit(["ok": false, "error": "no selector fields provided"])
        exit(0)
    }
    func scoreText(_ hay: String, _ needle: String) -> Int {
        let h = hay.lowercased()
        let n = needle.lowercased()
        if h == n { return 100 }
        if !n.isEmpty && h.contains(n) { return 40 }
        return -1
    }
    var matches: [(AXUIElement, Int, Int)] = []
    var visited = 0
    var order = 0
    func search(_ el: AXUIElement, _ depth: Int) {
        if visited >= 2500 || depth > 14 || matches.count >= 300 { return }
        visited += 1
        let role = str(el, "AXRole")
        let sub = str(el, "AXSubrole")
        var score = 0
        var ok = true
        if !qRole.isEmpty {
            let ql = qRole.lowercased()
            let qn = ql.hasPrefix("ax") ? ql : "ax" + ql
            let rl = role.lowercased()
            let sl = sub.lowercased()
            if rl == qn || rl == ql || (!sl.isEmpty && (sl == qn || sl == ql)) { score += 120 } else { ok = false }
        }
        if ok && !qTitle.isEmpty { let s = scoreText(str(el, "AXTitle"), qTitle); if s < 0 { ok = false } else { score += s } }
        if ok && !qDesc.isEmpty { let s = scoreText(str(el, "AXDescription"), qDesc); if s < 0 { ok = false } else { score += s } }
        if ok && !qIdent.isEmpty { let s = scoreText(str(el, "AXIdentifier"), qIdent); if s < 0 { ok = false } else { score += s } }
        if ok && !qValue.isEmpty { let s = scoreText(str(el, "AXValue"), qValue); if s < 0 { ok = false } else { score += s } }
        if ok {
            if boolAttr(el, "AXEnabled") { score += 2 }
            if isPressableRole(role) { score += 3 }
            if matches.count < 300 {
                order += 1
                matches.append((el, score, order))
            }
        }
        let kids = children(el)
        for k in kids.prefix(40) {
            if visited >= 2500 || matches.count >= 300 { break }
            search(k, depth + 1)
        }
    }
    search(appEl, 0)
    let total = matches.count
    if total == 0 {
        emit(["ok": false, "app": app.localizedName ?? "", "total": 0, "error": "no accessibility element matched the selector"])
        exit(0)
    }
    matches.sort { a, b in a.1 != b.1 ? a.1 > b.1 : a.2 < b.2 }
    if indexReq >= total {
        emit(["ok": false, "app": app.localizedName ?? "", "total": total, "error": "only " + String(total) + " element(s) matched but index " + String(indexReq) + " was requested"])
        exit(0)
    }
    let pick = matches[indexReq].0
    let info = nodeInfo(pick)
    let secure = (info["secure"] as? Bool) ?? false
    if secure && action != "press" {
        emit(["ok": false, "secure": true, "app": app.localizedName ?? "", "matched": info, "error": "Refused: the matched element is a secure password field."])
        exit(0)
    }
    if action == "focus" {
        let r1 = AXUIElementSetAttributeValue(pick, "AXFocused" as CFString, kCFBooleanTrue)
        _ = AXUIElementPerformAction(pick, "AXPress" as CFString)
        if r1 == .success {
            emit(["ok": true, "action": "focus", "app": app.localizedName ?? "", "matched": nodeInfo(pick)])
        } else {
            emit(["ok": false, "action": "focus", "app": app.localizedName ?? "", "matched": info, "error": "Could not focus element (AX error " + String(r1.rawValue) + ")."])
        }
        exit(0)
    }
    if action == "setvalue" {
        if secure {
            emit(["ok": false, "secure": true, "matched": info, "error": "Refused: cannot set the value of a secure password field."])
            exit(0)
        }
        guard let val = newValue else {
            emit(["ok": false, "error": "value is required for setvalue"])
            exit(0)
        }
        let r = AXUIElementSetAttributeValue(pick, "AXValue" as CFString, val as CFString)
        if r == .success {
            emit(["ok": true, "action": "setvalue", "app": app.localizedName ?? "", "matched": nodeInfo(pick)])
        } else {
            emit(["ok": false, "action": "setvalue", "app": app.localizedName ?? "", "matched": info, "error": "Could not set value (AX error " + String(r.rawValue) + ")."])
        }
        exit(0)
    }
    let pr = AXUIElementPerformAction(pick, "AXPress" as CFString)
    if pr == .success {
        emit(["ok": true, "action": "press", "pressed": true, "app": app.localizedName ?? "", "matched": nodeInfo(pick)])
        exit(0)
    }
    if let f = frameOf(pick), (f["width"] ?? 0) > 1, (f["height"] ?? 0) > 1 {
        emit(["ok": false, "needsClick": true, "app": app.localizedName ?? "", "matched": info, "error": "AXPress not supported on the matched element (AX error " + String(pr.rawValue) + ")."])
    } else {
        emit(["ok": false, "app": app.localizedName ?? "", "matched": info, "error": "AXPress failed (AX error " + String(pr.rawValue) + ") and the element has no clickable frame."])
    }
    exit(0)
}

if mode == "action" { runAction() }
if mode == "tree" {
    let maxNodes = cli.count > 2 ? (Int(cli[2]) ?? 80) : 80
    let appSpec = cli.count > 3 ? cli[3] : ""
    guard let app = findApp(appSpec) else { fputs("app not found: " + appSpec, stderr); exit(4) }
    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(appEl, 1.0)
    treeCap = max(1, min(maxNodes, 600))
    treeCount = 0
    let tree = walkTree(appEl, 0)
    let front = NSWorkspace.shared.frontmostApplication
    emit(["ok": true, "app": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "pid": Int(app.processIdentifier), "frontmost": front?.processIdentifier == app.processIdentifier, "maxNodes": treeCap, "tree": tree])
    exit(0)
}
fputs("unknown mode: " + mode, stderr)
exit(2)
`

let helper: Promise<string> | null = null
export function axBinDir(userData: string): string { return path.join(userData, 'helpers') }
export async function ensureAxHelper(binDir: string): Promise<string> {
  if (!helper) {
    helper = (async () => {
      const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
      const bundled = resPath ? path.join(resPath, 'helpers', 'nimbus-ax') : ''
      if (bundled) {
        try {
          fs.accessSync(bundled, fs.constants.X_OK)
          const current = await new Promise<boolean>((resolve) => {
            execFile(bundled, ['ping'], { timeout: 5000 }, (err, stdout) => {
              if (err) return resolve(false)
              try {
                const v = JSON.parse(String(stdout || '').trim()) as { ok?: boolean; version?: number }
                resolve(v.ok === true && Number(v.version) >= 2)
              } catch { resolve(false) }
            })
          })
          if (current) return bundled
        } catch { /* not bundled or not executable; compile on demand */ }
      }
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
function runAxRaw(binDir: string, args: string[], timeoutMs = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    ensureAxHelper(binDir).then((bin) => {
      execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean }
          const msg = String(stderr || (e.killed ? 'accessibility helper timed out' : err.message)).trim().slice(-400)
          reject(new Error(msg))
        } else resolve(String(stdout || '').trim())
      })
    }, reject)
  })
}
export async function runAxTree(binDir: string, maxNodes: number, app?: string): Promise<string> {
  return runAxRaw(binDir, ['tree', String(maxNodes), app || ''])
}
export async function runAxAction(binDir: string, req: AxActionRequest): Promise<AxActionResult> {
  try {
    const out = await runAxRaw(binDir, ['action', JSON.stringify(req)], 20000)
    const parsed = JSON.parse(out) as AxActionResult
    return parsed && typeof parsed === 'object' ? parsed : { ok: false, error: 'unreadable accessibility helper output' }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}