import { useCallback, useEffect, useState } from 'react'
import { Folder, RotateCcw } from 'lucide-react'
import { Badge, Button, Section, Select, Toggle, formatBytes, toast } from '../../common'
import { api } from '../../../lib/api'
import type { AppInfo } from '../../../types/preload'
import type { AppConfig } from '../../../lib/types'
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
  const hwChanged = session.hw !== null && session.hw !== d.hardwareAcceleration

  const loadUsage = useCallback(() => {
    api.storageUsage().then((u) => { setUsage(u); setUsageErr(false) }).catch(() => setUsageErr(true))
  }, [])
  useEffect(() => {
    api.getAppInfo().then(setInfo).catch(() => setInfo(null))
    loadUsage()
  }, [loadUsage])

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
      <TrustedFoldersModal open={trusted} onClose={() => setTrusted(false)} ctx={ctx} />
    </>
  )
}
