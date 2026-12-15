import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, Power, RefreshCw, Rocket, Smartphone, Trash2 } from 'lucide-react'
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, Select, Spinner, Toggle, toast } from '../common'
import { api } from '../../lib/api'
import type { SimDevice } from '../../lib/types'

const errText = (e: unknown): string => (e as Error)?.message || String(e)

function sortDevices(list: SimDevice[]): SimDevice[] {
  return list.slice().sort((a, b) => {
    const ab = a.state === 'Booted' ? 0 : 1
    const bb = b.state === 'Booted' ? 0 : 1
    return ab !== bb ? ab - bb : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
}

export function SimulatorPane({ active, enabled, onOpenSettings }: { active: boolean; enabled: boolean; onOpenSettings(page?: string): void }) {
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
  const shotTimer = useRef<ReturnType<typeof setInterval> | null>(null)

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
  useEffect(() => { setShot(null) }, [udid])

  // live screenshot polling while this tab is the visible one and the device is booted
  useEffect(() => {
    if (shotTimer.current) { clearInterval(shotTimer.current); shotTimer.current = null }
    if (!active || !live || !booted || !udid) return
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
  }, [active, live, booted, udid])

  const act = async (name: string, fn: () => Promise<void>, okMsg?: string): Promise<void> => {
    setBusy(name)
    try {
      await fn()
      if (okMsg) toast({ title: okMsg, kind: 'success', duration: 2500 })
      await load()
    } catch (e) {
      toast({ title: 'Simulator action failed', body: errText(e), kind: 'error' })
    } finally {
      setBusy(null)
    }
  }

  if (!enabled) {
    return (
      <div className="cd-pane-body">
        <EmptyState
          compact
          icon={<Smartphone size={22} />}
          title="iOS Simulator is off"
          description="Enable it in Settings → Capabilities to boot simulators, install apps and preview your iOS app here."
          action={<Button size="sm" onClick={() => onOpenSettings('capabilities')}>Open Capabilities settings</Button>}
        />
      </div>
    )
  }

  if (error && (!devices || devices.length === 0)) {
    return (
      <div className="cd-pane-body">
        <EmptyState
          compact
          icon={<Smartphone size={22} />}
          title="No simulators available"
          description={error}
          action={<Button size="sm" icon={<RefreshCw size={13} />} loading={loading} onClick={() => void load()}>Retry</Button>}
        />
      </div>
    )
  }

  const badgeVariant = !device ? 'neutral' : booted ? 'success' : device.state === 'Shutdown' ? 'neutral' : 'warning'

  return (
    <div className="cd-pane-body cd-sim">
      <div className="cd-sim-head">
        <Select
          variant="field"
          size="sm"
          className="cd-sim-select"
          aria-label="Simulator device"
          placeholder={loading ? 'Loading devices…' : 'No devices'}
          value={udid || null}
          options={(devices || []).map((d) => ({ value: d.udid, label: d.name + ' · ' + d.state, description: [d.runtime, d.deviceType].filter(Boolean).join(' · ') || undefined }))}
          onChange={(v) => setUdid(v)}
          disabled={loading || !(devices || []).length}
        />
        <IconButton label="Refresh devices" icon={loading ? <Spinner size={14} /> : <RefreshCw size={14} />} onClick={() => void load()} />
      </div>

      <div className="cd-sim-controls">
        <Button size="sm" icon={<Play size={12} />} loading={busy === 'boot'} disabled={!device || booted || device.state === 'Booting' || busy !== null} onClick={() => device && void act('boot', () => api.simBoot(device.udid))}>Boot</Button>
        <Button size="sm" icon={<Power size={12} />} loading={busy === 'shutdown'} disabled={!device || !booted || busy !== null} onClick={() => device && void act('shutdown', () => api.simShutdown(device.udid))}>Shutdown</Button>
        <Button size="sm" variant="ghost" icon={<Trash2 size={12} />} disabled={!device || booted || busy !== null} onClick={() => setConfirmErase(true)} title={booted ? 'Erase needs the device shut down' : 'Erase all content and settings'}>Erase</Button>
        {device && <Badge variant={badgeVariant} size="sm">{device.state}</Badge>}
        <span className="cd-sim-live">
          <Toggle checked={live} onChange={setLive} disabled={!booted} label="Live" aria-label="Live preview" />
          <span>Live</span>
        </span>
      </div>

      <div className="cd-sim-screen-wrap">
        {booted && shot ? (
          <div className="cd-sim-frame" role="img" aria-label={'Simulator screen: ' + (device?.name || '')}>
            <span className="cd-sim-notch" aria-hidden />
            <img className="cd-sim-shot" src={shot} alt="Simulator screen" draggable={false} />
          </div>
        ) : booted ? (
          <div className="cd-sim-placeholder"><Spinner size={18} /><span>Starting preview…</span></div>
        ) : (
          <div className="cd-sim-placeholder">
            <Smartphone size={30} className="cd-sim-placeholder-ico" aria-hidden />
            <span>{device ? 'Booted device will appear here' : 'Choose a device'}</span>
            {device && <Button size="sm" icon={<Play size={12} />} loading={busy === 'boot'} disabled={busy !== null} onClick={() => void act('boot', () => api.simBoot(device.udid))}>Boot</Button>}
          </div>
        )}
        {error && <div className="cd-sim-err" role="alert">{error} <button type="button" className="cd-linkbtn" onClick={() => void load()}>Retry</button></div>}
      </div>

      <div className="cd-sim-actions">
        <div className="cd-sim-row">
          <input className="cd-url cd-sim-input" value={appPath} placeholder="/path/to/MyApp.app" aria-label="App path (.app bundle)" spellCheck={false} onChange={(e) => setAppPath(e.target.value)} />
          <Button size="sm" onClick={() => { void api.pickFolder().then((f) => { if (f) setAppPath(f) }) }}>Browse</Button>
          <Button size="sm" variant="primary" loading={busy === 'install'} disabled={!device || !booted || !appPath.trim() || busy !== null} onClick={() => device && void act('install', () => api.simInstall(device.udid, appPath.trim()), 'App installed')} title={booted ? 'Install on the booted simulator' : 'Boot the device first'}>Install</Button>
        </div>
        <div className="cd-sim-row">
          <input className="cd-url cd-sim-input" value={bundleId} placeholder="com.example.myapp" aria-label="Bundle identifier" spellCheck={false} onChange={(e) => setBundleId(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && device && booted && bundleId.trim()) void act('launch', () => api.simLaunch(device.udid, bundleId.trim()), 'App launched') }} />
          <Button size="sm" icon={<Rocket size={12} />} loading={busy === 'launch'} disabled={!device || !booted || !bundleId.trim() || busy !== null} onClick={() => device && void act('launch', () => api.simLaunch(device.udid, bundleId.trim()), 'App launched')}>Launch</Button>
        </div>
        <div className="cd-sim-row">
          <input className="cd-url cd-sim-input" value={url} placeholder="https://example.com" aria-label="URL to open" spellCheck={false} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && device && booted && url.trim()) { const u = /:\/\//.test(url.trim()) ? url.trim() : 'https://' + url.trim(); void act('openurl', () => api.simOpenUrl(device.udid, u)) } }} />
          <Button size="sm" loading={busy === 'openurl'} disabled={!device || !booted || !url.trim() || busy !== null} onClick={() => { if (!device) return; const u = /:\/\//.test(url.trim()) ? url.trim() : 'https://' + url.trim(); void act('openurl', () => api.simOpenUrl(device.udid, u)) }}>Go</Button>
        </div>
        <p className="cd-hint">Install and launch need a booted device. Screenshots refresh live while this tab is visible.</p>
      </div>

      <ConfirmDialog
        open={confirmErase}
        title={'Erase ' + (device?.name || 'this simulator') + '?'}
        description="All apps, data and settings on this device will be deleted. This can't be undone."
        confirmLabel="Erase"
        danger
        onCancel={() => setConfirmErase(false)}
        onConfirm={() => { setConfirmErase(false); if (device) void act('erase', () => api.simErase(device.udid), 'Simulator erased') }}
      />
    </div>
  )
}
