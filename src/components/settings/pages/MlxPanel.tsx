import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, Folder, RefreshCw, Search } from 'lucide-react'
import { Button, Spinner, TextField } from '../../common'
import { api } from '../../../lib/api'
import type { MlxLoadedModel, MlxSearchModel, MlxStatusInfo } from '../../../lib/types'
import { Dot, Mono, errMsg, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'

interface ProgressState { repo: string; done: number; total: number }

function formatMb(n: number): string {
  return n / 1048576 >= 1024 ? (n / 1073741824).toFixed(2) + ' GB' : Math.round(n / 1048576) + ' MB'
}

/** Built-in Local MLX controls shown inside the Local MLX provider card. */
export function MlxPanel({ ctx, onModels }: { ctx: PageCtx; onModels(list: string[]): void }) {
  const t = useT()
  const [status, setStatus] = useState<MlxStatusInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [installing, setInstalling] = useState(false)
  const [installMsg, setInstallMsg] = useState('')
  const [installDone, setInstallDone] = useState('')
  const [loaded, setLoaded] = useState<MlxLoadedModel | null>(null)
  const [unloading, setUnloading] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [results, setResults] = useState<MlxSearchModel[] | null>(null)
  const [downloadingRepo, setDownloadingRepo] = useState('')
  const [progress, setProgress] = useState<ProgressState | null>(null)
  const [downloadDone, setDownloadDone] = useState('')
  const [downloadError, setDownloadError] = useState('')
  const onModelsRef = useRef(onModels)
  onModelsRef.current = onModels
  const downloadingRef = useRef('')

  const refresh = useCallback(async (quiet = true) => {
    if (!quiet) setBusy(true)
    try {
      const st = await api.mlxStatus()
      setStatus(st)
      setError('')
      onModelsRef.current(st.models.models.map((m) => m.id))
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }, [])

  const modelsDir = ctx.config.mlx?.modelsDir || ''
  const extraKey = (ctx.config.mlx?.extraFolders || []).join('\u0000')
  useEffect(() => { void refresh(true) }, [refresh, modelsDir, extraKey])

  useEffect(() => {
    const off = api.onMlxProgress((p) => {
      if (p.kind === 'install' && p.message) setInstallMsg(p.message)
      else if (p.kind === 'download' && p.repo && (!downloadingRef.current || downloadingRef.current === p.repo)) {
        setProgress({ repo: p.repo, done: p.done || 0, total: p.total || 0 })
      }
    })
    return off
  }, [])

  // Models load and unload from chats, outside this page, so poll while it is open.
  const refreshLoaded = useCallback(async () => {
    try { setLoaded(await api.mlxLoaded()) } catch { /* keep the last known state */ }
  }, [])
  useEffect(() => {
    void refreshLoaded()
    const timer = setInterval(() => void refreshLoaded(), 2000)
    return () => clearInterval(timer)
  }, [refreshLoaded])

  const unload = async (): Promise<void> => {
    setUnloading(true)
    setError('')
    try {
      await api.mlxUnload()
      await refreshLoaded()
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setUnloading(false)
    }
  }

  const install = async (): Promise<void> => {
    setInstalling(true)
    setInstallMsg(t('settings.providers.mlxInstalling'))
    setError('')
    setInstallDone('')
    try {
      const r = await api.mlxInstall()
      await refresh(true)
      const version = r.version || ''
      setInstallDone(!r.changed
        ? t('settings.providers.mlxUpToDate', { version })
        : r.previous && r.previous !== version
          ? t('settings.providers.mlxUpdated', { previous: r.previous, version })
          : t('settings.providers.mlxPackagesUpdated', { version }))
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setInstalling(false)
      setInstallMsg('')
    }
  }

  const patchLocations = async (patch: { dir?: string; extra?: string[] }): Promise<void> => {
    try {
      const r = await api.mlxLocations(patch)
      if (patch.dir !== undefined) ctx.patch('mlx.modelsDir', patch.dir)
      if (patch.extra !== undefined) ctx.patch('mlx.extraFolders', patch.extra)
      if (r?.models) onModelsRef.current(r.models.models.map((m) => m.id))
      setStatus((prev) => (prev && r?.locations ? { ...prev, locations: r.locations, models: r.models || prev.models } : prev))
    } catch (e) {
      setError(errMsg(e))
    }
  }

  const chooseDir = async (): Promise<void> => {
    const dir = await api.pickFolder()
    if (dir) await patchLocations({ dir })
  }

  const addFolder = async (): Promise<void> => {
    const dir = await api.pickFolder()
    if (!dir) return
    const cur = ctx.config.mlx?.extraFolders || []
    if (!cur.includes(dir)) await patchLocations({ extra: [...cur, dir] })
  }

  const removeFolder = (dir: string): void => {
    const cur = ctx.config.mlx?.extraFolders || []
    void patchLocations({ extra: cur.filter((f) => f !== dir) })
  }

  const download = async (repo: string): Promise<void> => {
    if (downloadingRef.current) return
    downloadingRef.current = repo
    setDownloadingRepo(repo)
    setProgress({ repo, done: 0, total: 0 })
    setDownloadDone('')
    setDownloadError('')
    try {
      const r = await api.mlxDownload(repo)
      if (!r?.ok) throw new Error(r?.error || t('settings.providers.mlxDownloadFailed'))
      setDownloadDone(t('settings.providers.mlxDownloaded', { repo: r.id || repo }))
      await refresh(true)
    } catch (e) {
      setDownloadError(errMsg(e))
    } finally {
      downloadingRef.current = ''
      setDownloadingRepo('')
      setProgress(null)
    }
  }

  const searchOrDownload = async (): Promise<void> => {
    const v = query.trim()
    if (!v) return
    if (/^[\w.-]+\/[\w.-]+$/.test(v)) { await download(v); return }
    setSearching(true)
    setSearchError('')
    setResults(null)
    try {
      const r = await api.mlxSearch(v)
      if (r?.error) {
        setSearchError(r.error)
        setResults([])
      } else {
        const list = r?.models || []
        setResults(list)
        if (!list.length) setSearchError(t('settings.providers.mlxNoSearchResults'))
      }
    } catch (e) {
      setSearchError(errMsg(e))
      setResults([])
    } finally {
      setSearching(false)
    }
  }

  const unsupported = status?.status === 'UNSUPPORTED'
  const runtimeText = !status
    ? t('settings.providers.mlxChecking')
    : unsupported
      ? t('settings.providers.mlxUnsupported')
      : status.available
        ? (status.version ? t('settings.providers.mlxReady', { version: status.version }) : t('settings.providers.mlxReadyNoVersion'))
        : status.status === 'MISSING' ? t('settings.providers.mlxNotInstalled') : status.message
  const found = status?.models.models || []
  const names = found.slice(0, 6).map((m) => m.id).join(', ') + (found.length > 6 ? '…' : '')
  const isRepo = /^[\w.-]+\/[\w.-]+$/.test(query.trim())
  const progressText = progress
    ? progress.total
      ? t('settings.providers.mlxDownloadingProgress', {
          repo: progress.repo,
          done: formatMb(progress.done),
          total: formatMb(progress.total),
          percent: String(Math.floor(Math.min(100, (progress.done / progress.total) * 100)))
        })
      : t('settings.providers.mlxDownloadingBytes', { repo: progress.repo, done: formatMb(progress.done) })
    : ''

  return (
    <div className="st-mlx-panel">
      <div className="st-mlx-head">
        <span className="st-mlx-title">{t('settings.providers.mlxRuntime')}</span>
        <span className="st-inline-gap">
          {installing ? <Spinner size={12} /> : <Dot tone={unsupported ? 'warn' : status?.available ? 'ok' : 'idle'} />}
          <span className="st-mlx-label">{installing ? t('settings.providers.mlxInstallingShort') : runtimeText}</span>
          {status && !unsupported && (
            <Button size="sm" variant="ghost" disabled={installing} onClick={() => void install()}>
              {status.available ? t('settings.providers.mlxUpdateRuntime') : t('settings.providers.mlxInstallRuntime')}
            </Button>
          )}
        </span>
      </div>
      {installing && installMsg && <div className="st-hint">{installMsg}</div>}
      {!installing && installDone && <div className="st-hint" role="status">{installDone}</div>}
      {error && <div className="st-error">{error}</div>}

      {!unsupported && (
        <>
          <div className="st-mlx-block">
            <span className="st-mlx-label">{t('settings.providers.mlxLoadedModel')}</span>
            <div className="st-mlx-row">
              <Mono>{loaded ? (loaded.loading ? t('settings.providers.mlxLoadingModel', { name: loaded.name }) : loaded.name) : t('settings.providers.mlxNothingLoaded')}</Mono>
              <Button size="sm" disabled={!loaded || unloading} icon={unloading ? <Spinner size={13} /> : undefined} onClick={() => void unload()}>{t('settings.providers.mlxUnload')}</Button>
            </div>
            {loaded && <div className="st-hint">{t('settings.providers.mlxUnloadHint')}</div>}
          </div>

          <div className="st-mlx-block">
            <span className="st-mlx-label">{t('settings.providers.mlxModelStorage')}</span>
            <div className="st-mlx-row">
              <Mono>{status?.locations.downloadDir || modelsDir || '…'}</Mono>
              <Button size="sm" onClick={() => void chooseDir()}>{t('settings.providers.mlxChoose')}</Button>
              {status?.locations.customDir ? (
                <Button size="sm" variant="ghost" onClick={() => void patchLocations({ dir: '' })}>{t('settings.providers.mlxUseDefault')}</Button>
              ) : null}
            </div>
            <div className="st-hint">{t('settings.providers.mlxScanHint')}</div>
          </div>

          <div className="st-mlx-block">
            <span className="st-mlx-label">{t('settings.providers.mlxExtraFolders')}</span>
            {(status?.locations.extra || []).map((f) => (
              <div className="st-mlx-row" key={f}>
                <Mono>{f}</Mono>
                <Button size="sm" variant="ghost" onClick={() => removeFolder(f)}>{t('settings.providers.mlxRemove')}</Button>
              </div>
            ))}
            <div className="st-mlx-row">
              <Button size="sm" icon={<Folder size={14} />} onClick={() => void addFolder()}>{t('settings.providers.mlxAddFolder')}</Button>
              <Button size="sm" variant="ghost" icon={busy ? <Spinner size={13} /> : <RefreshCw size={13} />} onClick={() => void refresh(false)}>{t('settings.providers.mlxRescan')}</Button>
            </div>
            <div className="st-hint">{found.length ? t('settings.providers.mlxFound', { count: found.length, names }) : t('settings.providers.mlxNoneFound')}</div>
          </div>

          <div className="st-mlx-block">
            <TextField
              label={t('settings.providers.mlxGetModel')}
              value={query}
              placeholder={t('settings.providers.mlxSearchPlaceholder')}
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void searchOrDownload() }}
            />
            <div className="st-mlx-row">
              <Button size="sm" icon={searching ? <Spinner size={13} /> : isRepo ? <Download size={13} /> : <Search size={13} />} disabled={searching || !!downloadingRepo || !query.trim()} onClick={() => void searchOrDownload()}>
                {isRepo ? t('settings.providers.mlxDownload') : t('settings.providers.mlxSearch')}
              </Button>
              {searchError && <span className="st-error st-mlx-inline-error">{searchError}</span>}
            </div>
            {downloadingRepo && progress && (
              <div className="st-mlx-block">
                <div className="st-mlx-label">{progressText}</div>
                <div className="st-mlx-bar">
                  <div className="st-mlx-fill" style={{ width: (progress.total ? Math.min(100, (progress.done / progress.total) * 100) : 100) + '%' }} />
                </div>
              </div>
            )}
            {downloadDone && !downloadingRepo && <div className="st-hint">{downloadDone}</div>}
            {downloadError && <div className="st-error">{downloadError}</div>}
            {results && results.length > 0 && (
              <div className="st-mlx-results">
                {results.map((m) => (
                  <div className="st-mlx-result" key={m.repo}>
                    <span className="st-mlx-result-name">{m.repo}</span>
                    <span className="st-mlx-label">{t('settings.providers.mlxDownloads', { count: m.downloads.toLocaleString() })}</span>
                    <Button size="sm" disabled={!!downloadingRepo} onClick={() => void download(m.repo)}>
                      {downloadingRepo === m.repo ? t('settings.providers.mlxDownloadingShort') : t('settings.providers.mlxDownload')}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
