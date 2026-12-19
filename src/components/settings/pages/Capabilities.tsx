import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge, Button, Section, Select, Spinner, Toggle, toast } from '../../common'
import { api } from '../../../lib/api'
import type { McpServerState } from '../../../lib/types'
import { Dot, Link, Notice, SRow, errMsg, type PageCtx } from '../kit'
import { AllowedSitesModal, siteSummary } from '../managers'
import { listMicrophones, speakText, stopSpeakingAll, type MicDevice } from '../../../lib/voice'
import type { VoiceStatusInfo } from '../../../types/preload'

const VOICE_LANGS = [
  { value: 'auto', label: 'Automatic' },
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'it', label: 'Italian' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'ja', label: 'Japanese' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ko', label: 'Korean' },
  { value: 'ar', label: 'Arabic' },
  { value: 'hi', label: 'Hindi' }
]
const VOICE_SPEEDS = [
  { value: 'slow', label: 'Slow' },
  { value: 'normal', label: 'Normal' },
  { value: 'fast', label: 'Fast' }
]
const WHISPER_MODELS = [
  { value: '', label: 'Auto (MLX small)' },
  { value: 'mlx-community/whisper-tiny', label: 'MLX Tiny (fastest)' },
  { value: 'mlx-community/whisper-base-mlx', label: 'MLX Base' },
  { value: 'mlx-community/whisper-small-mlx', label: 'MLX Small' },
  { value: 'mlx-community/whisper-medium', label: 'MLX Medium' },
  { value: 'mlx-community/whisper-large-v3-turbo', label: 'MLX Large v3 Turbo (best, ~1.6 GB)' }
]

export const COOKIE_OPTIONS = [
  { value: 'quit' as const, label: 'Until quit' },
  { value: 'forever' as const, label: 'Forever' },
  { value: 'per-session' as const, label: 'Per session' }
]

type Perm = 'granted' | 'denied' | 'unknown'
interface Perms { accessibility: Perm; screenRecording: Perm }

function permBadge(v: Perm | undefined) {
  if (v === 'granted') return <Badge variant="success" size="md">Granted</Badge>
  if (v === 'denied') return <Badge variant="danger" size="md">Denied</Badge>
  return <Badge size="md">Unknown</Badge>
}

export function CapabilitiesPage({ ctx }: { ctx: PageCtx }) {
  const c = ctx.config.capabilities
  const [sites, setSites] = useState(false)
  const [mcp, setMcp] = useState<McpServerState[] | null>(null)
  const [perms, setPerms] = useState<Perms | null>(null)
  const [vStatus, setVStatus] = useState<VoiceStatusInfo | null>(null)
  const [vVoices, setVoices] = useState<{ name: string; lang: string }[]>([])
  const [vBusy, setVBusy] = useState(false)
  const [mics, setMics] = useState<MicDevice[]>([])
  const [permsBusy, setPermsBusy] = useState(false)
  const [allowedApps, setAllowedApps] = useState<{ bundleId: string; name: string }[]>([])
  const [recording, setRecording] = useState<{ recording: boolean; frames: number }>({ recording: false, frames: 0 })
  const [permsErr, setPermsErr] = useState('')

  useEffect(() => {
    let live = true
    api.mcpList().then((l) => live && setMcp(l)).catch(() => live && setMcp(null))
    return () => { live = false }
  }, [])

  const loadPerms = useCallback(async () => {
    setPermsBusy(true)
    try {
      const p = await api.osPermissions()
      setPerms(p)
      setPermsErr('')
    } catch (e) {
      setPermsErr(errMsg(e))
      setPerms((prev) => prev ?? { accessibility: 'unknown', screenRecording: 'unknown' })
    } finally {
      setPermsBusy(false)
    }
  }, [])
  useEffect(() => { void loadPerms() }, [loadPerms])
  useEffect(() => { void api.computerAllowedApps().then(setAllowedApps).catch(() => undefined); void api.watchStatus().then(setRecording).catch(() => undefined) }, [])

  const loadVoice = useCallback(async (): Promise<void> => {
    setVBusy(true)
    try {
      const [st, vs, ms] = await Promise.all([api.voiceStatus(), api.voiceVoices().catch(() => []), listMicrophones().catch(() => [])])
      setVStatus(st)
      setVoices(vs)
      setMics(ms)
    } catch { setVStatus(null) } finally { setVBusy(false) }
  }, [])
  useEffect(() => { void loadVoice() }, [loadVoice])
  useEffect(() => () => { stopSpeakingAll() }, [])

  const total = c.mcpServers.length
  const enabled = c.mcpServers.filter((s) => s.enabled).length
  const ready = mcp ? mcp.filter((s) => s.status === 'ready').length : 0
  const tools = mcp ? mcp.filter((s) => s.status === 'ready').reduce((n, s) => n + s.tools.length, 0) : 0
  const t = (k: string) => (v: boolean) => ctx.patch('capabilities.' + k, v)
  const deniedHint = ' Grant it in System Settings › Privacy & Security.'

  const chooseFolder = async (): Promise<void> => {
    const f = await api.pickFolder()
    if (!f) return
    try { await api.setArtifactsFolder(f); toast({ title: 'Artifact folder updated', body: f, kind: 'success' }) }
    catch (e) { toast({ title: 'Could not move artifact folder', body: errMsg(e), kind: 'error' }) }
  }
  const resetFolder = async (): Promise<void> => {
    try { await api.setArtifactsFolder(''); toast({ title: 'Artifact folder reset to the default', kind: 'success' }) }
    catch (e) { toast({ title: 'Could not reset artifact folder', body: errMsg(e), kind: 'error' }) }
  }
  const v = c.voice
  const micOptions = [
    { value: '', label: 'System default' },
    ...(v.micDeviceId && !mics.some((m) => m.deviceId === v.micDeviceId) ? [{ value: v.micDeviceId, label: 'Selected microphone' }] : []),
    ...mics.map((m, i) => ({ value: m.deviceId, label: m.label || 'Microphone ' + (i + 1) }))
  ]
  const voiceOptions = [
    { value: '', label: 'Default voice' },
    ...(v.voiceName && !vVoices.some((x) => x.name === v.voiceName) ? [{ value: v.voiceName, label: v.voiceName }] : []),
    ...vVoices.map((x) => ({ value: x.name, label: x.name + ' (' + x.lang + ')' }))
  ]
  const engineText = !vStatus
    ? 'Checking for a local Whisper engine…'
    : vStatus.engine === 'none'
      ? 'No local speech engine found. Nimbus uses macOS on-device Speech when available; for higher accuracy install whisper.cpp (`brew install whisper-cpp`) with a ggml model, or MLX Whisper (`uv tool install mlx-whisper`).'
      : vStatus.engine === 'macos-speech'
        ? 'macOS Speech (on-device, built in — grant Speech Recognition when prompted)'
        : vStatus.engine === 'whisper-cli'
          ? 'whisper.cpp' + (vStatus.ggmlModel ? ' · ' + vStatus.ggmlModel.split('/').pop() : ' · no ggml model found — add one to ~/.cache/whisper.cpp')
          : vStatus.engine === 'mlx-whisper'
            ? 'MLX Whisper (Apple Silicon, runs locally)'
            : 'OpenAI Whisper (Python, runs locally)'
  const micText = vStatus?.mic === 'denied'
    ? ' Microphone is blocked — allow Nimbus in System Settings › Privacy & Security › Microphone.'
    : vStatus?.mic === 'not-determined'
      ? ' macOS will ask for microphone access the first time you dictate.'
      : ''

  return (
    <>
      <Section title="Capabilities">
        <SRow
          title="Artifacts"
          description={'Let Nimbus open code, documents, and designs in its own window next to your chat.' + (c.createFiles ? ' Required for “Create and edit files”.' : '')}
          control={<Toggle checked={c.artifacts} label="Artifacts" onChange={t('artifacts')} />}
        />
        <SRow
          title="Artifact folder"
          description={ctx.config.artifacts.folder ? 'Live artifacts save to ' + ctx.config.artifacts.folder + '. Existing artifacts were copied over when you moved the folder.' : 'Where live artifact folders are saved (default: inside Nimbus’s own data folder). Choose your own folder and existing artifacts are copied over.'}
          control={(
            <>
              <Button size="sm" onClick={() => void chooseFolder()}>Choose…</Button>
              {ctx.config.artifacts.folder && <Button size="sm" variant="ghost" onClick={() => void resetFolder()}>Reset</Button>}
            </>
          )}
        />
        <SRow
          title="Charts and diagrams in chat"
          description="Let Nimbus draw interactive charts and diagrams right in your chat."
          control={<Toggle checked={c.charts} label="Charts and diagrams in chat" onChange={t('charts')} />}
        />
        <SRow
          title="Create and edit files"
          description={'Let Nimbus make and edit files you can download: docs, spreadsheets, presentations, PDFs, and data reports.' + (c.createFiles ? '' : ' When this is off, Nimbus can still run code and create files in your sessions, including the cloud.')}
          control={<Toggle checked={c.createFiles} label="Create and edit files" onChange={t('createFiles')} />}
        />
      </Section>

      <Section title="Tools Nimbus can use" description="These decide what the Code agent is allowed to do. Each action can still ask your permission first.">
        <SRow
          title="Files"
          kw="read write edit glob grep"
          description="Read, search, create and edit files on this Mac."
          control={<Toggle checked={c.fileTools} label="Files" onChange={t('fileTools')} />}
        />
        <SRow
          title="Shell"
          kw="terminal bash command"
          description="Run commands in a terminal, like git, npm or a build."
          control={<Toggle checked={c.shellTool} label="Shell" onChange={t('shellTool')} />}
        />
        <SRow
          title="Browser and web"
          kw="fetch search internet websites"
          description="Fetch web pages and search the web."
          control={<Toggle checked={c.browserTools} label="Browser and web" onChange={t('browserTools')} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title="Auto-open files Nimbus writes"
          kw="html images pdf"
          description="HTML, images, PDFs and videos Nimbus writes open in the built-in browser."
          control={<Toggle checked={c.autoOpenFiles} disabled={!c.browserTools} label="Auto-open files" onChange={t('autoOpenFiles')} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title="Keep cookies"
          description="Browser tabs keep cookies and logins across restarts in one saved browser. Per session gives each Code session its own copy."
          control={<Select width={180} value={c.keepCookies} disabled={!c.browserTools} aria-label="Keep cookies" options={COOKIE_OPTIONS} onChange={(v) => ctx.patch('capabilities.keepCookies', v)} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title="Real Chrome bridge"
          kw="chrome extension native messaging browser bridge"
          description="Off by default. When on, Nimbus registers a native-messaging host with Chrome and can control tabs in your real Chrome, asking before site actions. After enabling, load the generated unpacked extension from chrome://extensions (Developer mode → Load unpacked) and reopen Chrome."
          control={
            <span className="st-inline-gap">
              <Toggle checked={Boolean(c.chromeBridge)} disabled={!c.browserTools} label="Enable Chrome bridge" onChange={(v) => ctx.patch('capabilities.chromeBridge', v)} />
              <Button disabled={!c.browserTools || !c.chromeBridge} onClick={() => { void api.chromeOpenExtension().then(() => toast({ title: 'Extension folder opened', body: 'Load it unpacked in chrome://extensions, then reopen Chrome. Nimbus will ask before using it.' })) }}>Open extension folder</Button>
            </span>
          }
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title="Allowed websites"
          description={siteSummary(c.allowedSites)}
          control={<Button disabled={!c.browserTools} onClick={() => setSites(true)}>Manage</Button>}
        />
      </Section>

      <Section title="Computer use">
        <SRow
          title="Computer use"
          kw="accessibility screen recording control apps desktop"
          description="Let Nimbus see and operate apps on this Mac, in the background or with full control of your screen. This is powerful: enabled sessions work like someone at your keyboard, so only turn it on when you trust the task."
          control={<Toggle checked={c.computerUse} label="Computer use" onChange={t('computerUse')} />}
        >
          {c.computerUse && (
            <Notice tone="warn">
              Computer use is on. Nimbus needs macOS Accessibility and Screen Recording permission below, and can change files or send messages in the apps it touches.
            </Notice>
          )}
        </SRow>
        {c.computerUse && (
          <>
            <SRow title="Per-app always allow" kw="computer use allowed apps" description="Apps listed here can be controlled in computer-use sessions without asking for each new app; risky actions still follow permission mode." control={<Button size="sm" onClick={() => { void api.computerAllowFrontApp().then((l) => { setAllowedApps(l); toast({ title: 'Front app allowed' }) }).catch((e) => toast({ title: 'Could not identify front app', body: errMsg(e), kind: 'error' })) }}>Allow front app</Button>} />
            {allowedApps.map((x) => <SRow key={x.bundleId} title={x.name} description={x.bundleId} control={<Button size="sm" variant="ghost" onClick={() => { void api.computerRemoveAllowedApp(x.bundleId).then(setAllowedApps) }}>Remove</Button>} />)}
            <SRow title="Record a skill" kw="watch record screen ocr teach" description={recording.recording ? 'Recording screen (' + recording.frames + ' frames) — click Stop to build a skill.' : 'Capture screen frames + OCR while you perform a task, then save the result as a reusable skill.'} control={<Button variant={recording.recording ? 'primary' : undefined} onClick={() => { if (recording.recording) { void api.watchStop().then(async (r: any) => { setRecording({ recording: false, frames: 0 }); let g: any = null; if (!r.error && r.id) { try { g = await (window as any).nimbus.watchGenerateSkill(r.id) } catch (e) { r.error = errMsg(e) } } toast({ title: g ? 'Skill created: ' + g.skill : 'Recording stopped', body: r.error || (g && g.file) || '', kind: r.error ? 'warning' : 'success', duration: 7000 }) }).catch((e) => toast({ title: 'Could not stop recording', body: errMsg(e), kind: 'error' })) } else { void api.watchStart().then((s) => { setRecording(s); toast({ title: 'Watching your screen', body: 'Perform the task, then return and click Stop.' }) }).catch((e) => toast({ title: 'Could not start recording', body: errMsg(e), kind: 'error' })) } }}>{recording.recording ? 'Stop & make skill' : 'Record a skill'}</Button>} />
          </>
        )}
      </Section>

      <Section
        title="Permissions"
        description="macOS access Nimbus needs for computer use."
        action={<Button size="sm" icon={permsBusy ? <Spinner size={13} /> : <RefreshCw size={13} />} onClick={() => void loadPerms()}>Refresh</Button>}
      >
        {permsErr && <Notice tone="warn">Couldn’t check permissions: {permsErr}</Notice>}
        <SRow
          title="Accessibility"
          kw="macos permission accessibility control apps"
          description={perms?.accessibility === 'denied' ? 'Lets Nimbus control apps and the keyboard.' + deniedHint : 'Lets Nimbus control apps and the keyboard.'}
          control={perms ? permBadge(perms.accessibility) : <Badge size="md">Checking…</Badge>}
        />
        <SRow
          title="Screen recording"
          kw="macos permission screen recording see screen"
          description={perms?.screenRecording === 'denied' ? 'Lets Nimbus see what is on your screen.' + deniedHint : 'Lets Nimbus see what is on your screen.'}
          control={perms ? permBadge(perms.screenRecording) : <Badge size="md">Checking…</Badge>}
        />
      </Section>

      <Section title="Connectors">
        <SRow
          title="MCP servers"
          kw="connectors plugins tools"
          description={
            <span className="st-inline">
              {total === 0 ? (
                'No MCP servers yet. Connectors give Nimbus extra tools, like a database or a search service.'
              ) : (
                <>
                  <Dot tone={ready > 0 ? 'ok' : 'idle'} />
                  {enabled} of {total} enabled{mcp ? ' · ' + ready + ' running · ' + tools + ' tools available' : ''}.
                </>
              )}{' '}
              <Link onClick={() => ctx.goto('plugins')}>Manage in Plugins</Link>
            </span>
          }
          control={<Button onClick={() => ctx.goto('plugins')}>Open Plugins</Button>}
        />
      </Section>
      <Section
        title="Voice"
        description="Dictation and read-aloud run locally: Whisper transcribes on this Mac, and replies are spoken with a macOS voice."
        action={<Button size="sm" icon={vBusy ? <Spinner size={13} /> : <RefreshCw size={13} />} onClick={() => void loadVoice()}>Refresh</Button>}
      >
        <SRow
          title="Dictation"
          description="Show a microphone button in the composer. Audio is transcribed locally by Whisper."
          control={<Toggle checked={v.dictation} label="Dictation" onChange={(val) => ctx.patch('capabilities.voice.dictation', val)} />}
        />
        <SRow
          title="Global dictation HUD"
          kw="hud overlay hotkey anywhere global dictation"
          description="Press ⌃⇧Space anywhere to open a floating recorder; the transcript is pasted into the frontmost app (needs Accessibility permission)."
          control={<Button onClick={() => { void api.dictationToggle() }}>Try HUD</Button>}
        />
        <SRow
          title="Microphone"
          description="Which microphone dictation records from. Labels appear after macOS microphone permission is granted."
          control={<Select width={240} value={v.micDeviceId} aria-label="Microphone" options={micOptions} onChange={(val) => ctx.patch('capabilities.voice.micDeviceId', val)} />}
        />
        <SRow
          title="Read replies aloud"
          description="Speak each reply when it finishes. You can also use the speaker button on any message."
          control={<Toggle checked={v.readAloud} label="Read replies aloud" onChange={(val) => ctx.patch('capabilities.voice.readAloud', val)} />}
        />
        <SRow
          title="Spoken language"
          description="Language for dictation and speech. Automatic lets Whisper detect it."
          control={<Select width={190} value={v.language} aria-label="Spoken language" options={VOICE_LANGS} onChange={(val) => ctx.patch('capabilities.voice.language', val)} />}
        />
        <SRow
          title="Style"
          description="The macOS voice used to read replies aloud."
          control={<Select width={230} value={v.voiceName} aria-label="Voice style" options={voiceOptions} onChange={(val) => ctx.patch('capabilities.voice.voiceName', val)} />}
        />
        <SRow
          title="Speed"
          description="How fast replies are spoken."
          control={<Select width={150} value={v.speed} aria-label="Speaking speed" options={VOICE_SPEEDS} onChange={(val) => ctx.patch('capabilities.voice.speed', val)} />}
        />
        <SRow
          title="Whisper model"
          description={engineText + micText}
          control={<Select width={240} value={v.whisperModel} aria-label="Whisper model" options={WHISPER_MODELS} onChange={(val) => ctx.patch('capabilities.voice.whisperModel', val)} />}
        />
        <SRow
          title="Test voice"
          description="Hear the selected voice and speed."
          control={(
            <>
              <Button size="sm" onClick={() => { void speakText('Hi, I’m Nimbus. This is how I sound.', v) }}>Play sample</Button>{' '}
              <Button size="sm" variant="ghost" onClick={() => stopSpeakingAll()}>Stop</Button>
            </>
          )}
        />
      </Section>
      <AllowedSitesModal open={sites} onClose={() => setSites(false)} ctx={ctx} />
    </>
  )
}
