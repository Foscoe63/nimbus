import type { Tool } from '../instance'
import {
  androidAppPackages, androidBuild, androidBuildRun, androidCreateAvd, androidCurrentFocus, androidDeleteAvd, androidInstall,
  androidInstalledImages, androidKeyEvent, androidLaunch, androidListAvds, androidOpenUrl, androidResetAvd, androidScreenshot,
  androidStartAvd, androidStop, androidSwipe, androidTap, androidText, androidUiHierarchy
} from '../../services/android'
import { androidRemoteImages, androidSdkInstall, androidSdkStatus, type AndroidRemoteImage } from '../../services/androidSetup'

const gate = (inst: import('../instance').AgentInstance): boolean => inst.ctx.deps.config().androidEmulator !== false
const err = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export const AndroidList: Tool = {
  name: 'android_list', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'List installed Android AVDs and connected adb devices/emulators (serial + state).',
  schema: { type: 'object', properties: {} },
  async run() {
    const r = await androidListAvds()
    if (!r.tools) return { output: 'Android SDK tools not found. Install Android Studio or set ANDROID_HOME.', isError: true }
    return { output: 'AVDs: ' + (r.avds.join(', ') || '(none)') + '\nDevices:\n' + (r.devices.map((d) => d.serial + '  ' + d.state).join('\n') || '(none)') }
  }
}
export const AndroidStart: Tool = {
  name: 'android_start', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Start an Android emulator (AVD) by name. Use android_list to see available AVDs.',
  schema: { type: 'object', properties: { avd: { type: 'string' } }, required: ['avd'] },
  async run(_i, input) { try { return { output: await androidStartAvd(String(input.avd || '')) } } catch (e) { return { output: 'android_start failed: ' + err(e), isError: true } } }
}
export const AndroidStop: Tool = {
  name: 'android_stop', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Stop one Android emulator by adb serial, or all running emulators if no serial is given.',
  schema: { type: 'object', properties: { serial: { type: 'string' } } },
  async run(_i, input) { try { return { output: await androidStop(input.serial ? String(input.serial) : undefined) } } catch (e) { return { output: 'android_stop failed: ' + err(e), isError: true } } }
}
export const AndroidInstall: Tool = {
  name: 'android_install', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Install an APK on an Android emulator/device with adb install -r. Serial must match a connected device from android_list.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, apk_path: { type: 'string' } }, required: ['serial', 'apk_path'] },
  async run(_i, input) { try { return { output: await androidInstall(String(input.serial || ''), String(input.apk_path || '')) } } catch (e) { return { output: 'android_install failed: ' + err(e), isError: true } } }
}
export const AndroidLaunch: Tool = {
  name: 'android_launch', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Launch an Android app by package name (optional activity like .MainActivity; resolves the launcher activity when omitted).',
  schema: { type: 'object', properties: { serial: { type: 'string' }, package: { type: 'string' }, activity: { type: 'string' } }, required: ['serial', 'package'] },
  async run(_i, input) { try { return { output: await androidLaunch(String(input.serial || ''), String(input.package || ''), input.activity ? String(input.activity) : undefined) } } catch (e) { return { output: 'android_launch failed: ' + err(e), isError: true } } }
}
export const AndroidOpenUrl: Tool = {
  name: 'android_open_url', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Open an http/https or deep-link URL in an Android emulator via am start.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, url: { type: 'string' } }, required: ['serial', 'url'] },
  async run(_i, input) { try { return { output: await androidOpenUrl(String(input.serial || ''), String(input.url || '')) } } catch (e) { return { output: 'android_open_url failed: ' + err(e), isError: true } } }
}
export const AndroidScreenshot: Tool = {
  name: 'android_screenshot', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'Take a screenshot of an Android emulator/device with adb screencap and attach it as an image.',
  schema: { type: 'object', properties: { serial: { type: 'string' } }, required: ['serial'] },
  async run(_i, input) { try { const shot = await androidScreenshot(String(input.serial || '')); return { output: 'Android screenshot (' + input.serial + ').', image: shot } } catch (e) { return { output: 'android_screenshot failed: ' + err(e), isError: true } } }
}

// ---------------------------------------------------------------- input / gestures
export const AndroidTap: Tool = {
  name: 'android_tap', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Tap an Android device at normalized screen coordinates x,y in 0..1 (mapped to the device display with adb input tap). Use android_ui bounds to pick coordinates.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['serial', 'x', 'y'] },
  async run(_i, input) { try { return { output: await androidTap(String(input.serial || ''), Number(input.x), Number(input.y)) } } catch (e) { return { output: 'android_tap failed: ' + err(e), isError: true } } }
}
export const AndroidSwipe: Tool = {
  name: 'android_swipe', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Swipe/drag on an Android device between normalized points (x,y) -> (x2,y2) in 0..1 with optional duration_ms (default 300).',
  schema: { type: 'object', properties: { serial: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' }, duration_ms: { type: 'number' } }, required: ['serial', 'x', 'y', 'x2', 'y2'] },
  async run(_i, input) { try { return { output: await androidSwipe(String(input.serial || ''), Number(input.x), Number(input.y), Number(input.x2), Number(input.y2), input.duration_ms ? Number(input.duration_ms) : 300) } } catch (e) { return { output: 'android_swipe failed: ' + err(e), isError: true } } }
}
export const AndroidText: Tool = {
  name: 'android_text', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Type text into the focused Android field with adb input text (spaces are escaped as %s). Focus the field first with android_tap.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, text: { type: 'string' } }, required: ['serial', 'text'] },
  async run(_i, input) { try { return { output: await androidText(String(input.serial || ''), String(input.text ?? '')) } } catch (e) { return { output: 'android_text failed: ' + err(e), isError: true } } }
}
export const AndroidKeyEvent: Tool = {
  name: 'android_keyevent', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Send an Android key event: friendly names (home, back, enter, power, volume_up, volume_down, app_switch, delete, tab, escape, menu, up/down/left/right, sleep, wakeup) or KEYCODE_* / numeric code via adb input keyevent.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, key: { type: 'string' } }, required: ['serial', 'key'] },
  async run(_i, input) { try { return { output: await androidKeyEvent(String(input.serial || ''), String(input.key || '')) } } catch (e) { return { output: 'android_keyevent failed: ' + err(e), isError: true } } }
}

// ---------------------------------------------------------------- inspection
export const AndroidUi: Tool = {
  name: 'android_ui', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'Dump the Android UI hierarchy with uiautomator and return a readable tree (text, content-desc, resource-id, bounds, clickable/scrollable/checked flags), plus screen size and focused activity. Bounds are in device pixels; use android_tap with normalized coords or tap the element center / screen size.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, raw_xml: { type: 'boolean', description: 'Append the raw XML (default false)' } }, required: ['serial'] },
  async run(_i, input) {
    try {
      const r = await androidUiHierarchy(String(input.serial || ''))
      const head = 'Android UI (' + input.serial + ')' + (r.width && r.height ? ' ' + r.width + 'x' + r.height : '') + ' \u00b7 ' + r.nodes + ' node(s)' + (r.focus ? ' \u00b7 focus: ' + r.focus : '')
      return { output: head + '\n' + r.tree + (input.raw_xml === true ? '\n\nXML:\n' + r.xml : '') }
    } catch (e) { return { output: 'android_ui failed: ' + err(e), isError: true } }
  }
}
export const AndroidApps: Tool = {
  name: 'android_apps', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'List third-party packages installed on the Android device (adb pm list packages -3) with their resolved launcher activities.',
  schema: { type: 'object', properties: { serial: { type: 'string' } }, required: ['serial'] },
  async run(_i, input) {
    try {
      const apps = await androidAppPackages(String(input.serial || ''))
      if (!apps.length) return { output: '(no third-party packages installed)' }
      return { output: apps.map((a) => a.package + (a.activity ? '  → ' + a.activity : '')).join('\n') }
    } catch (e) { return { output: 'android_apps failed: ' + err(e), isError: true } }
  }
}
export const AndroidCurrentFocus: Tool = {
  name: 'android_current_focus', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'Show the currently focused Android window/activity (dumpsys window / activity).',
  schema: { type: 'object', properties: { serial: { type: 'string' } }, required: ['serial'] },
  async run(_i, input) {
    try {
      const f = await androidCurrentFocus(String(input.serial || ''))
      if (!f.package) return { output: 'Could not determine the focused activity.' + (f.raw ? '\n' + f.raw : '') }
      return { output: 'Focused: ' + f.package + '/' + f.activity + '\n' + f.raw }
    } catch (e) { return { output: 'android_current_focus failed: ' + err(e), isError: true } }
  }
}

// ---------------------------------------------------------------- gradle build / run
export const AndroidBuild: Tool = {
  name: 'android_build', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Build an Android project with its Gradle wrapper (default assembleDebug) and return the newest APK path. The project folder (current cwd, or cwd/android) must contain gradlew; task must be an assemble* task; execFile only, output tail on failure.',
  schema: { type: 'object', properties: { task: { type: 'string', description: 'Gradle task (default assembleDebug, e.g. :app:assembleDebug)' }, timeout_ms: { type: 'number' } } },
  async run(inst, input) {
    try {
      const res = await androidBuild({ cwd: inst.cwd, task: input.task ? String(input.task) : undefined, timeoutMs: input.timeout_ms ? Number(input.timeout_ms) : undefined })
      return { output: 'Built APK: ' + res.apkPath + '\nElapsed: ' + Math.round(res.elapsedMs / 1000) + 's\n\n' + res.output }
    } catch (e) { return { output: 'android_build failed: ' + err(e), isError: true } }
  }
}
export const AndroidBuildRun: Tool = {
  name: 'android_build_run', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Build the Android project with Gradle, determine the package name (from the APK via aapt or the package argument), install the APK and launch it on the connected device/emulator.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, package: { type: 'string', description: 'optional package name override' }, activity: { type: 'string' }, task: { type: 'string' }, timeout_ms: { type: 'number' } }, required: ['serial'] },
  async run(inst, input) {
    try {
      const res = await androidBuildRun(String(input.serial || ''), {
        cwd: inst.cwd,
        task: input.task ? String(input.task) : undefined,
        timeoutMs: input.timeout_ms ? Number(input.timeout_ms) : undefined,
        package: input.package ? String(input.package) : undefined,
        activity: input.activity ? String(input.activity) : undefined
      })
      return { output: 'Built, installed and launched ' + res.package + ' on ' + input.serial + '\nAPK: ' + res.apkPath + '\nElapsed: ' + Math.round(res.elapsedMs / 1000) + 's\n\n' + res.output }
    } catch (e) { return { output: 'android_build_run failed: ' + err(e), isError: true } }
  }
}

// ---------------------------------------------------------------- AVD lifecycle
export const AndroidAvdImages: Tool = {
  name: 'android_avd_images', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'List installed Android system images that can be used with android_avd_create (ids like system-images;android-34;google_apis;arm64-v8a).',
  schema: { type: 'object', properties: {} },
  async run() {
    try {
      const imgs = await androidInstalledImages()
      if (!imgs.length) return { output: '(no installed system images — install one with sdkmanager, e.g. sdkmanager "system-images;android-34;google_apis;arm64-v8a")' }
      return { output: imgs.map((i) => i.id).join('\n') }
    } catch (e) { return { output: 'android_avd_images failed: ' + err(e), isError: true } }
  }
}
export const AndroidAvdCreate: Tool = {
  name: 'android_avd_create', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Create a new Android Virtual Device with avdmanager (non-interactive). Validates the AVD name (letters/digits/._-, max 64), that the system image is installed (see android_avd_images) and that no AVD with the name exists. Asks for permission every time (risky).',
  schema: { type: 'object', properties: { name: { type: 'string' }, image: { type: 'string', description: 'installed system image id, e.g. system-images;android-34;google_apis;arm64-v8a' }, device: { type: 'string', description: 'device profile id (default pixel_6)' } }, required: ['name', 'image'] },
  async run(_i, input) {
    try { return { output: await androidCreateAvd(String(input.name || ''), String(input.image || ''), input.device ? String(input.device) : 'pixel_6') } } catch (e) { return { output: 'android_avd_create failed: ' + err(e), isError: true } }
  }
}
export const AndroidAvdDelete: Tool = {
  name: 'android_avd_delete', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Delete an existing Android Virtual Device by name with avdmanager. Validates the name exists in the AVD list first. Asks for permission every time (risky).',
  schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  async run(_i, input) {
    try { return { output: await androidDeleteAvd(String(input.name || '')) } } catch (e) { return { output: 'android_avd_delete failed: ' + err(e), isError: true } }
  }
}

// ---------------------------------------------------------------- SDK bootstrap / verified setup
function formatSdkStatus(st: ReturnType<typeof androidSdkStatus>, remote: AndroidRemoteImage[], manifestError?: string): string {
  const lines: string[] = []
  lines.push('Android SDK ready: ' + (st.ready ? 'yes' : 'no'))
  lines.push('SDK root: ' + (st.sdkRoot || '(not found)') + ' (' + st.sdkRootSource + (st.sdkRootExists ? ', exists' : ', missing') + ')')
  lines.push('Candidates: ' + st.sdkRoots.join(', '))
  lines.push('Tools: ' + ['adb', 'emulator', 'avdmanager', 'sdkmanager'].map((t) => t + '=' + ((st.tools as Record<string, string | undefined>)[t] || 'missing')).join(', '))
  if (st.missing.length) lines.push('Missing: ' + st.missing.join(', '))
  if (st.adb.path) {
    lines.push('adb: ' + st.adb.path)
    if (st.adb.sha256) lines.push('adb SHA-256: ' + st.adb.sha256 + (st.adb.verified ? ' (verified' + (st.adb.recorded ? ', recorded' : '') + ')' : ' (not verified)'))
    if (st.adb.expectedSha256) lines.push('adb expected SHA-256: ' + st.adb.expectedSha256)
    if (st.adb.note) lines.push('adb note: ' + st.adb.note)
  } else {
    lines.push('adb: not found')
  }
  lines.push('Setup record: ' + st.setupFile + (st.setupFileExists ? '' : ' (not written yet)'))
  lines.push('Installed system images (' + st.installed.systemImages.length + '): ' + (st.installed.systemImages.map((i) => i.id).join(', ') || '(none)'))
  if (remote.length) lines.push('Remote system images (' + remote.length + '): ' + remote.slice(0, 40).map((i) => i.id).join(', ') + (remote.length > 40 ? ', \u2026' : ''))
  if (manifestError) lines.push('Manifest warning: ' + manifestError)
  return lines.join('\n')
}

export const AndroidSdkStatusTool: Tool = {
  name: 'android_sdk_status', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'Show Android SDK setup state: detected SDK roots and tool paths (adb, emulator, avdmanager, sdkmanager), adb SHA-256 verification/record state from android-setup.json, installed system images, and remote system images from the Google repository manifest.',
  schema: { type: 'object', properties: { include_remote_images: { type: 'boolean', description: 'fetch remote system images from the Google manifest (default true)' } } },
  async run(_i, input) {
    try {
      const st = androidSdkStatus()
      let remote: AndroidRemoteImage[] = []
      let manifestError: string | undefined
      if (input.include_remote_images !== false) {
        const r = await androidRemoteImages({ timeoutMs: 8000 })
        remote = r.remote
        manifestError = r.error
      }
      return { output: formatSdkStatus(st, remote, manifestError) }
    } catch (e) { return { output: 'android_sdk_status failed: ' + err(e), isError: true } }
  }
}

export const AndroidSetup: Tool = {
  name: 'android_setup', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'Summarize Android setup and what is needed next: SDK/tool detection, adb verification, AVDs, connected emulators and next-step guidance (including one-click android_sdk_install once the user accepts the SDK license).',
  schema: { type: 'object', properties: {} },
  async run() {
    try {
      const st = androidSdkStatus()
      const list: { avds: string[]; devices: Array<{ serial: string; state: string }>; rejectedDevices?: number } = await androidListAvds().catch(() => ({ avds: [] as string[], devices: [] as Array<{ serial: string; state: string }>, tools: false }))
      const lines = [formatSdkStatus(st, [], undefined), 'AVDs: ' + (list.avds.join(', ') || '(none)'), 'Emulators: ' + (list.devices.map((d) => d.serial + ' ' + d.state).join(', ') || '(none)')]
      if (list.rejectedDevices) lines.push('Note: ' + list.rejectedDevices + ' physical Android device(s) ignored \u2014 only emulator-* serials are supported.')
      if (!st.ready) {
        lines.push('Next: accept the Android SDK license agreement, then install with android_sdk_install { license_accepted: true } (downloads cmdline-tools, verifies checksum, installs platform-tools, emulator and a system image via sdkmanager), or install Android Studio manually and set ANDROID_HOME.')
      } else if (!list.avds.length && st.installed.systemImages.length) {
        lines.push('Next: create an AVD with android_avd_create using an installed system image (see android_avd_images), then android_start.')
      } else if (!list.avds.length) {
        lines.push('Next: install a system image via android_sdk_install { license_accepted: true, system_image: "system-images;android-35;google_apis;arm64-v8a" } (use x86_64 on Intel Macs).')
      } else if (!list.devices.length) {
        lines.push('Next: start an AVD with android_start { avd: "' + list.avds[0] + '" }.')
      }
      return { output: lines.join('\n') }
    } catch (e) { return { output: 'android_setup failed: ' + err(e), isError: true } }
  }
}

export const AndroidSdkInstallTool: Tool = {
  name: 'android_sdk_install', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'One-click verified Android SDK install: requires license_accepted=true (always ask the user for license consent; this tool always requests permission and is not read-only). Downloads Android cmdline-tools from the Google repository manifest over HTTPS, verifies the SHA-1/SHA-256 checksum, extracts safely, writes SDK license acceptance files, installs platform-tools + emulator + a system image via sdkmanager, then verifies/records the adb binary SHA-256 in android-setup.json.',
  schema: {
    type: 'object',
    properties: {
      license_accepted: { type: 'boolean', description: 'must be true: confirms the user accepted the Android SDK license agreement' },
      system_image: { type: 'string', description: 'system image id to install (default latest google_apis arm64-v8a on Apple Silicon, x86_64 on Intel)' },
      packages: { type: 'array', items: { type: 'string' }, description: 'additional sdkmanager package ids to install' },
      sdk_root: { type: 'string', description: 'absolute SDK directory (default ANDROID_HOME / ANDROID_SDK_ROOT / ~/Library/Android/sdk)' },
      expected_adb_sha256: { type: 'string', description: 'optional pinned SHA-256 for the adb binary (test/fixture or policy override)' }
    },
    required: ['license_accepted']
  },
  async run(_i, input) {
    if (input.license_accepted !== true) {
      return { output: 'android_sdk_install requires license_accepted: true. Ask the user to accept the Android SDK license agreement first, then call again.', isError: true }
    }
    try {
      const stages: string[] = []
      const res = await androidSdkInstall({
        licenseAccepted: true,
        sdkRoot: input.sdk_root ? String(input.sdk_root) : undefined,
        systemImage: input.system_image ? String(input.system_image) : undefined,
        packages: Array.isArray(input.packages) ? input.packages.map((p) => String(p)) : undefined,
        expectedAdbSha256: input.expected_adb_sha256 ? String(input.expected_adb_sha256) : undefined
      }, (p) => {
        const line = p.stage + ': ' + p.message + (p.percent !== undefined ? ' (' + p.percent + '%)' : '')
        if (stages[stages.length - 1] !== line) stages.push(line)
      })
      return {
        output: 'Android SDK installed at ' + res.sdkRoot + '\nPackages: ' + res.installed.join(', ') + '\nLicenses: ' + res.licenses.join(', ') +
          (res.adb ? '\nadb: ' + res.adb.path + '\nadb SHA-256: ' + res.adb.sha256 + (res.adb.verified ? ' (verified)' : ' (recorded; no pinned hash)') : '\nadb: not found after install') +
          '\n\nProgress:\n' + stages.slice(-12).join('\n') + (res.log ? '\n\nLog tail:\n' + res.log : '')
      }
    } catch (e) { return { output: 'android_sdk_install failed: ' + err(e), isError: true } }
  }
}

export const AndroidAvdReset: Tool = {
  name: 'android_avd_reset', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Reset/wipe an Android AVD: stops a running emulator for that AVD (adb emu kill) and relaunches it with emulator -avd <name> -wipe-data -no-snapshot-load to erase user data. Validates the AVD exists. Asks for permission every time (risky).',
  schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  async run(_i, input) {
    try { return { output: await androidResetAvd(String(input.name || '')) } } catch (e) { return { output: 'android_avd_reset failed: ' + err(e), isError: true } }
  }
}
