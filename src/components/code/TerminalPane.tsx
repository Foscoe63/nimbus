import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { RotateCcw } from 'lucide-react'
import { Button } from '../common'
import { api } from '../../lib/api'
import type { AppConfig } from '../../lib/types'
import { getT } from '../../lib/i18n'

interface Entry { term: Terminal; fit: FitAddon; ptyId: string | null; exited: boolean; opened: boolean; cwd: string; listeners: Set<() => void> }
const terms = new Map<string, Entry>()
const byPty = new Map<string, string>()
let wired = false

function wire(): void {
  if (wired) return
  wired = true
  api.onTermData((id, data) => { const k = byPty.get(id); if (k) terms.get(k)?.term.write(data) })
  api.onTermExit((id, code) => {
    const k = byPty.get(id)
    const e = k ? terms.get(k) : undefined
    if (!e) return
    e.exited = true
    const msg = code != null ? getT()('code.terminal.exitedCode', { code }) : getT()('code.terminal.exited')
    e.term.write('\r\n\x1b[2m' + msg + '\x1b[0m\r\n')
    e.listeners.forEach((l) => l())
  })
  new MutationObserver(() => { const th = themeFromTokens(); terms.forEach((e) => { e.term.options.theme = th }) })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette', 'data-contrast'] })
}

function themeFromTokens() {
  const cs = getComputedStyle(document.documentElement)
  const v = (n: string, d: string): string => cs.getPropertyValue(n).trim() || d
  const dark = document.documentElement.getAttribute('data-theme') !== 'light'
  const bg = v('--c-pane', dark ? '#21232d' : '#f1f0f4')
  return dark
    ? {
        background: bg, foreground: v('--c-text', '#ececec'), cursor: v('--c-text', '#ececec'), cursorAccent: bg, selectionBackground: 'rgba(0,126,207,0.35)',
        black: '#2b2e3a', red: '#ef6b5b', green: '#6fcf97', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#c6c6c6',
        brightBlack: '#6e7287', brightRed: '#ff8a7a', brightGreen: '#8fe0b0', brightYellow: '#f2d28f', brightBlue: '#85c4ff', brightMagenta: '#dc9bf0', brightCyan: '#7fd3dd', brightWhite: '#ffffff'
      }
    : {
        background: bg, foreground: v('--c-text', '#2b2926'), cursor: v('--c-text', '#2b2926'), cursorAccent: bg, selectionBackground: 'rgba(0,126,207,0.25)',
        black: '#2b2926', red: '#c8412f', green: '#1f8a58', yellow: '#a96b00', blue: '#0a6fb8', magenta: '#8250df', cyan: '#0e7490', white: '#7b756c',
        brightBlack: '#6b655c', brightRed: '#d9553f', brightGreen: '#2aa06a', brightYellow: '#c08400', brightBlue: '#1a82cf', brightMagenta: '#9a63ea', brightCyan: '#1593b0', brightWhite: '#2b2926'
      }
}

async function openPty(key: string, e: Entry): Promise<void> {
  e.exited = false
  const id = await api.termOpen({ cwd: e.cwd || undefined, cols: e.term.cols, rows: e.term.rows })
  e.ptyId = id
  byPty.set(id, key)
  e.listeners.forEach((l) => l())
}

export function disposeTerminal(key: string): void {
  const e = terms.get(key)
  if (!e) return
  if (e.ptyId) { byPty.delete(e.ptyId); void api.termClose(e.ptyId).catch(() => undefined) }
  try { e.term.dispose() } catch { /* ignore */ }
  terms.delete(key)
}

export function TerminalPane({ tabId, cwd, active, config }: { tabId: string; cwd: string; active: boolean; config: AppConfig }) {
  const t = getT()
  const host = useRef<HTMLDivElement>(null)
  const [exited, setExited] = useState(false)

  useEffect(() => {
    wire()
    const el = host.current
    if (!el) return
    let e = terms.get(tabId)
    if (!e) {
      const cs = getComputedStyle(document.documentElement)
      const mono = cs.getPropertyValue('--font-mono').trim() || 'Menlo, monospace'
      const family = config.appearance.codeFont ? '"' + config.appearance.codeFont.replace(/"/g, '') + '", ' + mono : mono
      const term = new Terminal({
        fontFamily: family, fontSize: config.appearance.codeFontSize || 13, cursorBlink: true, allowProposedApi: false,
        theme: themeFromTokens(), scrollback: 5000, macOptionIsMeta: true, convertEol: false
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      e = { term, fit, ptyId: null, exited: false, opened: false, cwd, listeners: new Set() }
      terms.set(tabId, e)
      const ent = e
      term.onData((d) => { if (ent.ptyId && !ent.exited) void api.termWrite(ent.ptyId, d) })
      term.onResize(({ cols, rows }) => { if (ent.ptyId) void api.termResize(ent.ptyId, cols, rows).catch(() => undefined) })
    }
    const ent = e
    const sync = (): void => setExited(ent.exited)
    ent.listeners.add(sync)
    if (!ent.opened) {
      ent.term.open(el)
      ent.opened = true
      try { ent.fit.fit() } catch { /* hidden */ }
      void openPty(tabId, ent)
    } else if (ent.term.element && ent.term.element.parentElement !== el) {
      el.appendChild(ent.term.element)
    }
    sync()
    const doFit = (): void => {
      if (!el.offsetWidth || !el.offsetHeight) return
      try { ent.fit.fit() } catch { /* ignore */ }
    }
    const ro = new ResizeObserver(doFit)
    ro.observe(el)
    return () => { ro.disconnect(); ent.listeners.delete(sync) }
  }, [tabId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) return
    const e = terms.get(tabId)
    if (!e) return
    const t = setTimeout(() => { try { e.fit.fit() } catch { /* ignore */ } e.term.focus() }, 30)
    return () => clearTimeout(t)
  }, [active, tabId])

  useEffect(() => {
    const e = terms.get(tabId)
    if (!e) return
    e.term.options.fontSize = config.appearance.codeFontSize || 13
  }, [config.appearance.codeFontSize, tabId])

  return (
    <div className="cd-term-wrap">
      <div className="cd-term" ref={host} />
      {exited && (
        <div className="cd-term-exit">
          <Button size="sm" icon={<RotateCcw size={13} />} onClick={() => { const e = terms.get(tabId); if (e) { e.term.clear(); void openPty(tabId, e) } }}>{t('code.terminal.restart')}</Button>
        </div>
      )}
    </div>
  )
}
