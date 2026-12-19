import { useEffect, useRef, useState } from 'react'
import { AppWindow, Download, FolderOpen, RotateCw } from 'lucide-react'
import { Button, EmptyState, IconButton, Spinner } from '../common'
import { api } from '../../lib/api'
import { injectArtifactBridge, kvIdForEntry, useArtifactBridge } from '../../lib/artifactBridge'
import {
  artifactStandaloneFromHtml,
  hasArtifactPreviewProtocol,
  hasArtifactStandaloneExport
} from '../../lib/artifactLibsApi'
import { artifactRuntimePreviewRegister } from '../../lib/artifactsRuntimeApi'
import { basename, isSvgPath } from './util'
import { useT } from '../../lib/i18n/useT'

function utf8ToBase64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  const CH = 0x8000
  let bin = ''
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CH)))
  }
  return btoa(bin)
}

function dirnameOf(p: string): string {
  const norm = String(p || '').replace(/\\/g, '/')
  const i = norm.lastIndexOf('/')
  return i > 0 ? norm.slice(0, i) : ''
}

function standaloneName(p: string): string {
  const base = basename(p) || 'artifact.html'
  return base.replace(/\.html?$/i, '') + '.standalone.html'
}

export function ArtifactPane({ path }: { path: string; active: boolean }) {
  const t = useT()
  const [state, setState] = useState<{ text: string; svg: boolean; previewUrl: string | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [saving, setSaving] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const kvId = kvIdForEntry(path)
  useArtifactBridge(iframeRef, kvId)

  useEffect(() => {
    if (!path) { setState(null); return }
    let dead = false
    setState(null); setErr(null)
    api.readTextFile(path, 2_000_000)
      .then(async (text) => {
        if (dead) return
        if (!text.trim()) { setErr(t('code.artifact.emptyFile')); return }
        const svg = isSvgPath(path)
        let previewUrl: string | null = null
        if (!svg && hasArtifactPreviewProtocol()) {
          // Serve the sandboxed preview from nimbus-artifact://preview/<token>/index.html so
          // artifact inline scripts, bundled offline libs (Chart/Grid/Mermaid) and local fonts
          // run under the artifact CSP without weakening the main window CSP.
          previewUrl = await artifactRuntimePreviewRegister({ html: injectArtifactBridge(text), baseDir: dirnameOf(path), title: basename(path), artifactId: kvId })
          if (dead) return
        }
        setErr(null)
        setState({ text, svg, previewUrl })
      })
      .catch((e) => { if (!dead) setErr(String((e as Error)?.message || e)) })
    return () => { dead = true }
  }, [path, nonce])

  const reload = (): void => setNonce((n) => n + 1)

  const downloadStandalone = async (): Promise<void> => {
    if (!state || state.svg || saving) return
    setSaving(true)
    try {
      const html = await artifactStandaloneFromHtml(state.text)
      if (html) await api.saveTextFile(standaloneName(path), html)
    } catch { /* save cancelled or unavailable */ } finally { setSaving(false) }
  }

  return (
    <div className="cd-pane-body cd-artifact">
      <div className="cd-pane-tools">
        <IconButton label={t('code.artifact.reloadPreview')} icon={<RotateCw size={14} />} onClick={reload} disabled={!state} />
        <div className="cd-pane-summary" title={path}>
          <AppWindow size={13} />
          <span className="nb-truncate">{path ? basename(path) : t('code.artifact.previewFallback')}</span>
        </div>
        {path && state && !state.svg && hasArtifactStandaloneExport() && (
          <Button size="sm" icon={<Download size={13} />} onClick={() => void downloadStandalone()} disabled={saving} title={t('code.artifact.standaloneTitle')}>
            {saving ? t('code.artifact.saving') : t('code.artifact.standaloneHtml')}
          </Button>
        )}
        {path && <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void api.revealPath(path)} title={t('code.artifact.revealTitle')}>{t('code.artifact.revealFinder')}</Button>}
      </div>
      <div className="cd-webview-wrap">
        {!path && <EmptyState compact icon={<AppWindow size={22} />} title={t('code.artifact.noArtifactTitle')} description={t('code.artifact.noArtifactDesc')} />}
        {path && !state && !err && <div className="cd-pane-loading"><Spinner /></div>}
        {err && <EmptyState compact title={t('code.artifact.loadFailedTitle')} description={t('code.artifact.loadFailedDesc', { error: err })} />}
        {state && state.svg && <img className="cd-artifact-svg" src={'data:image/svg+xml;base64,' + utf8ToBase64(state.text)} alt={basename(path)} key={path + ':' + nonce} />}
        {state && !state.svg && state.previewUrl && (
          <iframe
            ref={iframeRef}
            className="cd-webview cd-artifact-iframe"
            title={basename(path)}
            sandbox="allow-scripts allow-modals allow-downloads"
            allow="camera; microphone; geolocation; display-capture; midi; autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            src={state.previewUrl}
            key={path + ':' + nonce}
          />
        )}
        {state && !state.svg && !state.previewUrl && (
          <iframe
            ref={iframeRef}
            className="cd-webview cd-artifact-iframe"
            title={basename(path)}
            sandbox="allow-scripts allow-modals allow-downloads"
            allow="camera; microphone; geolocation; display-capture; midi; autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            srcDoc={injectArtifactBridge(state.text)}
            key={path + ':' + nonce}
          />
        )}
      </div>
    </div>
  )
}
