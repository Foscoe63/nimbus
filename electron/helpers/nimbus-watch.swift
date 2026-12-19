import Foundation
import AppKit
import CoreGraphics
import ApplicationServices
import Carbon

// Nimbus watch-record event helper: emits newline-delimited JSON events to stdout.
// Event kinds: click, drag, move, key, app, window, secure, error, status.
// Timestamps (t) are epoch milliseconds. Never records characters while secure input is enabled.

func nowMs() -> Int { Int(Date().timeIntervalSince1970 * 1000) }

let emitQueue = DispatchQueue(label: "app.nimbus.watch.emit")
func emit(_ obj: [String: Any]) {
    emitQueue.sync {
        if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
           let line = String(data: data, encoding: .utf8) {
            print(line)
            fflush(stdout)
        }
    }
}

func fail(_ code: String, _ message: String, _ exitCode: Int32) -> Never {
    emit(["t": nowMs(), "type": "error", "code": code, "message": message])
    fputs(message + "\n", stderr)
    fflush(stderr)
    exit(exitCode)
}

signal(SIGPIPE, SIG_IGN)

guard AXIsProcessTrusted() else {
    fail("no-accessibility", "Accessibility permission is required to record clicks and keystrokes. Enable Nimbus in System Settings → Privacy & Security → Accessibility.", 3)
}

func modifierNames(_ flags: CGEventFlags) -> [String] {
    var out: [String] = []
    if flags.contains(.maskCommand) { out.append("cmd") }
    if flags.contains(.maskShift) { out.append("shift") }
    if flags.contains(.maskAlternate) { out.append("alt") }
    if flags.contains(.maskControl) { out.append("ctrl") }
    if flags.contains(.maskSecondaryFn) { out.append("fn") }
    return out
}

func hasShortcutModifier(_ flags: CGEventFlags) -> Bool {
    return flags.contains(.maskCommand) || flags.contains(.maskControl) || flags.contains(.maskAlternate) || flags.contains(.maskSecondaryFn)
}

func keyName(_ code: Int, _ chars: String?) -> String {
    switch code {
    case 36: return "Return"
    case 48: return "Tab"
    case 49: return "Space"
    case 51: return "Delete"
    case 53: return "Escape"
    case 117: return "Forward Delete"
    case 123: return "Left"
    case 124: return "Right"
    case 125: return "Down"
    case 126: return "Up"
    case 115: return "Home"
    case 119: return "End"
    case 116: return "Page Up"
    case 121: return "Page Down"
    case 122: return "F1"
    case 120: return "F2"
    case 99: return "F3"
    case 118: return "F4"
    case 96: return "F5"
    case 97: return "F6"
    case 98: return "F7"
    case 100: return "F8"
    case 101: return "F9"
    case 109: return "F10"
    case 103: return "F11"
    case 111: return "F12"
    default: break
    }
    if let c = chars, let first = c.first, first.isLetter || first.isNumber || first.isPunctuation || first.isSymbol {
        return String(first).uppercased()
    }
    return "Key\(code)"
}

func keyCharacters(_ event: CGEvent) -> String? {
    var length = 0
    var buffer = [UniChar](repeating: 0, count: 16)
    event.keyboardGetUnicodeString(maxStringLength: 16, actualStringLength: &length, unicodeString: &buffer)
    guard length > 0 else { return nil }
    let raw = String(utf16CodeUnits: buffer, count: length)
    guard !raw.isEmpty else { return nil }
    // Plain typing only: printable characters (no control codes such as Return/Delete).
    for scalar in raw.unicodeScalars {
        if scalar.value < 32 || scalar.value == 127 || scalar.value == 0xFFFC { return nil }
    }
    return raw
}

func frontWindowTitle(_ pid: pid_t) -> String {
    let appEl = AXUIElementCreateApplication(pid)
    var winRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &winRef) == .success, let win = winRef else { return "" }
    var titleRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(win as! AXUIElement, kAXTitleAttribute as CFString, &titleRef) == .success, let title = titleRef as? String else { return "" }
    return title
}

final class WatchState {
    var tap: CFMachPort?
    var lastMoveAt = 0.0
    var downPoint: CGPoint?
    var downAt = 0.0
    var downButton = "left"
    var lastSecure = false
    var lastApp = ""
    var lastBundle = ""
    var lastWindow = ""
}
let st = WatchState()

func checkSecure(_ t: Int) -> Bool {
    let secure = IsSecureEventInputEnabled()
    if secure != st.lastSecure {
        st.lastSecure = secure
        emit(["t": t, "type": "secure", "active": secure])
    }
    return secure
}

func buttonName(_ type: CGEventType) -> String {
    switch type {
    case .leftMouseDown, .leftMouseUp: return "left"
    case .rightMouseDown, .rightMouseUp: return "right"
    default: return "middle"
    }
}

let mask: CGEventMask =
    (1 << CGEventType.leftMouseDown.rawValue) |
    (1 << CGEventType.leftMouseUp.rawValue) |
    (1 << CGEventType.rightMouseDown.rawValue) |
    (1 << CGEventType.rightMouseUp.rawValue) |
    (1 << CGEventType.otherMouseDown.rawValue) |
    (1 << CGEventType.otherMouseUp.rawValue) |
    (1 << CGEventType.mouseMoved.rawValue) |
    (1 << CGEventType.keyDown.rawValue)

guard let tap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .listenOnly,
    eventsOfInterest: mask,
    callback: { _, type, event, refcon in
        guard let refcon = refcon else { return Unmanaged.passUnretained(event) }
        let state = Unmanaged<WatchState>.fromOpaque(refcon).takeUnretainedValue()
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tp = state.tap { CGEvent.tapEnable(tap: tp, enable: true) }
            return Unmanaged.passUnretained(event)
        }
        let t = nowMs()
        let secure = checkSecure(t)
        switch type {
        case .leftMouseDown, .rightMouseDown, .otherMouseDown:
            state.downPoint = event.location
            state.downAt = CFAbsoluteTimeGetCurrent()
            state.downButton = buttonName(type)
        case .leftMouseUp, .rightMouseUp, .otherMouseUp:
            if let down = state.downPoint {
                let up = event.location
                let dx = up.x - down.x
                let dy = up.y - down.y
                let dist = (dx * dx + dy * dy).squareRoot()
                let durMs = Int(max(0, (CFAbsoluteTimeGetCurrent() - state.downAt) * 1000))
                if dist >= 4.0 {
                    emit(["t": t, "type": "drag", "x": Int(down.x.rounded()), "y": Int(down.y.rounded()), "toX": Int(up.x.rounded()), "toY": Int(up.y.rounded()), "button": state.downButton, "durationMs": durMs])
                } else {
                    emit(["t": t, "type": "click", "x": Int(up.x.rounded()), "y": Int(up.y.rounded()), "button": state.downButton])
                }
            }
            state.downPoint = nil
        case .mouseMoved:
            let now = CFAbsoluteTimeGetCurrent()
            if now - state.lastMoveAt >= 0.3 {
                state.lastMoveAt = now
                let p = event.location
                emit(["t": t, "type": "move", "x": Int(p.x.rounded()), "y": Int(p.y.rounded())])
            }
        case .keyDown:
            if !secure {
                let repeatFlag = event.getIntegerValueField(.keyboardEventAutorepeat)
                if repeatFlag == 0 {
                    let code = Int(event.getIntegerValueField(.keyboardEventKeycode))
                    let flags = event.flags
                    let mods = modifierNames(flags)
                    var obj: [String: Any] = ["t": t, "type": "key", "keyCode": code, "modifiers": mods]
                    var chars: String? = nil
                    if !hasShortcutModifier(flags) { chars = keyCharacters(event) }
                    obj["key"] = keyName(code, chars)
                    if let c = chars { obj["characters"] = c }
                    emit(obj)
                }
            }
        default:
            break
        }
        return Unmanaged.passUnretained(event)
    },
    userInfo: Unmanaged.passUnretained(st).toOpaque()
) else {
    fail("event-tap", "Could not create the input event tap. Grant Accessibility permission to Nimbus and try again.", 4)
}
st.tap = tap

let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)

// ---- app / window focus tracking ----
func pollWindow(force: Bool) {
    guard let app = NSWorkspace.shared.frontmostApplication else { return }
    let name = app.localizedName ?? ""
    let bundle = app.bundleIdentifier ?? ""
    var changed = false
    if force || name != st.lastApp || bundle != st.lastBundle {
        st.lastApp = name
        st.lastBundle = bundle
        changed = true
        emit(["t": nowMs(), "type": "app", "app": name, "bundleId": bundle])
    }
    let title = frontWindowTitle(app.processIdentifier)
    if changed || title != st.lastWindow {
        st.lastWindow = title
        emit(["t": nowMs(), "type": "window", "app": name, "window": title])
    }
}

pollWindow(force: true)
let appObserver = NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.didActivateApplicationNotification,
    object: nil,
    queue: .main
) { _ in
    pollWindow(force: true)
}

var windowTimer: Timer?
windowTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
    pollWindow(force: false)
    _ = checkSecure(nowMs())
}
if let wt = windowTimer { RunLoop.main.add(wt, forMode: .common) }

emit(["t": nowMs(), "type": "status", "state": "ready"])
_ = appObserver
RunLoop.main.run()
