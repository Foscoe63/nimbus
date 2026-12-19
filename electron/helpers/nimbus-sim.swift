// nimbus-sim: Simulator interaction + Vision OCR helper for Nimbus (macOS).
// Build: swiftc -O -o nimbus-sim electron/helpers/nimbus-sim.swift   (no Info.plist needed)
// Subcommands:
//   help | info | windows [--aspect W:H]
//   tap nx ny [--hold ms]
//   longpress nx ny [holdMs]
//   swipe nx1 ny1 nx2 ny2 [durationMs]
//   scroll nx ny dy
//   pinch nx ny scale
//   type <text> | --text <text> [--method paste|keys]
//   key <name>            (home, lock, volume-up, volume-down, rotate-left, rotate-right,
//                          screenshot, toggle-keyboard, siri, return, escape, tab, space,
//                          delete, up, down, left, right, home-key, end, pageup, pagedown)
//   ocr <image.png> [--fast]
// Common options: --window <title-substring> | --window-id <number> | --pid <pid>
//                 --bounds x,y,w,h   (explicit screen-content rect in global display coords)
//                 --aspect W:H       (screenshot aspect used to fit the device screen in the window)
import Foundation
import AppKit
import CoreGraphics
import ApplicationServices
import Carbon
import Vision

func fail(_ message: String, _ code: Int32 = 3) -> Never {
    fputs(message + "\n", stderr)
    exit(code)
}

func usage() -> String {
    return """
    usage: nimbus-sim <command> [args] [--window title|--window-id n|--bounds x,y,w,h|--aspect W:H]
      info                         JSON: accessibility, screen lock, Simulator windows
      windows                      JSON: Simulator windows with estimated device screen rects
      tap nx ny [--hold ms]        tap at normalized device coords (0..1)
      longpress nx ny [ms]         long press (default 800 ms)
      swipe x1 y1 x2 y2 [ms]       drag between normalized points (default 300 ms)
      scroll nx ny dy              scroll wheel at normalized point (dy in pixels, + = down)
      pinch nx ny scale            pinch zoom (scale > 1 zoom in) via Option-drag
      type <text> [--method paste|keys]
      key <name>                   hardware/keyboard key (home, lock, volume-up, volume-down, return, ...)
      ocr <image.png> [--fast]     Vision OCR -> JSON lines with normalized boxes
    """
}

if CommandLine.arguments.count < 2 { print(usage()); exit(2) }
var opts: [String: String] = [:]
var positional: [String] = []
do {
    var i = 1
    let args = CommandLine.arguments
    if args[1] == "--help" || args[1] == "-h" || args[1] == "help" { print(usage()); exit(0) }
    while i < args.count {
        let a = args[i]
        if a.hasPrefix("--") {
            let key = String(a.dropFirst(2))
            if key == "help" { print(usage()); exit(0) }
            if i + 1 < args.count && !(args[i + 1].hasPrefix("--") && args[i + 1].count > 2) {
                opts[key] = args[i + 1]
                i += 2
            } else {
                opts[key] = "1"
                i += 1
            }
        } else {
            positional.append(a)
            i += 1
        }
    }
}
guard let cmd = positional.first else { print(usage()); exit(2) }

func num(_ idx: Int, _ fallback: Double? = nil, name: String = "number") -> Double {
    guard idx < positional.count, let v = Double(positional[idx]), v.isFinite else {
        if let f = fallback { return f }
        fail("missing or invalid " + name + " (arg " + String(idx + 1) + ")", 2)
    }
    return v
}

func clamp01(_ v: Double) -> Double {
    if !v.isFinite { fail("coordinate is not finite", 2) }
    if v < -0.02 || v > 1.02 { fail("normalized coordinate out of range (0..1): " + String(v), 2) }
    return min(1, max(0, v))
}

func screenLocked() -> Bool {
    guard let dict = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
    if let locked = dict["CGSSessionScreenIsLocked"] as? Bool, locked { return true }
    if let onConsole = dict["kCGSSessionOnConsoleKey"] as? Bool, !onConsole { return true }
    return false
}

func requireAccessibility() {
    if screenLocked() { fail("Refused: the screen is locked or this session is not on the console.", 4) }
    if !AXIsProcessTrusted() {
        fail("Refused: Accessibility permission is required to send input to the iOS Simulator. Grant it in System Settings > Privacy & Security > Accessibility (or run from a trusted terminal).", 4)
    }
}

func secureInput() -> Bool { return IsSecureEventInputEnabled() }

func simulatorApps() -> [NSRunningApplication] {
    var apps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.iphonesimulator")
    if apps.isEmpty {
        apps = NSWorkspace.shared.runningApplications.filter { ($0.localizedName ?? "") == "Simulator" || ($0.bundleIdentifier ?? "") == "com.apple.iphonesimulator" }
    }
    return apps
}

struct SimWin {
    let id: Int
    let pid: pid_t
    let owner: String
    let title: String
    let bounds: CGRect
}

func simulatorWindows() -> [SimWin] {
    let pids = Set(simulatorApps().map { $0.processIdentifier })
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
    var out: [SimWin] = []
    for w in list {
        let owner = (w[kCGWindowOwnerName as String] as? String) ?? ""
        let pid = pid_t((w[kCGWindowOwnerPID as String] as? Int) ?? 0)
        let isSim = pids.contains(pid) || owner == "Simulator" || owner == "Simulator (iOS)"
        if !isSim { continue }
        let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
        if layer != 0 { continue }
        guard let boundsDict = w[kCGWindowBounds as String] as? [String: Any],
              let b = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else { continue }
        if b.width < 120 || b.height < 120 { continue }
        let title = (w[kCGWindowName as String] as? String) ?? ""
        let id = (w[kCGWindowNumber as String] as? Int) ?? 0
        out.append(SimWin(id: id, pid: pid, owner: owner, title: title, bounds: b))
    }
    return out
}

func parseAspect(_ raw: String?) -> Double? {
    guard let r = raw, !r.isEmpty else { return nil }
    let parts = r.split(separator: ":")
    if parts.count == 2, let w = Double(parts[0]), let h = Double(parts[1]), w > 0, h > 0 { return w / h }
    if let v = Double(r), v > 0.1, v < 10 { return v }
    return nil
}

struct RectD: Codable { let x: Double; let y: Double; let width: Double; let height: Double }
func rectD(_ r: CGRect) -> RectD { RectD(x: Double(r.minX), y: Double(r.minY), width: Double(r.width), height: Double(r.height)) }

/// Estimated device-screen content rect for a Simulator window: strip the title bar, then
/// aspect-fit the device screen (screenshot aspect) inside the window body to account for bezel.
func screenRect(for win: SimWin, aspect: Double?) -> CGRect {
    let titleBar: CGFloat = 28
    var content = CGRect(x: win.bounds.minX, y: win.bounds.minY + min(titleBar, win.bounds.height * 0.2), width: win.bounds.width, height: max(1, win.bounds.height - min(titleBar, win.bounds.height * 0.2)))
    if content.width > 8 && content.height > 8 { content = content.insetBy(dx: 2, dy: 2) }
    guard let a = aspect, a > 0.1 else { return content }
    let contentAspect = Double(content.width / content.height)
    var w = content.width
    var h = content.height
    if contentAspect > a { w = content.height * CGFloat(a) } else { h = content.width / CGFloat(a) }
    let x = content.minX + (content.width - w) / 2
    let y = content.minY + (content.height - h) / 2
    return CGRect(x: x, y: y, width: w, height: h)
}

func parseBounds(_ raw: String) -> CGRect? {
    let parts = raw.split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }
    guard parts.count == 4, let x = Double(parts[0]), let y = Double(parts[1]), let w = Double(parts[2]), let h = Double(parts[3]), w > 0, h > 0 else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}

func selectWindow() -> SimWin {
    let wins = simulatorWindows()
    if wins.isEmpty {
        if simulatorApps().isEmpty { fail("Simulator is not running. Open Simulator.app and boot a device first.", 5) }
        fail("No visible Simulator device window found. Open a booted device window in Simulator.app first.", 5)
    }
    if let wid = opts["window-id"], let n = Int(wid) {
        if let w = wins.first(where: { $0.id == n }) { return w }
        fail("No Simulator window with id " + wid, 5)
    }
    if let pidRaw = opts["pid"], let p = Int32(pidRaw) {
        if let w = wins.first(where: { $0.pid == p }) { return w }
        fail("No Simulator window for pid " + pidRaw, 5)
    }
    if let needle = opts["window"], !needle.isEmpty {
        let lower = needle.lowercased()
        let hits = wins.filter { $0.title.lowercased().contains(lower) }
        if let w = hits.first { return w }
        fail("No Simulator window title contains \"" + needle + "\". Windows: " + wins.map { $0.title }.joined(separator: ", "), 5)
    }
    return wins[0]
}

func resolveScreenRect() -> CGRect {
    if let raw = opts["bounds"] {
        guard let b = parseBounds(raw) else { fail("Invalid --bounds (expected x,y,w,h)", 2) }
        return b
    }
    let win = selectWindow()
    return screenRect(for: win, aspect: parseAspect(opts["aspect"]))
}

func activateSimulator() {
    guard let app = simulatorApps().first else { fail("Simulator is not running. Open Simulator.app and boot a device first.", 5) }
    if #available(macOS 14.0, *) {
        app.activate()
    } else {
        app.activate(options: [.activateIgnoringOtherApps])
    }
    usleep(180000)
}

func mapPoint(_ nx: Double, _ ny: Double, _ rect: CGRect) -> CGPoint {
    let x = Double(rect.minX) + clamp01(nx) * Double(rect.width)
    let y = Double(rect.minY) + clamp01(ny) * Double(rect.height)
    return CGPoint(x: x, y: y)
}

let eventSource = CGEventSource(stateID: .hidSystemState)

func postMouse(_ type: CGEventType, _ pt: CGPoint, button: CGMouseButton = .left, flags: CGEventFlags = []) {
    guard let e = CGEvent(mouseEventSource: eventSource, mouseType: type, mouseCursorPosition: pt, mouseButton: button) else { return }
    e.flags = flags
    e.post(tap: .cghidEventTap)
}

func moveMouse(_ pt: CGPoint) {
    postMouse(.mouseMoved, pt)
    usleep(30000)
}

func postKey(_ code: CGKeyCode, flags: CGEventFlags = [], down: Bool) {
    guard let e = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: down) else { return }
    e.flags = flags
    e.post(tap: .cghidEventTap)
}

func pressCombo(_ code: CGKeyCode, flags: CGEventFlags) {
    let down = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: true)
    down?.flags = flags
    down?.post(tap: .cghidEventTap)
    usleep(50000)
    let up = CGEvent(keyboardEventSource: eventSource, virtualKey: code, keyDown: false)
    up?.flags = flags
    up?.post(tap: .cghidEventTap)
    usleep(30000)
}

func tapAt(_ pt: CGPoint, holdMs: Double) {
    moveMouse(pt)
    postMouse(.leftMouseDown, pt)
    let hold = max(0, min(holdMs, 10000))
    if hold > 0 { usleep(useconds_t(hold * 1000)) } else { usleep(40000) }
    postMouse(.leftMouseUp, pt)
}

func dragFrom(_ a: CGPoint, _ b: CGPoint, durationMs: Double) {
    let duration = max(60, min(durationMs, 8000))
    moveMouse(a)
    postMouse(.leftMouseDown, a)
    let steps = max(8, min(90, Int(duration / 12)))
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: a.x + (b.x - a.x) * CGFloat(t), y: a.y + (b.y - a.y) * CGFloat(t))
        postMouse(.leftMouseDragged, p)
        usleep(useconds_t((duration * 1000) / Double(steps)))
    }
    postMouse(.leftMouseUp, b)
}

func typeViaKeys(_ text: String) {
    let units = Array(text.utf16)
    if units.isEmpty { return }
    var idx = 0
    while idx < units.count {
        let end = min(units.count, idx + 16)
        let chunk = Array(units[idx..<end])
        let down = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: true)
        down?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
        down?.post(tap: .cghidEventTap)
        let up = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: false)
        up?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
        up?.post(tap: .cghidEventTap)
        usleep(12000)
        idx = end
    }
}

func typeViaPaste(_ text: String) {
    let pb = NSPasteboard.general
    let previous = pb.string(forType: .string)
    pb.clearContents()
    pb.setString(text, forType: .string)
    usleep(60000)
    pressCombo(9, flags: .maskCommand)
    usleep(320000)
    if let prev = previous {
        pb.clearContents()
        pb.setString(prev, forType: .string)
    } else {
        pb.clearContents()
    }
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    var value: AnyObject?
    if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &value) == .success, let arr = value as? [AXUIElement] {
        return arr
    }
    return []
}

func axTitle(_ el: AXUIElement) -> String {
    var value: AnyObject?
    if AXUIElementCopyAttributeValue(el, kAXTitleAttribute as CFString, &value) == .success, let s = value as? String { return s }
    return ""
}

func axRole(_ el: AXUIElement) -> String {
    var value: AnyObject?
    if AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &value) == .success, let s = value as? String { return s }
    return ""
}

func pressMenuItem(pid: pid_t, menuTitles: [String], itemTitles: [String]) -> Bool {
    let appEl = AXUIElementCreateApplication(pid)
    var barRef: AnyObject?
    guard AXUIElementCopyAttributeValue(appEl, kAXMenuBarAttribute as CFString, &barRef) == .success, let bar = barRef else { return false }
    let barEl = bar as! AXUIElement
    let wantMenus = menuTitles.map { $0.lowercased() }
    let wantItems = itemTitles.map { $0.lowercased() }
    func findItem(_ el: AXUIElement, depth: Int, inTargetMenu: Bool) -> AXUIElement? {
        if depth > 5 { return nil }
        let role = axRole(el)
        let title = axTitle(el).trimmingCharacters(in: .whitespaces).lowercased()
        if role == "AXMenuItem" && wantItems.contains(title) { return el }
        for c in axChildren(el) {
            let cRole = axRole(c)
            let cTitle = axTitle(c).trimmingCharacters(in: .whitespaces).lowercased()
            if role == "AXMenuBarItem" || role == "AXMenuBar" {
                if cRole == "AXMenu" { continue }
            }
            if cRole == "AXMenu" {
                // only descend into the requested menu bar item's menu
                if wantMenus.contains(title) || inTargetMenu {
                    if let hit = findItem(c, depth: depth + 1, inTargetMenu: true) { return hit }
                }
                continue
            }
            if cRole == "AXMenuBarItem" && !wantMenus.contains(cTitle) { continue }
            if let hit = findItem(c, depth: depth + 1, inTargetMenu: inTargetMenu) { return hit }
        }
        return nil
    }
    for top in axChildren(barEl) {
        let topTitle = axTitle(top).trimmingCharacters(in: .whitespaces).lowercased()
        if !wantMenus.contains(topTitle) { continue }
        for c in axChildren(top) where axRole(c) == "AXMenu" {
            if let item = findItem(c, depth: 0, inTargetMenu: true) {
                let r = AXUIElementPerformAction(item, kAXPressAction as CFString)
                return r == .success
            }
        }
    }
    return false
}

func jsonPrint(_ obj: Any) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []), let s = String(data: data, encoding: .utf8) else {
        fail("failed to encode JSON", 1)
    }
    print(s)
}

switch cmd {
case "info":
    let wins = simulatorWindows()
    var jw: [[String: Any]] = []
    for w in wins {
        jw.append(["id": w.id, "pid": Int(w.pid), "owner": w.owner, "title": w.title, "bounds": ["x": Double(w.bounds.minX), "y": Double(w.bounds.minY), "width": Double(w.bounds.width), "height": Double(w.bounds.height)]])
    }
    jsonPrint([
        "accessibility": AXIsProcessTrusted(),
        "screenLocked": screenLocked(),
        "secureInput": secureInput(),
        "simulatorRunning": !simulatorApps().isEmpty,
        "windows": jw
    ])
case "windows":
    activateSimulator()
    usleep(80000)
    let aspect = parseAspect(opts["aspect"])
    let wins = simulatorWindows()
    let front = simulatorApps().first?.processIdentifier ?? -1
    var out: [[String: Any]] = []
    for w in wins {
        let sr = screenRect(for: w, aspect: aspect)
        out.append([
            "id": w.id, "pid": Int(w.pid), "owner": w.owner, "title": w.title,
            "frontmost": w.pid == front,
            "bounds": ["x": Double(w.bounds.minX), "y": Double(w.bounds.minY), "width": Double(w.bounds.width), "height": Double(w.bounds.height)],
            "screen": ["x": Double(sr.minX), "y": Double(sr.minY), "width": Double(sr.width), "height": Double(sr.height)]
        ])
    }
    jsonPrint(["accessibility": AXIsProcessTrusted(), "simulatorRunning": !simulatorApps().isEmpty, "windows": out])

case "tap":
    requireAccessibility()
    let nx = num(1, name: "nx"), ny = num(2, name: "ny")
    let hold = Double(opts["hold"] ?? "") ?? 0
    activateSimulator()
    let rect = resolveScreenRect()
    tapAt(mapPoint(nx, ny, rect), holdMs: hold)
    print("OK tap \(nx),\(ny)")

case "longpress":
    requireAccessibility()
    let nx = num(1, name: "nx"), ny = num(2, name: "ny")
    let hold = positional.count > 3 ? num(3, 800, name: "holdMs") : 800
    activateSimulator()
    let rect = resolveScreenRect()
    tapAt(mapPoint(nx, ny, rect), holdMs: hold)
    print("OK longpress \(nx),\(ny) \(Int(hold))ms")

case "swipe":
    requireAccessibility()
    let x1 = num(1, name: "nx1"), y1 = num(2, name: "ny1"), x2 = num(3, name: "nx2"), y2 = num(4, name: "ny2")
    let ms = positional.count > 5 ? num(5, 300, name: "durationMs") : 300
    activateSimulator()
    let rect = resolveScreenRect()
    dragFrom(mapPoint(x1, y1, rect), mapPoint(x2, y2, rect), durationMs: ms)
    print("OK swipe \(x1),\(y1) -> \(x2),\(y2)")

case "scroll":
    requireAccessibility()
    let nx = num(1, name: "nx"), ny = num(2, name: "ny"), dy = num(3, name: "dy")
    activateSimulator()
    let rect = resolveScreenRect()
    let pt = mapPoint(nx, ny, rect)
    moveMouse(pt)
    let steps = 6
    let per = Int32(dy / Double(steps))
    for _ in 0..<steps {
        if let e = CGEvent(scrollWheelEvent2Source: eventSource, units: .pixel, wheelCount: 1, wheel1: per, wheel2: 0, wheel3: 0) {
            e.flags = []
            e.post(tap: .cghidEventTap)
        }
        usleep(18000)
    }
    print("OK scroll \(nx),\(ny) dy=\(Int(dy))")

case "pinch":
    requireAccessibility()
    let nx = num(1, name: "nx"), ny = num(2, name: "ny"), scale = num(3, name: "scale")
    if scale <= 0.05 || scale > 20 { fail("scale must be between 0.05 and 20", 2) }
    activateSimulator()
    let rect = resolveScreenRect()
    let center = mapPoint(nx, ny, rect)
    let span = max(18, min(120, Double(rect.width) * 0.18))
    let half = span * min(3, max(0.2, abs(log2(scale)))) / 2
    let left = CGPoint(x: center.x - CGFloat(half), y: center.y)
    let right = CGPoint(x: center.x + CGFloat(half), y: center.y)
    let start = scale >= 1 ? left : right
    let end = scale >= 1 ? right : left
    // Simulator pinch = Option-drag.
    postKey(58, flags: .maskAlternate, down: true)
    usleep(60000)
    moveMouse(start)
    postMouse(.leftMouseDown, start, flags: .maskAlternate)
    let steps = 24
    for i in 1...steps {
        let t = CGFloat(i) / CGFloat(steps)
        let p = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
        postMouse(.leftMouseDragged, p, flags: .maskAlternate)
        usleep(12000)
    }
    postMouse(.leftMouseUp, end, flags: .maskAlternate)
    usleep(60000)
    postKey(58, flags: .maskAlternate, down: false)
    print("OK pinch \(nx),\(ny) scale=\(scale)")

case "type":
    requireAccessibility()
    if secureInput() { fail("Refused: macOS secure keyboard entry is active. Nothing was typed.", 5) }
    let text = opts["text"] ?? (positional.count > 1 ? positional[1] : "")
    if text.isEmpty { fail("type needs text (positional or --text)", 2) }
    activateSimulator()
    let method = (opts["method"] ?? "paste").lowercased()
    if method == "keys" { typeViaKeys(text) } else { typeViaPaste(text) }
    print("OK type \(text.count) chars")

case "key":
    requireAccessibility()
    guard positional.count > 1 else { fail("key needs a key name", 2) }
    let rawName = positional[1].lowercased()
    activateSimulator()
    let keycodes: [String: CGKeyCode] = [
        "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51,
        "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
        "home-key": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117
    ]
    if let kc = keycodes[rawName] {
        pressCombo(kc, flags: [])
        print("OK key \(rawName)")
        break
    }
    let win = selectWindow()
    let pid = win.pid
    // Hardware buttons: try Simulator's Device menu first (works regardless of shortcuts), then fall back to shortcuts.
    var menuItem: [String] = []
    var shortcut: (CGKeyCode, CGEventFlags)? = nil
    switch rawName {
    case "home", "home-button": menuItem = ["Home"]; shortcut = (4, [.maskCommand, .maskShift])
    case "lock", "power", "lock-button": menuItem = ["Lock"]; shortcut = (37, [.maskCommand])
    case "volume-up", "volumeup": menuItem = ["Volume Up"]
    case "volume-down", "volumedown": menuItem = ["Volume Down"]
    case "rotate-left": menuItem = ["Rotate Left"]; shortcut = (123, [.maskCommand])
    case "rotate-right": menuItem = ["Rotate Right"]; shortcut = (124, [.maskCommand])
    case "screenshot", "trigger-screenshot": menuItem = ["Trigger Screenshot", "Screenshot"]; shortcut = (1, [.maskCommand])
    case "toggle-keyboard", "keyboard": menuItem = ["Toggle Software Keyboard"]; shortcut = (40, [.maskCommand])
    case "siri": menuItem = ["Siri"]
    case "shake": menuItem = ["Shake"]
    case "apple-pay", "applepay": menuItem = ["Apple Pay"]
    default: fail("unknown key: " + rawName + " (try home, lock, volume-up, volume-down, rotate-left, rotate-right, screenshot, toggle-keyboard, siri, return, escape, tab, space, delete, up, down, left, right)", 2)
    }
    if pressMenuItem(pid: pid, menuTitles: ["Device", "I/O", "Hardware"], itemTitles: menuItem) {
        print("OK key \(rawName) (menu)")
    } else if let sc = shortcut {
        pressCombo(sc.0, flags: sc.1)
        print("OK key \(rawName) (shortcut)")
    } else {
        fail("Could not trigger \(rawName): menu item not found and no shortcut fallback (grant Accessibility permission to Nimbus/terminal).", 5)
    }

case "ocr":
    guard positional.count > 1 else { fail("ocr needs an image path", 2) }
    let imagePath = positional[1]
    guard let img = NSImage(contentsOfFile: imagePath), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        fail("cannot open image: " + imagePath, 2)
    }
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = opts["fast"] != nil ? .fast : .accurate
    req.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    do { try handler.perform([req]) } catch { fail("Vision OCR failed: " + error.localizedDescription, 1) }
    var lines: [[String: Any]] = []
    for obs in (req.results ?? []) {
        guard let cand = obs.topCandidates(1).first else { continue }
        let b = obs.boundingBox
        let text = cand.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        lines.append([
            "text": text,
            "confidence": Double(cand.confidence),
            "x": Double(b.minX),
            "y": 1.0 - Double(b.maxY),
            "w": Double(b.width),
            "h": Double(b.height)
        ])
    }
    jsonPrint(["width": Int(cg.width), "height": Int(cg.height), "lines": lines])

default:
    fputs("unknown command: " + cmd + "\n\n" + usage() + "\n", stderr)
    exit(2)
}
