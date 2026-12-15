// Electron implementations of the agent-core BrowserDriver + screen capture.
// One hidden BrowserWindow shared by the run (created lazily, closed on dispose).
import { BrowserWindow, desktopCapturer, screen } from 'electron'
import type { BrowserDriver } from '../agent/types'
import { preloadPath } from './windows'

const LOAD_TIMEOUT = 30000

export class ElectronBrowserDriver implements BrowserDriver {
  private win: BrowserWindow | null = null

  private ensure(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win
    this.win = new BrowserWindow({
      width: 1280,
      height: 900,
      show: false,
      webPreferences: { preload: preloadPath(), contextIsolation: true, nodeIntegration: false, sandbox: false }
    })
    this.win.on('closed', () => { this.win = null })
    return this.win
  }

  async open(url: string): Promise<void> {
    const win = this.ensure()
    await Promise.race([
      win.loadURL(url),
      new Promise<never>((_res, rej) => setTimeout(() => rej(new Error('browser_open timed out after 30s: ' + url)), LOAD_TIMEOUT))
    ])
  }

  async text(): Promise<string> {
    const win = this.win
    if (!win || win.isDestroyed()) return ''
    const raw = await win.webContents.executeJavaScript(
      "(() => { const c = document.cloneNode(true); c.querySelectorAll('script,style,noscript,svg,iframe,nav,footer,form').forEach((e) => e.remove()); const main = c.querySelector('main,article') || c.body; return (c.title ? '# ' + c.title + '\n\n' : '') + (main ? main.innerText || main.textContent || '' : ''); })()",
      true
    ) as string
    return String(raw || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').slice(0, 100000).trim()
  }

  async screenshot(): Promise<{ mime: string; data: string } | null> {
    const win = this.win
    if (!win || win.isDestroyed()) return null
    const img = await win.webContents.capturePage()
    return { mime: 'image/png', data: img.toPNG().toString('base64') }
  }

  async clickText(text?: string, selector?: string): Promise<string> {
    const win = this.win
    if (!win || win.isDestroyed()) throw new Error('No page is open; call browser_open first')
    const script = "(() => { const sel = " + JSON.stringify(selector || '') + "; const txt = " + JSON.stringify(text || '') + "; let el = null; if (sel) el = document.querySelector(sel); if (!el && txt) { const all = Array.from(document.querySelectorAll('a,button,[role=button],input[type=submit],input[type=button],summary,label')); el = all.find((e) => (e.innerText || e.value || '').trim().toLowerCase().includes(txt.toLowerCase())) || null; } if (!el) return JSON.stringify({ error: 'No matching element found' }); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); const label = (el.innerText || el.value || el.getAttribute('aria-label') || el.tagName || 'element').toString().trim().slice(0, 80); el.click(); return JSON.stringify({ clicked: label, tag: el.tagName, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }); })()"
    const raw = await win.webContents.executeJavaScript(script, true) as string
    const v = JSON.parse(raw)
    if (v.error) throw new Error(v.error)
    return v.clicked + ' (' + v.tag + ')'
  }

  async typeText(selector: string, text: string): Promise<void> {
    const win = this.win
    if (!win || win.isDestroyed()) throw new Error('No page is open; call browser_open first')
    const script = "(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (!el) return JSON.stringify({ error: 'Selector not found: ' + " + JSON.stringify(selector) + " }); el.scrollIntoView({ block: 'center' }); el.focus(); if (el.isContentEditable) { document.execCommand('selectAll', false, null); document.execCommand('insertText', false, " + JSON.stringify('@@TEXT@@') + "); } else { const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set; if (setter) setter.call(el, " + JSON.stringify('@@TEXT@@') + "); else el.value = " + JSON.stringify('@@TEXT@@') + "; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } return JSON.stringify({ ok: true }); })()"
    const finalScript = script.split('"@@TEXT@@"').join(JSON.stringify(text))
    const raw = await win.webContents.executeJavaScript(finalScript, true) as string
    const v = JSON.parse(raw)
    if (v.error) throw new Error(v.error)
  }

  async evaluate(script: string): Promise<string> {
    const win = this.win
    if (!win || win.isDestroyed()) throw new Error('No page is open; call browser_open first')
    const wrapped = "(async () => { try { const v = await (async () => { " + script + " })(); return JSON.stringify(v === undefined ? null : v); } catch (e) { return JSON.stringify({ __error: String(e && e.message || e) }); } })()"
    const raw = await win.webContents.executeJavaScript(wrapped, true) as string
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && v.__error) throw new Error(String(v.__error))
    return typeof raw === 'string' ? raw : JSON.stringify(raw)
  }

  close(): void {
    try { if (this.win && !this.win.isDestroyed()) this.win.close() } catch { /* gone */ }
    this.win = null
  }
}

export async function capturePrimaryScreen(): Promise<{ mime: string; data: string } | null> {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1200 } })
  if (!sources.length) return null
  const primary = screen.getPrimaryDisplay()
  const src = sources.find((s) => {
    try {
      const d = screen.getDisplayMatching(s.display_id ? { x: 0, y: 0, width: primary.size.width, height: primary.size.height } : primary.bounds)
      void d
      return s.display_id === String(primary.id)
    } catch { return false }
  }) || sources[0]
  if (!src || src.thumbnail.isEmpty()) return null
  return { mime: 'image/png', data: src.thumbnail.toPNG().toString('base64') }
}
