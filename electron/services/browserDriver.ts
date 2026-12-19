// Electron implementations of the agent-core BrowserDriver + screen capture.
// One hidden BrowserWindow per tab, created lazily and closed on dispose. Also backs browser_repl's
// structured RPC surface (tabs, navigation, Playwright-style locators/ARIA snapshots/waits).
import { BrowserWindow, desktopCapturer, screen } from 'electron'
import type { BrowserDriver } from '../agent/types'

const LOAD_TIMEOUT = 30000

interface ConsoleEntry { type: string; text: string }
interface TabState {
  id: string
  win: BrowserWindow
  console: ConsoleEntry[]
  navigations: Array<{ url: string; at: number }>
  createdAt: number
}

// Runs inside the page. Must be completely self-contained (passed to executeJavaScript via toString()).
async function domActionInPage(params: any): Promise<any> {
  const spec = params && params.spec ? params.spec : { kind: 'css', value: params && params.selector ? params.selector : 'body' }
  const action = String(params && params.action || 'count')
  const arg = params ? params.arg : undefined
  const opts = params && params.options ? params.options : {}
  const norm = (s: any): string => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  const visible = (el: Element | null): boolean => {
    if (!el || !(el as HTMLElement).getBoundingClientRect) return false
    const r = (el as HTMLElement).getBoundingClientRect()
    const st = getComputedStyle(el as Element)
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0' && (el as HTMLElement).offsetParent !== null || st.position === 'fixed'
  }
  const roleOf = (el: Element): string => {
    const explicit = (el.getAttribute('role') || '').split(/\s+/)[0].toLowerCase()
    if (explicit) return explicit
    const tag = el.tagName.toLowerCase()
    if (tag === 'button') return 'button'
    if (tag === 'a' && el.hasAttribute('href')) return 'link'
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      const t = (el.getAttribute('type') || 'text').toLowerCase()
      if (t === 'checkbox') return 'checkbox'
      if (t === 'radio') return 'radio'
      if (t === 'range') return 'slider'
      if (t === 'button' || t === 'submit' || t === 'reset') return 'button'
      return 'textbox'
    }
    if (tag === 'select') return (el as HTMLSelectElement).multiple ? 'listbox' : 'combobox'
    if (tag === 'img') return 'img'
    if (tag === 'ul' || tag === 'ol') return 'list'
    if (tag === 'li') return 'listitem'
    if (tag === 'table') return 'table'
    if (tag === 'tr') return 'row'
    if (tag === 'td') return 'cell'
    if (tag === 'th') return 'columnheader'
    if (tag === 'nav') return 'navigation'
    if (tag === 'main') return 'main'
    if (tag === 'form') return 'form'
    if (tag === 'dialog') return 'dialog'
    if (tag === 'option') return 'option'
    if ((el as HTMLElement).isContentEditable) return 'textbox'
    return ''
  }
  const nameOf = (el: Element): string => {
    const aria = el.getAttribute('aria-label')
    if (aria) return norm(aria)
    const lb = el.getAttribute('aria-labelledby')
    if (lb) {
      const t = lb.split(/\s+/).map((id) => { const n = document.getElementById(id); return n ? (n as HTMLElement).innerText : '' }).join(' ')
      if (norm(t)) return norm(t)
    }
    if (el.id) {
      try { const l = document.querySelector('label[for="' + (window as any).CSS.escape(el.id) + '"]'); if (l) return norm((l as HTMLElement).innerText) } catch (e) {}
    }
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      const l = el.closest('label'); if (l) return norm((l as HTMLElement).innerText)
      const ph = el.getAttribute('placeholder'); if (ph) return norm(ph)
      const val = (el as HTMLInputElement).value
      if (tag !== 'SELECT' && (el.getAttribute('type') || '').toLowerCase() !== 'password' && val) return norm(val)
    }
    if (tag === 'IMG') return norm(el.getAttribute('alt') || '')
    const t = norm((el as HTMLElement).innerText || el.textContent || '')
    if (t) return t.slice(0, 160)
    return norm(el.getAttribute('title') || '')
  }
  const matchText = (hay: string, needle: unknown, exact?: boolean): boolean => {
    const h = hay.toLowerCase(); const n = norm(needle).toLowerCase()
    if (!n) return true
    return exact ? h === n : h.includes(n)
  }
  const labelText = (el: Element): string => {
    const l = el.closest('label'); if (l) return norm((l as HTMLElement).innerText)
    const id = el.id
    if (id) { try { const x = document.querySelector('label[for="' + (window as any).CSS.escape(id) + '"]'); if (x) return norm((x as HTMLElement).innerText) } catch (e) {} }
    return norm(el.getAttribute('aria-label') || '')
  }
  const all = (): Element[] => {
    const kind = String(spec.kind || 'css')
    let els: Element[] = []
    if (kind === 'css') {
      els = Array.from(document.querySelectorAll(String(spec.value || 'body')))
    } else if (kind === 'ref') {
      els = Array.from(document.querySelectorAll('[data-nimbus-ref="' + String(spec.value || '').replace(/"/g, '') + '"]'))
    } else if (kind === 'testid') {
      els = Array.from(document.querySelectorAll('[data-testid="' + String(spec.value || '').replace(/"/g, '') + '"]'))
    } else if (kind === 'placeholder') {
      els = Array.from(document.querySelectorAll('[placeholder]')).filter((e) => matchText(e.getAttribute('placeholder') || '', spec.value, spec.options && spec.options.exact))
    } else if (kind === 'alt') {
      els = Array.from(document.querySelectorAll('[alt]')).filter((e) => matchText(e.getAttribute('alt') || '', spec.value, spec.options && spec.options.exact))
    } else if (kind === 'title') {
      els = Array.from(document.querySelectorAll('[title]')).filter((e) => matchText(e.getAttribute('title') || '', spec.value, spec.options && spec.options.exact))
    } else if (kind === 'label') {
      els = Array.from(document.querySelectorAll('input,textarea,select,[contenteditable="true"],[role="textbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="switch"]')).filter((e) => matchText(labelText(e), spec.value, spec.options && spec.options.exact))
    } else if (kind === 'text') {
      const exact = spec.options && spec.options.exact
      const candidates = Array.from(document.querySelectorAll('body *')).filter((e) => {
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(e.tagName)) return false
        const txt = norm((e as HTMLElement).innerText || e.textContent || '')
        return matchText(txt, spec.value, exact)
      })
      els = candidates.filter((e) => !Array.from(e.children).some((c) => matchText(norm((c as HTMLElement).innerText || c.textContent || ''), spec.value, exact)))
      if (!els.length) els = candidates
    } else if (kind === 'role') {
      const role = String(spec.value || '').toLowerCase()
      const nameOpt = spec.options && spec.options.name
      els = Array.from(document.querySelectorAll('body *')).filter((e) => roleOf(e) === role && (nameOpt === undefined || matchText(nameOf(e), nameOpt, spec.options && spec.options.exact)))
    } else {
      try { els = Array.from(document.querySelectorAll(String(spec.value || 'body'))) } catch (e) { throw new Error('Invalid CSS selector: ' + String(spec.value)) }
    }
    const filters = Array.isArray(spec.filters) ? spec.filters : []
    for (const f of filters) {
      if (f && f.visible) els = els.filter(visible)
      if (f && f.hasText !== undefined) els = els.filter((e) => matchText(norm((e as HTMLElement).innerText || e.textContent || ''), f.hasText, false))
      if (f && f.hasNotText !== undefined) els = els.filter((e) => !matchText(norm((e as HTMLElement).innerText || e.textContent || ''), f.hasNotText, false))
    }
    const nth = spec.nth
    if (typeof nth === 'number') els = els[nth] ? [els[nth]] : []
    else if (nth === 'first') els = els.slice(0, 1)
    else if (nth === 'last') els = els.slice(-1)
    return els
  }
  const pick = (): Element => {
    const els = all()
    if (!els.length) throw new Error('No element matched locator ' + JSON.stringify(spec))
    const vis = els.filter(visible)
    if (opts.strict !== false && vis.length > 1 && action !== 'count' && action !== 'allTextContents' && action !== 'allInnerTexts' && action !== 'evaluateAll') throw new Error('Locator matched ' + vis.length + ' visible elements; use first(), nth() or filter({visible:true})')
    const el = (vis.length ? vis : els)[0]
    if (!el) throw new Error('No visible element matched locator')
    return el
  }
  const setNativeValue = (el: Element, value: string): void => {
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const proto = tag === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
      const desc = Object.getOwnPropertyDescriptor(proto, 'value')
      if (desc && desc.set) desc.set.call(el, value); else (el as HTMLInputElement).value = value
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }))
    } else if ((el as HTMLElement).isContentEditable) {
      (el as HTMLElement).innerText = value; el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
    } else if (tag === 'SELECT') {
      const sel = el as HTMLSelectElement
      for (const o of Array.from(sel.options)) o.selected = o.value === value || o.label === value
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }))
    } else throw new Error('Element is not fillable: ' + tag.toLowerCase())
  }
  const ariaSnapshot = (root: Element, maxDepth: number): string[] => {
    const lines: string[] = []
    const roleSet = new Set(['button', 'link', 'heading', 'textbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'img', 'list', 'listitem', 'table', 'row', 'cell', 'columnheader', 'navigation', 'main', 'form', 'dialog', 'slider', 'switch', 'menuitem', 'tab'])
    let counter = 0
    const walk = (el: Element, level: number): void => {
      if (level > maxDepth) return
      const role = roleOf(el)
      if (role && roleSet.has(role) && visible(el)) {
        counter++
        const ref = 'e' + counter
        el.setAttribute('data-nimbus-ref', ref)
        const name = nameOf(el)
        const value = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ? (' value=' + JSON.stringify((el as HTMLInputElement).value)) : ''
        lines.push('  '.repeat(level) + '- ' + role + (name ? ' ' + JSON.stringify(name) : '') + ' [ref=' + ref + ']' + value)
      }
      for (const c of Array.from(el.children)) {
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(c.tagName)) continue
        walk(c, role && roleSet.has(role) && visible(el) ? level + 1 : level)
      }
    }
    for (const c of Array.from(root.children)) walk(c, 0)
    return lines
  }
  if (action === 'ariaSnapshot') {
    try { document.querySelectorAll('[data-nimbus-ref]').forEach((e) => e.removeAttribute('data-nimbus-ref')) } catch (e) {}
    const lines = ariaSnapshot(document.body, Number(opts.depth) > 0 ? Number(opts.depth) : 8)
    return lines.join('\n') || '(empty accessibility tree)'
  }
  if (action === 'count') return (opts.visibleOnly ? all().filter(visible) : all()).length
  if (action === 'allTextContents') return all().map((e) => e.textContent || '')
  if (action === 'allInnerTexts') return all().map((e) => (e as HTMLElement).innerText || '')
  if (action === 'content') return document.documentElement ? document.documentElement.outerHTML : ''
  if (action === 'evaluateAll') {
    const els = all()
    // eslint-disable-next-line no-new-func
    const fn = (0, eval)('(' + String(arg && arg.code || 'x => x.length') + ')')
    return await Promise.resolve(fn(els, arg && arg.arg))
  }
  const el = pick()
  const scroll = (): void => { try { el.scrollIntoView({ block: 'center', inline: 'center' }) } catch (e) {} }
  if (action === 'click') { scroll(); (el as HTMLElement).click(); return null }
  if (action === 'dblclick') { scroll(); el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window })); return null }
  if (action === 'hover') { scroll(); el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false })); el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); return null }
  if (action === 'focus') { (el as HTMLElement).focus(); return null }
  if (action === 'blur') { (el as HTMLElement).blur(); return null }
  if (action === 'scrollIntoViewIfNeeded') { scroll(); return null }
  if (action === 'fill') { scroll(); setNativeValue(el, String(arg == null ? '' : arg)); return null }
  if (action === 'type') { scroll(); (el as HTMLElement).focus(); const cur = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? (el as HTMLInputElement).value : (el as HTMLElement).innerText || ''; setNativeValue(el, cur + String(arg == null ? '' : arg)); return null }
  if (action === 'clear') { scroll(); setNativeValue(el, ''); return null }
  if (action === 'press') {
    ;(el as HTMLElement).focus()
    const key = String(arg || '').split('+').pop() || ''
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }))
    if (key === 'Enter' && el.tagName === 'INPUT') { const f = (el as HTMLInputElement).form; if (f) f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }
    return null
  }
  if (action === 'setChecked' || action === 'check' || action === 'uncheck') {
    const on = action === 'check' ? true : action === 'uncheck' ? false : Boolean(arg)
    if ((el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio') { (el as HTMLInputElement).checked = on; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) }
    else if (el.getAttribute('role') === 'switch' || el.getAttribute('aria-checked') !== null) el.setAttribute('aria-checked', on ? 'true' : 'false')
    else throw new Error('Element is not a checkbox, radio or switch')
    return null
  }
  if (action === 'selectOption') {
    if (el.tagName !== 'SELECT') throw new Error('Element is not a <select>')
    const sel = el as HTMLSelectElement
    const choices = Array.isArray(arg) ? arg : [arg]
    const picked: string[] = []
    for (const c of choices) {
      let opt: HTMLOptionElement | undefined
      if (typeof c === 'number') opt = sel.options[c]
      else if (c && typeof c === 'object') { const x: any = c; opt = sel.options[Number(x.index || 0)]; if (x.value !== undefined) opt = Array.from(sel.options).find((o) => o.value === String(x.value)); else if (x.label !== undefined) opt = Array.from(sel.options).find((o) => o.label === String(x.label)) }
      else opt = Array.from(sel.options).find((o) => o.value === String(c)) || Array.from(sel.options).find((o) => o.label === String(c))
      if (!opt) throw new Error('No option matched ' + JSON.stringify(c))
      opt.selected = true; picked.push(opt.value)
    }
    sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true }))
    return picked
  }
  if (action === 'textContent') return el.textContent
  if (action === 'innerText') return (el as HTMLElement).innerText
  if (action === 'innerHTML') return el.innerHTML
  if (action === 'inputValue') return (el as HTMLInputElement).value
  if (action === 'getAttribute') return el.getAttribute(String(arg || ''))
  if (action === 'isVisible') return visible(el)
  if (action === 'isHidden') return !visible(el)
  if (action === 'isEnabled') return !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true'
  if (action === 'isDisabled') return Boolean((el as HTMLButtonElement).disabled) || el.getAttribute('aria-disabled') === 'true'
  if (action === 'isChecked') return (el as HTMLInputElement).checked === true || el.getAttribute('aria-checked') === 'true'
  if (action === 'isEditable') return !(el as HTMLInputElement).disabled && !(el as HTMLInputElement).readOnly
  if (action === 'evaluate') {
    // eslint-disable-next-line no-new-func
    const fn = (0, eval)('(' + String(arg && arg.code || 'x => x') + ')')
    return await Promise.resolve(fn(el, arg && arg.arg))
  }
  if (action === 'screenshotRect') { scroll(); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } }
  if (action === 'waitForState') {
    const state = String(opts.state || 'visible')
    if (state === 'visible') return visible(el)
    if (state === 'hidden') return !visible(el)
    if (state === 'attached') return Boolean(el)
    if (state === 'detached') return false
    return false
  }
  throw new Error('Unsupported DOM action: ' + action)
}

export class ElectronBrowserDriver implements BrowserDriver {
  private tabs = new Map<string, TabState>()
  private activeId: string | null = null
  private seq = 0

  private createTab(): TabState {
    const id = 'tab' + (++this.seq)
    const win = new BrowserWindow({
      width: 1280,
      height: 900,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false }
    })
    const tab: TabState = { id, win, console: [], navigations: [], createdAt: Date.now() }
    win.webContents.on('console-message', (_e, level, message) => {
      const type = level >= 3 ? 'error' : level === 2 ? 'warning' : 'log'
      if (tab.console.length < 200) tab.console.push({ type, text: String(message || '').slice(0, 2000) })
    })
    win.webContents.on('did-navigate', (_e, url) => { if (tab.navigations.length < 200) tab.navigations.push({ url, at: Date.now() }) })
    win.webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame && tab.navigations.length < 200) tab.navigations.push({ url, at: Date.now() }) })
    win.on('closed', () => { this.tabs.delete(id); if (this.activeId === id) this.activeId = this.tabs.size ? Array.from(this.tabs.keys())[0] : null })
    this.tabs.set(id, tab)
    if (!this.activeId) this.activeId = id
    return tab
  }

  private ensureTab(id?: unknown): TabState {
    if (id !== undefined && id !== null && id !== '') {
      const t = this.tabs.get(String(id))
      if (!t || t.win.isDestroyed()) throw new Error('No such browser tab: ' + id)
      return t
    }
    if (this.activeId) {
      const t = this.tabs.get(this.activeId)
      if (t && !t.win.isDestroyed()) return t
    }
    return this.createTab()
  }

  private info(tab: TabState): { id: string; title: string; url: string; active: boolean } {
    let title = ''
    let url = ''
    try { title = tab.win.webContents.getTitle() } catch { /* gone */ }
    try { url = tab.win.webContents.getURL() } catch { /* gone */ }
    return { id: tab.id, title: title || '', url: url || '', active: tab.id === this.activeId }
  }

  private async load(tab: TabState, url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<void> {
    if (tab.win.isDestroyed()) throw new Error('Tab was closed')
    const timeout = Math.max(500, Math.min(Number(opts && opts.timeout) || 15000, 40000))
    const wc = tab.win.webContents
    const loaded = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('Navigation timed out after ' + timeout + 'ms: ' + url)) }, timeout)
      const onFail = (_e: any, code: number, desc: string, _u: string, isMain: boolean) => { if (isMain && code !== -3) { cleanup(); reject(new Error('Failed to load ' + url + ': ' + desc)) } }
      const onDone = () => {
        const waitUntil = opts && opts.waitUntil
        if (waitUntil === 'commit') { cleanup(); resolve(); return }
        if (waitUntil === 'networkidle') { setTimeout(() => { cleanup(); resolve() }, 600); return }
        cleanup(); resolve()
      }
      const cleanup = () => { clearTimeout(timer); wc.removeListener('did-finish-load', onDone); wc.removeListener('did-fail-load', onFail) }
      wc.on('did-finish-load', onDone)
      wc.on('did-fail-load', onFail)
    })
    try { await wc.loadURL(url) } catch (e) {
      // did-fail-load carries the useful message; keep the original error if it fires first.
      throw e instanceof Error ? e : new Error(String(e))
    }
    await loaded
  }

  async open(url: string): Promise<void> {
    const tab = this.ensureTab()
    this.activeId = tab.id
    await this.load(tab, url, { waitUntil: 'load', timeout: LOAD_TIMEOUT })
  }

  async text(): Promise<string> {
    const tab = this.ensureTab()
    const raw = await tab.win.webContents.executeJavaScript(
      "(() => { const c = document.cloneNode(true); c.querySelectorAll('script,style,noscript,svg,iframe,nav,footer,form').forEach((e) => e.remove()); const main = c.querySelector('main,article') || c.body; return (c.title ? '# ' + c.title + '\n\n' : '') + (main ? main.innerText || main.textContent || '' : ''); })()",
      true
    ) as string
    return String(raw || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').slice(0, 100000).trim()
  }

  async screenshot(): Promise<{ mime: string; data: string } | null> {
    const tab = this.ensureTab()
    if (tab.win.isDestroyed()) return null
    const img = await tab.win.webContents.capturePage()
    return { mime: 'image/png', data: img.toPNG().toString('base64') }
  }

  async clickText(text?: string, selector?: string): Promise<string> {
    const tab = this.ensureTab()
    const spec = selector ? { kind: 'css', value: selector } : { kind: 'text', value: text || '', options: { exact: false } }
    const label = await tab.win.webContents.executeJavaScript('(() => { const spec=' + JSON.stringify(spec) + '; const els=Array.from(document.querySelectorAll("a,button,[role=button],input[type=submit],input[type=button],summary,label")); const t=' + JSON.stringify(String(text || '').toLowerCase()) + '; const el=els.find(e=>((e.innerText||e.value||e.getAttribute("aria-label")||"")).toLowerCase().includes(t)) || (spec.kind==="css" ? document.querySelector(spec.value) : null); if(!el) return null; el.scrollIntoView({block:"center"}); const out=(el.innerText||el.value||el.getAttribute("aria-label")||el.tagName||"element").toString().trim().slice(0,80); el.click(); return out; })()', true) as string | null
    if (label == null) throw new Error('No matching element found')
    return String(label)
  }

  async typeText(selector: string, text: string): Promise<void> {
    await this.dom({ kind: 'css', value: selector }, 'fill', text, {})
  }

  async evaluate(script: string): Promise<string> {
    const tab = this.ensureTab()
    const wrapped = '(async () => { try { const v = await (async () => { ' + script + ' })(); return JSON.stringify(v === undefined ? null : v); } catch (e) { return JSON.stringify({ __error: String(e && e.message || e) }); } })()'
    const raw = await tab.win.webContents.executeJavaScript(wrapped, true) as string
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && v.__error) throw new Error(String(v.__error))
    return typeof raw === 'string' ? raw : JSON.stringify(raw)
  }

  private async dom(spec: unknown, action: string, arg: unknown, options: Record<string, unknown>): Promise<unknown> {
    const tab = this.ensureTab()
    const fnSource = '(' + domActionInPage.toString() + ')'
    const call = fnSource + '(' + JSON.stringify({ spec, action, arg, options }) + ')'
    return await tab.win.webContents.executeJavaScript(call, true)
  }

  private async evalOn(tab: TabState, code: string, isFunction: boolean, arg: unknown): Promise<unknown> {
    const wc = tab.win.webContents
    const wrapped = isFunction
      ? '(async () => { const __arg = ' + JSON.stringify(arg === undefined ? null : arg) + '; const __fn = (' + code + '); return await __fn(__arg); })()'
      : '(async () => { return (' + code + '); })()'
    return await wc.executeJavaScript(wrapped, true)
  }

  /** Structured RPC surface for browser_repl. */
  async exec(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const tabParam = params.tabId !== undefined ? params.tabId : params.id
    switch (method) {
      case 'tabs.list': return Array.from(this.tabs.values()).filter((t) => !t.win.isDestroyed()).map((t) => this.info(t))
      case 'tabs.create': {
        const tab = this.createTab()
        if (params.active === true || !this.activeId) this.activeId = tab.id
        const url = params.url === undefined || params.url === null ? '' : String(params.url)
        if (url && url !== 'about:blank') await this.load(tab, url, { waitUntil: String(params.waitUntil || 'load'), timeout: Number(params.timeout) || 15000 })
        if (params.active === true) this.activeId = tab.id
        return this.info(tab)
      }
      case 'tabs.get': { const tab = this.ensureTab(tabParam); return this.info(tab) }
      case 'tabs.getActive': { if (!this.activeId) return null; const t = this.tabs.get(this.activeId); return t && !t.win.isDestroyed() ? this.info(t) : null }
      case 'tabs.switch': { const tab = this.tabs.get(String(params.id || '')); if (!tab || tab.win.isDestroyed()) throw new Error('No such browser tab: ' + params.id); this.activeId = tab.id; return this.info(tab) }
      case 'tabs.close': {
        const id = String(params.id || (this.activeId || ''))
        const tab = this.tabs.get(id); if (!tab) return null
        this.tabs.delete(id); if (this.activeId === id) this.activeId = this.tabs.size ? Array.from(this.tabs.keys())[0] : null
        try { tab.win.close() } catch { /* gone */ }
        return null
      }
      case 'page.info': { const tab = this.ensureTab(tabParam); return this.info(tab) }
      case 'page.goto': {
        const tab = this.ensureTab(tabParam)
        let url = String(params.url || '')
        try { if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = new URL(url, tab.win.webContents.getURL() || 'https://localhost/').toString() } catch { throw new Error('Invalid URL: ' + url) }
        if (!/^(https?:|about:|data:|file:)/i.test(url)) throw new Error('browser_repl only navigates to http(s), about:, data: or artifact file: URLs.')
        await this.load(tab, url, { waitUntil: String(params.waitUntil || 'load'), timeout: Number(params.timeout) || 15000 })
        return this.info(tab)
      }
      case 'page.reload': {
        const tab = this.ensureTab(tabParam); const wc = tab.win.webContents
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { cleanup(); resolve() }, Math.min(Number(params.timeout) || 15000, 40000))
          const done = () => { cleanup(); resolve() }
          const cleanup = () => { clearTimeout(timer); wc.removeListener('did-finish-load', done) }
          wc.once('did-finish-load', done); wc.reload()
        })
        return this.info(tab)
      }
      case 'page.goBack':
      case 'page.goForward': {
        const tab = this.ensureTab(tabParam); const wc = tab.win.webContents as any
        const hist = wc.navigationHistory
        const can = method === 'page.goBack' ? hist?.canGoBack?.() : hist?.canGoForward?.()
        if (!can) throw new Error('Cannot go ' + (method === 'page.goBack' ? 'back' : 'forward') + ' from this page')
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { cleanup(); resolve() }, Math.min(Number(params.timeout) || 10000, 30000))
          const done = () => { cleanup(); resolve() }
          const cleanup = () => { clearTimeout(timer); wc.removeListener('did-finish-load', done); wc.removeListener('did-navigate', done) }
          wc.once('did-finish-load', done); wc.once('did-navigate', done)
          if (method === 'page.goBack') hist.goBack(); else hist.goForward()
        })
        return this.info(tab)
      }
      case 'page.content': { const tab = this.ensureTab(tabParam); return String(await tab.win.webContents.executeJavaScript('document.documentElement ? document.documentElement.outerHTML : ""', true)) }
      case 'page.url': { const tab = this.ensureTab(tabParam); return String(await tab.win.webContents.executeJavaScript('location.href', true)) }
      case 'page.title': { const tab = this.ensureTab(tabParam); return String(await tab.win.webContents.executeJavaScript('document.title', true)) }
      case 'page.evaluate': {
        const tab = this.ensureTab(tabParam)
        return await this.evalOn(tab, String(params.code || ''), params.isFunction === true, params.arg)
      }
      case 'page.viewportSize': { const tab = this.ensureTab(tabParam); const [w, h] = tab.win.getContentSize(); return { width: w, height: h } }
      case 'page.setViewportSize': { const tab = this.ensureTab(tabParam); const w = Math.max(200, Math.min(3000, Number(params.width) || 1280)); const h = Math.max(200, Math.min(2400, Number(params.height) || 900)); tab.win.setContentSize(w, h); return { width: w, height: h } }
      case 'page.waitForTimeout': { const ms = Math.max(0, Math.min(1000, Number(params.ms) || 300)); await new Promise((r) => setTimeout(r, ms)); return null }
      case 'page.waitForURL': {
        const tab = this.ensureTab(tabParam); const timeout = Math.max(100, Math.min(Number(params.timeout) || 10000, 40000)); const started = Date.now()
        const needle = String(params.url || ''); const regex = params.regex ? new RegExp(String(params.regex), String(params.flags || '')) : null
        for (;;) {
          let cur = ''
          try { cur = String(await tab.win.webContents.executeJavaScript('location.href', true)) } catch { /* navigating */ }
          const ok = regex ? regex.test(cur) : (params.exact ? cur === needle : cur === needle || cur.startsWith(needle) || cur.includes(needle))
          if (ok) return cur
          if (Date.now() - started > timeout) throw new Error('Timed out waiting for URL ' + needle)
          await new Promise((r) => setTimeout(r, 100))
        }
      }
      case 'page.waitForLoadState': {
        const tab = this.ensureTab(tabParam); const wc = tab.win.webContents
        if (!wc.isLoading()) return null
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { cleanup(); resolve() }, Math.min(Number(params.timeout) || 10000, 40000))
          const done = () => { cleanup(); resolve() }
          const cleanup = () => { clearTimeout(timer); wc.removeListener('did-stop-loading', done) }
          wc.once('did-stop-loading', done)
        })
        return null
      }
      case 'page.waitForFunction': {
        const tab = this.ensureTab(tabParam); const timeout = Math.max(100, Math.min(Number(params.timeout) || 10000, 40000)); const started = Date.now()
        for (;;) {
          let v: any
          try { v = await this.evalOn(tab, String(params.code || '() => true'), params.isFunction !== false, params.arg) } catch (e) { throw e }
          if (v) return v
          if (Date.now() - started > timeout) throw new Error('Timed out waiting for function')
          await new Promise((r) => setTimeout(r, 250))
        }
      }
      case 'page.waitForSelector': {
        const timeout = Math.max(100, Math.min(Number(params.timeout) || 10000, 40000)); const started = Date.now()
        const state = String(params.state || 'visible')
        for (;;) {
          let ok = false
          try {
            if (state === 'hidden' || state === 'detached') {
              const n = Number(await this.dom({ kind: 'css', value: params.selector, filters: state === 'hidden' ? [{ visible: true }] : [] }, 'count', null, {}))
              ok = state === 'hidden' ? n === 0 : n === 0
            } else if (state === 'attached') {
              ok = Number(await this.dom({ kind: 'css', value: params.selector }, 'count', null, {})) > 0
            } else {
              const n = Number(await this.dom({ kind: 'css', value: params.selector }, 'count', null, { visibleOnly: true }))
              ok = n > 0
            }
          } catch { ok = false }
          if (ok) return null
          if (Date.now() - started > timeout) throw new Error('Timed out waiting for selector ' + params.selector)
          await new Promise((r) => setTimeout(r, 120))
        }
      }
      case 'page.consoleMessages': { const tab = this.ensureTab(tabParam); return tab.console.slice(-200) }
      case 'page.pageErrors': { const tab = this.ensureTab(tabParam); return tab.console.filter((c) => c.type === 'error').map((c) => ({ message: c.text })) }
      case 'page.requests': {
        const tab = this.ensureTab(tabParam)
        try {
          const list = await tab.win.webContents.executeJavaScript('JSON.stringify((performance.getEntriesByType("resource") || []).slice(-200).map(e => ({ url: e.name, method: "GET", at: e.startTime })))', true)
          const resources = JSON.parse(String(list || '[]')) as Array<{ url: string; method: string; at: number }>
          return [...tab.navigations.map((n) => ({ url: n.url, method: 'GET', at: n.at })), ...resources].slice(-200)
        } catch { return tab.navigations.slice(-200).map((n) => ({ url: n.url, method: 'GET', at: n.at })) }
      }
      case 'page.screenshot': {
        const tab = this.ensureTab(tabParam)
        let img = await tab.win.webContents.capturePage()
        if (params.scale && Number(params.scale) < 1) { const s = Number(params.scale); img = img.resize({ width: Math.max(1, Math.round(img.getSize().width * s)), height: Math.max(1, Math.round(img.getSize().height * s)) }) }
        const size = img.getSize()
        return { mime: 'image/png', data: img.toPNG().toString('base64'), width: size.width, height: size.height }
      }
      case 'page.clickAt': {
        const tab = this.ensureTab(tabParam); const x = Math.round(Number(params.x) || 0); const y = Math.round(Number(params.y) || 0)
        const wc = tab.win.webContents
        wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
        return null
      }
      case 'page.scrollAt': {
        const tab = this.ensureTab(tabParam); const x = Math.round(Number(params.x) || 0); const y = Math.round(Number(params.y) || 0)
        tab.win.webContents.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: Number(params.dx) || 0, deltaY: Math.round(Number(params.dy) || 0) })
        return null
      }
      case 'dom': {
        // domActionInPage needs a real DOM node for evaluate/filter; use executeJavaScript in the requested tab.
        const tab = this.ensureTab(tabParam)
        const call = '(' + domActionInPage.toString() + ')(' + JSON.stringify({ spec: params.spec, action: params.action, arg: params.arg, options: params.options || {} }) + ')'
        return await tab.win.webContents.executeJavaScript(call, true)
      }
      case 'domAsync': {
        const tab = this.ensureTab(tabParam)
        const call = '(async () => (' + domActionInPage.toString() + ')(' + JSON.stringify({ spec: params.spec, action: params.action, arg: params.arg, options: params.options || {} }) + '))()'
        return await tab.win.webContents.executeJavaScript(call, true)
      }
      case 'tab.screenshot': {
        const tab = this.ensureTab(tabParam)
        // full-view screenshot (same as page.screenshot)
        const img = await tab.win.webContents.capturePage()
        return { mime: 'image/png', data: img.toPNG().toString('base64'), width: img.getSize().width, height: img.getSize().height }
      }
      default: throw new Error('Unsupported browser method: ' + method)
    }
  }

  close(): void {
    for (const tab of Array.from(this.tabs.values())) { try { if (!tab.win.isDestroyed()) tab.win.close() } catch { /* gone */ } }
    this.tabs.clear()
    this.activeId = null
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
