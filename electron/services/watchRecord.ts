// Screen watch-record -> timeline (frames + OCR + clicks/keys/app changes/voice) -> review -> reusable skill.
// Sessions live under userData/watch-recordings/<id>/ (frames/, events.jsonl, session.json).
import { app, desktopCapturer, screen, shell, systemPreferences } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile, spawn, type ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { createSkillFile } from '../agent/skills'
import {
  applyWatchPatch, buildSkillMarkdown, clampTrim, defaultSkillDescription, defaultSkillName,
  normalizeHelperEvent, normalizeWatchEvent, summarizeSession, validateWatchPatch,
  type WatchEvent, type WatchFrame, type WatchPatch, type WatchRecordingSummary, type WatchSession, type WatchTrim
} from '../../shared/watchTimeline'
import { startLiveNarration, type LiveNarrationHandle, type NarrationStatus } from './voice'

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

function bundledHelper(name: string): string | null {
  const candidates: string[] = []
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resPath) candidates.push(path.join(resPath, 'helpers', name))
  try { candidates.push(path.join(app.getAppPath(), 'build', 'helpers', name)) } catch { /* app not ready */ }
  candidates.push(path.join(path.dirname(path.dirname(path.dirname(path.dirname(__filename)))), 'build', 'helpers', name))
  for (const c of candidates) {
    try { if (c && fs.existsSync(c)) return c } catch { /* next */ }
  }
  return null
}

async function ensureOcr(): Promise<string> {
  if (ocrBin && fs.existsSync(ocrBin)) return ocrBin
  const bundled = bundledHelper('nimbus-ocr')
  if (bundled) { ocrBin = bundled; return bundled }
  const dir = path.join(os.tmpdir(), 'nimbus-helpers'); fs.mkdirSync(dir, { recursive: true })
  const bin = path.join(dir, 'nimbus-ocr'); const src = path.join(dir, 'nimbus-ocr.swift'); const hf = path.join(dir, 'nimbus-ocr.hash')
  const hash = createHash('sha256').update(OCR_SWIFT).digest('hex').slice(0, 16)
  let cached = ''; try { cached = fs.readFileSync(hf, 'utf8').trim() } catch { /* none */ }
  if (cached !== hash || !fs.existsSync(bin)) {
    fs.writeFileSync(src, OCR_SWIFT, 'utf8')
    await new Promise<void>((resolve, reject) => execFile('swiftc', ['-O', '-o', bin, src], { timeout: 300000 }, (e, _o, se) => e ? reject(new Error(String(se || e.message).slice(-300))) : resolve()))
    try { fs.chmodSync(bin, 0o755); fs.writeFileSync(hf, hash) } catch { /* ignore */ }
  }
  ocrBin = bin; return bin
}

function ocrImage(bin: string, file: string): Promise<string[]> {
  return new Promise((resolve) => execFile(bin, [file], { timeout: 20000, maxBuffer: 1024 * 1024 }, (_e, stdout) => resolve(String(stdout || '').split('\n').map((x) => x.trim()).filter(Boolean))))
}

// ---- native input/all-event helper (same source as electron/helpers/nimbus-watch.swift) ----
const WATCH_SWIFT = String.raw`import Foundation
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
`
let watchBin: string | null = null
async function ensureWatchHelper(): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('Input capture is only supported on macOS.')
  if (watchBin && fs.existsSync(watchBin)) return watchBin
  const bundled = bundledHelper('nimbus-watch')
  if (bundled) { watchBin = bundled; return bundled }
  const dir = path.join(os.tmpdir(), 'nimbus-helpers'); fs.mkdirSync(dir, { recursive: true })
  const bin = path.join(dir, 'nimbus-watch'); const src = path.join(dir, 'nimbus-watch.swift'); const hf = path.join(dir, 'nimbus-watch.hash')
  const hash = createHash('sha256').update(WATCH_SWIFT).digest('hex').slice(0, 16)
  let cached = ''; try { cached = fs.readFileSync(hf, 'utf8').trim() } catch { /* none */ }
  if (cached !== hash || !fs.existsSync(bin)) {
    fs.writeFileSync(src, WATCH_SWIFT, 'utf8')
    await new Promise<void>((resolve, reject) => execFile('swiftc', ['-O', '-o', bin, src], { timeout: 300000 }, (e, _o, se) => e ? reject(new Error(String(se || e.message).slice(-300))) : resolve()))
    try { fs.chmodSync(bin, 0o755); fs.writeFileSync(hf, hash) } catch { /* ignore */ }
  }
  watchBin = bin; return bin
}

export interface WatchStartOptions {
  title?: string
  description?: string
  frameIntervalMs?: number
  captureInput?: boolean
  captureKeys?: boolean
  captureMoves?: boolean
  narration?: boolean
  language?: string
}

export interface WatchState {
  recording: boolean
  frames: number
  startedAt: number
  dir: string
  id: string
  events: number
  elapsedMs: number
  helperStatus: { state: 'idle' | 'running' | 'unavailable' | 'error' | 'stopped'; error?: string; code?: string }
  narrationStatus: NarrationStatus
  secureInput: boolean
  errors: string[]
}

export interface WatchStopResult {
  id: string
  frames: number
  events: number
  skill?: string
  file?: string
  session?: WatchSession
  error?: string
}

export interface WatchPermissions {
  platform: string
  screenRecording: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
  accessibility: 'granted' | 'denied' | 'unknown'
  microphone: string
  speechRecognition: string
  watchHelper: { bundled: boolean; swiftc: boolean }
}

interface ActiveRecording {
  session: WatchSession
  dir: string
  framesDir: string
  eventsFile: string
  eventSeq: number
  currentApp?: string
  helper: ChildProcess | null
  helperStatus: WatchState['helperStatus']
  narration: LiveNarrationHandle | null
  narrationStatus: NarrationStatus
  secureActive: boolean
  timer: ReturnType<typeof setInterval> | null
  captureMoves: boolean
  captureKeys: boolean
  stopped: boolean
}

let active: ActiveRecording | null = null
let lastState: WatchState = {
  recording: false, frames: 0, startedAt: 0, dir: '', id: '', events: 0, elapsedMs: 0,
  helperStatus: { state: 'idle' }, narrationStatus: { state: 'idle' }, secureInput: false, errors: []
}

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/
function assertId(id: string): string {
  const s = String(id || '')
  if (!ID_RE.test(s)) throw new Error('Invalid recording id.')
  return s
}
function recordingsRoot(): string {
  const root = path.join(app.getPath('userData'), 'watch-recordings')
  fs.mkdirSync(root, { recursive: true })
  return root
}
function recordingDir(id: string): string { return path.join(recordingsRoot(), assertId(id)) }
function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}
function writeSessionMeta(a: { session: WatchSession; dir: string }): void {
  const meta: WatchSession = { ...a.session, events: [], helperStatus: a.session.helperStatus, narrationStatus: a.session.narrationStatus }
  try { writeJsonAtomic(path.join(a.dir, 'session.json'), meta) } catch { /* best effort */ }
}
function writeEventsFile(file: string, events: WatchEvent[]): void {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''), 'utf8')
  fs.renameSync(tmp, file)
}
function readEventsFile(file: string): WatchEvent[] {
  let raw = ''
  try { raw = fs.readFileSync(file, 'utf8') } catch { return [] }
  const out: WatchEvent[] = []
  for (const line of raw.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const obj = JSON.parse(s) as Record<string, unknown>
      const ev = normalizeWatchEvent(obj)
      if (ev) out.push(ev)
    } catch { /* skip corrupt line */ }
  }
  out.sort((a, b) => a.t - b.t)
  return out
}

function readMetaSession(id: string, includeEvents: boolean): WatchSession | null {
  const dir = recordingDir(id)
  let raw: string
  try { raw = fs.readFileSync(path.join(dir, 'session.json'), 'utf8') } catch { return null }
  let meta: Partial<WatchSession>
  try { meta = JSON.parse(raw) as Partial<WatchSession> } catch { return null }
  const startedAt = typeof meta.startedAt === 'number' && Number.isFinite(meta.startedAt) ? meta.startedAt : Date.now()
  const frames: WatchFrame[] = Array.isArray(meta.frames) ? meta.frames.filter((f) => f && typeof f === 'object' && typeof (f as WatchFrame).file === 'string').map((f) => ({
    file: String(f.file),
    t: typeof f.t === 'number' && Number.isFinite(f.t) ? Math.max(0, Math.round(f.t)) : 0,
    ocr: Array.isArray(f.ocr) ? f.ocr.map(String) : undefined
  })) : []
  const events = includeEvents ? readEventsFile(path.join(dir, 'events.jsonl')) : []
  const endedAt = typeof meta.endedAt === 'number' && Number.isFinite(meta.endedAt) ? meta.endedAt : null
  let durationMs = typeof meta.durationMs === 'number' && Number.isFinite(meta.durationMs) && meta.durationMs > 0 ? Math.round(meta.durationMs) : (endedAt ? Math.max(0, endedAt - startedAt) : 0)
  if (!durationMs) {
    const maxFrame = frames.reduce((m, f) => Math.max(m, f.t), 0)
    let maxEvent = 0
    if (includeEvents) maxEvent = events.reduce((m, e) => Math.max(m, e.t), 0)
    if (maxFrame > 0 || maxEvent > 0) durationMs = Math.max(maxFrame, maxEvent)
  }
  const stamp = new Date(startedAt).toISOString().slice(0, 16).replace('T', ' ')
  const session: WatchSession = {
    id,
    title: (typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : 'Recording ' + stamp).slice(0, 200),
    description: typeof meta.description === 'string' ? meta.description.slice(0, 5000) : '',
    startedAt,
    endedAt,
    durationMs,
    trim: clampTrim(meta.trim as WatchTrim | undefined, durationMs),
    hiddenEventIds: Array.isArray(meta.hiddenEventIds) ? meta.hiddenEventIds.filter((x): x is string => typeof x === 'string') : [],
    skillName: typeof meta.skillName === 'string' ? meta.skillName : undefined,
    skillFile: typeof meta.skillFile === 'string' ? meta.skillFile : undefined,
    frames,
    events,
    frameIntervalMs: typeof meta.frameIntervalMs === 'number' ? meta.frameIntervalMs : undefined,
    narration: meta.narration === true,
    captureInput: meta.captureInput !== false,
    captureKeys: meta.captureKeys !== false,
    ocrStatus: meta.ocrStatus,
    ocrError: meta.ocrError,
    helperStatus: meta.helperStatus,
    narrationStatus: meta.narrationStatus,
    errors: Array.isArray(meta.errors) ? meta.errors.map(String) : [],
    createdAt: typeof meta.createdAt === 'number' ? meta.createdAt : startedAt
  }
  if (!includeEvents) {
    // Cheap event count for lists (avoid normalizing every line twice).
    try {
      const evRaw = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
      for (const line of evRaw.split('\n')) {
        if (!line.trim()) continue
        try {
          const obj = JSON.parse(line) as WatchEvent
          if (obj && typeof obj.type === 'string' && typeof obj.t === 'number') session.events.push(obj)
        } catch { /* skip */ }
      }
    } catch { /* no events yet */ }
  }
  return session
}

function loadSession(id: string): WatchSession {
  const session = readMetaSession(assertId(id), true)
  if (!session) throw new Error('Recording not found: ' + id)
  return session
}

function cloneSession(session: WatchSession): WatchSession {
  return JSON.parse(JSON.stringify(session)) as WatchSession
}

function nextEventId(a: ActiveRecording): string {
  a.eventSeq += 1
  return 'ev-' + a.eventSeq.toString(36) + '-' + a.session.startedAt.toString(36)
}

function pushError(a: ActiveRecording, msg: string): void {
  const text = String(msg || '').trim().slice(0, 500)
  if (!text) return
  if (!a.session.errors) a.session.errors = []
  if (a.session.errors.includes(text)) return
  a.session.errors.push(text)
  if (a.session.errors.length > 20) a.session.errors.shift()
}

function appendEvent(a: ActiveRecording, ev: WatchEvent): void {
  if (a.stopped) return
  if (!ev.app && a.currentApp && (ev.type === 'key' || ev.type === 'click' || ev.type === 'drag' || ev.type === 'voice' || ev.type === 'note')) ev.app = a.currentApp
  if (ev.type === 'key' && (ev.secure || a.secureActive)) {
    delete ev.characters
    ev.secure = true
  }
  if (ev.type === 'app') a.currentApp = ev.app
  if (ev.type === 'secure') a.secureActive = ev.active === true
  a.session.events.push(ev)
  try { fs.appendFileSync(a.eventsFile, JSON.stringify(ev) + '\n', 'utf8') } catch (e) { pushError(a, 'Could not write events: ' + (e instanceof Error ? e.message : String(e))) }
}

function snapshot(a: ActiveRecording): WatchState {
  return {
    recording: true, frames: a.session.frames.length, startedAt: a.session.startedAt, dir: a.dir, id: a.session.id,
    events: a.session.events.length, elapsedMs: Math.max(0, Date.now() - a.session.startedAt),
    helperStatus: { ...a.helperStatus }, narrationStatus: { ...a.narrationStatus }, secureInput: a.secureActive,
    errors: (a.session.errors || []).slice()
  }
}

export function watchStatus(): WatchState {
  if (active) return snapshot(active)
  return { ...lastState, helperStatus: { ...lastState.helperStatus }, narrationStatus: { ...lastState.narrationStatus }, errors: lastState.errors.slice() }
}

export async function captureFrame(): Promise<boolean> {
  const a = active
  if (!a || a.stopped) return false
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1440, height: 900 } })
    if (active !== a || a.stopped) return false
    const primary = screen.getPrimaryDisplay()
    const src = sources.find((s) => s.display_id === String(primary.id)) || sources[0]
    if (!src || src.thumbnail.isEmpty()) return false
    const n = String(a.session.frames.length + 1).padStart(4, '0')
    const file = 'frame-' + n + '.png'
    fs.writeFileSync(path.join(a.framesDir, file), src.thumbnail.toPNG())
    if (active !== a || a.stopped) return false
    a.session.frames.push({ file, t: Math.max(0, Date.now() - a.session.startedAt) })
    writeSessionMeta(a)
    return true
  } catch { return false }
}

async function startWatchHelper(a: ActiveRecording): Promise<void> {
  if (a.stopped) return
  let bin: string
  try { bin = await ensureWatchHelper() } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    a.helperStatus = { state: 'unavailable', error: msg }
    a.session.helperStatus = a.helperStatus
    pushError(a, 'Input capture unavailable: ' + msg)
    return
  }
  if (a.stopped) return
  let child: ChildProcess
  try {
    child = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    a.helperStatus = { state: 'unavailable', error: msg }
    a.session.helperStatus = a.helperStatus
    pushError(a, 'Input capture helper could not start: ' + msg)
    return
  }
  a.helper = child
  a.helperStatus = { state: 'running' }
  a.session.helperStatus = a.helperStatus
  let buf = ''
  let errBuf = ''
  const handleLine = (line: string): void => {
    const s = line.trim()
    if (!s) return
    let raw: Record<string, unknown>
    try { raw = JSON.parse(s) as Record<string, unknown> } catch { return }
    if (!raw || typeof raw !== 'object') return
    if (raw.type === 'status') return
    if (raw.type === 'error') {
      const code = String(raw.code || 'error')
      const msg = String(raw.message || 'Input capture error')
      a.helperStatus = { state: code === 'no-accessibility' || code === 'event-tap' ? 'unavailable' : 'error', error: msg, code }
      a.session.helperStatus = a.helperStatus
      pushError(a, msg)
      return
    }
    const ev = normalizeHelperEvent(raw, a.session.startedAt, nextEventId(a))
    if (!ev) return
    if (ev.type === 'move' && !a.captureMoves) return
    if (ev.type === 'key' && !a.captureKeys) return
    appendEvent(a, ev)
  }
  child.stdout?.on('data', (d: Buffer) => {
    buf += d.toString()
    let idx = buf.indexOf('\n')
    while (idx >= 0) {
      handleLine(buf.slice(0, idx))
      buf = buf.slice(idx + 1)
      idx = buf.indexOf('\n')
    }
  })
  child.stderr?.on('data', (d: Buffer) => { errBuf = (errBuf + d.toString()).slice(-2000) })
  child.on('error', (e) => {
    if (a.stopped) return
    a.helperStatus = { state: 'unavailable', error: e.message }
    a.session.helperStatus = a.helperStatus
    pushError(a, 'Input capture helper failed: ' + e.message)
  })
  child.on('close', (code) => {
    if (a.helper === child) a.helper = null
    if (a.stopped) return
    if (a.helperStatus.state === 'running') {
      const msg = errBuf.trim().split('\n').slice(-1)[0] || ('Input capture helper exited (code ' + code + ')')
      if (code === 0) a.helperStatus = { state: 'stopped' }
      else {
        a.helperStatus = { state: 'error', error: msg }
        pushError(a, msg)
      }
      a.session.helperStatus = a.helperStatus
    }
  })
}

async function startNarrationFor(a: ActiveRecording, language?: string): Promise<{ ok: boolean; status: NarrationStatus; error?: string }> {
  if (a.narration) return { ok: true, status: a.narrationStatus }
  if (a.stopped) return { ok: false, status: { state: 'unavailable', error: 'Not recording.' }, error: 'Not recording.' }
  if (process.platform !== 'darwin') {
    const msg = 'Live narration uses macOS Speech and is only available on macOS. Add voice notes manually instead.'
    a.narrationStatus = { state: 'unavailable', error: msg }
    a.session.narrationStatus = a.narrationStatus
    pushError(a, 'Narration unavailable: ' + msg)
    return { ok: false, status: a.narrationStatus, error: msg }
  }
  try {
    const handle = await startLiveNarration({
      language: language || undefined,
      onSegment: (text) => {
        if (a.stopped || active !== a) return
        const clean = String(text || '').trim().slice(0, 4000)
        if (!clean) return
        const ev: WatchEvent = { id: nextEventId(a), t: Math.max(0, Date.now() - a.session.startedAt), type: 'voice', text: clean, source: 'speech' }
        appendEvent(a, ev)
      },
      onStatus: (s) => {
        a.narrationStatus = s
        a.session.narrationStatus = s
      },
      onError: (msg) => {
        a.narrationStatus = { state: 'error', error: msg }
        a.session.narrationStatus = a.narrationStatus
        pushError(a, 'Narration: ' + msg)
      }
    })
    if (a.stopped) { await handle.stop(); return { ok: false, status: a.narrationStatus, error: 'Recording stopped.' } }
    a.narration = handle
    a.narrationStatus = handle.status()
    a.session.narration = true
    a.session.narrationStatus = a.narrationStatus
    return { ok: true, status: a.narrationStatus }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    a.narrationStatus = { state: 'unavailable', error: msg }
    a.session.narrationStatus = a.narrationStatus
    pushError(a, 'Narration unavailable: ' + msg)
    return { ok: false, status: a.narrationStatus, error: msg }
  }
}

export async function watchNarrationStart(opts: { language?: string } = {}): Promise<{ ok: boolean; status: NarrationStatus; error?: string }> {
  const a = active
  if (!a || a.stopped) return { ok: false, status: { state: 'unavailable', error: 'Not recording.' }, error: 'Not recording.' }
  return startNarrationFor(a, opts.language)
}

export async function watchNarrationStop(): Promise<{ ok: boolean; status: NarrationStatus }> {
  const a = active
  if (!a || !a.narration) return { ok: true, status: a ? { ...a.narrationStatus } : { state: 'idle' } }
  const h = a.narration
  a.narration = null
  try { await h.stop() } catch { /* ignore */ }
  a.narrationStatus = { state: 'stopped' }
  a.session.narrationStatus = a.narrationStatus
  return { ok: true, status: { ...a.narrationStatus } }
}

export function startWatch(opts: WatchStartOptions = {}): WatchState {
  if (active) return watchStatus()
  const startedAt = Date.now()
  const rand = Math.random().toString(36).slice(2, 8)
  const id = 'wr-' + startedAt.toString(36) + '-' + rand
  const dir = path.join(recordingsRoot(), id)
  const framesDir = path.join(dir, 'frames')
  try { fs.mkdirSync(framesDir, { recursive: true }) } catch (e) {
    lastState = { ...lastState, errors: ['Could not create recording folder: ' + (e instanceof Error ? e.message : String(e))] }
    return watchStatus()
  }
  const intervalRaw = typeof opts.frameIntervalMs === 'number' && Number.isFinite(opts.frameIntervalMs) ? opts.frameIntervalMs : 2000
  const frameIntervalMs = Math.min(60000, Math.max(250, Math.round(intervalRaw)))
  const stamp = new Date(startedAt).toISOString().slice(0, 16).replace('T', ' ')
  const session: WatchSession = {
    id,
    title: (typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : 'Recording ' + stamp).slice(0, 200),
    description: typeof opts.description === 'string' ? opts.description.slice(0, 5000) : '',
    startedAt,
    endedAt: null,
    durationMs: 0,
    trim: { startMs: 0, endMs: 0 },
    hiddenEventIds: [],
    frames: [],
    events: [],
    frameIntervalMs,
    narration: opts.narration === true,
    captureInput: opts.captureInput !== false,
    captureKeys: opts.captureKeys !== false,
    ocrStatus: 'pending',
    helperStatus: { state: 'idle' },
    narrationStatus: { state: 'idle' },
    errors: [],
    createdAt: startedAt
  }
  const a: ActiveRecording = {
    session, dir, framesDir, eventsFile: path.join(dir, 'events.jsonl'), eventSeq: 0,
    helper: null, helperStatus: { state: 'idle' }, narration: null, narrationStatus: { state: 'idle' },
    secureActive: false, timer: null, captureMoves: opts.captureMoves !== false, captureKeys: opts.captureKeys !== false, stopped: false
  }
  active = a
  writeSessionMeta(a)
  try { writeEventsFile(a.eventsFile, []) } catch { /* ignore */ }
  void captureFrame()
  a.timer = setInterval(() => { void captureFrame() }, frameIntervalMs)
  if (session.captureInput && process.platform === 'darwin') void startWatchHelper(a)
  else if (session.captureInput && process.platform !== 'darwin') {
    a.helperStatus = { state: 'unavailable', error: 'Input capture is only supported on macOS.' }
    pushError(a, 'Input capture is only supported on macOS.')
  }
  if (opts.narration) void startNarrationFor(a, opts.language)
  return snapshot(a)
}

export async function stopWatch(): Promise<WatchStopResult> {
  const a = active
  if (!a || a.stopped) {
    return { id: lastState.id || '', frames: lastState.frames || 0, events: lastState.events || 0, error: 'Not recording' }
  }
  a.stopped = true
  active = null
  if (a.timer) { clearInterval(a.timer); a.timer = null }
  if (a.narration) {
    const h = a.narration; a.narration = null
    try { await h.stop() } catch { /* ignore */ }
    a.narrationStatus = { state: 'stopped' }
  }
  if (a.helper) {
    const h = a.helper; a.helper = null
    try { h.kill('SIGTERM') } catch { /* gone */ }
  }
  const endedAt = Date.now()
  const durationMs = Math.max(0, endedAt - a.session.startedAt)
  a.session.endedAt = endedAt
  a.session.durationMs = durationMs
  a.session.trim = clampTrim({ startMs: 0, endMs: durationMs }, durationMs)
  if (a.helperStatus.state === 'running') a.helperStatus = { state: 'stopped' }
  a.session.helperStatus = a.helperStatus
  a.session.narrationStatus = a.narrationStatus
  // Publish the stopped state before OCR so status polls never see a stale id while transcription runs.
  lastState = {
    recording: false, frames: a.session.frames.length, startedAt: a.session.startedAt, dir: a.dir, id: a.session.id,
    events: a.session.events.length, elapsedMs: durationMs, helperStatus: { ...a.helperStatus },
    narrationStatus: { ...a.narrationStatus }, secureInput: false, errors: (a.session.errors || []).slice()
  }

  const frames = a.session.frames.slice()
  if (!frames.length) {
    a.session.ocrStatus = 'none'
  } else {
    try {
      const bin = await ensureOcr()
      let cursor = 0
      const worker = async (): Promise<void> => {
        while (cursor < frames.length) {
          const fr = frames[cursor++]
          try {
            const lines = await ocrImage(bin, path.join(a.framesDir, fr.file))
            fr.ocr = lines.slice(0, 30)
          } catch { fr.ocr = [] }
        }
      }
      await Promise.all([worker(), worker()])
      a.session.ocrStatus = 'done'
    } catch (e) {
      a.session.ocrStatus = 'error'
      a.session.ocrError = e instanceof Error ? e.message : String(e)
      pushError(a, 'OCR unavailable: ' + a.session.ocrError)
    }
  }
  a.session.frames = frames
  writeSessionMeta(a)
  const frameCount = frames.length
  let error: string | undefined
  if (!frameCount) error = 'No screen frames were captured. Grant Screen Recording permission, or review the captured input events.'
  else if (a.session.ocrStatus === 'error') error = 'Screen text could not be read: ' + (a.session.ocrError || 'OCR helper unavailable.')
  lastState = {
    recording: false, frames: frameCount, startedAt: a.session.startedAt, dir: a.dir, id: a.session.id,
    events: a.session.events.length, elapsedMs: durationMs, helperStatus: { ...a.helperStatus },
    narrationStatus: { ...a.narrationStatus }, secureInput: false, errors: (a.session.errors || []).slice()
  }
  return { id: a.session.id, frames: frameCount, events: a.session.events.length, session: cloneSession(a.session), error }
}

export function watchListRecordings(): WatchRecordingSummary[] {
  const root = recordingsRoot()
  let names: string[] = []
  try { names = fs.readdirSync(root) } catch { return [] }
  const out: WatchRecordingSummary[] = []
  for (const name of names) {
    if (!ID_RE.test(name)) continue
    if (active && active.session.id === name) continue
    try {
      const session = readMetaSession(name, false)
      if (session) out.push(summarizeSession(session))
    } catch { /* skip unreadable */ }
  }
  out.sort((a, b) => b.startedAt - a.startedAt)
  return out
}

export function watchLoadRecording(id: string): WatchSession | null {
  const sid = assertId(id)
  if (active && active.session.id === sid) {
    // Flush in-memory state and return a snapshot of the live session.
    return cloneSession(active.session)
  }
  const session = readMetaSession(sid, true)
  return session ? cloneSession(session) : null
}

export function watchUpdateRecording(id: string, patch: WatchPatch): WatchSession {
  const sid = assertId(id)
  if (active && active.session.id === sid) throw new Error('Stop the recording before editing it.')
  const session = loadSession(sid)
  const result = validateWatchPatch(patch, { durationMs: session.durationMs, events: session.events })
  if (!result.ok) throw new Error(result.errors.join(' '))
  const next = applyWatchPatch(session, result.patch)
  const eventsChanged = Boolean(
    (result.patch.addEvents && result.patch.addEvents.length) ||
    (result.patch.updateEvents && result.patch.updateEvents.length) ||
    (result.patch.removeEventIds && result.patch.removeEventIds.length)
  )
  const dir = recordingDir(sid)
  if (eventsChanged) {
    try { writeEventsFile(path.join(dir, 'events.jsonl'), next.events) } catch (e) { throw new Error('Could not save events: ' + (e instanceof Error ? e.message : String(e))) }
  }
  try { writeJsonAtomic(path.join(dir, 'session.json'), { ...next, events: [] }) } catch (e) { throw new Error('Could not save recording: ' + (e instanceof Error ? e.message : String(e))) }
  return cloneSession(next)
}

export function watchGenerateSkill(id: string): { skill: string; file: string; session: WatchSession } {
  const sid = assertId(id)
  if (active && active.session.id === sid) throw new Error('Stop the recording before generating a skill.')
  const session = loadSession(sid)
  const name = session.skillName || defaultSkillName(session)
  const framesInRange = session.frames.filter((f) => f.t >= session.trim.startMs && f.t <= session.trim.endMs).length
  const visibleEvents = session.events.filter((e) => !session.hiddenEventIds.includes(e.id) && e.t >= session.trim.startMs && e.t <= session.trim.endMs).length
  const description = defaultSkillDescription(session, framesInRange, visibleEvents)
  const body = buildSkillMarkdown(session)
  const file = createSkillFile(path.join(app.getPath('userData'), 'skills'), { name, description, body })
  session.skillName = name
  session.skillFile = file
  const dir = recordingDir(sid)
  try { writeJsonAtomic(path.join(dir, 'session.json'), { ...session, events: [] }) } catch { /* skill is already written */ }
  return { skill: name, file, session: cloneSession(session) }
}

export function watchDiscardRecording(id: string): boolean {
  const sid = assertId(id)
  if (active && active.session.id === sid) throw new Error('Stop the recording before discarding it.')
  const dir = recordingDir(sid)
  let existed = false
  try { existed = fs.existsSync(dir); fs.rmSync(dir, { recursive: true, force: true }) } catch (e) { throw new Error('Could not delete recording: ' + (e instanceof Error ? e.message : String(e))) }
  return existed
}

export function watchFrameDataUrl(id: string, file: string): string | null {
  const sid = assertId(id)
  const name = String(file || '')
  if (!name || path.basename(name) !== name || !/\.png$/i.test(name)) throw new Error('Invalid frame name.')
  const p = path.join(recordingDir(sid), 'frames', name)
  try {
    if (!fs.existsSync(p)) return null
    return 'data:image/png;base64,' + fs.readFileSync(p).toString('base64')
  } catch { return null }
}

export function watchPermissions(): WatchPermissions {
  const media = (kind: string): string => {
    try { return String((systemPreferences.getMediaAccessStatus as unknown as (k: string) => string)(kind) || 'unknown') } catch { return 'unknown' }
  }
  let screen: WatchPermissions['screenRecording'] = 'unknown'
  const scr = media('screen')
  if (scr === 'granted' || scr === 'denied' || scr === 'restricted' || scr === 'not-determined') screen = scr
  let accessibility: WatchPermissions['accessibility'] = 'unknown'
  try { accessibility = systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied' } catch { /* ignore */ }
  let swiftc = false
  try { swiftc = fs.existsSync('/usr/bin/swiftc') } catch { /* ignore */ }
  return {
    platform: process.platform,
    screenRecording: screen,
    accessibility,
    microphone: media('microphone'),
    speechRecognition: media('speech-recognition'),
    watchHelper: { bundled: process.platform === 'darwin' ? !!bundledHelper('nimbus-watch') : false, swiftc }
  }
}

export function watchOpenPermissionSettings(kind: string): boolean {
  const panes: Record<string, string> = {
    screen: 'Privacy_ScreenCapture',
    accessibility: 'Privacy_Accessibility',
    microphone: 'Privacy_Microphone',
    speech: 'Privacy_SpeechRecognition'
  }
  const pane = panes[String(kind || '')]
  if (!pane || process.platform !== 'darwin') return false
  try { void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?' + pane); return true } catch { return false }
}
