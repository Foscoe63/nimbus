import type { Tool } from '../instance'
import { chromeExec } from '../../services/chromeBridge'

const run = async (method: string, params: Record<string, unknown> = {}, timeoutMs = 20000): Promise<unknown> => chromeExec(method, params, timeoutMs)

export const ChromeTabs: Tool = {
  name: 'chrome_tabs', group: 'browser', readOnly: true, parallel: true,
  description: () => 'List open tabs in the user’s real Chrome browser through the Nimbus Browser Bridge extension. Returns id, title, url, active and windowId.',
  schema: { type: 'object', properties: {} },
  async run() { try { return { output: JSON.stringify(await run('tabs'), null, 2) } } catch (e) { return { output: 'chrome_tabs failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const ChromeActiveTab: Tool = {
  name: 'chrome_active_tab', group: 'browser', readOnly: true, parallel: true,
  description: () => 'Return the active tab in the user’s real Chrome browser (id, title, url, windowId).',
  schema: { type: 'object', properties: {} },
  async run() { try { return { output: JSON.stringify(await run('active_tab'), null, 2) } } catch (e) { return { output: 'chrome_active_tab failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const ChromeNavigate: Tool = {
  name: 'chrome_navigate', group: 'browser', readOnly: false, parallel: false,
  description: () => 'Navigate an existing real Chrome tab (tab_id) or open a new tab (url) via the Nimbus Browser Bridge extension.',
  schema: { type: 'object', properties: { url: { type: 'string' }, tab_id: { type: 'number' } }, required: ['url'] },
  async run(_i, input) { try { const r = await run('navigate', { url: String(input.url || ''), tabId: input.tab_id ? Number(input.tab_id) : undefined }); return { output: JSON.stringify(r) } } catch (e) { return { output: 'chrome_navigate failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const ChromeEval: Tool = {
  name: 'chrome_eval', group: 'browser', readOnly: false, parallel: false,
  description: () => 'Evaluate a JavaScript expression in a real Chrome tab via the DevTools protocol through the Nimbus Browser Bridge extension. Returns the JSON value.',
  schema: { type: 'object', properties: { tab_id: { type: 'number' }, code: { type: 'string' } }, required: ['tab_id', 'code'] },
  async run(_i, input) { try { const r = await run('eval', { tabId: Number(input.tab_id), code: String(input.code || '') }, 30000); return { output: typeof r === 'string' ? r : JSON.stringify(r, null, 2) } } catch (e) { return { output: 'chrome_eval failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } } }
}
export const ChromeScreenshot: Tool = {
  name: 'chrome_screenshot', group: 'browser', readOnly: true, parallel: true,
  description: () => 'Capture a PNG screenshot of the active tab in real Chrome via the Nimbus Browser Bridge extension.',
  schema: { type: 'object', properties: {} },
  async run() {
    try {
      const r = await run('screenshot', {})
      const url = String(r || '')
      const m = url.match(/^data:image\/png;base64,(.+)$/)
      if (!m) return { output: 'Chrome did not return a PNG screenshot.', isError: true }
      return { output: 'Chrome screenshot.', image: { mime: 'image/png', data: m[1] } }
    } catch (e) { return { output: 'chrome_screenshot failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }
}
