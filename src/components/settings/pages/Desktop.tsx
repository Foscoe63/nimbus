import { useCallback, useEffect, useState } from 'react'
import { Folder, RotateCcw } from 'lucide-react'
import { Badge, Button, Checkbox, Section, Select, TextField, Toggle, formatBytes, toast } from '../../common'
import { api } from '../../../lib/api'
import type { AppInfo, UpdaterStatus } from '../../../types/preload'
import type { AppConfig, SkillInfo } from '../../../lib/types'
import { allSkillPresets, disabledForPreset, detectSkillProfile, type AnySkillPreset } from '../../../lib/skillProfiles'
import { DText, Link, SRow, errMsg, session, type PageCtx } from '../kit'
import { TrustedFoldersModal } from '../managers'
import { WatchTeachModal } from '../../shell/WatchTeachModal'
import { watchApi } from '../../../lib/watchApi'
import { useT } from '../../../lib/i18n/useT'

type Desk = AppConfig['desktop']

export const COMPACT_OPTIONS: { value: string; label: string }[] = [
  { value: '50', label: '50%' },
  { value: '60', label: '60%' },
  { value: '70', label: '70%' },
  { value: '80', label: '80%' },
  { value: '90', label: '90%' }
]

export const QUICK_OPTIONS: { value: Desk['quickShortcut']; labelKey: string }[] = [
  { value: 'option-twice', labelKey: 'settings.desktop.quickOptionAltSpace' },
  { value: 'cmd-shift-space', labelKey: 'settings.desktop.quickOptionCmdShiftSpace' },
  { value: 'ctrl-space', labelKey: 'settings.desktop.quickOptionCtrlSpace' },
  { value: 'none', labelKey: 'settings.desktop.quickOptionNone' }
]

export function DesktopPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const QuickOptions = QUICK_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  const d = ctx.config.desktop
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [usage, setUsage] = useState<{ bytes: number; path: string } | null>(null)
  const [usageErr, setUsageErr] = useState(false)
  const [trusted, setTrusted] = useState(false)
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [upd, setUpd] = useState<UpdaterStatus | null>(null)
  const [qa, setQa] = useState<{ installed: boolean; path: string } | null>(null)
  const [ds, setDs] = useState<any[]>([])
  const [dsDefault, setDsDefault] = useState('')
  const [migBusy, setMigBusy] = useState(false)
  const [clean, setClean] = useState<{ bytes: number; entries: { path: string; label: string; bytes: number }[] } | null>(null)
  const [teachOpen, setTeachOpen] = useState(false)
  const [teachRec, setTeachRec] = useState(false)
  const hwChanged = session.hw !== null && session.hw !== d.hardwareAcceleration

  const loadUsage = useCallback(() => {
    api.storageUsage().then((u) => { setUsage(u); setUsageErr(false) }).catch(() => setUsageErr(true))
  }, [])
  useEffect(() => {
    api.getAppInfo().then(setInfo).catch(() => setInfo(null))
    api.skillsList().then(setSkills).catch(() => setSkills([]))
    loadUsage()
  }, [loadUsage])
  useEffect(() => {
    api.updaterStatus().then(setUpd).catch(() => setUpd(null))
    api.quickActionStatus().then(setQa).catch(() => setQa(null))
    api.designSystemsList().then((l) => setDs(l || [])).catch(() => setDs([]))
    api.cleanupPreview().then(setClean).catch(() => setClean(null))
    return api.onUpdaterStatus(setUpd)
  }, [])
  const installQa = async (): Promise<void> => {
    try {
      const r = await api.quickActionInstall()
      setQa(r)
      if (r.installed) toast({ title: t('settings.desktop.qaInstalled'), body: t('settings.desktop.qaInstalledBody'), kind: 'success', duration: 4000 })
      else toast({ title: t('settings.desktop.qaInstallFailed'), body: r.error || '', kind: 'error' })
    } catch (e) { toast({ title: t('settings.desktop.qaInstallFailed'), body: errMsg(e), kind: 'error' }) }
  }
  const updLine = !upd
    ? t('settings.desktop.updCheckingStatus')
    : upd.state === 'checking'
      ? t('settings.desktop.updChecking')
      : upd.state === 'available'
        ? t('settings.desktop.updAvailable', { version: upd.version || '' })
        : upd.state === 'downloading'
          ? t('settings.desktop.updDownloading', { percent: upd.percent != null ? ' ' + upd.percent + '%' : '' })
          : upd.state === 'downloaded'
            ? t('settings.desktop.updDownloaded', { version: upd.version || '' })
            : upd.state === 'not-available'
              ? t('settings.desktop.updLatest', { version: upd.version || (info ? info.version : '') })
              : upd.state === 'error'
                ? (upd.message || t('settings.desktop.updCheckFailed'))
                : (upd.message || ('Nimbus ' + (info ? info.version : '—')))
  const runUpd = async (fn: () => Promise<UpdaterStatus>) => {
    try { setUpd(await fn()) } catch (e) { toast({ title: t('settings.desktop.updError'), body: errMsg(e), kind: 'error' }) }
  }

  const customs = d.skillPresets || []
  const profile = detectSkillProfile(skills, customs)
  const [creating, setCreating] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [presetQuery, setPresetQuery] = useState('')
  const [presetSelected, setPresetSelected] = useState<string[]>([])
  const userSkills = skills.filter((s) => s.source === 'user')
  const enabledCount = userSkills.filter((s) => s.enabled).length
  const applyPreset = (def: AnySkillPreset | null): void => {
    if (!def) {
      ctx.patch('capabilities.disabledSkills', disabledForPreset(skills, ctx.config.capabilities.disabledSkills, null))
      ctx.patch('desktop.skillProfile', 'custom')
      setSkills((s) => s.map((x) => ({ ...x, enabled: x.source === 'user' || x.enabled })))
      toast({ title: t('settings.desktop.allSkillsEnabled'), body: t('settings.desktop.allSkillsEnabledBody', { count: userSkills.length }), kind: 'success', duration: 3500 })
      return
    }
    const disabled = disabledForPreset(skills, ctx.config.capabilities.disabledSkills, def.skills)
    ctx.patch('capabilities.disabledSkills', disabled)
    ctx.patch('desktop.skillProfile', def.key)
    setSkills((s) => s.map((x) => ({ ...x, enabled: x.source !== 'user' ? x.enabled : !disabled.includes(x.name) && !disabled.includes(x.id) })))
    const keep = userSkills.filter((x) => !disabled.includes(x.name) && !disabled.includes(x.id)).length
    toast({ title: t('settings.desktop.presetApplied', { label: def.label }), body: t('settings.desktop.presetAppliedBody', { keep, total: userSkills.length }), kind: 'success', duration: 6000 })
  }
  const openCreator = (): void => {
    setPresetSelected(userSkills.filter((s) => s.enabled).map((s) => s.name))
    setPresetName('')
    setPresetQuery('')
    setCreating(true)
  }
  const savePreset = (): void => {
    const name = presetName.trim()
    if (!name || !presetSelected.length) return
    const next = [...customs, { name, skills: presetSelected }]
    ctx.patch('desktop.skillPresets', next)
    const disabled = disabledForPreset(skills, ctx.config.capabilities.disabledSkills, presetSelected)
    ctx.patch('capabilities.disabledSkills', disabled)
    ctx.patch('desktop.skillProfile', 'user:' + (next.length - 1))
    setSkills((s) => s.map((x) => ({ ...x, enabled: x.source !== 'user' ? x.enabled : !disabled.includes(x.name) && !disabled.includes(x.id) })))
    setCreating(false)
    toast({ title: t('settings.desktop.presetSaved', { name }), body: t('settings.desktop.presetSavedBody', { count: presetSelected.length }), kind: 'success', duration: 5000 })
  }
  const deletePreset = (index: number): void => {
    ctx.patch('desktop.skillPresets', customs.filter((_, i) => i !== index))
    toast({ title: t('settings.desktop.presetDeleted'), kind: 'success', duration: 3000 })
  }

  const addDs = async (): Promise<void> => {
    try { const p = await api.pickFolder(); if (!p) return; setDs(await api.designSystemsAdd(p)); toast({ title: t('settings.desktop.designSystemAdded'), body: p, kind: 'success' }) } catch (e) { toast({ title: t('settings.desktop.couldNotAddDesignSystem'), body: errMsg(e), kind: 'error' }) }
  }
  const updateDs = async (id: string): Promise<void> => {
    try { const p = await api.pickFolder(); if (!p) return; setDs(await api.designSystemsUpdate(id, p)); toast({ title: t('settings.desktop.designSystemUpdated'), kind: 'success' }) } catch (e) { toast({ title: t('settings.desktop.couldNotUpdateDesignSystem'), body: errMsg(e), kind: 'error' }) }
  }
  const removeDs = async (id: string): Promise<void> => {
    try { setDs(await api.designSystemsRemove(id)); if (dsDefault === id) setDsDefault('') } catch (e) { toast({ title: t('settings.desktop.couldNotRemove'), body: errMsg(e), kind: 'error' }) }
  }
  const makeDefaultDs = async (id: string): Promise<void> => {
    try { setDs(await api.designSystemsSetDefault(id)); setDsDefault(id); toast({ title: t('settings.desktop.defaultDesignSystemUpdated'), kind: 'success' }) } catch (e) { toast({ title: t('settings.desktop.couldNotSetDefault'), body: errMsg(e), kind: 'error' }) }
  }
  const backup = async (): Promise<void> => { try { const r = await api.backupExport(); if (r.saved) toast({ title: t('settings.desktop.backupSaved'), body: r.path || '', kind: 'success' }) } catch (e) { toast({ title: t('settings.desktop.backupFailed'), body: errMsg(e), kind: 'error' }) } }
  const importB = async (mode: 'own' | 'sessions' | 'merge'): Promise<void> => { setMigBusy(true); try { const r = await api.backupImport(mode); toast({ title: t('settings.desktop.importComplete'), body: t('settings.desktop.importCompleteBody', { imported: r.imported }) + (r.skipped ? t('settings.desktop.importSkipped', { skipped: r.skipped }) : '') + (r.error ? ' — ' + r.error : ''), kind: r.error ? 'error' : 'success' }) } catch (e) { toast({ title: t('settings.desktop.importFailed'), body: errMsg(e), kind: 'error' }) } finally { setMigBusy(false) } }
  const importCli = async (): Promise<void> => { setMigBusy(true); try { const r = await api.importCliSessions(); toast({ title: t('settings.desktop.claudeCodeSessions'), body: t('settings.desktop.cliImported', { imported: r.imported }) + (r.skipped ? t('settings.desktop.cliSkipped', { skipped: r.skipped }) : ''), kind: 'success' }) } catch (e) { toast({ title: t('settings.desktop.importFailed'), body: errMsg(e), kind: 'error' }) } finally { setMigBusy(false) } }
  const tg = (k: keyof Desk) => (v: boolean) => ctx.patch('desktop.' + k, v)
  const folder = d.storageFolder || usage?.path || info?.dataDir || ''

  const changeFolder = async () => {
    try {
      const p = await api.pickFolder()
      if (!p) return
      ctx.patch('desktop.storageFolder', p)
      toast({ title: t('settings.desktop.storageFolderChanged'), body: t('settings.desktop.storageFolderChangedBody', { path: p }) })
    } catch (e) {
      toast({ title: t('settings.desktop.couldNotChooseFolder'), body: errMsg(e), kind: 'error' })
    }
  }
  const reveal = async (p: string) => {
    try { await api.revealPath(p) } catch { toast({ title: t('settings.desktop.folderNotFound'), body: p, kind: 'warning' }) }
  }
  const startTeach = async (): Promise<void> => {
    try {
      const st = await watchApi.start()
      setTeachRec(st.recording)
      setTeachOpen(true)
      if (st.recording) toast({ title: t('settings.desktop.recordingWorkflow'), body: t('settings.desktop.recordingWorkflowBody'), kind: 'success', duration: 4000 })
      else toast({ title: t('settings.desktop.couldNotStartRecording'), body: (st.errors && st.errors[0]) || t('settings.desktop.checkScreenRecording'), kind: 'error' })
    } catch (e) {
      toast({ title: t('settings.desktop.couldNotStartRecording'), body: errMsg(e), kind: 'error' })
    }
  }
  const openTeach = async (): Promise<void> => {
    setTeachOpen(true)
    try { const st = await watchApi.status(); setTeachRec(st.recording) } catch { /* modal shows its own error */ }
  }

  return (
    <>
      <Section title={t('settings.desktop.desktopApp')}>
        <SRow
          title={t('settings.desktop.desktopAppVersion')}
          control={<span className="st-value">{info ? info.version : '—'}</span>}
          description={info ? 'Electron ' + info.electron + ' · ' + info.platform + (info.isPackaged ? '' : t('settings.desktop.developmentBuild')) : undefined}
        />
        <SRow title={t('settings.desktop.runOnStartup')} kw="login launch open at login" description={t('settings.desktop.automaticallyStartNimbusWhenYou')} control={<Toggle checked={d.launchAtLogin} label={t('settings.desktop.runOnStartup')} onChange={tg('launchAtLogin')} />} />
        <SRow
          title={t('settings.desktop.quickAccessShortcut')}
          kw="quick entry global hotkey"
          description={t('settings.desktop.messageNimbusFromAnywhereOn')}
          control={<Select<Desk['quickShortcut']> width={190} value={d.quickShortcut} aria-label={t('settings.desktop.quickAccessShortcut')} options={QuickOptions} onChange={(v) => ctx.patch('desktop.quickShortcut', v)} />}
        />
        <SRow
          title={t('settings.desktop.autoCompactAt')}
          kw="compaction context summarize summaries"
          description={t('settings.desktop.whenAConversationPassesThis')}
          control={<Select width={120} value={String(d.compactionThreshold ?? 80)} aria-label={t('settings.desktop.autoCompactAt')} options={COMPACT_OPTIONS} onChange={(v) => ctx.patch('desktop.compactionThreshold', Number(v))} />}
        />
        <SRow title={t('settings.desktop.keyboardShortcuts')} kw="hotkeys keybindings" description={t('settings.desktop.seeTheAppsShortcutsAnd')} control={<Button onClick={() => ctx.goto('desktop/shortcuts')}>{t('settings.desktop.manage')}</Button>} />
        <SRow title={t('settings.desktop.menuBar')} kw="tray status item" description={t('settings.desktop.showNimbusInTheMenu')} control={<Toggle checked={d.menuBar} label={t('settings.desktop.menuBar')} onChange={tg('menuBar')} />} />
        <SRow title={t('settings.desktop.askWhereToSaveDownloads')} description={t('settings.desktop.whenOffFilesFromNimbus')} control={<Toggle checked={d.askWhereToSave} label={t('settings.desktop.askWhereToSaveDownloads')} onChange={tg('askWhereToSave')} />} />
        <SRow
          title={t('settings.desktop.enterSendsMessage')}
          kw="return newline line break"
          description={d.enterSendsMessage ? t('settings.desktop.enterSendsHint') : t('settings.desktop.enterNewlineHint')}
          control={<Toggle checked={d.enterSendsMessage} label={t('settings.desktop.enterSendsMessage')} onChange={tg('enterSendsMessage')} />}
        />
        <SRow
          title={t('settings.desktop.storage')}
          kw="disk space size"
          description={usageErr ? t('settings.desktop.couldNotMeasureStorage') : usage ? t('settings.desktop.storageUsage', { size: formatBytes(usage.bytes) }) : t('settings.desktop.measuring')}
          control={<Button disabled={!usage} onClick={() => usage && void reveal(usage.path)}>{t('settings.desktop.reveal')}</Button>}
        />
        <SRow
          title={t('settings.desktop.storageFolder')}
          kw="data directory location move"
          description={
            <>{t('settings.desktop.yourConversationsAndSettingsAre')}{' '}<Link onClick={() => folder && void reveal(folder)} title={t('settings.desktop.showInFinder')}>{folder || '…'}</Link>.
              {d.storageFolder && <>{' '}{t('settings.desktop.changesApplyAfterARestart')}{' '}<Link onClick={() => ctx.patch('desktop.storageFolder', '')}>{t('settings.desktop.useTheDefault')}</Link></>}
            </>
          }
          control={<Button icon={<Folder size={14} />} onClick={changeFolder}>{t('settings.desktop.change')}</Button>}
        />
        <SRow
          title={t('settings.desktop.trustedFolders')}
          description={t('settings.desktop.whenYouTrustAFolder')}
          control={<Button onClick={() => setTrusted(true)}>{t('settings.desktop.manage')}</Button>}
        />
        <SRow
          title={t('settings.desktop.broadcastMode')}
          kw="streaming hide api keys name privacy"
          badge={<Badge>{t('settings.desktop.beta')}</Badge>}
          description={t('settings.desktop.hideYourNameAndApi')}
          control={<Toggle checked={d.broadcastMode} label={t('settings.desktop.broadcastMode')} onChange={tg('broadcastMode')} />}
        />
        <SRow title={t('settings.desktop.openLinksInBuiltIn')} kw="web external" description={t('settings.desktop.linksOpenInNimbussBuilt')} control={<Toggle checked={d.openLinksInBuiltInBrowser} label={t('settings.desktop.openLinksInBuiltIn')} onChange={tg('openLinksInBuiltInBrowser')} />} />
        <SRow
          title={t('settings.desktop.hardwareAcceleration')}
          kw="gpu rendering"
          description={t('settings.desktop.useYourGpuForSmoother')}
          control={
            <>
              {hwChanged && <Button icon={<RotateCcw size={14} />} onClick={() => void api.relaunch()}>{t('settings.desktop.restartNow')}</Button>}
              <Toggle checked={d.hardwareAcceleration} label={t('settings.desktop.hardwareAcceleration')} onChange={tg('hardwareAcceleration')} />
            </>
          }
        />
      </Section>
      <Section title={t('settings.desktop.updates')}>
        <SRow
          title={t('settings.desktop.updates')}
          kw="update upgrade version download install release"
          description={updLine}
          control={(
            <>
              <Button disabled={upd?.state === 'checking' || upd?.state === 'downloading'} onClick={() => void runUpd(() => api.updaterCheck())}>{t('settings.desktop.checkForUpdates')}</Button>
              {upd?.state === 'available' && <Button variant="primary" onClick={() => void runUpd(() => api.updaterDownload())}>{t('settings.desktop.download')}</Button>}
              {upd?.state === 'downloaded' && <Button variant="primary" onClick={() => void runUpd(() => api.updaterQuitInstall())}>{t('settings.desktop.restartInstall')}</Button>}
            </>
          )}
        />
        <SRow title={t('settings.desktop.checkAutomatically')} kw="automatic updates auto check" description={t('settings.desktop.checkForUpdatesAFew')} control={<Toggle checked={d.autoCheckUpdates} label={t('settings.desktop.checkForUpdatesAutomatically')} onChange={tg('autoCheckUpdates')} />} />
        <SRow indent={1} disabled={!d.autoCheckUpdates} title={t('settings.desktop.downloadAutomatically')} kw="background update download auto" description={t('settings.desktop.downloadAnAvailableUpdateIn')} control={<Toggle checked={Boolean(d.autoDownloadUpdates)} disabled={!d.autoCheckUpdates} label={t('settings.desktop.downloadUpdatesAutomatically')} onChange={tg('autoDownloadUpdates')} />} />
        <SRow
          title={t('settings.desktop.updateFeed')}
          kw="update server feed url github releases"
          description={t('settings.desktop.whereNimbusLooksForUpdates')}
          control={<DText className="st-w-260" mono value={d.updateFeedUrl || ''} placeholder={t('settings.desktop.updateFeedPlaceholder')} aria-label={t('settings.desktop.updateFeedUrl')} onCommit={(v) => ctx.patch('desktop.updateFeedUrl', v.trim())} />}
        />
      </Section>
      <Section title={t('settings.desktop.systemIntegration')}>
        <SRow
          title={t('settings.desktop.spotlight')}
          kw="spotlight search index handoff continuity corespotlight"
          description={t('settings.desktop.indexChatsInSpotlightAnd')}
          control={<Toggle checked={d.spotlightIndexing} label={t('settings.desktop.indexChatsInSpotlight')} onChange={tg('spotlightIndexing')} />}
        />
        <SRow
          title={t('settings.desktop.teachAWorkflow')}
          kw="watch record teach workflow skill recording timeline ocr"
          description={t('settings.desktop.recordYourScreenClicksTyping')}
          control={(
            <>
              {teachRec && <Badge variant="danger" size="md">{t('settings.desktop.recording')}</Badge>}
              <Button onClick={() => void startTeach()}>{t('settings.desktop.startRecording')}</Button>
              <Button onClick={() => void openTeach()}>{t('settings.desktop.review')}</Button>
            </>
          )}
        />
        <SRow
          title={t('settings.desktop.finderQuickAction')}
          kw="finder services quick action right click send to nimbus workflow"
          description={t('settings.desktop.addsThreeFinderServicesNew')}
          control={qa?.installed ? <Badge size="md">{t('settings.desktop.installed')}</Badge> : <Button onClick={() => void installQa()}>{t('settings.desktop.install')}</Button>}
        />
      </Section>
      <Section
        title={t('settings.desktop.skillPresets')}
        description={userSkills.length ? t('settings.desktop.skillsEnabledSummary', { enabled: enabledCount, total: userSkills.length }) + (profile === 'custom' ? t('settings.desktop.customPicks') : '') + t('settings.desktop.presetsDescription') : t('settings.desktop.loadingSkills')}
      >
        {allSkillPresets(customs).map((def, ci) => (
          <SRow
            key={def.key}
            title={def.label}
            kw="skills tokens prompt preset"
            description={def.description}
            control={(
              <>
                <Toggle checked={profile === def.key} label={def.label} onChange={(on) => applyPreset(on ? def : null)} />
                {def.custom && <Button size="sm" variant="ghost" onClick={() => deletePreset(ci - (allSkillPresets(customs).length - customs.length))}>{t('settings.desktop.delete')}</Button>}
              </>
            )}
          />
        ))}
        <SRow
          title={t('settings.desktop.custom')}
          kw="skills manual override"
          description={t('settings.desktop.shownAutomaticallyWhenYourPlugins')}
          control={<Badge size="md" variant={profile === 'custom' ? 'success' : 'neutral'}>{profile === 'custom' ? t('settings.desktop.active') : '—'}</Badge>}
        />
        <SRow
          title={t('settings.desktop.yourPreset')}
          kw="skills create custom preset"
          description={t('settings.desktop.nameASetOfSkills')}
          control={<Button size="sm" onClick={openCreator}>{t('settings.desktop.createPreset')}</Button>}
        />
        {creating && (
          <div className="st-mod-new">
            <TextField label={t('settings.desktop.presetName')} placeholder={t('settings.desktop.eGMinimal')} value={presetName} onValueChange={setPresetName} data-autofocus />
            <TextField label={t('settings.desktop.searchSkills')} placeholder={t('settings.desktop.filterByName')} value={presetQuery} onValueChange={setPresetQuery} />
            <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {userSkills.filter((s) => !presetQuery || s.name.toLowerCase().includes(presetQuery.toLowerCase())).map((s) => (
                <Checkbox
                  key={s.id + ':' + s.name}
                  checked={presetSelected.includes(s.name)}
                  label={s.name}
                  onChange={(on) => setPresetSelected((sel) => (on ? [...sel, s.name] : sel.filter((n) => n !== s.name)))}
                />
              ))}
            </div>
            <div className="st-mod-new-actions">
              <span className="st-faint">{t('settings.desktop.selectedCount', { count: presetSelected.length })}</span>
              <Button size="sm" variant="ghost" onClick={() => setPresetSelected([])}>{t('settings.desktop.none')}</Button>
              <Button size="sm" variant="ghost" onClick={() => setPresetSelected(userSkills.map((s) => s.name))}>{t('settings.desktop.all')}</Button>
              <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>{t('settings.desktop.cancel')}</Button>
              <Button size="sm" variant="primary" disabled={!presetName.trim() || presetSelected.length === 0} onClick={savePreset}>{t('settings.desktop.saveApplyPreset')}</Button>
            </div>
          </div>
        )}
      </Section>
      <Section title={t('settings.desktop.designSystems')} description={t('settings.desktop.addAFolderOfTokens')}>
        {!ds.length && <div className="st-faint">{t('settings.desktop.noDesignSystemsYetAdd')}</div>}
        {ds.map((x: any) => (
          <SRow key={x.id} title={x.name} description={(x.description || x.id) + ' · ' + x.files + ' files · ' + formatBytes(x.bytes || 0)} control={<><Button size="sm" variant={dsDefault === x.id ? 'primary' : undefined} onClick={() => void makeDefaultDs(x.id)}>{dsDefault === x.id ? t('settings.desktop.default') : t('settings.desktop.setDefault')}</Button> <Button size="sm" onClick={() => void updateDs(x.id)}>{t('settings.desktop.update')}</Button> <Button size="sm" variant="ghost" onClick={() => void removeDs(x.id)}>{t('settings.desktop.remove')}</Button></>} />
        ))}
        <SRow title={t('settings.desktop.addDesignSystem')} description={t('settings.desktop.copiesTheChosenFolderInto')} control={<Button icon={<Folder size={14} />} onClick={() => void addDs()}>{t('settings.desktop.addFolder')}</Button>} />
      </Section>
      <Section title={t('settings.desktop.storageCleanup')} description={clean ? t('settings.desktop.reclaimable', { size: formatBytes(clean.bytes), areas: clean.entries.length }) : t('settings.desktop.cacheAndTempFiles')}>
        {clean && clean.entries.map((e) => <SRow key={e.path} title={e.label} description={formatBytes(e.bytes)} />)}
        <SRow title={t('settings.desktop.freeSpace')} description={t('settings.desktop.clearsChromiumCachesLogsAnd')} control={<Button disabled={!clean?.bytes} onClick={() => { void api.cleanupRun().then((r) => { setClean(null); toast({ title: t('settings.desktop.freed', { size: formatBytes(r.bytes) }), kind: 'success' }); loadUsage() }).catch((e) => toast({ title: t('settings.desktop.cleanupFailed'), body: errMsg(e), kind: 'error' })) }}>{t('settings.desktop.cleanUp')}</Button>} />
      </Section>
      <Section title={t('settings.desktop.backupMigration')} description={t('settings.desktop.exportAPortableBackupOr')}>
        <SRow title={t('settings.desktop.exportBackup')} description={t('settings.desktop.saveConversationsProjectsRoutinesArtifact')} control={<Button disabled={migBusy} onClick={() => void backup()}>{t('settings.desktop.exportBackup2')}</Button>} />
        <SRow title={t('settings.desktop.importBackup')} description={t('settings.desktop.importSessionsOnlyMergeNew')} control={<><Button disabled={migBusy} onClick={() => void importB('sessions')}>{t('settings.desktop.sessionsOnly')}</Button> <Button disabled={migBusy} onClick={() => void importB('merge')}>{t('settings.desktop.merge')}</Button> <Button disabled={migBusy} onClick={() => void importB('own')}>{t('settings.desktop.importAsMyOwn')}</Button></>} />
        <SRow title={t('settings.desktop.claudeCodeSessions')} description={t('settings.desktop.importTerminalClaudeCodeTranscripts')} control={<Button disabled={migBusy} onClick={() => void importCli()}>{t('settings.desktop.importCliSessions')}</Button>} />
      </Section>
      <TrustedFoldersModal open={trusted} onClose={() => setTrusted(false)} ctx={ctx} />
      <WatchTeachModal open={teachOpen} onClose={() => { setTeachOpen(false); void watchApi.status().then((st) => setTeachRec(st.recording)).catch(() => undefined) }} />
    </>
  )
}
