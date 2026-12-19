import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, Play, Plus, RefreshCw, Rocket, RotateCcw, Smartphone, Trash2 } from 'lucide-react'
import { Badge, Button, Checkbox, ConfirmDialog, EmptyState, IconButton, Select, Spinner, Toggle, toast } from '../common'
import { api } from '../../lib/api'
import { deviceApi } from '../../lib/deviceApi'
import type { AndroidImageListing, AndroidSdkStatus } from '../../lib/deviceApi'
import type { AndroidAvdList, AndroidFocusInfo, AndroidImageInfo, AndroidPackageInfo, AndroidUiResult } from '../../../shared/deviceUi'
import { clamp01 } from '../../../shared/deviceUi'
import '../../styles/devices.css'
import { useT } from '../../lib/i18n/useT'
import { getT } from '../../lib/i18n'

const errText = (e: unknown): string => (e as Error)?.message || String(e)

const KEY_BUTTONS: Array<{ key: string; labelKey: string }> = [
  { key: 'home', labelKey: 'code.android.keyHome' },
  { key: 'back', labelKey: 'code.android.keyBack' },
  { key: 'enter', labelKey: 'code.android.keyEnter' },
  { key: 'power', labelKey: 'code.android.keyPower' },
  { key: 'volume_up', labelKey: 'code.android.keyVolUp' },
  { key: 'volume_down', labelKey: 'code.android.keyVolDown' },
  { key: 'app_switch', labelKey: 'code.android.keyRecents' }
]

export function AndroidPane({ active, enabled, onOpenSettings }: { active: boolean; enabled: boolean; onOpenSettings(page?: string): void }) {
  const t = useT()
  const [data, setData] = useState<AndroidAvdList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [serial, setSerial] = useState('')
  const [selectedAvd, setSelectedAvd] = useState('')
  const [images, setImages] = useState<AndroidImageInfo[]>([])
  const [shot, setShot] = useState<string | null>(null)
  const [live, setLive] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [gesturing, setGesturing] = useState(false)
  const [text, setText] = useState('')
  const [ui, setUi] = useState<AndroidUiResult | null>(null)
  const [focusInfo, setFocusInfo] = useState<AndroidFocusInfo | null>(null)
  const [apps, setApps] = useState<AndroidPackageInfo[]>([])
  const [avdName, setAvdName] = useState('')
  const [avdImage, setAvdImage] = useState('')
  const [avdDevice, setAvdDevice] = useState('pixel_6')
  const [confirmAvd, setConfirmAvd] = useState('')
  const [buildDir, setBuildDir] = useState('')
  const [task, setTask] = useState('assembleDebug')
  const [output, setOutput] = useState('')
  const [apkPath, setApkPath] = useState('')
  const [pkg, setPkg] = useState('')
  const [activity, setActivity] = useState('')
  const [url, setUrl] = useState('')
  const [sdkStatus, setSdkStatus] = useState<AndroidSdkStatus | null>(null)
  const [remoteImages, setRemoteImages] = useState<AndroidImageListing['remote']>([])
  const [manifestError, setManifestError] = useState<string | null>(null)
  const [licenseOk, setLicenseOk] = useState(false)
  const [installPct, setInstallPct] = useState(0)
  const [installStage, setInstallStage] = useState('')
  const [installError, setInstallError] = useState<string | null>(null)
  const [installImage, setInstallImage] = useState('')
  const [confirmResetAvd, setConfirmResetAvd] = useState('')
  const shotTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const drag = useRef<{ nx: number; ny: number; t: number } | null>(null)

  const devices = useMemo(() => data?.devices || [], [data])
  const avds = useMemo(() => data?.avds || [], [data])
  const device = devices.find((d) => d.serial === serial) || null
  const ready = device?.state === 'device'
  const installedIds = useMemo(() => new Set(images.map((i) => i.id)), [images])
  const remoteNotInstalled = useMemo(() => remoteImages.filter((i) => !images.some((x) => x.id === i.id)), [remoteImages, images])
  const imageOptions = useMemo(() => [
    ...images.map((i) => ({ value: i.id, label: i.id, description: [i.api, i.tag, i.abi, t('code.android.imageInstalled')].filter(Boolean).join(' \u00b7 ') })),
    ...remoteNotInstalled.map((i) => ({ value: i.id, label: i.id, description: [i.api, i.tag, i.abi, t('code.android.imageNotInstalled')].filter(Boolean).join(' \u00b7 ') }))
  ], [images, remoteNotInstalled, t])

  const loadSdk = useCallback(async () => {
    try { setSdkStatus(await deviceApi.androidSdkStatus()) } catch { /* status is best-effort */ }
  }, [])

  const loadImages = useCallback(async () => {
    try {
      const r = await deviceApi.androidImages({ includeRemote: true })
      setImages(r.installed)
      setRemoteImages(r.remote)
      setManifestError(r.manifestError || null)
      const all = [...r.installed.map((i) => i.id), ...r.remote.map((i) => i.id)]
      setAvdImage((cur) => (cur && all.includes(cur) ? cur : r.installed[0]?.id || ''))
    } catch {
      setImages([])
      setRemoteImages([])
      setManifestError(null)
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const list = await deviceApi.androidList()
      setData(list)
      setError(list.tools ? null : getT()('code.android.sdkMissing'))
      setSerial((cur) => {
        if (list.devices.some((d) => d.serial === cur)) return cur
        return list.devices.find((d) => d.state === 'device')?.serial || list.devices[0]?.serial || ''
      })
      setSelectedAvd((cur) => (cur && list.avds.includes(cur) ? cur : list.avds[0] || ''))
    } catch (e) {
      setError(errText(e))
      setData((d) => d ?? { avds: [], devices: [], tools: false })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { if (enabled) { void load(); void loadImages(); void loadSdk() } }, [enabled, load, loadImages, loadSdk])
  useEffect(() => {
    if (!enabled) return
    const off = deviceApi.onAndroidSdkProgress((p) => {
      if (typeof p.percent === 'number' && Number.isFinite(p.percent)) setInstallPct(Math.max(0, Math.min(100, Math.round(p.percent))))
      if (p.message || p.stage) setInstallStage(p.message || p.stage)
    })
    return off
  }, [enabled])
  useEffect(() => { setShot(null); setUi(null); setFocusInfo(null); setApps([]) }, [serial])

  useEffect(() => {
    if (shotTimer.current) { clearInterval(shotTimer.current); shotTimer.current = null }
    if (!active || !live || !ready || !serial) return
    let dead = false
    const grab = async (): Promise<void> => {
      try {
        const r = await deviceApi.androidScreenshot(serial)
        if (!dead && r.dataUrl) setShot(r.dataUrl)
      } catch { /* keep last frame */ }
    }
    void grab()
    shotTimer.current = setInterval(() => { void grab() }, 1500)
    return () => { dead = true; if (shotTimer.current) { clearInterval(shotTimer.current); shotTimer.current = null } }
  }, [active, live, ready, serial])

  const run = async (name: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(name)
    try { await fn() } catch (e) {
      toast({ title: t('code.android.actionFailed'), body: errText(e), kind: 'error' })
    } finally { setBusy(null) }
  }

  const startAvd = (): void => {
    if (!selectedAvd) return
    void run('start', async () => {
      const msg = await deviceApi.androidStart(selectedAvd)
      toast({ title: msg, kind: 'success', duration: 4000 })
      await load()
    })
  }
  const stop = (): void => {
    void run('stop', async () => {
      const msg = await deviceApi.androidStop(serial || undefined)
      toast({ title: msg, kind: 'success', duration: 2500 })
      await load()
    })
  }
  const createAvd = (): void => {
    const name = avdName.trim()
    if (!name || !avdImage) return
    void run('create', async () => {
      const msg = await deviceApi.androidAvdCreate(name, avdImage, avdDevice.trim() || 'pixel_6')
      toast({ title: t('code.android.avdCreated'), body: msg, kind: 'success', duration: 3500 })
      setAvdName('')
      await load()
    })
  }
  const deleteAvd = (name: string): void => {
    void run('delete-avd', async () => {
      const msg = await deviceApi.androidAvdDelete(name)
      toast({ title: msg, kind: 'success', duration: 2500 })
      await load()
    })
  }
  const resetAvd = (name: string): void => {
    void run('reset-avd', async () => {
      const msg = await deviceApi.androidAvdReset(name)
      toast({ title: t('code.android.resettingAvd'), body: msg, kind: 'success', duration: 3500 })
      await load()
    })
  }
  const runSdkInstall = (imageOverride?: string): void => {
    if (!licenseOk || busy !== null) return
    const raw = (imageOverride ?? (installImage || (avdImage && !installedIds.has(avdImage) ? avdImage : ''))).trim()
    const image = raw || undefined
    setBusy('sdk-install')
    setInstallError(null)
    setInstallPct(0)
    setInstallStage(t('code.android.starting'))
    void (async () => {
      try {
        const res = await deviceApi.androidSdkInstall({ licenseAccepted: true, ...(image ? { systemImage: image } : {}) })
        toast({ title: t('code.android.sdkInstalled'), body: res.sdkRoot, kind: 'success', duration: 3500 })
        await loadSdk()
        await loadImages()
        await load()
      } catch (e) {
        setInstallError(errText(e))
      } finally {
        setBusy(null)
      }
    })()
  }

  const devTap = async (isSwipe: boolean, fn: () => Promise<string>): Promise<void> => {
    setBusy('gesture')
    try { await fn(); if (isSwipe) toast({ title: t('code.android.swiped'), kind: 'success', duration: 1200 }) }
    catch (e) { toast({ title: t('code.android.gestureFailed'), body: errText(e), kind: 'error' }) }
    finally { setBusy(null) }
  }
  const normPoint = (e: React.PointerEvent<HTMLImageElement>): { nx: number; ny: number } => {
    const r = e.currentTarget.getBoundingClientRect()
    return { nx: clamp01((e.clientX - r.left) / Math.max(1, r.width)), ny: clamp01((e.clientY - r.top) / Math.max(1, r.height)) }
  }
  const onDown = (e: React.PointerEvent<HTMLImageElement>): void => {
    if (!serial || !ready || busy !== null) return
    if (e.button !== 0) return
    const p = normPoint(e)
    drag.current = { ...p, t: Date.now() }
    setGesturing(true)
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
  }
  const onUp = (e: React.PointerEvent<HTMLImageElement>): void => {
    const d = drag.current
    drag.current = null
    setGesturing(false)
    if (!d || !serial) return
    const p = normPoint(e)
    const dist = Math.hypot(p.nx - d.nx, p.ny - d.ny)
    if (dist > 0.015) {
      const dur = Math.min(1500, Math.max(100, Date.now() - d.t))
      void devTap(true, () => deviceApi.androidSwipe(serial, d.nx, d.ny, p.nx, p.ny, dur))
    } else {
      void devTap(false, () => deviceApi.androidTap(serial, p.nx, p.ny))
    }
  }

  const sendText = (): void => {
    if (!serial || !text) return
    void run('text', async () => {
      await deviceApi.androidText(serial, text)
      setText('')
      toast({ title: t('code.android.textSent'), kind: 'success', duration: 1500 })
    })
  }
  const sendKey = (key: string): void => {
    if (!serial) return
    void run('key', async () => { await deviceApi.androidKeyevent(serial, key) })
  }
  const inspectUi = (): void => {
    if (!serial) return
    void run('ui', async () => {
      const r = await deviceApi.androidUi(serial)
      setUi(r)
      toast({ title: t('code.android.uiHierarchyToast', { count: r.nodes }), kind: 'success', duration: 2000 })
    })
  }
  const readFocus = (): void => {
    if (!serial) return
    void run('focus', async () => { setFocusInfo(await deviceApi.androidFocus(serial)) })
  }
  const loadApps = (): void => {
    if (!serial) return
    void run('apps', async () => { setApps(await deviceApi.androidApps(serial)) })
  }
  const pickBuildDir = (): void => { void api.pickFolder().then((f) => { if (f) setBuildDir(f) }) }
  const build = (): void => {
    if (!buildDir.trim()) return
    void run('build', async () => {
      const r = await deviceApi.androidBuild(buildDir.trim(), task.trim() || undefined)
      setApkPath(r.apkPath)
      setOutput(r.output)
      toast({ title: t('code.android.apkBuilt'), body: r.apkPath, kind: 'success', duration: 3000 })
    })
  }
  const buildRun = (): void => {
    if (!serial || !buildDir.trim()) return
    void run('buildrun', async () => {
      const r = await deviceApi.androidBuildRun(serial, buildDir.trim(), { task: task.trim() || undefined, package: pkg.trim() || undefined, activity: activity.trim() || undefined })
      if (r.apkPath) setApkPath(r.apkPath)
      if (r.package) setPkg(r.package)
      setOutput(r.output)
      toast({ title: t('code.android.installedLaunched'), body: r.package || '', kind: 'success', duration: 3000 })
      await load()
    })
  }
  const install = (): void => {
    if (!serial || !apkPath.trim()) return
    void run('install', async () => {
      const msg = await deviceApi.androidInstall(serial, apkPath.trim())
      toast({ title: t('code.android.apkInstalled'), body: msg, kind: 'success', duration: 2500 })
    })
  }
  const launch = (): void => {
    if (!serial || !pkg.trim()) return
    void run('launch', async () => {
      const msg = await deviceApi.androidLaunch(serial, pkg.trim(), activity.trim() || undefined)
      toast({ title: t('code.android.launched'), body: msg, kind: 'success', duration: 2000 })
    })
  }
  const openUrl = (): void => {
    if (!serial || !url.trim()) return
    const raw = url.trim()
    const u = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) ? raw : 'https://' + raw
    void run('openurl', async () => {
      await deviceApi.androidOpenUrl(serial, u)
      toast({ title: t('code.android.openedUrl'), kind: 'success', duration: 1500 })
    })
  }

  if (!enabled) {
    return (
      <div className="cd-pane-body">
        <EmptyState
          compact
          icon={<Smartphone size={22} />}
          title={t('code.android.offTitle')}
          description={t('code.android.offDesc')}
          action={<Button size="sm" onClick={() => onOpenSettings('capabilities')}>{t('code.android.openCapabilities')}</Button>}
        />
      </div>
    )
  }

  if (error && !data && !loading) {
    return (
      <div className="cd-pane-body">
        <EmptyState
          compact
          icon={<Smartphone size={22} />}
          title={t('code.android.unavailableTitle')}
          description={error}
          action={<Button size="sm" icon={<RefreshCw size={13} />} loading={loading} onClick={() => void load()}>{t('code.android.retry')}</Button>}
        />
      </div>
    )
  }

  const sdkReady = Boolean(sdkStatus?.ready)
  const showSetup = Boolean(sdkStatus && !sdkStatus.ready)
  const selectedImageInstalled = Boolean(avdImage && installedIds.has(avdImage))

  return (
    <div className="cd-pane-body cd-and">
      {showSetup && sdkStatus && (
        <div className="cd-dev-section cd-and-setup">
          <div className="cd-dev-section-title">
            <Download size={13} aria-hidden /> {t('code.android.sdkSetupTitle')}
            <Badge variant="warning" size="sm">{t('code.android.sdkSetupNotReady')}</Badge>
          </div>
          <p className="cd-dev-hint">{t('code.android.sdkSetupDesc')}</p>
          <details className="cd-dev-panel" open>
            <summary>{t('code.android.sdkPathsSummary')}</summary>
            <div className="cd-dev-kv">{t('code.android.sdkRootLabel')} <code>{sdkStatus.sdkRoot || t('code.android.sdkNotFound')}</code> <span className="cd-dev-hint">({sdkStatus.sdkRootSource}{sdkStatus.sdkRootExists ? '' : t('code.android.sdkMissingSuffix')})</span></div>
            {sdkStatus.sdkRoots.length > 0 && <div className="cd-dev-kv">{t('code.android.sdkCandidatesLabel')} <code>{sdkStatus.sdkRoots.join(', ')}</code></div>}
            {(['adb', 'emulator', 'avdmanager', 'sdkmanager'] as const).map((k) => (
              <div className="cd-dev-kv" key={k}>{k}: {sdkStatus.tools[k] ? <code>{sdkStatus.tools[k]}</code> : <span className="cd-and-missing">{t('code.android.sdkNotFoundShort')}</span>}</div>
            ))}
            <div className="cd-dev-kv">{t('code.android.sdkAdbShaLabel')} {sdkStatus.adb.sha256 ? <><code className="cd-and-hash">{sdkStatus.adb.sha256}</code> <Badge variant={sdkStatus.adb.verified ? 'success' : 'warning'} size="sm">{sdkStatus.adb.verified ? t('code.android.sdkVerified') : t('code.android.sdkUnverified')}</Badge></> : <span className="cd-and-missing">{t('code.android.sdkNoAdbBinary')}</span>}</div>
            {sdkStatus.adb.note && <div className="cd-dev-hint">{sdkStatus.adb.note}</div>}
            <div className="cd-dev-kv">{t('code.android.sdkSetupRecordLabel')} <code>{sdkStatus.setupFile}</code>{sdkStatus.setupFileExists ? '' : ' ' + t('code.android.sdkNotWrittenYet')}</div>
          </details>
          <div className="cd-and-license">
            <Checkbox checked={licenseOk} onChange={setLicenseOk} disabled={busy !== null} label={t('code.android.sdkLicenseConsent')} />
          </div>
          <div className="cd-dev-row">
            <Select
              variant="field"
              size="sm"
              aria-label={t('code.android.sdkInstallImageAria')}
              placeholder={t('code.android.sdkInstallImagePlaceholder')}
              value={installImage || null}
              options={remoteImages.map((i) => ({ value: i.id, label: i.id, description: [i.api, i.tag, i.abi].filter(Boolean).join(' \u00b7 ') }))}
              onChange={(v) => setInstallImage(v)}
              searchable
              disabled={busy !== null}
            />
            <Button size="sm" variant="primary" icon={<Download size={12} />} loading={busy === 'sdk-install'} disabled={!licenseOk || busy !== null} onClick={() => runSdkInstall()}>{t('code.android.sdkInstallButton')}</Button>
          </div>
          {(busy === 'sdk-install' || installPct > 0) && (
            <div className="cd-and-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={installPct} aria-label={t('code.android.sdkInstallProgressAria')}>
              <div className="cd-and-progress-bar" style={{ width: Math.max(0, Math.min(100, installPct)) + '%' }} />
            </div>
          )}
          {installStage && <div className="cd-dev-hint">{installPct > 0 ? installPct + '% \u00b7 ' : ''}{installStage}</div>}
          {installError && <div className="cd-sim-err" role="alert">{installError}</div>}
          {manifestError && <div className="cd-dev-hint">{t('code.android.sdkManifestFetchFailed', { error: manifestError })}</div>}
          {!licenseOk && <p className="cd-dev-hint">{t('code.android.sdkLicenseConsentHint')}</p>}
        </div>
      )}
      <div className="cd-and-toolbar">
        <Select
          variant="field"
          size="sm"
          aria-label={t('code.android.deviceAria')}
          placeholder={loading ? t('code.android.loadingDevices') : (devices.length ? t('code.android.noDeviceSelected') : t('code.android.noAdbDevices'))}
          value={serial || null}
          options={devices.map((d) => ({ value: d.serial, label: d.serial + ' · ' + d.state }))}
          onChange={(v) => setSerial(v)}
          disabled={loading || !devices.length}
        />
        <IconButton label={t('code.android.refreshDevices')} icon={loading ? <Spinner size={14} /> : <RefreshCw size={14} />} onClick={() => { void load(); void loadImages() }} />
        {device && <Badge variant={ready ? 'success' : device.state === 'offline' ? 'warning' : 'neutral'} size="sm">{device.state}</Badge>}
        <span className="cd-sim-live">
          <Toggle checked={live} onChange={setLive} disabled={!ready} label={t('code.android.live')} aria-label={t('code.android.livePreviewAria')} />
          <span>{t('code.android.live')}</span>
        </span>
      </div>

      <div className="cd-and-screen-wrap">
        {ready && shot ? (
          <div className={'cd-and-frame' + (gesturing ? ' is-gesturing' : '')}>
            <img
              className="cd-and-shot"
              src={shot}
              alt={t('code.android.screenAlt')}
              draggable={false}
              onPointerDown={onDown}
              onPointerUp={onUp}
              onPointerCancel={() => { drag.current = null; setGesturing(false) }}
              onContextMenu={(e) => e.preventDefault()}
            />
          </div>
        ) : ready ? (
          <div className="cd-and-placeholder"><Spinner size={18} /><span>{t('code.android.startingPreview')}</span></div>
        ) : (
          <div className="cd-and-placeholder">
            <Smartphone size={30} className="cd-sim-placeholder-ico" aria-hidden />
            <span>{device ? t('code.android.deviceWaiting', { state: device.state }) : t('code.android.connectHint')}</span>
            {selectedAvd && <Button size="sm" icon={<Play size={12} />} loading={busy === 'start'} disabled={busy !== null} onClick={startAvd}>{t('code.android.startAvd', { name: selectedAvd })}</Button>}
          </div>
        )}
        {error && <div className="cd-sim-err" role="alert">{error} <button type="button" className="cd-linkbtn" onClick={() => void load()}>{t('code.android.retry')}</button></div>}
      </div>

      <div className="cd-dev-section">
        <div className="cd-dev-section-title">{t('code.android.gestures')}</div>
        <p className="cd-dev-hint">{t('code.android.gestureHint')}</p>
        <div className="cd-dev-row">
          <input
            className="cd-dev-input"
            value={text}
            placeholder={t('code.android.typePlaceholder')}
            aria-label={t('code.android.typeAria')}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && ready && text) sendText() }}
          />
          <Button size="sm" loading={busy === 'text'} disabled={!ready || !text || busy !== null} onClick={sendText}>{t('code.android.type')}</Button>
        </div>
        <div className="cd-dev-keys">
          {KEY_BUTTONS.map((k) => (
            <Button key={k.key} size="sm" variant="ghost" disabled={!ready || busy !== null} loading={busy === 'key'} onClick={() => sendKey(k.key)}>{t(k.labelKey)}</Button>
          ))}
        </div>
      </div>

      <div className="cd-dev-section">
        <div className="cd-dev-section-title">{t('code.android.avds')}</div>
        <div className="cd-dev-row">
          <Select
            variant="field"
            size="sm"
            aria-label={t('code.android.avdAria')}
            placeholder={avds.length ? t('code.android.selectAvd') : t('code.android.noAvds')}
            value={selectedAvd || null}
            options={avds.map((a) => ({ value: a, label: a }))}
            onChange={(v) => setSelectedAvd(v)}
            disabled={!avds.length || busy !== null}
          />
          <Button size="sm" icon={<Play size={12} />} loading={busy === 'start'} disabled={!selectedAvd || busy !== null} onClick={startAvd}>{t('code.android.start')}</Button>
          <Button size="sm" variant="ghost" icon={<RotateCcw size={12} />} disabled={!selectedAvd || busy !== null} onClick={() => setConfirmResetAvd(selectedAvd)}>{t('code.android.reset')}</Button>
          <Button size="sm" variant="ghost" icon={<Trash2 size={12} />} disabled={!selectedAvd || busy !== null} onClick={() => setConfirmAvd(selectedAvd)}>{t('code.android.delete')}</Button>
        </div>
        <div className="cd-dev-row">
          <input className="cd-dev-input" value={avdName} placeholder={t('code.android.newAvdName')} aria-label={t('code.android.newAvdNameAria')} spellCheck={false} onChange={(e) => setAvdName(e.target.value)} />
          <Select
            variant="field"
            size="sm"
            aria-label={t('code.android.systemImageAria')}
            placeholder={imageOptions.length ? t('code.android.systemImage') : (loading ? t('code.android.loadingImages') : t('code.android.noInstalledImages'))}
            value={avdImage || null}
            options={imageOptions}
            onChange={(v) => setAvdImage(v)}
            searchable
            disabled={!imageOptions.length || busy !== null}
          />
          <Button size="sm" icon={<Plus size={12} />} loading={busy === 'create'} disabled={!avdName.trim() || !avdImage || !selectedImageInstalled || busy !== null} onClick={createAvd}>{t('code.android.create')}</Button>
        </div>
        {avdImage && !selectedImageInstalled && (
          <div className="cd-dev-row">
            <span className="cd-dev-hint">{t('code.android.imageNotInstalledHint', { image: avdImage })}</span>
            <Button size="sm" icon={<Download size={12} />} loading={busy === 'sdk-install'} disabled={!licenseOk || busy !== null} onClick={() => runSdkInstall(avdImage)}>{t('code.android.installSelectedImage')}</Button>
            {!licenseOk && <span className="cd-dev-hint">{t('code.android.acceptLicenseFirst')}</span>}
          </div>
        )}
        {sdkStatus && (
          <div className="cd-dev-kv">
            {t('code.android.sdkLabel')} <Badge variant={sdkReady ? 'success' : 'warning'} size="sm">{sdkReady ? t('code.android.sdkReady') : t('code.android.sdkNotReady')}</Badge>
            {sdkStatus.adb.path && <> {' '}{t('code.android.sdkAdbLabel')} <code>{sdkStatus.adb.path}</code> <Badge variant={sdkStatus.adb.verified ? 'success' : 'neutral'} size="sm">{sdkStatus.adb.verified ? t('code.android.adbHashVerified') : t('code.android.adbHashUnverified')}</Badge></>}
          </div>
        )}
        {!showSetup && manifestError && <div className="cd-dev-hint">{t('code.android.remoteImagesUnavailable', { error: manifestError })}</div>}
        <div className="cd-dev-row">
          <input className="cd-dev-input cd-dev-num" value={avdDevice} placeholder="pixel_6" aria-label={t('code.android.deviceProfileAria')} spellCheck={false} onChange={(e) => setAvdDevice(e.target.value)} />
          <Button size="sm" loading={busy === 'stop'} disabled={busy !== null || (!serial && !devices.some((d) => d.serial.startsWith('emulator-')))} onClick={stop}>{t('code.android.stopEmulator')}</Button>
          <span className="cd-dev-hint">{t('code.android.avdCount', { avds: avds.length, images: images.length })}</span>
        </div>
      </div>

      <div className="cd-dev-section">
        <div className="cd-dev-section-title">{t('code.android.inspect')}</div>
        <div className="cd-dev-row">
          <Button size="sm" loading={busy === 'ui'} disabled={!ready || busy !== null} onClick={inspectUi}>{t('code.android.uiHierarchy')}</Button>
          <Button size="sm" loading={busy === 'focus'} disabled={!ready || busy !== null} onClick={readFocus}>{t('code.android.currentFocus')}</Button>
          <Button size="sm" loading={busy === 'apps'} disabled={!ready || busy !== null} onClick={loadApps}>{t('code.android.installedApps')}</Button>
        </div>
        {focusInfo && (
          <div className="cd-dev-kv">
            {t('code.android.focused')} <code>{focusInfo.package ? focusInfo.package + '/' + focusInfo.activity : t('code.android.unknown')}</code>
          </div>
        )}
        {ui && (
          <details className="cd-dev-panel">
            <summary>{t('code.android.uiTreeSummary', { nodes: ui.nodes })}{ui.width && ui.height ? ' · ' + ui.width + '×' + ui.height : ''}{ui.focus ? ' · ' + ui.focus : ''}</summary>
            <pre className="cd-dev-pre">{ui.tree}</pre>
          </details>
        )}
        {apps.length > 0 && (
          <details className="cd-dev-panel">
            <summary>{t('code.android.installedAppsSummary', { count: apps.length })}</summary>
            <div className="cd-dev-chips">
              {apps.map((a) => (
                <button key={a.package} type="button" className="cd-dev-chip" title={a.activity ? a.package + '/' + a.activity : a.package} onClick={() => { setPkg(a.package); if (a.activity) setActivity(a.activity) }}>{a.package}</button>
              ))}
            </div>
          </details>
        )}
      </div>

      <div className="cd-dev-section">
        <div className="cd-dev-section-title">{t('code.android.buildSection')}</div>
        <div className="cd-dev-row">
          <input className="cd-dev-input" value={buildDir} placeholder="/path/to/project (contains gradlew or android/gradlew)" aria-label={t('code.android.projectDirAria')} spellCheck={false} onChange={(e) => setBuildDir(e.target.value)} />
          <Button size="sm" onClick={pickBuildDir}>{t('code.android.browse')}</Button>
        </div>
        <div className="cd-dev-row">
          <input className="cd-dev-input cd-dev-num" value={task} placeholder="assembleDebug" aria-label={t('code.android.gradleTaskAria')} spellCheck={false} onChange={(e) => setTask(e.target.value)} />
          <Button size="sm" loading={busy === 'build'} disabled={!buildDir.trim() || busy !== null} onClick={build}>{t('code.android.build')}</Button>
          <Button size="sm" variant="primary" icon={<Rocket size={12} />} loading={busy === 'buildrun'} disabled={!ready || !buildDir.trim() || busy !== null} onClick={buildRun}>{t('code.android.buildRun')}</Button>
        </div>
        {output && (
          <details className="cd-dev-panel" open>
            <summary>{t('code.android.buildOutput')}</summary>
            <pre className="cd-dev-pre">{output}</pre>
          </details>
        )}
      </div>

      <div className="cd-dev-section">
        <div className="cd-dev-section-title">{t('code.android.installLaunchSection')}</div>
        <div className="cd-dev-row">
          <input className="cd-dev-input" value={apkPath} placeholder="/path/to/app-debug.apk" aria-label={t('code.android.apkPathAria')} spellCheck={false} onChange={(e) => setApkPath(e.target.value)} />
          <Button size="sm" loading={busy === 'install'} disabled={!ready || !apkPath.trim() || busy !== null} onClick={install}>{t('code.android.install')}</Button>
        </div>
        <div className="cd-dev-row">
          <input className="cd-dev-input" value={pkg} placeholder="com.example.app" aria-label={t('code.android.packageAria')} spellCheck={false} onChange={(e) => setPkg(e.target.value)} />
          <input className="cd-dev-input cd-dev-num" value={activity} placeholder=".MainActivity" aria-label={t('code.android.activityAria')} spellCheck={false} onChange={(e) => setActivity(e.target.value)} />
          <Button size="sm" loading={busy === 'launch'} disabled={!ready || !pkg.trim() || busy !== null} onClick={launch}>{t('code.android.launch')}</Button>
        </div>
        <div className="cd-dev-row">
          <input className="cd-dev-input" value={url} placeholder="https://example.com" aria-label={t('code.android.urlAria')} spellCheck={false} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && ready && url.trim()) openUrl() }} />
          <Button size="sm" loading={busy === 'openurl'} disabled={!ready || !url.trim() || busy !== null} onClick={openUrl}>{t('code.android.go')}</Button>
        </div>
        <p className="cd-dev-hint">{t('code.android.hint')}</p>
      </div>

      <ConfirmDialog
        open={!!confirmAvd}
        title={t('code.android.deleteAvdTitle', { name: confirmAvd || '' })}
        description={t('code.android.deleteAvdDesc')}
        confirmLabel={t('code.android.delete')}
        danger
        onCancel={() => setConfirmAvd('')}
        onConfirm={() => { const n = confirmAvd; setConfirmAvd(''); if (n) deleteAvd(n) }}
      />
      <ConfirmDialog
        open={!!confirmResetAvd}
        title={t('code.android.resetAvdTitle', { name: confirmResetAvd || '' })}
        description={t('code.android.resetAvdDesc')}
        confirmLabel={t('code.android.resetAvdConfirm')}
        danger
        onCancel={() => setConfirmResetAvd('')}
        onConfirm={() => { const n = confirmResetAvd; setConfirmResetAvd(''); if (n) resetAvd(n) }}
      />
    </div>
  )
}