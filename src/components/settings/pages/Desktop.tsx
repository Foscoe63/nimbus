import { useCallback, useEffect, useState } from 'react'
import { Folder, RotateCcw } from 'lucide-react'
import { Badge, Button, Checkbox, Section, Select, TextField, Toggle, formatBytes, toast } from '../../common'
import { api } from '../../../lib/api'
import type { AppInfo, UpdaterStatus } from '../../../types/preload'
import type { AppConfig, SkillInfo } from '../../../lib/types'
import { allSkillPresets, computeDisabledForSet, detectSkillProfile, type AnySkillPreset } from '../../../lib/skillProfiles'
import { DText, Link, SRow, errMsg, session, type PageCtx } from '../kit'
import { TrustedFoldersModal } from '../managers'
import { WatchTeachModal } from '../../shell/WatchTeachModal'
import { watchApi } from '../../../lib/watchApi'

type Desk = AppConfig['desktop']

export const COMPACT_OPTIONS: { value: string; label: string }[] = [
  { value: '50', label: '50%' },
  { value: '60', label: '60%' },
  { value: '70', label: '70%' },
  { value: '80', label: '80%' },
  { value: '90', label: '90%' }
]

export const QUICK_OPTIONS: { value: Desk['quickShortcut']; label: string }[] = [
  { value: 'option-twice', label: '⌥ Space' },
  { value: 'cmd-shift-space', label: '⇧⌘ Space' },
  { value: 'ctrl-space', label: '⌃ Space' },
  { value: 'none', label: 'No shortcut' }
]

export function DesktopPage({ ctx }: { ctx: PageCtx }) {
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
      if (r.installed) toast({ title: 'Finder Quick Action installed', body: 'Right-click files in Finder → Quick Actions → Send to Nimbus.', kind: 'success', duration: 4000 })
      else toast({ title: 'Could not install the Quick Action', body: r.error || '', kind: 'error' })
    } catch (e) { toast({ title: 'Could not install the Quick Action', body: errMsg(e), kind: 'error' }) }
  }
  const updLine = !upd
    ? 'Checking update status…'
    : upd.state === 'checking'
      ? 'Checking for updates…'
      : upd.state === 'available'
        ? 'Version ' + (upd.version || '') + ' is available.'
        : upd.state === 'downloading'
          ? 'Downloading update…' + (upd.percent != null ? ' ' + upd.percent + '%' : '')
          : upd.state === 'downloaded'
            ? 'Version ' + (upd.version || '') + ' downloaded — restart to install.'
            : upd.state === 'not-available'
              ? 'You are running the latest version' + (upd.version ? ' (' + upd.version + ')' : info ? ' (' + info.version + ')' : '') + '.'
              : upd.state === 'error'
                ? (upd.message || 'Could not check for updates.')
                : (upd.message || ('Nimbus ' + (info ? info.version : '—')))
  const runUpd = async (fn: () => Promise<UpdaterStatus>) => {
    try { setUpd(await fn()) } catch (e) { toast({ title: 'Update error', body: errMsg(e), kind: 'error' }) }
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
      ctx.patch('capabilities.disabledSkills', [])
      ctx.patch('desktop.skillProfile', 'custom')
      setSkills((s) => s.map((x) => ({ ...x, enabled: true })))
      toast({ title: 'All skills enabled', body: userSkills.length + ' skills on. Override any of them in Plugins → Skills.', kind: 'success', duration: 3500 })
      return
    }
    const disabled = computeDisabledForSet(skills, def.skills)
    ctx.patch('capabilities.disabledSkills', disabled)
    ctx.patch('desktop.skillProfile', def.key)
    setSkills((s) => s.map((x) => ({ ...x, enabled: x.source !== 'user' ? x.enabled : !disabled.includes(x.name) && !disabled.includes(x.id) })))
    const keep = userSkills.filter((x) => !disabled.includes(x.name) && !disabled.includes(x.id)).length
    toast({ title: def.label + ' preset applied', body: keep + ' of ' + userSkills.length + ' skills enabled — takes effect on your next message. Restart Nimbus if a skill still appears. Override anytime in Plugins → Skills.', kind: 'success', duration: 6000 })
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
    const disabled = computeDisabledForSet(skills, presetSelected)
    ctx.patch('capabilities.disabledSkills', disabled)
    ctx.patch('desktop.skillProfile', 'user:' + (next.length - 1))
    setSkills((s) => s.map((x) => ({ ...x, enabled: x.source !== 'user' ? x.enabled : !disabled.includes(x.name) && !disabled.includes(x.id) })))
    setCreating(false)
    toast({ title: 'Preset \u201c' + name + '\u201d saved and applied', body: presetSelected.length + ' skills enabled. Takes effect on your next message.', kind: 'success', duration: 5000 })
  }
  const deletePreset = (index: number): void => {
    ctx.patch('desktop.skillPresets', customs.filter((_, i) => i !== index))
    toast({ title: 'Preset deleted', kind: 'success', duration: 3000 })
  }

  const addDs = async (): Promise<void> => {
    try { const p = await api.pickFolder(); if (!p) return; setDs(await api.designSystemsAdd(p)); toast({ title: 'Design system added', body: p, kind: 'success' }) } catch (e) { toast({ title: 'Could not add design system', body: errMsg(e), kind: 'error' }) }
  }
  const updateDs = async (id: string): Promise<void> => {
    try { const p = await api.pickFolder(); if (!p) return; setDs(await api.designSystemsUpdate(id, p)); toast({ title: 'Design system updated', kind: 'success' }) } catch (e) { toast({ title: 'Could not update design system', body: errMsg(e), kind: 'error' }) }
  }
  const removeDs = async (id: string): Promise<void> => {
    try { setDs(await api.designSystemsRemove(id)); if (dsDefault === id) setDsDefault('') } catch (e) { toast({ title: 'Could not remove', body: errMsg(e), kind: 'error' }) }
  }
  const makeDefaultDs = async (id: string): Promise<void> => {
    try { setDs(await api.designSystemsSetDefault(id)); setDsDefault(id); toast({ title: 'Default design system updated', kind: 'success' }) } catch (e) { toast({ title: 'Could not set default', body: errMsg(e), kind: 'error' }) }
  }
  const backup = async (): Promise<void> => { try { const r = await api.backupExport(); if (r.saved) toast({ title: 'Backup saved', body: r.path || '', kind: 'success' }) } catch (e) { toast({ title: 'Backup failed', body: errMsg(e), kind: 'error' }) } }
  const importB = async (mode: 'own' | 'sessions' | 'merge'): Promise<void> => { setMigBusy(true); try { const r = await api.backupImport(mode); toast({ title: 'Import complete', body: r.imported + ' conversations imported' + (r.skipped ? ', ' + r.skipped + ' skipped' : '') + (r.error ? ' — ' + r.error : ''), kind: r.error ? 'error' : 'success' }) } catch (e) { toast({ title: 'Import failed', body: errMsg(e), kind: 'error' }) } finally { setMigBusy(false) } }
  const importCli = async (): Promise<void> => { setMigBusy(true); try { const r = await api.importCliSessions(); toast({ title: 'Claude Code sessions', body: r.imported + ' imported' + (r.skipped ? ', ' + r.skipped + ' already present' : ''), kind: 'success' }) } catch (e) { toast({ title: 'Import failed', body: errMsg(e), kind: 'error' }) } finally { setMigBusy(false) } }
  const tg = (k: keyof Desk) => (v: boolean) => ctx.patch('desktop.' + k, v)
  const folder = d.storageFolder || usage?.path || info?.dataDir || ''

  const changeFolder = async () => {
    try {
      const p = await api.pickFolder()
      if (!p) return
      ctx.patch('desktop.storageFolder', p)
      toast({ title: 'Storage folder changed', body: 'Nimbus will use ' + p + ' after you restart.' })
    } catch (e) {
      toast({ title: 'Couldn’t choose a folder', body: errMsg(e), kind: 'error' })
    }
  }
  const reveal = async (p: string) => {
    try { await api.revealPath(p) } catch { toast({ title: 'Folder not found', body: p, kind: 'warning' }) }
  }
  const startTeach = async (): Promise<void> => {
    try {
      const st = await watchApi.start()
      setTeachRec(st.recording)
      setTeachOpen(true)
      if (st.recording) toast({ title: 'Recording workflow', body: 'Perform the task, then return here to stop and review the timeline.', kind: 'success', duration: 4000 })
      else toast({ title: 'Could not start recording', body: (st.errors && st.errors[0]) || 'Check Screen Recording permissions.', kind: 'error' })
    } catch (e) {
      toast({ title: 'Could not start recording', body: errMsg(e), kind: 'error' })
    }
  }
  const openTeach = async (): Promise<void> => {
    setTeachOpen(true)
    try { const st = await watchApi.status(); setTeachRec(st.recording) } catch { /* modal shows its own error */ }
  }

  return (
    <>
      <Section title="Desktop app">
        <SRow
          title="Desktop app version"
          control={<span className="st-value">{info ? info.version : '—'}</span>}
          description={info ? 'Electron ' + info.electron + ' · ' + info.platform + (info.isPackaged ? '' : ' · development build') : undefined}
        />
        <SRow title="Run on startup" kw="login launch open at login" description="Automatically start Nimbus when you log in to your computer." control={<Toggle checked={d.launchAtLogin} label="Run on startup" onChange={tg('launchAtLogin')} />} />
        <SRow
          title="Quick access shortcut"
          kw="quick entry global hotkey"
          description="Message Nimbus from anywhere on your desktop."
          control={<Select<Desk['quickShortcut']> width={190} value={d.quickShortcut} aria-label="Quick access shortcut" options={QUICK_OPTIONS} onChange={(v) => ctx.patch('desktop.quickShortcut', v)} />}
        />
        <SRow
          title="Auto-compact at"
          kw="compaction context summarize summaries"
          description="When a conversation passes this share of the context window, older messages are summarized automatically before the next run. Manual compact (Details → Context) works at any level."
          control={<Select width={120} value={String(d.compactionThreshold ?? 80)} aria-label="Auto-compact at" options={COMPACT_OPTIONS} onChange={(v) => ctx.patch('desktop.compactionThreshold', Number(v))} />}
        />
        <SRow title="Keyboard shortcuts" kw="hotkeys keybindings" description="See the app's shortcuts and change many of them." control={<Button onClick={() => ctx.goto('desktop/shortcuts')}>Manage</Button>} />
        <SRow title="Menu bar" kw="tray status item" description="Show Nimbus in the menu bar." control={<Toggle checked={d.menuBar} label="Menu bar" onChange={tg('menuBar')} />} />
        <SRow title="Ask where to save downloads" description="When off, files from Nimbus save to your Downloads folder. You may still be asked if the name is taken." control={<Toggle checked={d.askWhereToSave} label="Ask where to save downloads" onChange={tg('askWhereToSave')} />} />
        <SRow
          title="Enter sends message"
          kw="return newline line break"
          description={d.enterSendsMessage ? 'Press Enter to send. Shift + Enter adds a new line.' : 'Enter adds a new line. Use ⌘ Enter to send.'}
          control={<Toggle checked={d.enterSendsMessage} label="Enter sends message" onChange={tg('enterSendsMessage')} />}
        />
        <SRow
          title="Storage"
          kw="disk space size"
          description={usageErr ? 'Couldn’t measure storage.' : usage ? 'Nimbus uses ' + formatBytes(usage.bytes) + ' on this computer.' : 'Measuring…'}
          control={<Button disabled={!usage} onClick={() => usage && void reveal(usage.path)}>Reveal</Button>}
        />
        <SRow
          title="Storage folder"
          kw="data directory location move"
          description={
            <>
              Your conversations and settings are stored at <Link onClick={() => folder && void reveal(folder)} title="Show in Finder">{folder || '…'}</Link>.
              {d.storageFolder && <> Changes apply after a restart. <Link onClick={() => ctx.patch('desktop.storageFolder', '')}>Use the default</Link></>}
            </>
          }
          control={<Button icon={<Folder size={14} />} onClick={changeFolder}>Change…</Button>}
        />
        <SRow
          title="Trusted folders"
          description="When you trust a folder, Nimbus can use it and the folders inside it without asking each time."
          control={<Button onClick={() => setTrusted(true)}>Manage</Button>}
        />
        <SRow
          title="Broadcast mode"
          kw="streaming hide api keys name privacy"
          badge={<Badge>Beta</Badge>}
          description="Hide your name and API keys on screen, handy when streaming or sharing your screen. It may not catch everything."
          control={<Toggle checked={d.broadcastMode} label="Broadcast mode" onChange={tg('broadcastMode')} />}
        />
        <SRow title="Open links in built-in browser" kw="web external" description="Links open in Nimbus's built-in browser instead of your default browser." control={<Toggle checked={d.openLinksInBuiltInBrowser} label="Open links in built-in browser" onChange={tg('openLinksInBuiltInBrowser')} />} />
        <SRow
          title="Hardware acceleration"
          kw="gpu rendering"
          description="Use your GPU for smoother drawing. Takes effect after a restart."
          control={
            <>
              {hwChanged && <Button icon={<RotateCcw size={14} />} onClick={() => void api.relaunch()}>Restart now</Button>}
              <Toggle checked={d.hardwareAcceleration} label="Hardware acceleration" onChange={tg('hardwareAcceleration')} />
            </>
          }
        />
      </Section>
      <Section title="Updates">
        <SRow
          title="Updates"
          kw="update upgrade version download install release"
          description={updLine}
          control={(
            <>
              <Button disabled={upd?.state === 'checking' || upd?.state === 'downloading'} onClick={() => void runUpd(() => api.updaterCheck())}>Check for updates</Button>
              {upd?.state === 'available' && <Button variant="primary" onClick={() => void runUpd(() => api.updaterDownload())}>Download</Button>}
              {upd?.state === 'downloaded' && <Button variant="primary" onClick={() => void runUpd(() => api.updaterQuitInstall())}>Restart &amp; install</Button>}
            </>
          )}
        />
        <SRow title="Check automatically" kw="automatic updates auto check" description="Check for updates a few seconds after Nimbus starts and every 6 hours while it runs." control={<Toggle checked={d.autoCheckUpdates} label="Check for updates automatically" onChange={tg('autoCheckUpdates')} />} />
        <SRow indent={1} disabled={!d.autoCheckUpdates} title="Download automatically" kw="background update download auto" description="Download an available update in the background and install it when you quit. You still control when to restart." control={<Toggle checked={Boolean(d.autoDownloadUpdates)} disabled={!d.autoCheckUpdates} label="Download updates automatically" onChange={tg('autoDownloadUpdates')} />} />
        <SRow
          title="Update feed"
          kw="update server feed url github releases"
          description="Where Nimbus looks for updates. Leave empty for the default GitHub releases feed; a full latest-mac.yml URL is also accepted."
          control={<DText className="st-w-260" mono value={d.updateFeedUrl || ''} placeholder="https://github.com/Foscoe63/nimbus/releases/latest/download" aria-label="Update feed URL" onCommit={(v) => ctx.patch('desktop.updateFeedUrl', v.trim())} />}
        />
      </Section>
      <Section title="System integration">
        <SRow
          title="Spotlight"
          kw="spotlight search index handoff continuity corespotlight"
          description="Index chats in Spotlight and offer the latest chat for Handoff (nimbus://chat/open links). Uses a small compiled CoreSpotlight helper."
          control={<Toggle checked={d.spotlightIndexing} label="Index chats in Spotlight" onChange={tg('spotlightIndexing')} />}
        />
        <SRow
          title="Teach a workflow"
          kw="watch record teach workflow skill recording timeline ocr"
          description="Record your screen, clicks, typing and voice narration as you perform a task, then review and trim the timeline and turn it into a reusable skill. Everything stays on this Mac."
          control={(
            <>
              {teachRec && <Badge variant="danger" size="md">Recording</Badge>}
              <Button onClick={() => void startTeach()}>Start recording</Button>
              <Button onClick={() => void openTeach()}>Review…</Button>
            </>
          )}
        />
        <SRow
          title="Finder Quick Action"
          kw="finder services quick action right click send to nimbus workflow"
          description="Adds three Finder services: New Nimbus Code Session Here (folders), Send to Nimbus (files/folders), and Ask Nimbus (selected text). Refreshed automatically on launch."
          control={qa?.installed ? <Badge size="md">Installed</Badge> : <Button onClick={() => void installQa()}>Install</Button>}
        />
      </Section>
      <Section
        title="Skill presets"
        description={userSkills.length ? enabledCount + ' of ' + userSkills.length + ' skills enabled' + (profile === 'custom' ? ' · custom picks (Plugins → Skills)' : '') + '. Presets only enable the skills that session type truly needs, which trims every prompt.' : 'Loading skills…'}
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
                {def.custom && <Button size="sm" variant="ghost" onClick={() => deletePreset(ci - (allSkillPresets(customs).length - customs.length))}>Delete</Button>}
              </>
            )}
          />
        ))}
        <SRow
          title="Custom"
          kw="skills manual override"
          description="Shown automatically when your Plugins → Skills picks don’t match a preset exactly. Turning the active preset off enables everything again."
          control={<Badge size="md" variant={profile === 'custom' ? 'success' : 'neutral'}>{profile === 'custom' ? 'Active' : '—'}</Badge>}
        />
        <SRow
          title="Your preset"
          kw="skills create custom preset"
          description="Name a set of skills and switch to it in one click — it also appears in the composer skill picker."
          control={<Button size="sm" onClick={openCreator}>Create preset…</Button>}
        />
        {creating && (
          <div className="st-mod-new">
            <TextField label="Preset name" placeholder="e.g. Minimal" value={presetName} onValueChange={setPresetName} data-autofocus />
            <TextField label="Search skills" placeholder="Filter by name…" value={presetQuery} onValueChange={setPresetQuery} />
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
              <span className="st-faint">{presetSelected.length} selected</span>
              <Button size="sm" variant="ghost" onClick={() => setPresetSelected([])}>None</Button>
              <Button size="sm" variant="ghost" onClick={() => setPresetSelected(userSkills.map((s) => s.name))}>All</Button>
              <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
              <Button size="sm" variant="primary" disabled={!presetName.trim() || presetSelected.length === 0} onClick={savePreset}>Save & apply preset</Button>
            </div>
          </div>
        )}
      </Section>
      <Section title="Design systems" description="Add a folder of tokens, fonts and components; pick a default Claude-style design system for new slides, designs and artifacts.">
        {!ds.length && <div className="st-faint">No design systems yet. Add a folder with README.md, tokens.json and tokens.css.</div>}
        {ds.map((x: any) => (
          <SRow key={x.id} title={x.name} description={(x.description || x.id) + ' · ' + x.files + ' files · ' + formatBytes(x.bytes || 0)} control={<><Button size="sm" variant={dsDefault === x.id ? 'primary' : undefined} onClick={() => void makeDefaultDs(x.id)}>{dsDefault === x.id ? 'Default' : 'Set default'}</Button> <Button size="sm" onClick={() => void updateDs(x.id)}>Update…</Button> <Button size="sm" variant="ghost" onClick={() => void removeDs(x.id)}>Remove</Button></>} />
        ))}
        <SRow title="Add design system" description="Copies the chosen folder into Nimbus (up to 1,024 files / 256 MB)." control={<Button icon={<Folder size={14} />} onClick={() => void addDs()}>Add folder…</Button>} />
      </Section>
      <Section title="Storage cleanup" description={clean ? formatBytes(clean.bytes) + ' reclaimable (' + clean.entries.length + ' areas)' : 'Cache and temporary files'}>
        {clean && clean.entries.map((e) => <SRow key={e.path} title={e.label} description={formatBytes(e.bytes)} />)}
        <SRow title="Free space" description="Clears Chromium caches, logs, and tool-output spill files older than 7 days. Conversations and artifacts are untouched." control={<Button disabled={!clean?.bytes} onClick={() => { void api.cleanupRun().then((r) => { setClean(null); toast({ title: 'Freed ' + formatBytes(r.bytes), kind: 'success' }); loadUsage() }).catch((e) => toast({ title: 'Cleanup failed', body: errMsg(e), kind: 'error' })) }}>Clean up</Button>} />
      </Section>
      <Section title="Backup & migration" description="Export a portable backup or import chats, projects and settings. Credentials are never exported.">
        <SRow title="Export backup" description="Save conversations, projects, routines, artifact metadata and non-secret settings." control={<Button disabled={migBusy} onClick={() => void backup()}>Export backup…</Button>} />
        <SRow title="Import backup" description="Import sessions only, merge new items, or “Import as my own” (also non-secret settings)." control={<><Button disabled={migBusy} onClick={() => void importB('sessions')}>Sessions only</Button> <Button disabled={migBusy} onClick={() => void importB('merge')}>Merge</Button> <Button disabled={migBusy} onClick={() => void importB('own')}>Import as my own…</Button></>} />
        <SRow title="Claude Code sessions" description="Import terminal Claude Code transcripts from ~/.claude/projects as Nimbus Code sessions." control={<Button disabled={migBusy} onClick={() => void importCli()}>Import CLI sessions</Button>} />
      </Section>
      <TrustedFoldersModal open={trusted} onClose={() => setTrusted(false)} ctx={ctx} />
      <WatchTeachModal open={teachOpen} onClose={() => { setTeachOpen(false); void watchApi.status().then((st) => setTeachRec(st.recording)).catch(() => undefined) }} />
    </>
  )
}
