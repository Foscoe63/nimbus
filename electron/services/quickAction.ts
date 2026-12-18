// Finder Quick Action ("Send to Nimbus" in right-click → Quick Actions).
// Writes a self-contained Automator service bundle into ~/Library/Services and asks pbs to refresh.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'

const SERVICE_NAME = 'Nimbus Quick Chat'

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const SHELL_SCRIPT = [
  'enc=$(NIMBUS_FILES="$*" /usr/bin/osascript -l JavaScript -e \'ObjC.import("Foundation"); encodeURIComponent("Help me with these files: " + ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("NIMBUS_FILES")))\' 2>/dev/null)',
  'if [ -n "$enc" ]; then open "nimbus://chat/new?prompt=$enc"; fi'
].join('\n')

function infoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>NSServices</key>
  <array>
    <dict>
      <key>NSMenuItem</key>
      <dict><key>default</key><string>Send to Nimbus</string></dict>
      <key>NSMessage</key><string>runWorkflowAsService</string>
      <key>NSRequiredContext</key>
      <dict><key>NSApplicationIdentifier</key><string>com.apple.finder</string></dict>
      <key>NSSendFileTypes</key>
      <array><string>public.item</string></array>
    </dict>
  </array>
</dict>
</plist>
`
}

function workflow(): string {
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
          <key>COMMAND_STRING</key><string>${xmlEscape(SHELL_SCRIPT)}</string>
          <key>CheckedForUserDefaultShell</key><true/>
          <key>inputMethod</key><integer>1</integer>
          <key>shell</key><string>/bin/sh</string>
          <key>source</key><string></string>
        </dict>
        <key>BundleIdentifier</key><string>com.apple.RunShellScript</string>
        <key>CFBundleVersion</key><string>2.0.3</string>
        <key>CanShowSelectedItemsWhenRun</key><false/>
        <key>CanShowWhenRun</key><true/>
        <key>Category</key><array><string>AMCategoryUtilities</string></array>
        <key>Class Name</key><string>RunShellScriptAction</string>
        <key>InputUUID</key><string>7A1B2C3D-0001-4E5F-9A0B-111111111111</string>
        <key>Keywords</key><array><string>Shell</string><string>Script</string><string>Command</string></array>
        <key>OutputUUID</key><string>7A1B2C3D-0002-4E5F-9A0B-222222222222</string>
        <key>UUID</key><string>7A1B2C3D-0003-4E5F-9A0B-333333333333</string>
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
    <key>name</key><string>${SERVICE_NAME}</string>
    <key>serviceApplicationBundleID</key><string></string>
    <key>serviceApplicationPath</key><string></string>
    <key>serviceInputTypeIdentifier</key><string>com.apple.Automator.fileSystemObject</string>
    <key>serviceOutputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
    <key>serviceProcessesInput</key><integer>0</integer>
    <key>workflowTypeIdentifier</key><string>com.apple.Automator.servicesMenu</string>
  </dict>
</dict>
</plist>
`
}

function serviceDir(): string {
  return path.join(os.homedir(), 'Library', 'Services', SERVICE_NAME + '.workflow')
}

export function quickActionStatus(): { installed: boolean; path: string } {
  const dir = serviceDir()
  const p = path.join(dir, 'Contents', 'document.wflow')
  return { installed: fs.existsSync(p), path: dir }
}

export function installQuickAction(): { installed: boolean; path: string; error?: string } {
  const dir = serviceDir()
  try {
    fs.mkdirSync(path.join(dir, 'Contents'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Contents', 'Info.plist'), infoPlist(), 'utf8')
    fs.writeFileSync(path.join(dir, 'Contents', 'document.wflow'), workflow(), 'utf8')
    execFile('/System/Library/CoreServices/pbs', ['-update'], () => { /* refresh failures are harmless */ })
    return quickActionStatus()
  } catch (e) {
    return { installed: false, path: dir, error: e instanceof Error ? e.message : String(e) }
  }
}
