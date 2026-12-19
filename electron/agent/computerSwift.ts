// Swift CGEvent helper for computer-use tools: source + compile/cache logic (electron-free).
import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import type { ComputerDriver } from './types'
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
func emitJSON(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else { fputs("could not encode JSON\n", stderr); exit(2) }
    print(String(data: data, encoding: .utf8)!)
}

// ---------------------------------------------------------------- session + app state
func screenLocked() -> Bool {
    guard let dict = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    if let locked = dict["CGSSessionScreenIsLocked"] as? Bool, locked { return true }
    if let onConsole = dict["kCGSSessionOnConsoleKey"] as? Bool, !onConsole { return true }
    return false
}
func secureInput() -> Bool { return IsSecureEventInputEnabled() }
func frontApp() -> NSRunningApplication? { return NSWorkspace.shared.frontmostApplication }

// ---------------------------------------------------------------- displays
func activeDisplays() -> [CGDirectDisplayID] {
    var count: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &count)
    if count == 0 { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    CGGetActiveDisplayList(count, &ids, &count)
    return Array(ids.prefix(Int(count)))
}
func displayScale(_ did: CGDirectDisplayID) -> Double {
    let b = CGDisplayBounds(did)
    if let mode = CGDisplayCopyDisplayMode(did) {
        let pw = mode.pixelWidth
        if pw > 0 && b.width > 0 { return max(1.0, Double(pw) / Double(b.width)) }
    }
    if b.width > 0 {
        let pw = CGDisplayPixelsWide(did)
        if pw > 0 { return max(1.0, Double(pw) / Double(b.width)) }
    }
    return 1.0
}
func displayForPoint(_ pt: CGPoint) -> CGDirectDisplayID? {
    for did in activeDisplays() { if CGDisplayBounds(did).contains(pt) { return did } }
    if CGDisplayBounds(CGMainDisplayID()).contains(pt) { return CGMainDisplayID() }
    return nil
}

// ---------------------------------------------------------------- 1Password / password-manager guard
func isPasswordManagerApp(_ app: NSRunningApplication) -> Bool {
    let bid = (app.bundleIdentifier ?? "").lowercased()
    let name = (app.localizedName ?? "").lowercased()
    if bid.hasPrefix("com.1password.") || bid.hasPrefix("com.agilebits.onepassword") { return true }
    if name.contains("1password") { return true }
    return false
}
struct PasswordManagerState { let active: Bool; let running: Bool; let reason: String }
func passwordManagerState() -> PasswordManagerState {
    let running = NSWorkspace.shared.runningApplications.contains { isPasswordManagerApp($0) }
    if let front = frontApp(), isPasswordManagerApp(front) {
        return PasswordManagerState(active: true, running: true, reason: "1Password (" + (front.localizedName ?? "1Password") + ") is the frontmost app")
    }
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
        for w in list {
            let owner = ((w[kCGWindowOwnerName as String] as? String) ?? "")
            let ownerL = owner.lowercased()
            let title = ((w[kCGWindowName as String] as? String) ?? "")
            let titleL = title.lowercased()
            let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
            let pid = pid_t((w[kCGWindowOwnerPID as String] as? Int) ?? 0)
            var pmOwner = ownerL.contains("1password") || ownerL.contains("onepassword")
            if !pmOwner, let app = NSRunningApplication(processIdentifier: pid), isPasswordManagerApp(app) { pmOwner = true }
            if !pmOwner { continue }
            let approvalTitle = titleL.contains("approv") || titleL.contains("authoriz") || titleL.contains("confirm") || titleL.contains("verif") || titleL.contains("unlock") || titleL.contains("sign in")
            if approvalTitle || layer > 0 {
                return PasswordManagerState(active: true, running: true, reason: "1Password approval or overlay window is active" + (title.isEmpty ? "" : " (" + title + ")"))
            }
        }
    }
    return PasswordManagerState(active: false, running: running, reason: "")
}
func ensureNotPasswordManager() {
    let s = passwordManagerState()
    if s.active { fail("Refused: " + s.reason + ". 1Password and password approval prompts are off-limits to computer use; nothing was sent.") }
}

// ---------------------------------------------------------------- focused secure field (Accessibility)
func axAttr(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func axStr(_ el: AXUIElement, _ name: String) -> String {
    guard let v = axAttr(el, name) else { return "" }
    if CFGetTypeID(v) == CFStringGetTypeID() { return v as! String }
    return ""
}
func axBool(_ el: AXUIElement, _ name: String) -> Bool {
    guard let v = axAttr(el, name), CFGetTypeID(v) == CFBooleanGetTypeID() else { return false }
    return CFBooleanGetValue((v as! CFBoolean))
}
func isSecureAxElement(_ el: AXUIElement) -> Bool {
    let role = axStr(el, "AXRole")
    let sub = axStr(el, "AXSubrole")
    if role == "AXSecureTextField" || sub == "AXSecureTextField" { return true }
    if axBool(el, "AXIsSecure") { return true }
    return false
}
func focusedSecureFieldDetail() -> String {
    guard AXIsProcessTrusted() else { return "" }
    let front = frontApp()
    var els: [AXUIElement] = []
    let sys = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(sys, 0.8)
    if let v = axAttr(sys, "AXFocusedUIElement"), CFGetTypeID(v) == AXUIElementGetTypeID() { els.append(v as! AXUIElement) }
    if let app = front {
        let appEl = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(appEl, 0.8)
        if let v = axAttr(appEl, "AXFocusedUIElement"), CFGetTypeID(v) == AXUIElementGetTypeID() { els.append(v as! AXUIElement) }
    }
    for el in els {
        if isSecureAxElement(el) { return "a secure password field is focused in " + (front?.localizedName ?? "the frontmost app") }
    }
    return ""
}
func ensureNoPasswordField() {
    let detail = focusedSecureFieldDetail()
    if !detail.isEmpty { fail("Refused: " + detail + ". Typing or clicking in password fields is blocked; nothing was sent.") }
}

// ---------------------------------------------------------------- windows + topmost hit test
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
func windowList() -> [[String: Any]] {
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { return [] }
    var out: [[String: Any]] = []
    for w in list {
        guard let boundsDict = w[kCGWindowBounds as String] as? [String: Any],
              let b = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else { continue }
        let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
        if layer < 0 { continue }
        let pid = Int((w[kCGWindowOwnerPID as String] as? Int) ?? 0)
        let id = Int((w[kCGWindowNumber as String] as? Int) ?? 0)
        let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""
        let title = (w[kCGWindowName as String] as? String) ?? ""
        out.append([
            "id": id,
            "pid": pid,
            "owner": owner,
            "title": title,
            "layer": layer,
            "bounds": ["x": b.origin.x, "y": b.origin.y, "width": b.size.width, "height": b.size.height]
        ])
        if out.count >= 400 { break }
    }
    return out
}
func currentFrontWindowTitle() -> String {
    guard let front = frontApp() else { return "" }
    for w in windowList() {
        if (w["pid"] as? Int) != Int(front.processIdentifier) { continue }
        if (w["layer"] as? Int) != 0 { continue }
        let t = (w["title"] as? String) ?? ""
        if !t.isEmpty { return t }
    }
    return ""
}

// ---------------------------------------------------------------- guards
func ensureUnlocked() {
    if screenLocked() { fail("Refused: the screen is locked or this session is not on the console.") }
}
func ensureKeyboard() {
    ensureUnlocked()
    ensureNotPasswordManager()
    ensureNoPasswordField()
    if secureInput() { fail("Refused: macOS secure keyboard entry is active (password field or secure input). Nothing was typed.") }
    guard let app = frontApp() else { fail("Refused: no frontmost application.") }
    _ = app
}
func ensurePoint(_ x: Double, _ y: Double, allowSystem: Bool = true) {
    ensureUnlocked()
    ensureNotPasswordManager()
    ensureNoPasswordField()
    let pt = CGPoint(x: x, y: y)
    guard displayForPoint(pt) != nil else { fail("Refused: point (\(Int(x)),\(Int(y))) is outside all active displays.") }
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

// ---------------------------------------------------------------- key parsing
let keycodes: [String: CGKeyCode] = ["a":0,"s":1,"d":2,"f":3,"h":4,"g":5,"z":6,"x":7,"c":8,"v":9,"b":11,"q":12,"w":13,"e":14,"r":15,"y":16,"t":17,"1":18,"2":19,"3":20,"4":21,"6":22,"5":23,"=":24,"9":25,"7":26,"-":27,"8":28,"0":29,"]":30,"o":31,"u":32,"[":33,"i":34,"p":35,"l":37,"j":38,"'":39,"k":40,";":41,"\\":42,",":43,"/":44,"n":45,"m":46,".":47,"return":36,"enter":36,"tab":48,"space":49,"delete":51,"backspace":51,"escape":53,"esc":53,"left":123,"right":124,"down":125,"up":126," ":49,"home":115,"end":119,"pageup":116,"pagedown":121,"forwarddelete":117]
func parseCombo(_ combo: String) -> (CGEventFlags, CGKeyCode) {
    let parts = combo.split(separator: "+").map { $0.lowercased() }
    var flags: CGEventFlags = []
    var keyPart = ""
    var modifierCode: CGKeyCode? = nil
    for p in parts {
        switch p {
        case "cmd", "command": flags.insert(.maskCommand); modifierCode = 55
        case "ctrl", "control": flags.insert(.maskControl); modifierCode = 59
        case "alt", "option": flags.insert(.maskAlternate); modifierCode = 58
        case "shift": flags.insert(.maskShift); modifierCode = 56
        default: keyPart = p
        }
    }
    if keyPart.isEmpty {
        if let mc = modifierCode { return (flags, mc) }
        fail("unknown key: " + combo, 2)
    }
    guard let kc = keycodes[keyPart] ?? keycodes[String(keyPart.first ?? " ")] else { fail("unknown key: " + keyPart, 2) }
    return (flags, kc)
}

// ---------------------------------------------------------------- screen capture (screencapture CLI + optional zoom)
func captureWithCLI(_ scArgs: [String], scale: Double) -> [String: Any] {
    ensureUnlocked()
    ensureNotPasswordManager()
    let tmp = NSTemporaryDirectory() + "nimbus-capture-" + UUID().uuidString + ".png"
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    proc.arguments = ["-x", "-t", "png"] + scArgs + [tmp]
    let errPipe = Pipe()
    proc.standardError = errPipe
    proc.standardOutput = Pipe()
    do { try proc.run() } catch { fail("Screen capture failed: could not start screencapture (" + error.localizedDescription + ").") }
    proc.waitUntilExit()
    if proc.terminationStatus != 0 {
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        let msg = (String(data: errData, encoding: .utf8) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        try? FileManager.default.removeItem(atPath: tmp)
        fail("Screen capture failed (" + (msg.isEmpty ? "screencapture exited \(proc.terminationStatus)" : msg) + "). Grant Screen Recording permission to Nimbus in System Settings.")
    }
    defer { try? FileManager.default.removeItem(atPath: tmp) }
    guard var data = try? Data(contentsOf: URL(fileURLWithPath: tmp)) else { fail("Screen capture produced no image.") }
    var outW = 0
    var outH = 0
    if let img = NSImage(data: data), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) {
        outW = cg.width
        outH = cg.height
        if scale > 1.001 {
            let w = Int(Double(cg.width) * scale)
            let h = Int(Double(cg.height) * scale)
            if w > 0 && h > 0 && w <= 16000 && h <= 16000,
               let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
                ctx.interpolationQuality = .high
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
                if let cg2 = ctx.makeImage() {
                    let rep = NSBitmapImageRep(cgImage: cg2)
                    if let d2 = rep.representation(using: .png, properties: [:]) {
                        data = d2
                        outW = w
                        outH = h
                    }
                }
            }
        }
    }
    return ["mime": "image/png", "data": data.base64EncodedString(), "width": outW, "height": outH, "bytes": data.count]
}

// ---------------------------------------------------------------- app helpers
func appInfo(_ app: NSRunningApplication, frontPid: pid_t?) -> [String: Any] {
    return [
        "name": app.localizedName ?? "",
        "bundleId": app.bundleIdentifier ?? "",
        "pid": Int(app.processIdentifier),
        "frontmost": frontPid != nil && app.processIdentifier == frontPid!,
        "active": app.isActive,
        "regular": app.activationPolicy == .regular,
        "passwordManager": isPasswordManagerApp(app)
    ]
}
func activateApp(_ app: NSRunningApplication) {
    if #available(macOS 14.0, *) {
        _ = app.activate()
    } else {
        _ = app.activate(options: [.activateAllWindows])
    }
}

switch cmd {
case "permissions":
    let ax = AXIsProcessTrusted() ? "granted" : "denied"
    let sr = CGPreflightScreenCaptureAccess() ? "granted" : "denied"
    let front = frontApp()
    let out: [String: Any] = ["accessibility": ax, "screenRecording": sr, "secureInput": secureInput(), "screenLocked": screenLocked(), "frontApp": front?.localizedName ?? "", "displayCount": activeDisplays().count, "version": 2]
    emitJSON(out)

case "preflight":
    let locked = screenLocked()
    let secure = secureInput()
    let front = frontApp()
    let pm = passwordManagerState()
    let pf = focusedSecureFieldDetail()
    let displays = activeDisplays()
    var reasonParts: [String] = []
    if locked { reasonParts.append("the screen is locked or this session is not on the console") }
    if pm.active { reasonParts.append(pm.reason) }
    if !pf.isEmpty { reasonParts.append(pf) }
    if secure { reasonParts.append("macOS secure keyboard entry is active") }
    let blockedReason = reasonParts.joined(separator: "; ")
    let ok = reasonParts.isEmpty
    let out: [String: Any] = [
        "ok": ok,
        "reason": blockedReason,
        "typingBlocked": !reasonParts.isEmpty,
        "typingReason": blockedReason,
        "clickBlocked": !reasonParts.isEmpty,
        "clickReason": blockedReason,
        "screenLocked": locked,
        "secureInput": secure,
        "passwordField": !pf.isEmpty,
        "passwordFieldDetail": pf,
        "passwordManager": pm.active,
        "passwordManagerRunning": pm.running,
        "passwordManagerReason": pm.reason,
        "frontApp": front?.localizedName ?? "",
        "frontBundleId": front?.bundleIdentifier ?? "",
        "frontPid": Int(front?.processIdentifier ?? 0),
        "frontWindowTitle": currentFrontWindowTitle(),
        "displayCount": displays.count,
        "accessibility": AXIsProcessTrusted() ? "granted" : "denied",
        "screenRecording": CGPreflightScreenCaptureAccess() ? "granted" : "denied",
        "version": 2
    ]
    emitJSON(out)

case "frontmost":
    guard let app = frontApp() else { fail("no frontmost app") }
    let out: [String: Any] = ["app": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "pid": Int(app.processIdentifier), "windowTitle": currentFrontWindowTitle()]
    emitJSON(out)

case "screens":
    let ids = activeDisplays()
    let mainId = CGMainDisplayID()
    var arr: [[String: Any]] = []
    for (i, did) in ids.enumerated() {
        let b = CGDisplayBounds(did)
        var pw = 0
        var ph = 0
        if let mode = CGDisplayCopyDisplayMode(did) {
            pw = mode.pixelWidth
            ph = mode.pixelHeight
        }
        if pw <= 0 { pw = CGDisplayPixelsWide(did) }
        if ph <= 0 { ph = CGDisplayPixelsHigh(did) }
        let scale = b.width > 0 ? max(1.0, Double(pw) / Double(b.width)) : 1.0
        arr.append([
            "id": Int(did),
            "index": i,
            "main": did == mainId,
            "active": true,
            "bounds": ["x": b.origin.x, "y": b.origin.y, "width": b.size.width, "height": b.size.height],
            "pixelWidth": pw,
            "pixelHeight": ph,
            "scale": scale
        ])
    }
    emitJSON(["count": ids.count, "mainId": Int(mainId), "displays": arr])

case "windows":
    emitJSON(["windows": windowList()])

case "apps":
    let frontPid = frontApp()?.processIdentifier
    let winList = windowList()
    var winPids = Set<Int>()
    for w in winList { if let p = w["pid"] as? Int { winPids.insert(p) } }
    var seen = Set<pid_t>()
    var arr: [[String: Any]] = []
    for app in NSWorkspace.shared.runningApplications {
        let pid = app.processIdentifier
        if seen.contains(pid) { continue }
        let isRegular = app.activationPolicy == .regular
        if !isRegular && !winPids.contains(Int(pid)) && !isPasswordManagerApp(app) { continue }
        if (app.localizedName ?? "").isEmpty && (app.bundleIdentifier ?? "").isEmpty { continue }
        seen.insert(pid)
        arr.append(appInfo(app, frontPid: frontPid))
    }
    arr.sort { a, b in
        let af = (a["frontmost"] as? Bool) ?? false
        let bf = (b["frontmost"] as? Bool) ?? false
        if af != bf { return af }
        return ((a["name"] as? String) ?? "").localizedCaseInsensitiveCompare((b["name"] as? String) ?? "") == .orderedAscending
    }
    emitJSON(["apps": arr, "frontPid": Int(frontPid ?? 0)])

case "activate":
    ensureUnlocked()
    guard args.count > 2, !args[2].isEmpty else { fail("usage: nimbus-input activate <bundleId|name|pid>", 2) }
    let spec = args[2]
    let specL = spec.lowercased()
    var target: NSRunningApplication? = nil
    if let pid = Int32(spec), pid > 0 { target = NSWorkspace.shared.runningApplications.first(where: { $0.processIdentifier == pid }) }
    if target == nil { target = NSWorkspace.shared.runningApplications.first(where: { ($0.bundleIdentifier ?? "").lowercased() == specL }) }
    if target == nil { target = NSWorkspace.shared.runningApplications.first(where: { ($0.localizedName ?? "").lowercased() == specL }) }
    if target == nil {
        let looksBundle = spec.contains(".") && !spec.contains(" ")
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = looksBundle ? ["-b", spec] : ["-a", spec]
        proc.standardError = Pipe()
        proc.standardOutput = Pipe()
        try? proc.run()
        proc.waitUntilExit()
        if proc.terminationStatus == 0 {
            let deadline = Date().addingTimeInterval(2.5)
            while Date() < deadline && target == nil {
                usleep(100000)
                target = NSWorkspace.shared.runningApplications.first(where: { ($0.bundleIdentifier ?? "").lowercased() == specL || ($0.localizedName ?? "").lowercased() == specL })
            }
        }
    }
    guard let app = target else { fail("Could not find or launch the app: " + spec + ". Use the apps subcommand to list running apps.", 4) }
    if isPasswordManagerApp(app) { fail("Refused: " + (app.localizedName ?? "1Password") + " is a password manager and cannot be controlled by computer use.") }
    let pm = passwordManagerState()
    if pm.active { fail("Refused: " + pm.reason + ". Dismiss the 1Password prompt yourself before changing apps.") }
    if let front = frontApp(), front.processIdentifier == app.processIdentifier {
        emitJSON(["ok": true, "alreadyFrontmost": true, "name": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "pid": Int(app.processIdentifier)])
        exit(0)
    }
    activateApp(app)
    let started = Date()
    let deadline = started.addingTimeInterval(2.2)
    var nudged = false
    while Date() < deadline {
        usleep(80000)
        if let front = frontApp(), front.processIdentifier == app.processIdentifier { break }
        if !nudged && Date().timeIntervalSince(started) > 0.9 { nudged = true; activateApp(app) }
    }
    let front = frontApp()
    if front?.processIdentifier != app.processIdentifier {
        fail("Could not bring " + (app.localizedName ?? spec) + " to the front (frontmost is " + (front?.localizedName ?? "unknown") + ").", 5)
    }
    emitJSON(["ok": true, "alreadyFrontmost": false, "name": app.localizedName ?? "", "bundleId": app.bundleIdentifier ?? "", "pid": Int(app.processIdentifier)])

case "move":
    let x = num(2), y = num(3)
    ensureUnlocked()
    ensureNotPasswordManager()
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

case "mouse-down":
    let x = num(2), y = num(3)
    let buttonName = (args.count > 4 ? args[4] : "left").lowercased()
    let downType: CGEventType = buttonName == "right" ? .rightMouseDown : (buttonName == "middle" || buttonName == "center" ? .otherMouseDown : .leftMouseDown)
    let btn: CGMouseButton = buttonName == "right" ? .right : (buttonName == "middle" || buttonName == "center" ? .center : .left)
    ensurePoint(x, y)
    moveMouse(x, y)
    usleep(50000)
    post(CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: btn))

case "mouse-up":
    let x = num(2), y = num(3)
    let buttonName = (args.count > 4 ? args[4] : "left").lowercased()
    let upType: CGEventType = buttonName == "right" ? .rightMouseUp : (buttonName == "middle" || buttonName == "center" ? .otherMouseUp : .leftMouseUp)
    let btn: CGMouseButton = buttonName == "right" ? .right : (buttonName == "middle" || buttonName == "center" ? .center : .left)
    post(CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: btn))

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
    let parsed = parseCombo(combo)
    if let d = CGEvent(keyboardEventSource: nil, virtualKey: parsed.1, keyDown: true) { d.flags = parsed.0; d.post(tap: .cghidEventTap) }
    usleep(80000)
    if let u = CGEvent(keyboardEventSource: nil, virtualKey: parsed.1, keyDown: false) { u.flags = parsed.0; u.post(tap: .cghidEventTap) }

case "hold":
    ensureKeyboard()
    let combo = args.count > 2 ? args[2] : ""
    if combo.isEmpty { fail("usage: nimbus-input hold <key-or-combo> [ms]", 2) }
    let ms = max(50.0, min(5000.0, args.count > 3 ? (Double(args[3]) ?? 500) : 500))
    let parsed = parseCombo(combo)
    if let d = CGEvent(keyboardEventSource: nil, virtualKey: parsed.1, keyDown: true) { d.flags = parsed.0; d.post(tap: .cghidEventTap) }
    usleep(UInt32(ms * 1000))
    if let u = CGEvent(keyboardEventSource: nil, virtualKey: parsed.1, keyDown: false) { u.flags = parsed.0; u.post(tap: .cghidEventTap) }

case "clipboard-read":
    ensureUnlocked()
    ensureNotPasswordManager()
    let text = NSPasteboard.general.string(forType: .string) ?? ""
    let limit = 200000
    let truncated = text.count > limit
    let outText = truncated ? String(text.prefix(limit)) : text
    emitJSON(["text": outText, "length": text.count, "truncated": truncated])

case "clipboard-write":
    ensureUnlocked()
    ensureNotPasswordManager()
    let text = args.count > 2 ? args[2] : ""
    if text.utf16.count > 200000 { fail("Refused: clipboard text exceeds the 200000-character limit.", 2) }
    let pb = NSPasteboard.general
    pb.clearContents()
    let ok = pb.setString(text, forType: .string)
    emitJSON(["ok": ok, "length": text.count])

case "capture-display":
    let spec = args.count > 2 ? args[2] : "main"
    let zoom = max(1.0, min(4.0, args.count > 3 ? (Double(args[3]) ?? 1) : 1))
    let targetId: CGDirectDisplayID
    if spec == "main" || spec.isEmpty {
        targetId = CGMainDisplayID()
    } else if let n = UInt32(spec), activeDisplays().contains(n) {
        targetId = n
    } else {
        fail("Refused: unknown display id " + spec + ". Use the screens subcommand first.", 2)
    }
    let b = CGDisplayBounds(targetId)
    var out = captureWithCLI(["-R\(Int(b.origin.x)),\(Int(b.origin.y)),\(Int(b.size.width)),\(Int(b.size.height))"], scale: zoom)
    out["x"] = b.origin.x
    out["y"] = b.origin.y
    out["w"] = b.size.width
    out["h"] = b.size.height
    out["displayId"] = Int(targetId)
    out["displayScale"] = displayScale(targetId)
    out["zoom"] = zoom
    out["mime"] = "image/png"
    emitJSON(out)

case "capture-region":
    let x = num(2), y = num(3), w = num(4), h = num(5)
    let zoom = max(1.0, min(4.0, args.count > 6 ? (Double(args[6]) ?? 1) : 1))
    if w <= 0 || h <= 0 { fail("Refused: capture region must have a positive width and height.", 2) }
    if w > 8000 || h > 8000 { fail("Refused: capture region is too large (max 8000x8000 points).", 2) }
    let did = displayForPoint(CGPoint(x: x + w / 2, y: y + h / 2)) ?? CGMainDisplayID()
    var out = captureWithCLI(["-R\(Int(x)),\(Int(y)),\(Int(w)),\(Int(h))"], scale: zoom)
    out["x"] = x
    out["y"] = y
    out["w"] = w
    out["h"] = h
    out["displayScale"] = displayScale(did)
    out["zoom"] = zoom
    out["mime"] = "image/png"
    emitJSON(out)

case "capture-window":
    let wid = Int(args.count > 2 ? args[2] : "0") ?? 0
    let zoom = max(1.0, min(4.0, args.count > 3 ? (Double(args[3]) ?? 1) : 1))
    if wid <= 0 { fail("Refused: a window id from the windows subcommand is required.", 2) }
    var out = captureWithCLI(["-l", String(wid), "-o"], scale: zoom)
    out["windowId"] = wid
    out["zoom"] = zoom
    out["mime"] = "image/png"
    emitJSON(out)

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

// ---------------------------------------------------------------- structured types shared by services + tools
export interface ScreenBounds { x: number; y: number; width: number; height: number }
export interface ScreenInfo {
  id: number
  index: number
  main: boolean
  active: boolean
  bounds: ScreenBounds
  pixelWidth: number
  pixelHeight: number
  scale: number
}
export interface WindowInfo { id: number; pid: number; owner: string; title: string; layer: number; bounds: ScreenBounds }
export interface AppInfo { name: string; bundleId: string; pid: number; frontmost: boolean; active?: boolean; regular?: boolean; passwordManager?: boolean; alreadyFrontmost?: boolean }
export interface CaptureResult {
  mime: string
  data: string
  width?: number
  height?: number
  bytes?: number
  x?: number
  y?: number
  w?: number
  h?: number
  displayScale?: number
  displayId?: number
  zoom?: number
  windowId?: number
}
export interface PreflightInfo {
  ok: boolean
  reason: string
  typingBlocked?: boolean
  typingReason?: string
  clickBlocked?: boolean
  clickReason?: string
  screenLocked: boolean
  secureInput: boolean
  passwordField: boolean
  passwordFieldDetail?: string
  passwordManager: boolean
  passwordManagerRunning?: boolean
  passwordManagerReason?: string
  frontApp: string
  frontBundleId?: string
  frontPid?: number
  frontWindowTitle?: string
  displayCount: number
  accessibility?: string
  screenRecording?: string
}
export interface AxSelector { role?: string; title?: string; description?: string; value?: string; identifier?: string; index?: number }
export interface AxMatchedInfo { role?: string; subrole?: string; title?: string; desc?: string; value?: string; identifier?: string; enabled?: boolean; secure?: boolean; frame?: ScreenBounds }
export interface AxActionRequest { app?: string; action: 'press' | 'focus' | 'setvalue'; match: AxSelector; value?: string }
export interface AxActionResult { ok: boolean; action?: string; pressed?: boolean; needsClick?: boolean; matched?: AxMatchedInfo; app?: string; total?: number; error?: string; secure?: boolean }
export interface AppClickResult { ok: boolean; message: string; matched?: AxMatchedInfo; fallbackClick?: boolean }

/** Optional methods implemented by the Electron computer driver (kept out of electron/agent/types.ts). */
export interface ExtendedComputerDriver extends ComputerDriver {
  preflight?(): Promise<PreflightInfo>
  clipboardRead?(): Promise<string>
  clipboardWrite?(text: string): Promise<void>
  mouseDown?(x: number, y: number, button?: string): Promise<void>
  mouseUp?(x: number, y: number, button?: string): Promise<void>
  holdKey?(keys: string[], ms?: number): Promise<void>
  screens?(): Promise<ScreenInfo[]>
  windows?(): Promise<WindowInfo[]>
  apps?(): Promise<AppInfo[]>
  captureRegion?(x: number, y: number, w: number, h: number, zoom?: number): Promise<CaptureResult>
  captureDisplay?(displayId?: number | 'main', zoom?: number): Promise<CaptureResult>
  captureWindow?(windowId: number, zoom?: number): Promise<CaptureResult>
  appActivate?(spec: string): Promise<AppInfo>
  appAx?(app: string | undefined, maxNodes: number): Promise<string>
  appClick?(app: string | undefined, match: AxSelector): Promise<AppClickResult>
  appType?(app: string | undefined, text: string, match?: AxSelector): Promise<string>
  appKey?(app: string | undefined, keys: string[]): Promise<void>
  appScreenshot?(app: string, opts?: { zoom?: number; windowId?: number }): Promise<CaptureResult & { window?: WindowInfo }>
}

// ---------------------------------------------------------------- coordinate scaling helpers
/** Image pixels of a display capture -> global screen points (CGEvent coordinates). */
export function displayPixelToPoint(display: Pick<ScreenInfo, 'bounds' | 'scale'>, px: number, py: number): { x: number; y: number } {
  const scale = display.scale > 0 ? display.scale : 1
  return { x: display.bounds.x + px / scale, y: display.bounds.y + py / scale }
}
/** Global screen points -> image pixels of a display capture. */
export function displayPointToPixel(display: Pick<ScreenInfo, 'bounds' | 'scale'>, x: number, y: number): { x: number; y: number } {
  const scale = display.scale > 0 ? display.scale : 1
  return { x: (x - display.bounds.x) * scale, y: (y - display.bounds.y) * scale }
}
/** Image pixel inside a region/display capture (with optional zoom) -> global screen point. */
export function capturePixelToPoint(cap: CaptureResult, px: number, py: number): { x: number; y: number } | null {
  if (typeof cap.x !== 'number' || typeof cap.y !== 'number' || !cap.w || typeof cap.displayScale !== 'number') return null
  const zoom = cap.zoom && cap.zoom > 0 ? cap.zoom : 1
  const scale = (cap.displayScale > 0 ? cap.displayScale : 1) * zoom
  return { x: cap.x + px / scale, y: cap.y + py / scale }
}

// ---------------------------------------------------------------- compile / cache
function bundledHelperCandidates(name: string): string[] {
  const out: string[] = []
  try {
    const res = process.resourcesPath
    if (res) out.push(path.join(res, 'helpers', name))
  } catch { /* ignore */ }
  out.push(path.join(__dirname, '../../build/helpers', name))
  return out
}

const bundledProbe = new Map<string, boolean>()
async function isCurrentBundledHelper(bin: string, cwd: string): Promise<boolean> {
  const cached = bundledProbe.get(bin)
  if (cached !== undefined) return cached
  const r = await runHelper(bin, ['permissions'], cwd, 8000)
  let ok = false
  if (r.code === 0) {
    try {
      const v = JSON.parse(r.stdout.trim()) as { version?: number }
      ok = Number(v?.version) >= 2
    } catch { ok = false }
  }
  bundledProbe.set(bin, ok)
  return ok
}

export async function ensureComputerHelper(binDir: string): Promise<ComputerHelper> {
  if (process.platform !== 'darwin') throw new Error('Computer-use input is only supported on macOS.')
  // Prefer a signed helper shipped inside the app bundle; fall back to compiling on machines with Xcode CLT.
  for (const candidate of bundledHelperCandidates('nimbus-input')) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      // Skip stale bundled helpers (e.g. an older build/helpers binary) that lack newer subcommands.
      if (!(await isCurrentBundledHelper(candidate, binDir))) continue
      return { binPath: candidate, run: (args) => runHelper(candidate, args, binDir, 60000) }
    } catch { /* next */ }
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
    execFile(bin, args, { cwd, env: childEnv(), timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}