import path from 'path'
import type { Tool } from '../instance'
import { isInsideDir } from '../artifacts'

function fileUrlInside(url: string, inst: import('../instance').AgentInstance): boolean {
  try {
    const pathname = decodeURIComponent(new URL(url).pathname)
    const target = path.resolve(pathname)
    const roots = [inst.ctx.artifactsDir, inst.ctx.appDataDir].filter(Boolean) as string[]
    return roots.some((r) => isInsideDir(target, path.resolve(r)))
  } catch { return false }
}

const noDriver = (what: string): { output: string; isError: boolean } => ({ output: 'The in-app browser is unavailable right now (' + what + '), so ' + what + ' cannot run. Use WebFetch instead.', isError: true })

export const BrowserOpen: Tool = {
  name: 'browser_open',
  group: 'browser',
  readOnly: false,
  parallel: false,
  description: () => 'Open a URL in the built-in browser pane (hidden page state kept for browser_text/browser_screenshot). Loads for up to 30s and does not execute clicks. Asks for permission when the site is not on the allowed list (auto mode). Local artifact pages can be opened with a file: URL inside the artifacts folder (e.g. file:///…/artifacts/morning-brief/index.html).',
  schema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  async run(inst, input) {
    const url = String(input.url || '')
    if (!/^https?:\/\//i.test(url) && !url.startsWith('data:') && !(url.startsWith('file://') && fileUrlInside(url, inst))) return { output: 'Only http(s), data:, or file: URLs inside the artifacts folder can be opened.', isError: true }
    const d = inst.ctx.deps.browser
    if (!d) return noDriver('browser_open')
    try {
      await d.open(url)
      const t = (await d.text()).trim()
      return { output: 'Opened ' + url + '\nTitle/content preview:\n' + t.slice(0, 2000) }
    } catch (e) {
      return { output: 'browser_open failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
    }
  }
}

export const BrowserText: Tool = {
  name: 'browser_text',
  group: 'browser',
  readOnly: true,
  parallel: true,
  description: () => 'Extract readable text from the page currently open in the built-in browser (scripts/styles stripped). Open a page with browser_open first.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const d = inst.ctx.deps.browser
    if (!d) return noDriver('browser_text')
    try {
      const t = await d.text()
      return { output: t.trim() ? t.slice(0, 30000) : '(the page has no readable text)' }
    } catch (e) {
      return { output: 'browser_text failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
    }
  }
}

export const BrowserScreenshot: Tool = {
  name: 'browser_screenshot',
  group: 'browser',
  readOnly: true,
  parallel: true,
  description: () => 'Take a PNG screenshot of the page currently open in the built-in browser and attach it as an image you can see.',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const d = inst.ctx.deps.browser
    if (!d) return noDriver('browser_screenshot')
    try {
      const shot = await d.screenshot()
      if (!shot) return { output: 'No screenshot available (open a page with browser_open first).', isError: true }
      return { output: 'Screenshot of the browser page (' + shot.mime + ').', image: shot }
    } catch (e) {
      return { output: 'browser_screenshot failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
    }
  }
}

export const BrowserClick: Tool = {
  name: 'browser_click',
  group: 'browser',
  readOnly: false,
  parallel: false,
  description: () => 'Click an element on the currently open page, found by visible text (text) or CSS selector (selector). Scrolls it into view first.',
  schema: { type: 'object', properties: { text: { type: 'string' }, selector: { type: 'string' } } },
  async run(inst, input) {
    const d = inst.ctx.deps.browser
    if (!d) return noDriver('browser_click')
    try { const what = await d.clickText(input.text ? String(input.text) : undefined, input.selector ? String(input.selector) : undefined); return { output: 'Clicked ' + what } }
    catch (e) { return { output: 'browser_click failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }
}

export const BrowserType: Tool = {
  name: 'browser_type',
  group: 'browser',
  readOnly: false,
  parallel: false,
  description: () => 'Type text into an element on the currently open page (CSS selector; contenteditable and React-controlled inputs supported). Clears the field first.',
  schema: { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' } }, required: ['selector', 'text'] },
  async run(inst, input) {
    const d = inst.ctx.deps.browser
    if (!d) return noDriver('browser_type')
    try { await d.typeText(String(input.selector || ''), String(input.text || '')); return { output: 'Typed into ' + String(input.selector) } }
    catch (e) { return { output: 'browser_type failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }
}

export const BrowserEvaluate: Tool = {
  name: 'browser_evaluate',
  group: 'browser',
  readOnly: false,
  parallel: false,
  description: () => 'Evaluate JavaScript in the currently open page and return the (stringified) result. Use sparingly — prefer browser_click/browser_type.',
  schema: { type: 'object', properties: { script: { type: 'string' } }, required: ['script'] },
  async run(inst, input) {
    const d = inst.ctx.deps.browser
    if (!d) return noDriver('browser_evaluate')
    try { const out = await d.evaluate(String(input.script || '')); return { output: out.slice(0, 30000) } }
    catch (e) { return { output: 'browser_evaluate failed: ' + (e instanceof Error ? e.message : String(e)), isError: true } }
  }
}

export const ScreenCapture: Tool = {
  name: 'screen_capture',
  group: 'browser',
  readOnly: true,
  parallel: true,
  description: () => 'Capture a PNG screenshot of the primary screen and attach it as an image you can see. (Observation only — no synthetic clicks or typing.)',
  schema: { type: 'object', properties: {} },
  async run(inst) {
    const cap = inst.ctx.deps.captureScreen
    if (!cap) return { output: 'Screen capture is unavailable in this build/session.', isError: true }
    try {
      const shot = await cap()
      if (!shot) return { output: 'Screen capture returned nothing (no screen available or permission denied).', isError: true }
      return { output: 'Screenshot of the primary screen (' + shot.mime + ').', image: shot }
    } catch (e) {
      return { output: 'screen_capture failed: ' + (e instanceof Error ? e.message : String(e)), isError: true }
    }
  }
}
