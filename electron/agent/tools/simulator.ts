import type { Tool } from '../instance'

function out(e: unknown): string { return e instanceof Error ? e.message : String(e) }

async function resolveUdid(inst: import('../instance').AgentInstance, v: unknown): Promise<{ udid: string } | { output: string; isError: true }> {
  const raw = String(v || '').trim()
  if (!raw) return { output: 'udid is required', isError: true }
  if (/^[0-9A-Fa-f-]{20,}$/.test(raw)) return { udid: raw }
  const devs = await inst.ctx.deps.simulator?.list()
  const hits = (devs || []).filter((d) => d.name.toLowerCase().includes(raw.toLowerCase()))
  if (hits.length === 1) return { udid: hits[0].udid }
  if (!hits.length) return { output: 'No simulator device matches "' + raw + '". Use simulator_list to see devices.', isError: true }
  return { output: 'Multiple devices match "' + raw + '": ' + hits.map((h) => h.name + ' (' + h.udid + ')').join(', ') + '. Be specific.', isError: true }
}

const gate = (inst: import('../instance').AgentInstance): boolean => inst.ctx.deps.config().iosSimulator && Boolean(inst.ctx.deps.simulator)

export const SimulatorList: Tool = {
  name: 'simulator_list',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'List iOS Simulator devices (name, udid, runtime, state).',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    try {
      const devs = await inst.ctx.deps.simulator?.list()
      return { output: devs && devs.length ? devs.map((d) => d.name + ' (' + d.udid + ') \u2014 ' + d.state + (d.runtime ? ' \u00b7 ' + d.runtime : '')).join('\n') : '(no simulator devices available)' }
    } catch (e) { return { output: 'simulator_list failed: ' + out(e), isError: true } }
  }
}

export const SimulatorBoot: Tool = {
  name: 'simulator_boot',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Boot an iOS Simulator device by udid or device-name substring (e.g. "iPhone 17"). Waits until boot completes. Asks for permission once per device.',
  schema: { type: 'object', properties: { udid: { type: 'string', description: 'udid or device name substring' }, name: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid || input.name)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.boot(r.udid); return { output: 'Simulator booted: ' + r.udid } } catch (e) { return { output: 'simulator_boot failed: ' + out(e), isError: true } }
  }
}

export const SimulatorShutdown: Tool = {
  name: 'simulator_shutdown',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Shut down an iOS Simulator device by udid or name substring.',
  schema: { type: 'object', properties: { udid: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.shutdown(r.udid); return { output: 'Simulator shut down: ' + r.udid } } catch (e) { return { output: 'simulator_shutdown failed: ' + out(e), isError: true } }
  }
}

export const SimulatorInstall: Tool = {
  name: 'simulator_install',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Install a built .app bundle onto a booted simulator (installs take a while on first boot).',
  schema: { type: 'object', properties: { udid: { type: 'string' }, app_path: { type: 'string' } }, required: ['udid', 'app_path'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.install(r.udid, String(input.app_path || '')); return { output: 'Installed ' + String(input.app_path) + ' on ' + r.udid } } catch (e) { return { output: 'simulator_install failed: ' + out(e), isError: true } }
  }
}

export const SimulatorLaunch: Tool = {
  name: 'simulator_launch',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Launch an app on a booted simulator by bundle id (terminates a running copy first).',
  schema: { type: 'object', properties: { udid: { type: 'string' }, bundle_id: { type: 'string' } }, required: ['udid', 'bundle_id'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.launch(r.udid, String(input.bundle_id || '')); return { output: 'Launched ' + String(input.bundle_id) + ' on ' + r.udid } } catch (e) { return { output: 'simulator_launch failed: ' + out(e), isError: true } }
  }
}

export const SimulatorScreenshot: Tool = {
  name: 'simulator_screenshot',
  group: 'core',
  readOnly: true,
  parallel: true,
  available: gate,
  description: () => 'Screenshot a booted simulator and return it as an image you can see. Note: taps/swipes cannot be sent to the simulator from here \u2014 use simulator_open_url / simulator_launch to drive it, and the screenshot to observe.',
  schema: { type: 'object', properties: { udid: { type: 'string' } }, required: ['udid'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try {
      const shot = await inst.ctx.deps.simulator?.screenshot(r.udid)
      if (!shot) return { output: 'Screenshot unavailable', isError: true }
      return { output: 'Simulator screenshot (' + r.udid + ').', image: shot }
    } catch (e) { return { output: 'simulator_screenshot failed: ' + out(e), isError: true } }
  }
}

export const SimulatorOpenUrl: Tool = {
  name: 'simulator_open_url',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: gate,
  description: () => 'Open a URL (http/https or app deep link) in a booted simulator.',
  schema: { type: 'object', properties: { udid: { type: 'string' }, url: { type: 'string' } }, required: ['udid', 'url'] },
  async run(inst, input) {
    const r = await resolveUdid(inst, input.udid)
    if ('output' in r) return r
    try { await inst.ctx.deps.simulator?.openUrl(r.udid, String(input.url || '')); return { output: 'Opened ' + String(input.url) + ' on ' + r.udid } } catch (e) { return { output: 'simulator_open_url failed: ' + out(e), isError: true } }
  }
}
