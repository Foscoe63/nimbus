import type { Tool } from '../instance'
import { androidInstall, androidLaunch, androidListAvds, androidOpenUrl, androidScreenshot, androidStartAvd, androidStop } from '../../services/android'

const gate = (inst: import('../instance').AgentInstance): boolean => inst.ctx.deps.config().androidEmulator !== false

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
  async run(_i, input) { try { return { output: await androidStartAvd(String(input.avd || '')) } } catch (e) { return { output: 'android_start failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const AndroidStop: Tool = {
  name: 'android_stop', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Stop one Android emulator by adb serial, or all running emulators if no serial is given.',
  schema: { type: 'object', properties: { serial: { type: 'string' } } },
  async run(_i, input) { try { return { output: await androidStop(input.serial ? String(input.serial) : undefined) } } catch (e) { return { output: 'android_stop failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const AndroidInstall: Tool = {
  name: 'android_install', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Install an APK on an Android emulator/device with adb install -r.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, apk_path: { type: 'string' } }, required: ['serial', 'apk_path'] },
  async run(_i, input) { try { return { output: await androidInstall(String(input.serial || ''), String(input.apk_path || '')) } } catch (e) { return { output: 'android_install failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const AndroidLaunch: Tool = {
  name: 'android_launch', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Launch an Android app by package name (optional activity like .MainActivity).',
  schema: { type: 'object', properties: { serial: { type: 'string' }, package: { type: 'string' }, activity: { type: 'string' } }, required: ['serial', 'package'] },
  async run(_i, input) { try { return { output: await androidLaunch(String(input.serial || ''), String(input.package || ''), input.activity ? String(input.activity) : undefined) } } catch (e) { return { output: 'android_launch failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const AndroidOpenUrl: Tool = {
  name: 'android_open_url', group: 'core', readOnly: false, parallel: false, available: gate,
  description: () => 'Open an http/https or deep-link URL in an Android emulator via am start.',
  schema: { type: 'object', properties: { serial: { type: 'string' }, url: { type: 'string' } }, required: ['serial', 'url'] },
  async run(_i, input) { try { return { output: await androidOpenUrl(String(input.serial || ''), String(input.url || '')) } } catch (e) { return { output: 'android_open_url failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const AndroidScreenshot: Tool = {
  name: 'android_screenshot', group: 'core', readOnly: true, parallel: true, available: gate,
  description: () => 'Take a screenshot of an Android emulator/device with adb screencap and attach it as an image.',
  schema: { type: 'object', properties: { serial: { type: 'string' } }, required: ['serial'] },
  async run(_i, input) { try { const shot = await androidScreenshot(String(input.serial || '')); return { output: 'Android screenshot (' + input.serial + ').', image: shot } } catch (e) { return { output: 'android_screenshot failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
