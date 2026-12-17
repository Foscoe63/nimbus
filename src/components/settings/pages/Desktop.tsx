import { useCallback, useEffect, useState } from 'react'
import { Folder, RotateCcw } from 'lucide-react'
import { Badge, Button, Checkbox, Section, Select, TextField, Toggle, formatBytes, toast } from '../../common'
import { api } from '../../../lib/api'
import type { AppInfo } from '../../../types/preload'
import type { AppConfig, SkillInfo } from '../../../lib/types'
import { allSkillPresets, computeDisabledForSet, detectSkillProfile, type AnySkillPreset } from '../../../lib/skillProfiles'
import { Link, SRow, errMsg, session, type PageCtx } from '../kit'
import { TrustedFoldersModal } from '../managers'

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
  const hwChanged = session.hw !== null && session.hw !== d.hardwareAcceleration

  const loadUsage = useCallback(() => {
    api.storageUsage().then((u) => { setUsage(u); setUsageErr(false) }).catch(() => setUsageErr(true))
  }, [])
  useEffect(() => {
    api.getAppInfo().then(setInfo).catch(() => setInfo(null))
    api.skillsList().then(setSkills).catch(() => setSkills([]))
    loadUsage()
  }, [loadUsage])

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

  return (
    <>
      <Section title="Desktop app">
        <SRow
          title="Desktop app version"
          control={<span className="st-value">{info ? info.version : '—'}</span>}
          description={info ? 'Electron ' + info.electron + ' · ' + info.platform + (info.isPackaged ? '' : ' · development build') : undefined}
        />
        <SRow title="Release channel" description="Nimbus has no update server. Updates are installed by replacing the app." control={<Badge size="md">{d.releaseChannel === 'beta' ? 'Beta' : 'Stable'}</Badge>} />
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
      <TrustedFoldersModal open={trusted} onClose={() => setTrusted(false)} ctx={ctx} />
    </>
  )
}
