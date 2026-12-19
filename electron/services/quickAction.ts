// Finder Quick Actions / macOS Services:
//  1. New Nimbus Code Session Here (folder)
//  2. Send to Nimbus (files/folders, attached as real file/folder parameters)
//  3. Ask Nimbus (selected text)
// Writes self-contained Automator service bundles into ~/Library/Services and asks pbs to refresh.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'

const LEGACY_SERVICE = 'Nimbus Quick Chat'
const ENCODE_JS = `ObjC.import("Foundation"); encodeURIComponent($.getenv("NIMBUS_VALUE"))`

type ServiceDef = {
  id: string
  title: string
  finderOnly: boolean
  inputMethod: number // 1 = pass arguments, 0 = stdin
  inputType: string
  sendTypes: string
  script: string
}

function encodeSnippet(): string {
  return "/usr/bin/osascript -l JavaScript -e '" + ENCODE_JS.replace(/'/g, "'\\''") + "'"
}

function serviceDefs(): ServiceDef[] {
  const enc = encodeSnippet()
  return [
    {
      id: 'code-here',
      title: 'New Nimbus Code Session Here',
      finderOnly: true,
      inputMethod: 1,
      inputType: 'fileSystemObject.folder',
      sendTypes: '<key>NSSendFileTypes</key><array><string>public.folder</string></array>',
      script: 'u=$(NIMBUS_VALUE="$1" ' + enc + '); open "nimbus://code/new?cwd=$u&source=services"'
    },
    {
      id: 'send',
      title: 'Send to Nimbus',
      finderOnly: false,
      inputMethod: 1,
      inputType: 'fileSystemObject',
      sendTypes: '<key>NSSendFileTypes</key><array><string>public.item</string></array>',
      script: 'q=""; for f in "${@:1:32}"; do u=$(NIMBUS_VALUE="$f" ' + enc + '); if [ -d "$f" ]; then q="$q&folder=$u"; else q="$q&file=$u"; fi; done; open "nimbus://chat/new?source=services$q"'
    },
    {
      id: 'ask',
      title: 'Ask Nimbus',
      finderOnly: false,
      inputMethod: 0,
      inputType: 'text',
      sendTypes: '<key>NSSendTypes</key><array><string>public.utf8-plain-text</string></array>',
      script: 'u=$(head -c 16384 | iconv -c -f UTF-8 -t UTF-8 | NIMBUS_VALUE="$(cat)" ' + enc + '); open "nimbus://chat/new?prompt=$u&source=services"'
    }
  ]
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function serviceName(def: ServiceDef): string { return 'Nimbus - ' + def.title }
function serviceDir(def: ServiceDef): string { return path.join(os.homedir(), 'Library', 'Services', serviceName(def) + '.workflow') }

function infoPlist(def: ServiceDef): string {
  const finderScope = def.finderOnly
    ? '<key>NSRequiredContext</key><dict><key>NSApplicationIdentifier</key><string>com.apple.finder</string></dict>\n'
    : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>NSServices</key>
  <array>
    <dict>
      <key>NSMenuItem</key>
      <dict><key>default</key><string>${xmlEscape(def.title)}</string></dict>
      <key>NSMessage</key><string>runWorkflowAsService</string>
      ${finderScope}${def.sendTypes}
    </dict>
  </array>
</dict>
</plist>
`
}

function workflow(def: ServiceDef): string {
  const uuid = (n: string): string => '7A1B2C3D-' + def.id + '-' + n
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>AMApplicationBuild</key><string>523</string>
  <key>AMApplicationVersion</key><string>2.10</string>
  <key>AMDocumentVersion</key><string>2</string>
  <key>actions</key>
  <array>
    <dict>
      <key>action</key>
      <dict>
        <key>AMAccepts</key>
        <dict><key>Container</key><string>List</string><key>Optional</key><true/><key>Types</key><array><string>com.apple.cocoa.string</string></array></dict>
        <key>AMActionVersion</key><string>2.0.3</string>
        <key>AMApplication</key><array><string>Automator</string></array>
        <key>AMParameterProperties</key>
        <dict>
          <key>COMMAND_STRING</key><dict/>
          <key>CheckedForUserDefaultShell</key><dict/>
          <key>inputMethod</key><dict/>
          <key>shell</key><dict/>
          <key>source</key><dict/>
        </dict>
        <key>AMProvides</key>
        <dict><key>Container</key><string>List</string><key>Types</key><array><string>com.apple.cocoa.string</string></array></dict>
        <key>ActionBundlePath</key><string>/System/Library/Automator/Run Shell Script.action</string>
        <key>ActionName</key><string>Run Shell Script</string>
        <key>ActionParameters</key>
        <dict>
          <key>COMMAND_STRING</key><string>${xmlEscape(def.script)}</string>
          <key>CheckedForUserDefaultShell</key><true/>
          <key>inputMethod</key><integer>${def.inputMethod}</integer>
          <key>shell</key><string>/bin/sh</string>
          <key>source</key><string></string>
        </dict>
        <key>BundleIdentifier</key><string>com.apple.RunShellScript</string>
        <key>CFBundleVersion</key><string>2.0.3</string>
        <key>CanShowSelectedItemsWhenRun</key><false/>
        <key>CanShowWhenRun</key><true/>
        <key>Category</key><array><string>AMCategoryUtilities</string></array>
        <key>Class Name</key><string>RunShellScriptAction</string>
        <key>InputUUID</key><string>${uuid('01')}</string>
        <key>Keywords</key><array><string>Shell</string><string>Script</string><string>Command</string></array>
        <key>OutputUUID</key><string>${uuid('02')}</string>
        <key>UUID</key><string>${uuid('03')}</string>
        <key>UnlocalizedApplications</key><array><string>Automator</string></array>
        <key>arguments</key><dict/>
        <key>isViewVisible</key><integer>1</integer>
        <key>location</key><string>450.000000:300.000000</string>
        <key>nibPath</key><string>/System/Library/Automator/Run Shell Script.action/Contents/Resources/Base.lproj/main.nib</string>
      </dict>
      <key>isViewVisible</key><integer>1</integer>
    </dict>
  </array>
  <key>connectors</key><dict/>
  <key>workflowMeta</key>
  <dict>
    <key>documentTypeString</key><string>&lt;nil&gt;</string>
    <key>name</key><string>${xmlEscape(serviceName(def))}</string>
    <key>serviceApplicationBundleID</key><string>${def.finderOnly ? 'com.apple.finder' : ''}</string>
    <key>serviceApplicationPath</key><string>${def.finderOnly ? '/System/Library/CoreServices/Finder.app' : ''}</string>
    <key>serviceInputTypeIdentifier</key><string>com.apple.Automator.${def.inputType}</string>
    <key>serviceOutputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
    <key>serviceProcessesInput</key><integer>0</integer>
    <key>workflowTypeIdentifier</key><string>com.apple.Automator.servicesMenu</string>
  </dict>
</dict>
</plist>
`
}

function installedAll(): boolean {
  return serviceDefs().every((d) => fs.existsSync(path.join(serviceDir(d), 'Contents', 'document.wflow')))
}

export function quickActionStatus(): { installed: boolean; path: string; services: string[] } {
  const defs = serviceDefs()
  return { installed: installedAll(), path: serviceDir(defs[0]), services: defs.map(serviceName) }
}

export function installQuickAction(): { installed: boolean; path: string; services: string[]; error?: string } {
  const defs = serviceDefs()
  try {
    fs.rmSync(path.join(os.homedir(), 'Library', 'Services', LEGACY_SERVICE + '.workflow'), { recursive: true, force: true })
    for (const def of defs) {
      const dir = serviceDir(def)
      fs.mkdirSync(path.join(dir, 'Contents'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'Contents', 'Info.plist'), infoPlist(def), 'utf8')
      fs.writeFileSync(path.join(dir, 'Contents', 'document.wflow'), workflow(def), 'utf8')
    }
    execFile('/System/Library/CoreServices/pbs', ['-update'], () => { /* refresh failures are harmless */ })
    return { ...quickActionStatus() }
  } catch (e) {
    return { installed: false, path: serviceDir(defs[0]), services: defs.map(serviceName), error: e instanceof Error ? e.message : String(e) }
  }
}

/** Idempotent startup sync: refreshes the three services when missing or stale (e.g. after an app update). */
export function syncQuickActions(): void {
  try {
    const defs = serviceDefs()
    let stale = false
    for (const def of defs) {
      const wf = path.join(serviceDir(def), 'Contents', 'document.wflow')
      try { if (fs.readFileSync(wf, 'utf8') !== workflow(def)) { stale = true; break } } catch { stale = true; break }
    }
    if (stale) installQuickAction()
  } catch { /* best effort */ }
}
