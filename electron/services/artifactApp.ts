// Standalone artifact apps: a tiny .app bundle in ~/Applications/Nimbus Apps that opens the
// artifact in Nimbus (nimbus://artifact?id=…) and carries a copy of its HTML as a fallback.
// No electron imports (tested with an explicit home directory).
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'

export interface ArtifactAppRecord {
  artifactId: string
  title: string
  appPath: string
  bundleId: string
  installedAt: number
  standalone?: boolean
}

export interface ArtifactAppCapabilities { notifications?: boolean; tray?: boolean; floating?: boolean }

export function artifactAppsDir(home: string = os.homedir()): string {
  return path.join(home, 'Applications', 'Nimbus Apps')
}

function slug(s: string): string {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact'
}

function fileSafe(s: string): string {
  return String(s || '').replace(/[\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Nimbus Artifact'
}

function xmlEsc(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function recordPath(appPath: string): string {
  return path.join(appPath, 'Contents', 'Resources', 'artifact-link.json')
}

export function listArtifactApps(home: string = os.homedir()): ArtifactAppRecord[] {
  const dir = artifactAppsDir(home)
  let names: string[] = []
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.app')) } catch { return [] }
  const out: ArtifactAppRecord[] = []
  for (const n of names) {
    const appPath = path.join(dir, n)
    try {
      const rec = JSON.parse(fs.readFileSync(recordPath(appPath), 'utf8')) as ArtifactAppRecord
      if (rec && rec.artifactId) out.push({ artifactId: rec.artifactId, title: rec.title || n.replace(/\.app$/, ''), appPath, bundleId: rec.bundleId || '', installedAt: rec.installedAt || 0 })
    } catch { /* not one of ours */ }
  }
  return out.sort((a, b) => b.installedAt - a.installedAt)
}

export function uninstallArtifactApp(artifactId: string, home: string = os.homedir()): boolean {
  const rec = listArtifactApps(home).find((r) => r.artifactId === artifactId)
  if (!rec) return false
  const dir = artifactAppsDir(home)
  const abs = path.resolve(rec.appPath)
  if (!abs.startsWith(path.resolve(dir) + path.sep)) throw new Error('Refusing to remove an app outside the Nimbus Apps folder')
  fs.rmSync(abs, { recursive: true, force: true })
  return true
}

export function installArtifactApp(input: { id: string; title: string; entry: string; standalone?: boolean; capabilities?: ArtifactAppCapabilities; html?: string }, home: string = os.homedir()): ArtifactAppRecord {
  if (!input || !input.id) throw new Error('Artifact id is required')
  if (!fs.existsSync(input.entry)) throw new Error('Artifact entry file is missing: ' + input.entry)
  const dir = artifactAppsDir(home)
  fs.mkdirSync(dir, { recursive: true })
  const existing = listArtifactApps(home).find((r) => r.artifactId === input.id)
  if (existing && fs.existsSync(existing.appPath)) fs.rmSync(existing.appPath, { recursive: true, force: true })
  let name = fileSafe(input.title || 'Nimbus Artifact')
  let appPath = path.join(dir, name + '.app')
  // Don't clobber a different artifact's app with the same title.
  if (fs.existsSync(appPath)) {
    const other = listArtifactApps(home).find((r) => path.resolve(r.appPath) === path.resolve(appPath))
    if (other && other.artifactId !== input.id) { name = name + ' (' + slug(input.id).slice(0, 6) + ')'; appPath = path.join(dir, name + '.app') }
  }
  if (fs.existsSync(appPath)) fs.rmSync(appPath, { recursive: true, force: true })
  const contents = path.join(appPath, 'Contents')
  const macos = path.join(contents, 'MacOS')
  const resources = path.join(contents, 'Resources')
  fs.mkdirSync(macos, { recursive: true })
  fs.mkdirSync(resources, { recursive: true })
  const bundleId = 'app.nimbus.artifact.' + slug(input.id)
  const plist = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>\n' +
    '  <key>CFBundleName</key><string>' + xmlEsc(name) + '</string>\n' +
    '  <key>CFBundleDisplayName</key><string>' + xmlEsc(name) + '</string>\n' +
    '  <key>CFBundleIdentifier</key><string>' + xmlEsc(bundleId) + '</string>\n' +
    '  <key>CFBundleExecutable</key><string>launcher</string>\n' +
    '  <key>CFBundlePackageType</key><string>APPL</string>\n' +
    '  <key>CFBundleShortVersionString</key><string>1.0</string>\n' +
    '  <key>CFBundleVersion</key><string>1</string>\n' +
    '  <key>NSHighResolutionCapable</key><true/>\n' +
    '  <key>NimbusArtifactId</key><string>' + xmlEsc(input.id) + '</string>\n' +
    '</dict></plist>\n'
  fs.writeFileSync(path.join(contents, 'Info.plist'), plist, 'utf8')
  const url = 'nimbus://artifact?id=' + encodeURIComponent(input.id)
  const launcherPath = path.join(macos, 'launcher')
  if (typeof input.html === 'string' && input.html) fs.writeFileSync(path.join(resources, 'artifact.html'), input.html, 'utf8')
  else fs.copyFileSync(input.entry, path.join(resources, 'artifact.html'))
  fs.writeFileSync(path.join(resources, 'artifact-app.json'), JSON.stringify({ notifications: true, tray: true, floating: false, ...(input.capabilities || {}) }, null, 2), 'utf8')
  let standalone = false
  if (input.standalone === true) {
    try {
      const swift = artifactSwiftSource(url)
      const src = path.join(resources, 'artifact-app.swift')
      fs.writeFileSync(src, swift, 'utf8')
      execFileSync('swiftc', ['-O', '-o', launcherPath, src], { stdio: 'ignore', timeout: 120000 })
      fs.chmodSync(launcherPath, 0o755)
      standalone = true
      try { fs.unlinkSync(src) } catch { /* ignore */ }
    } catch { standalone = false }
  }
  if (!standalone) {
    const launcher = '#!/bin/sh\n' +
      'HERE="$(cd "$(dirname "$0")" && pwd)"\n' +
      'if [ "$1" = "--html" ]; then open "$HERE/../Resources/artifact.html"; exit 0; fi\n' +
      'open "' + url.replace(/"/g, '') + '" 2>/dev/null || open "$HERE/../Resources/artifact.html"\n'
    fs.writeFileSync(launcherPath, launcher, 'utf8')
    fs.chmodSync(launcherPath, 0o755)
  }
  const rec: ArtifactAppRecord = { artifactId: input.id, title: input.title || name, appPath, bundleId, installedAt: Date.now(), standalone }
  fs.writeFileSync(recordPath(appPath), JSON.stringify(rec, null, 1), 'utf8')
  try { execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'ignore', timeout: 20000 }) } catch { /* ad-hoc signing is best effort */ }
  return rec
}


function artifactSwiftSource(deepLink: string): string {
  return `import AppKit
import WebKit
import UserNotifications

class ArtifactDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
  var win: NSWindow!
  var tray: NSStatusItem?
  var floating = false
  var wantsTray = true
  var wantsNotes = true

  func applicationDidFinishLaunching(_ notification: Notification) {
    let res = Bundle.main.resourceURL!
    if let d = try? Data(contentsOf: res.appendingPathComponent("artifact-app.json")), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
      floating = (j["floating"] as? Bool) ?? false
      wantsTray = (j["tray"] as? Bool) ?? true
      wantsNotes = (j["notifications"] as? Bool) ?? true
    }
    NSApp.setActivationPolicy(.regular)
    let ucc = WKUserContentController()
    ucc.add(self, name: "nimbus")
    let js = "window.NimbusArtifact={notify:function(t,b){window.webkit.messageHandlers.nimbus.postMessage({cmd:'notify',title:String(t||'Nimbus'),body:String(b||'')});},openExternal:function(u){window.webkit.messageHandlers.nimbus.postMessage({cmd:'open',url:String(u||'')});}};"
    ucc.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    let cfg = WKWebViewConfiguration()
    cfg.userContentController = ucc
    let web = WKWebView(frame: .zero, configuration: cfg)
    win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    win.title = "Nimbus Artifact"
    win.contentView = web
    if floating { win.level = .floating }
    win.center()
    win.makeKeyAndOrderFront(nil)
    web.loadFileURL(res.appendingPathComponent("artifact.html"), allowingReadAccessTo: res)
    if wantsTray {
      let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
      item.button?.title = "◆"
      let menu = NSMenu()
      menu.addItem(NSMenuItem(title: "Show Artifact", action: #selector(showWin), keyEquivalent: ""))
      menu.addItem(NSMenuItem(title: "Quit", action: #selector(quitApp), keyEquivalent: "q"))
      item.menu = menu
      tray = item
    }
    if wantsNotes {
      UNUserNotificationCenter.current().delegate = self
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }
    NSApp.activate(ignoringOtherApps: true)
  }
  @objc func showWin() { win.makeKeyAndOrderFront(nil) }
  @objc func quitApp() { NSApp.terminate(nil) }
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let d = message.body as? [String: Any], let cmd = d["cmd"] as? String else { return }
    if cmd == "open", let u = d["url"] as? String, let url = URL(string: u), ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") {
      NSWorkspace.shared.open(url)
    } else if cmd == "notify", wantsNotes {
      let content = UNMutableNotificationContent()
      content.title = d["title"] as? String ?? "Nimbus"
      content.body = d["body"] as? String ?? ""
      let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
      UNUserNotificationCenter.current().add(req)
    }
  }
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .sound])
  }
}
let app = NSApplication.shared
let delegate = ArtifactDelegate()
app.delegate = delegate
app.run()
`
  void deepLink
}
