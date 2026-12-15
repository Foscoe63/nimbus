import { createElement, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Globe, MoreHorizontal, RotateCw, Wrench, X } from 'lucide-react'
import { EmptyState, IconButton, Menu, Spinner } from '../common'
import { api } from '../../lib/api'
import { copyText } from './util'

export function normalizeUrl(input: string): string {
  const t = input.trim()
  if (!t) return ''
  if (/^(https?|file|about|data):/i.test(t)) return t
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(t)) return 'http://' + t
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(t)) return 'http://' + t
  if (!/\s/.test(t) && /^[^\s/]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(t)) return 'https://' + t
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(t)
}

export function BrowserPane({ tabId, initialUrl, partition, active, onMeta }: { tabId: string; initialUrl?: string; partition: string; active: boolean; onMeta(m: { url?: string; title?: string }): void }) {
  const wv = useRef<any>(null)
  const ready = useRef(false)
  const [started, setStarted] = useState(!!initialUrl)
  const [src] = useState(initialUrl || '')
  const [url, setUrl] = useState(initialUrl || '')
  const [shown, setShown] = useState(initialUrl || '')
  const [loading, setLoading] = useState(false)
  const [nav, setNav] = useState({ back: false, fwd: false })
  const [fail, setFail] = useState<string | null>(null)
  const pending = useRef<string | null>(null)

  useEffect(() => {
    const el = wv.current
    if (!el || !started) return
    const upd = (): void => { try { setNav({ back: el.canGoBack(), fwd: el.canGoForward() }) } catch { /* not ready */ } }
    const on = {
      'dom-ready': () => { ready.current = true; if (pending.current) { void el.loadURL(pending.current); pending.current = null } upd() },
      'did-start-loading': () => { setLoading(true); setFail(null) },
      'did-stop-loading': () => { setLoading(false); upd() },
      'did-navigate': (e: any) => { setShown(e.url); setUrl(e.url); onMeta({ url: e.url }); upd() },
      'did-navigate-in-page': (e: any) => { if (e.isMainFrame) { setShown(e.url); setUrl(e.url); onMeta({ url: e.url }); upd() } },
      'page-title-updated': (e: any) => onMeta({ title: e.title }),
      'did-fail-load': (e: any) => { if (e.errorCode !== -3 && e.isMainFrame) setFail(e.errorDescription || 'Could not load the page') }
    } as Record<string, (e: any) => void>
    for (const [k, f] of Object.entries(on)) el.addEventListener(k, f)
    return () => { for (const [k, f] of Object.entries(on)) el.removeEventListener(k, f) }
  }, [started]) // eslint-disable-line react-hooks/exhaustive-deps

  const go = (raw: string): void => {
    const u = normalizeUrl(raw)
    if (!u) return
    setUrl(u); setShown(u); onMeta({ url: u })
    if (!started) { pending.current = u; setStarted(true); return }
    if (ready.current) void wv.current?.loadURL(u).catch(() => undefined)
    else pending.current = u
  }
  useEffect(() => {
    // first navigation: use src attribute when we started with a URL, else load after dom-ready
  }, [])

  return (
    <div className="cd-pane-body cd-browser">
      <div className="cd-urlbar">
        <IconButton label="Back" icon={<ArrowLeft size={15} />} disabled={!nav.back} onClick={() => wv.current?.goBack()} />
        <IconButton label="Forward" icon={<ArrowRight size={15} />} disabled={!nav.fwd} onClick={() => wv.current?.goForward()} />
        <IconButton label={loading ? 'Stop' : 'Reload'} icon={loading ? <X size={15} /> : <RotateCw size={15} />} disabled={!started} onClick={() => (loading ? wv.current?.stop() : wv.current?.reload())} />
        <input
          className="cd-url"
          value={url}
          placeholder="Type a URL"
          aria-label="Address"
          spellCheck={false}
          autoFocus={active && !started}
          onChange={(e) => setUrl(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { if (e.key === 'Enter') { go(url); (e.target as HTMLInputElement).blur() } if (e.key === 'Escape') setUrl(shown) }}
        />
        {loading && <Spinner size={14} className="cd-url-spin" />}
        <Menu
          placement="bottom-end"
          items={[
            { id: 'ext', label: 'Open in default browser', icon: <ExternalLink size={14} />, disabled: !shown, onSelect: () => void api.openExternal(shown) },
            { id: 'copy', label: 'Copy URL', icon: <Copy size={14} />, disabled: !shown, onSelect: () => copyText(shown) },
            { id: 'dev', label: 'Open developer tools', icon: <Wrench size={14} />, disabled: !started, onSelect: () => { try { wv.current?.openDevTools() } catch { /* ignore */ } } }
          ]}
          trigger={(t) => <IconButton label="More" icon={<MoreHorizontal size={15} />} {...t} />}
        />
      </div>
      <div className="cd-webview-wrap">
        {!started && <EmptyState compact icon={<Globe size={22} />} title="New tab" description="Enter a URL above, or search the web." />}
        {started && createElement('webview', { ref: wv, className: 'cd-webview', src: src || 'about:blank', partition, key: tabId })}
        {fail && started && (
          <div className="cd-webview-fail"><EmptyState compact title="Couldn’t load this page" description={fail} /></div>
        )}
      </div>
    </div>
  )
}
