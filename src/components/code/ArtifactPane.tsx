import { createElement, useEffect, useRef, useState } from 'react'
import { AppWindow, FolderOpen, RotateCw } from 'lucide-react'
import { Button, EmptyState, IconButton, Spinner } from '../common'
import { api } from '../../lib/api'
import { basename, isSvgPath } from './util'

function utf8ToBase64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  const CH = 0x8000
  let bin = ''
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CH)))
  }
  return btoa(bin)
}

export function ArtifactPane({ path }: { path: string; active: boolean }) {
  const [state, setState] = useState<{ src: string; svg: boolean } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const wv = useRef<any>(null)
  const isWebview = typeof window !== 'undefined' && !!(window as any).nimbus

  useEffect(() => {
    if (!path) { setState(null); return }
    let dead = false
    setState(null); setErr(null)
    api.readTextFile(path, 2_000_000)
      .then((text) => {
        if (dead) return
        if (!text.trim()) { setErr('This file is empty.'); return }
        const svg = isSvgPath(path)
        setErr(null)
        setState({ src: (svg ? 'data:image/svg+xml;base64,' : 'data:text/html;base64,') + utf8ToBase64(text), svg })
      })
      .catch((e) => { if (!dead) setErr(String((e as Error)?.message || e)) })
    return () => { dead = true }
  }, [path, nonce])

  const reload = (): void => {
    if (isWebview && wv.current) { try { wv.current.reload(); return } catch { /* fall through */ } }
    setNonce((n) => n + 1)
  }

  return (
    <div className="cd-pane-body cd-artifact">
      <div className="cd-pane-tools">
        <IconButton label="Reload preview" icon={<RotateCw size={14} />} onClick={reload} disabled={!state} />
        <div className="cd-pane-summary" title={path}>
          <AppWindow size={13} />
          <span className="nb-truncate">{path ? basename(path) : 'Artifact preview'}</span>
        </div>
        {path && <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void api.revealPath(path)} title="Reveal the file in Finder">Reveal in Finder</Button>}
      </div>
      <div className="cd-webview-wrap">
        {!path && <EmptyState compact icon={<AppWindow size={22} />} title="No artifact yet" description="Artifacts render HTML and SVG previews. Open an .html or .svg file from Files, or use Open preview on a file the agent wrote." />}
        {path && !state && !err && <div className="cd-pane-loading"><Spinner /></div>}
        {err && <EmptyState compact title="Couldn’t load preview" description={err + ' Artifacts render HTML/SVG previews; other files open as text in the Files tab.'} />}
        {state && !state.svg && isWebview && createElement('webview', { ref: wv, className: 'cd-webview', src: state.src, key: path + ':' + nonce })}
        {state && !state.svg && !isWebview && <iframe className="cd-webview cd-artifact-iframe" src={state.src} title={basename(path)} sandbox="allow-scripts" key={path + ':' + nonce} />}
        {state && state.svg && <img className="cd-artifact-svg" src={state.src} alt={basename(path)} key={path + ':' + nonce} />}
      </div>
    </div>
  )
}
