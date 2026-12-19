import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, Power, RefreshCw, Rocket, Smartphone, Trash2 } from 'lucide-react'
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, Select, Spinner, Toggle, toast } from '../common'
import { api } from '../../lib/api'
import { deviceApi } from '../../lib/deviceApi'
import type { SimDevice } from '../../lib/types'
import type { SimUiResult } from '../../../shared/deviceUi'
import { clamp01 } from '../../../shared/deviceUi'
import { AndroidPane } from './AndroidPane'
import '../../styles/devices.css'
import { useT } from '../../lib/i18n/useT'

const errText = (e: unknown): string => (e as Error)?.message || String(e)

function sortDevices(list: SimDevice[]): SimDevice[] {
  return list.slice().sort((a, b) => {
    const ab = a.state === 'Booted' ? 0 : 1
    const bb = b.state === 'Booted' ? 0 : 1
    return ab !== bb ? ab - bb : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
}

const SIM_KEYS: Array<{ key: string; labelKey: string }> = [
  { key: 'home', labelKey: 'code.sim.keyHome' },
  { key: 'lock', labelKey: 'code.sim.keyLock' },
  { key: 'volume-up', labelKey: 'code.sim.keyVolUp' },
  { key: 'volume-down', labelKey: 'code.sim.keyVolDown' },
  { key: 'rotate-left', labelKey: 'code.sim.keyRotate' },
  { key: 'toggle-keyboard', labelKey: 'code.sim.keyKeyboard' }
]

export function SimulatorPane({ active, enabled, onOpenSettings, androidEnabled = true }: { active: boolean; enabled: boolean; onOpenSettings(page?: string): void; androidEnabled?: boolean }) {
  const t = useT()
  const [tab, setTab] = useState<'ios' | 'android'>('ios')
  const [devices, setDevices] = useState<SimDevice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [udid, setUdid] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [shot, setShot] = useState<string | null>(null)
  const [live, setLive] = useState(true)
  const [appPath, setAppPath] = useState('')
  const [bundleId, setBundleId] = useState('')
  const [url, setUrl] = useState('')
  const [confirmErase, setConfirmErase] = useState(false)
  const [gestureText, setGestureText] = useState('')
  const [gesturing, setGesturing] = useState(false)
  const [uiInfo, setUiInfo] = useState<SimUiResult | null>(null)
  const [buildDir, setBuildDir] = useState('')
  const [scheme, setScheme] = useState('')
  const [projPath, setProjPath] = useState('')
  const [buildOutput, setBuildOutput] = useState('')
  const shotTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const drag = useRef<{ nx: number; ny: number; t: number } | null>(null)

  const device = (devices || []).find((d) => d.udid === udid) || null
  const booted = device?.state === 'Booted'

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const list = sortDevices(await api.simList())
      setDevices(list)
      setError(null)
      setUdid((cur) => (list.some((d) => d.udid === cur) ? cur : list.find((d) => d.state === 'Booted')?.udid || list[0]?.udid || ''))
    } catch (e) {
      setError(errText(e))
      setDevices((d) => d ?? [])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { if (enabled) void load() }, [enabled, load])
  useEffect(() => { setShot(null); setUiInfo(null) }, [udid])

  // live screenshot polling while this tab is the visible one and the device is booted
  useEffect(() => {
    if (shotTimer.current) { clearInterval(shotTimer.current); shotTimer.current = null }
    if (!active || tab !== 'ios' || !live || !booted || !udid) return
    let dead = false
    const grab = async (): Promise<void> => {
      try {
        const r = await api.simScreenshot(udid)
        if (!dead && r.dataUrl) setShot(r.dataUrl)
      } catch { /* keep last frame; boot/shutdown lands via the device list */ }
    }
    void grab()
    shotTimer.current = setInterval(() => { void grab() }, 1500)
    return () => { dead = true; if (shotTimer.current) { clearInterval(shotTimer.current); shotTimer.current = null } }
  }, [active, tab, live, booted, udid])

  const act = async (name: string, fn: () => Promise<void>, okMsg?: string): Promise<void> => {
    setBusy(name)
    try {
      await fn()
      if (okMsg) toast({ title: okMsg, kind: 'success', duration: 2500 })
      await load()
    } catch (e) {
      toast({ title: t('code.sim.actionFailed'), body: errText(e), kind: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const gestureCall = async (name: string, fn: () => Promise<unknown>, okMsg?: string): Promise<void> => {
    setBusy(name)
    try {
      await fn()
      if (okMsg) toast({ title: okMsg, kind: 'success', duration: 1500 })
    } catch (e) {
      toast({ title: t('code.sim.actionFailed'), body: errText(e), kind: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const normPoint = (e: React.PointerEvent<HTMLImageElement>): { nx: number; ny: number } => {
    const r = e.currentTarget.getBoundingClientRect()
    return { nx: clamp01((e.clientX - r.left) / Math.max(1, r.width)), ny: clamp01((e.clientY - r.top) / Math.max(1, r.height)) }
  }
  const onShotDown = (e: React.PointerEvent<HTMLImageElement>): void => {
    if (!device || !booted || busy !== null || e.button !== 0) return
    const p = normPoint(e)
    drag.current = { ...p, t: Date.now() }
    setGesturing(true)
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* ignore */ }
  }
  const onShotUp = (e: React.PointerEvent<HTMLImageElement>): void => {
    const d = drag.current
    drag.current = null
    setGesturing(false)
    if (!d || !device) return
    const p = normPoint(e)
    const dist = Math.hypot(p.nx - d.nx, p.ny - d.ny)
    const held = Date.now() - d.t
    if (dist > 0.015) {
      const dur = Math.min(1500, Math.max(100, held))
      void gestureCall('gesture', () => deviceApi.simSwipe(device.udid, d.nx, d.ny, p.nx, p.ny, { durationMs: dur }))
    } else if (held >= 600) {
      void gestureCall('gesture', () => deviceApi.simLongPress(device.udid, p.nx, p.ny, { holdMs: Math.min(held, 4000) }))
    } else {
      void gestureCall('gesture', () => deviceApi.simTap(device.udid, p.nx, p.ny))
    }
  }

  const sendSimText = (): void => {
    if (!device || !booted || !gestureText) return
    void gestureCall('type', async () => {
      await deviceApi.simType(device.udid, gestureText)
      setGestureText('')
      toast({ title: t('code.sim.textSent'), kind: 'success', duration: 1500 })
    })
  }
  const sendSimKey = (key: string): void => {
    if (!device || !booted) return
    void gestureCall('key', () => deviceApi.simKey(device.udid, key))
  }
  const inspectUi = (): void => {
    if (!device || !booted) return
    void gestureCall('ui', async () => { setUiInfo(await deviceApi.simUi(device.udid, { includeImage: false })) })
  }
  const simBuildReq = (): { cwd: string; scheme: string; configuration: string; projectPath?: string; workspacePath?: string } | null => {
    const cwd = buildDir.trim()
    const s = scheme.trim()
    const pp = projPath.trim()
    if (!cwd || !s || !pp) return null
    return pp.toLowerCase().endsWith('.xcworkspace')
      ? { cwd, scheme: s, configuration: 'Debug', workspacePath: pp }
      : { cwd, scheme: s, configuration: 'Debug', projectPath: pp }
  }
  const runSimBuild = (): void => {
    const req = simBuildReq()
    if (!req) return
    void gestureCall('build', async () => {
      const r = await deviceApi.simBuild(req)
      setBuildOutput(r.output || '')
      setAppPath(r.appPath)
      setBundleId(r.bundleId)
      toast({ title: t('code.sim.buildSucceeded'), body: r.bundleId, kind: 'success', duration: 2500 })
    })
  }
  const runSimBuildRun = (): void => {
    const req = simBuildReq()
    if (!req || !device || !booted) return
    void act('buildrun', async () => {
      const r = await deviceApi.simBuildRun(device.udid, req)
      setBuildOutput(r.output || '')
      if (r.appPath) setAppPath(r.appPath)
      if (r.bundleId) setBundleId(r.bundleId)
    }, t('code.sim.builtInstalledLaunched'))
  }
  const pickBuildDir = (): void => { void api.pickFolder().then((f) => { if (f) setBuildDir(f) }) }

  const tabs = (
    <div className="cd-device-tabs" role="tablist" aria-label={t('code.sim.platformAria')}>
      <button type="button" role="tab" aria-selected={tab === 'ios'} className={'cd-device-tab' + (tab === 'ios' ? ' is-active' : '')} onClick={() => setTab('ios')}>
        <Smartphone size={13} aria-hidden /> {t('code.sim.tabIos')}
      </button>
      <button type="button" role="tab" aria-selected={tab === 'android'} className={'cd-device-tab' + (tab === 'android' ? ' is-active' : '')} onClick={() => setTab('android')}>
        <Smartphone size={13} aria-hidden /> {t('code.sim.tabAndroid')}
      </button>
    </div>
  )

  if (tab === 'android') {
    return (
      <div className="cd-pane-body cd-device-pane">
        {tabs}
        <div className="cd-device-scroll">
          <AndroidPane active={active && tab === 'android'} enabled={androidEnabled} onOpenSettings={onOpenSettings} />
        </div>
      </div>
    )
  }

  if (!enabled) {
    return (
      <div className="cd-pane-body cd-device-pane">
        {tabs}
        <div className="cd-pane-body">
          <EmptyState
            compact
            icon={<Smartphone size={22} />}
            title={t('code.sim.offTitle')}
            description={t('code.sim.offDesc')}
            action={<Button size="sm" onClick={() => onOpenSettings('capabilities')}>{t('code.sim.openCapabilities')}</Button>}
          />
        </div>
      </div>
    )
  }

  if (error && (!devices || devices.length === 0)) {
    return (
      <div className="cd-pane-body cd-device-pane">
        {tabs}
        <div className="cd-pane-body">
          <EmptyState
            compact
            icon={<Smartphone size={22} />}
            title={t('code.sim.noDevicesTitle')}
            description={error}
            action={<Button size="sm" icon={<RefreshCw size={13} />} loading={loading} onClick={() => void load()}>{t('code.sim.retry')}</Button>}
          />
        </div>
      </div>
    )
  }

  const badgeVariant = !device ? 'neutral' : booted ? 'success' : device.state === 'Shutdown' ? 'neutral' : 'warning'

  return (
    <div className="cd-pane-body cd-device-pane">
      {tabs}
      <div className="cd-pane-body cd-sim cd-sim-ios">
        <div className="cd-sim-head">
          <Select
            variant="field"
            size="sm"
            className="cd-sim-select"
            aria-label={t('code.sim.deviceAria')}
            placeholder={loading ? t('code.sim.loadingDevices') : t('code.sim.noDevices')}
            value={udid || null}
            options={(devices || []).map((d) => ({ value: d.udid, label: d.name + ' · ' + d.state, description: [d.runtime, d.deviceType].filter(Boolean).join(' · ') || undefined }))}
            onChange={(v) => setUdid(v)}
            disabled={loading || !(devices || []).length}
          />
          <IconButton label={t('code.sim.refreshDevices')} icon={loading ? <Spinner size={14} /> : <RefreshCw size={14} />} onClick={() => void load()} />
        </div>

        <div className="cd-sim-controls">
          <Button size="sm" icon={<Play size={12} />} loading={busy === 'boot'} disabled={!device || booted || device.state === 'Booting' || busy !== null} onClick={() => device && void act('boot', () => api.simBoot(device.udid))}>{t('code.sim.boot')}</Button>
          <Button size="sm" icon={<Power size={12} />} loading={busy === 'shutdown'} disabled={!device || !booted || busy !== null} onClick={() => device && void act('shutdown', () => api.simShutdown(device.udid))}>{t('code.sim.shutdown')}</Button>
          <Button size="sm" variant="ghost" icon={<Trash2 size={12} />} disabled={!device || booted || busy !== null} onClick={() => setConfirmErase(true)} title={booted ? t('code.sim.eraseNeedsShutdown') : t('code.sim.eraseTitle')}>{t('code.sim.erase')}</Button>
          {device && <Badge variant={badgeVariant} size="sm">{device.state}</Badge>}
          <span className="cd-sim-live">
            <Toggle checked={live} onChange={setLive} disabled={!booted} label={t('code.sim.live')} aria-label={t('code.sim.livePreviewAria')} />
            <span>{t('code.sim.live')}</span>
          </span>
        </div>

        <div className="cd-sim-screen-wrap">
          {booted && shot ? (
            <div className={'cd-sim-frame' + (gesturing ? ' cd-gesturing' : '')} role="img" aria-label={t('code.sim.screenAria', { name: device?.name || '' })}>
              <span className="cd-sim-notch" aria-hidden />
              <img
                className="cd-sim-shot cd-interactive"
                src={shot}
                alt={t('code.sim.screenAlt')}
                draggable={false}
                onPointerDown={onShotDown}
                onPointerUp={onShotUp}
                onPointerCancel={() => { drag.current = null; setGesturing(false) }}
                onContextMenu={(e) => e.preventDefault()}
                title={t('code.sim.screenTitle')}
              />
            </div>
          ) : booted ? (
            <div className="cd-sim-placeholder"><Spinner size={18} /><span>{t('code.sim.startingPreview')}</span></div>
          ) : (
            <div className="cd-sim-placeholder">
              <Smartphone size={30} className="cd-sim-placeholder-ico" aria-hidden />
              <span>{device ? t('code.sim.bootedWillAppear') : t('code.sim.chooseDevice')}</span>
              {device && <Button size="sm" icon={<Play size={12} />} loading={busy === 'boot'} disabled={busy !== null} onClick={() => void act('boot', () => api.simBoot(device.udid))}>{t('code.sim.boot')}</Button>}
            </div>
          )}
          {error && <div className="cd-sim-err" role="alert">{error} <button type="button" className="cd-linkbtn" onClick={() => void load()}>{t('code.sim.retry')}</button></div>}
        </div>

        <div className="cd-sim-actions">
          <div className="cd-sim-row">
            <input className="cd-url cd-sim-input" value={appPath} placeholder="/path/to/MyApp.app" aria-label={t('code.sim.appPathAria')} spellCheck={false} onChange={(e) => setAppPath(e.target.value)} />
            <Button size="sm" onClick={() => { void api.pickFolder().then((f) => { if (f) setAppPath(f) }) }}>{t('code.sim.browse')}</Button>
            <Button size="sm" variant="primary" loading={busy === 'install'} disabled={!device || !booted || !appPath.trim() || busy !== null} onClick={() => device && void act('install', () => api.simInstall(device.udid, appPath.trim()), t('code.sim.appInstalled'))} title={booted ? t('code.sim.installTitleBooted') : t('code.sim.installTitleBootFirst')}>{t('code.sim.install')}</Button>
          </div>
          <div className="cd-sim-row">
            <input className="cd-url cd-sim-input" value={bundleId} placeholder="com.example.myapp" aria-label={t('code.sim.bundleIdAria')} spellCheck={false} onChange={(e) => setBundleId(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && device && booted && bundleId.trim()) void act('launch', () => api.simLaunch(device.udid, bundleId.trim()), t('code.sim.appLaunched')) }} />
            <Button size="sm" icon={<Rocket size={12} />} loading={busy === 'launch'} disabled={!device || !booted || !bundleId.trim() || busy !== null} onClick={() => device && void act('launch', () => api.simLaunch(device.udid, bundleId.trim()), t('code.sim.appLaunched'))}>{t('code.sim.launch')}</Button>
          </div>
          <div className="cd-sim-row">
            <input className="cd-url cd-sim-input" value={url} placeholder="https://example.com" aria-label={t('code.sim.urlAria')} spellCheck={false} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && device && booted && url.trim()) { const u = /:\/\//.test(url.trim()) ? url.trim() : 'https://' + url.trim(); void act('openurl', () => api.simOpenUrl(device.udid, u)) } }} />
            <Button size="sm" loading={busy === 'openurl'} disabled={!device || !booted || !url.trim() || busy !== null} onClick={() => { if (!device) return; const u = /:\/\//.test(url.trim()) ? url.trim() : 'https://' + url.trim(); void act('openurl', () => api.simOpenUrl(device.udid, u)) }}>{t('code.sim.go')}</Button>
          </div>
          <p className="cd-hint">{t('code.sim.hint')}</p>
        </div>

        <div className="cd-dev-section">
          <div className="cd-dev-section-title">{t('code.sim.gestures')}</div>
          <p className="cd-dev-hint">{t('code.sim.gestureHint')}</p>
          <div className="cd-dev-row">
            <input
              className="cd-dev-input"
              value={gestureText}
              placeholder={t('code.sim.typePlaceholder')}
              aria-label={t('code.sim.typeAria')}
              spellCheck={false}
              onChange={(e) => setGestureText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && device && booted && gestureText) sendSimText() }}
            />
            <Button size="sm" loading={busy === 'type'} disabled={!device || !booted || !gestureText || busy !== null} onClick={sendSimText}>{t('code.sim.type')}</Button>
          </div>
          <div className="cd-dev-keys">
            {SIM_KEYS.map((k) => (
              <Button key={k.key} size="sm" variant="ghost" loading={busy === 'key'} disabled={!device || !booted || busy !== null} onClick={() => sendSimKey(k.key)}>{t(k.labelKey)}</Button>
            ))}
            <Button size="sm" variant="ghost" loading={busy === 'gesture'} disabled={!device || !booted || busy !== null} onClick={() => device && void gestureCall('gesture', () => deviceApi.simScroll(device.udid, 0.5, 0.5, 240))}>{t('code.sim.scrollDown')}</Button>
            <Button size="sm" variant="ghost" loading={busy === 'gesture'} disabled={!device || !booted || busy !== null} onClick={() => device && void gestureCall('gesture', () => deviceApi.simScroll(device.udid, 0.5, 0.5, -240))}>{t('code.sim.scrollUp')}</Button>
            <Button size="sm" variant="ghost" loading={busy === 'gesture'} disabled={!device || !booted || busy !== null} onClick={() => device && void gestureCall('gesture', () => deviceApi.simPinch(device.udid, 0.5, 0.5, 1.6))}>{t('code.sim.pinchOut')}</Button>
            <Button size="sm" variant="ghost" loading={busy === 'gesture'} disabled={!device || !booted || busy !== null} onClick={() => device && void gestureCall('gesture', () => deviceApi.simPinch(device.udid, 0.5, 0.5, 0.6))}>{t('code.sim.pinchIn')}</Button>
          </div>
        </div>

        <div className="cd-dev-section">
          <div className="cd-dev-section-title">{t('code.sim.inspectUiSection')}</div>
          <div className="cd-dev-row">
            <Button size="sm" loading={busy === 'ui'} disabled={!device || !booted || busy !== null} onClick={inspectUi}>{t('code.sim.inspectUi')}</Button>
            <Button size="sm" variant="ghost" loading={busy === 'appearance'} disabled={!device || !booted || busy !== null} onClick={() => device && void gestureCall('appearance', () => deviceApi.simAppearance(device.udid, 'light'), t('code.sim.appearanceLight'))}>{t('code.sim.light')}</Button>
            <Button size="sm" variant="ghost" loading={busy === 'appearance'} disabled={!device || !booted || busy !== null} onClick={() => device && void gestureCall('appearance', () => deviceApi.simAppearance(device.udid, 'dark'), t('code.sim.appearanceDark'))}>{t('code.sim.dark')}</Button>
          </div>
          {uiInfo && (
            <details className="cd-dev-panel">
              <summary>{t('code.sim.ocrSummary', { lines: uiInfo.lines.length, width: uiInfo.width, height: uiInfo.height, engine: uiInfo.ocrEngine })}{uiInfo.currentApp ? ' · ' + uiInfo.currentApp : ''}</summary>
              <div className="cd-dev-kv">{t('code.sim.appearanceLabel')} <code>{uiInfo.appearance || t('code.sim.unknown')}</code>{uiInfo.contentSize ? <> · {t('code.sim.contentSize')} <code>{uiInfo.contentSize}</code></> : null}</div>
              {uiInfo.lines.length > 0 ? (
                <div className="cd-dev-ocr-list">
                  {uiInfo.lines.map((l, i) => (
                    <button
                      key={i}
                      type="button"
                      className="cd-dev-ocr-item"
                      title={t('code.sim.tapTextTitle')}
                      disabled={busy !== null}
                      onClick={() => device && void gestureCall('gesture', () => deviceApi.simTap(device.udid, l.x + l.w / 2, l.y + l.h / 2))}
                    >
                      <span>{l.text}</span>
                      <span>{((l.x + l.w / 2)).toFixed(2)}, {((l.y + l.h / 2)).toFixed(2)}</span>
                    </button>
                  ))}
                </div>
              ) : <p className="cd-dev-hint">{t('code.sim.noTextRecognized', { engine: uiInfo.ocrEngine })}</p>}
            </details>
          )}
        </div>

        <div className="cd-dev-section">
          <div className="cd-dev-section-title">{t('code.sim.buildSection')}</div>
          <div className="cd-dev-row">
            <input className="cd-dev-input" value={buildDir} placeholder="/path/to/project folder" aria-label={t('code.sim.xcodeDirAria')} spellCheck={false} onChange={(e) => setBuildDir(e.target.value)} />
            <Button size="sm" onClick={pickBuildDir}>{t('code.sim.browse')}</Button>
          </div>
          <div className="cd-dev-row">
            <input className="cd-dev-input" value={scheme} placeholder={t('code.sim.schemePlaceholder')} aria-label={t('code.sim.schemeAria')} spellCheck={false} onChange={(e) => setScheme(e.target.value)} />
            <input className="cd-dev-input" value={projPath} placeholder="MyApp.xcodeproj or MyApp.xcworkspace" aria-label={t('code.sim.projectPathAria')} spellCheck={false} onChange={(e) => setProjPath(e.target.value)} />
          </div>
          <div className="cd-dev-row">
            <Button size="sm" loading={busy === 'build'} disabled={!simBuildReq() || busy !== null} onClick={runSimBuild}>{t('code.sim.build')}</Button>
            <Button size="sm" variant="primary" icon={<Rocket size={12} />} loading={busy === 'buildrun'} disabled={!device || !booted || !simBuildReq() || busy !== null} onClick={runSimBuildRun}>{t('code.sim.buildRun')}</Button>
            <span className="cd-dev-hint">{t('code.sim.buildHint')}</span>
          </div>
          {buildOutput && (
            <details className="cd-dev-panel" open>
              <summary>{t('code.sim.buildOutputSummary')}</summary>
              <pre className="cd-dev-pre">{buildOutput}</pre>
            </details>
          )}
        </div>

        <ConfirmDialog
          open={confirmErase}
          title={t('code.sim.eraseConfirmTitle', { name: device?.name || t('code.sim.thisSimulator') })}
          description={t('code.sim.eraseConfirmDesc')}
          confirmLabel={t('code.sim.erase')}
          danger
          onCancel={() => setConfirmErase(false)}
          onConfirm={() => { setConfirmErase(false); if (device) void act('erase', () => api.simErase(device.udid), t('code.sim.erased')) }}
        />
      </div>
    </div>
  )
}