import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge, Button, Section, Select, Spinner, Toggle, toast } from '../../common'
import { api } from '../../../lib/api'
import type { McpServerState } from '../../../lib/types'
import { Dot, Link, Notice, SRow, errMsg, type PageCtx } from '../kit'
import { AllowedSitesModal, siteSummary } from '../managers'
import { useT } from '../../../lib/i18n/useT'
import type { TFunction } from '../../../lib/i18n'
import { listMicrophones, speakText, stopSpeakingAll, type MicDevice } from '../../../lib/voice'
import type { VoiceStatusInfo } from '../../../types/preload'

const VOICE_LANGS = [
  { value: 'auto', k: 'voiceLangAuto' }, { value: 'en', k: 'voiceLangEn' }, { value: 'es', k: 'voiceLangEs' },
  { value: 'fr', k: 'voiceLangFr' }, { value: 'de', k: 'voiceLangDe' }, { value: 'it', k: 'voiceLangIt' },
  { value: 'pt', k: 'voiceLangPt' }, { value: 'ja', k: 'voiceLangJa' }, { value: 'zh', k: 'voiceLangZh' },
  { value: 'ko', k: 'voiceLangKo' }, { value: 'ar', k: 'voiceLangAr' }, { value: 'hi', k: 'voiceLangHi' }
] as const
const VOICE_SPEEDS = [
  { value: 'slow', k: 'speedSlow' }, { value: 'normal', k: 'speedNormal' }, { value: 'fast', k: 'speedFast' }
] as const
const WHISPER_MODELS = [
  { value: '', k: 'whisperAuto' },
  { value: 'mlx-community/whisper-tiny', k: 'whisperTiny' },
  { value: 'mlx-community/whisper-base-mlx', k: 'whisperBase' },
  { value: 'mlx-community/whisper-small-mlx', k: 'whisperSmall' },
  { value: 'mlx-community/whisper-medium', k: 'whisperMedium' },
  { value: 'mlx-community/whisper-large-v3-turbo', k: 'whisperLarge' }
] as const

export function cookieOptions(t: TFunction) {
  return [
    { value: 'quit' as const, label: t('settings.capabilities.cookieUntilQuit') },
    { value: 'forever' as const, label: t('settings.capabilities.cookieForever') },
    { value: 'per-session' as const, label: t('settings.capabilities.cookiePerSession') }
  ]
}
function mapOpts(list: readonly { value: string; k: string }[], t: TFunction) {
  return list.map((o) => ({ value: o.value, label: t('settings.capabilities.' + o.k) }))
}

type Perm = 'granted' | 'denied' | 'unknown'
interface Perms { accessibility: Perm; screenRecording: Perm }

function permBadge(v: Perm | undefined, t: TFunction) {
  if (v === 'granted') return <Badge variant="success" size="md">{t('settings.capabilities.granted')}</Badge>
  if (v === 'denied') return <Badge variant="danger" size="md">{t('settings.capabilities.denied')}</Badge>
  return <Badge size="md">{t('settings.capabilities.unknown')}</Badge>
}

export function CapabilitiesPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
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
  const tg = (k: string) => (v: boolean) => ctx.patch('capabilities.' + k, v)
  const deniedHint = t('settings.capabilities.deniedHint')

  const chooseFolder = async (): Promise<void> => {
    const f = await api.pickFolder()
    if (!f) return
    try { await api.setArtifactsFolder(f); toast({ title: t('settings.capabilities.artifactFolderUpdated'), body: f, kind: 'success' }) }
    catch (e) { toast({ title: t('settings.capabilities.couldNotMoveArtifactFolder'), body: errMsg(e), kind: 'error' }) }
  }
  const resetFolder = async (): Promise<void> => {
    try { await api.setArtifactsFolder(''); toast({ title: t('settings.capabilities.artifactFolderReset'), kind: 'success' }) }
    catch (e) { toast({ title: t('settings.capabilities.couldNotResetArtifactFolder'), body: errMsg(e), kind: 'error' }) }
  }
  const v = c.voice
  const micOptions = [
    { value: '', label: t('settings.capabilities.systemDefault') },
    ...(v.micDeviceId && !mics.some((m) => m.deviceId === v.micDeviceId) ? [{ value: v.micDeviceId, label: t('settings.capabilities.selectedMicrophone') }] : []),
    ...mics.map((m, i) => ({ value: m.deviceId, label: m.label || t('settings.capabilities.microphoneN', { n: i + 1 }) }))
  ]
  const voiceOptions = [
    { value: '', label: t('settings.capabilities.defaultVoice') },
    ...(v.voiceName && !vVoices.some((x) => x.name === v.voiceName) ? [{ value: v.voiceName, label: v.voiceName }] : []),
    ...vVoices.map((x) => ({ value: x.name, label: x.name + ' (' + x.lang + ')' }))
  ]
  const engineText = !vStatus
    ? t('settings.capabilities.engineChecking')
    : vStatus.engine === 'none'
      ? t('settings.capabilities.engineNone')
      : vStatus.engine === 'macos-speech'
        ? t('settings.capabilities.engineMacos')
        : vStatus.engine === 'whisper-cli'
          ? 'whisper.cpp' + (vStatus.ggmlModel ? ' · ' + vStatus.ggmlModel.split('/').pop() : t('settings.capabilities.engineWhisperNoModel'))
          : vStatus.engine === 'mlx-whisper'
            ? t('settings.capabilities.engineMlx')
            : t('settings.capabilities.engineOpenai')
  const micText = vStatus?.mic === 'denied'
    ? t('settings.capabilities.micBlocked')
    : vStatus?.mic === 'not-determined'
      ? t('settings.capabilities.micAsk')
      : ''

  return (
    <>
      <Section title={t('settings.capabilities.capabilities')}>
        <SRow
          title={t('settings.capabilities.artifacts')}
          description={t('settings.capabilities.artifactsDescription') + (c.createFiles ? t('settings.capabilities.artifactsRequired') : '')}
          control={<Toggle checked={c.artifacts} label={t('settings.capabilities.artifacts')} onChange={tg('artifacts')} />}
        />
        <SRow
          title={t('settings.capabilities.artifactFolder')}
          description={ctx.config.artifacts.folder ? t('settings.capabilities.artifactFolderCustom', { folder: ctx.config.artifacts.folder }) : t('settings.capabilities.artifactFolderDefault')}
          control={(
            <>
              <Button size="sm" onClick={() => void chooseFolder()}>{t('settings.capabilities.choose')}</Button>
              {ctx.config.artifacts.folder && <Button size="sm" variant="ghost" onClick={() => void resetFolder()}>{t('settings.capabilities.reset')}</Button>}
            </>
          )}
        />
        <SRow
          title={t('settings.capabilities.chartsAndDiagramsInChat')}
          description={t('settings.capabilities.letNimbusDrawInteractiveCharts')}
          control={<Toggle checked={c.charts} label={t('settings.capabilities.chartsAndDiagramsInChat')} onChange={tg('charts')} />}
        />
        <SRow
          title={t('settings.capabilities.createAndEditFiles')}
          description={t('settings.capabilities.createFilesDescription') + (c.createFiles ? '' : t('settings.capabilities.createFilesOffNote'))}
          control={<Toggle checked={c.createFiles} label={t('settings.capabilities.createAndEditFiles')} onChange={tg('createFiles')} />}
        />
      </Section>

      <Section title={t('settings.capabilities.toolsNimbusCanUse')} description={t('settings.capabilities.theseDecideWhatTheCode')}>
        <SRow
          title={t('settings.capabilities.files')}
          kw="read write edit glob grep"
          description={t('settings.capabilities.readSearchCreateAndEdit')}
          control={<Toggle checked={c.fileTools} label={t('settings.capabilities.files')} onChange={tg('fileTools')} />}
        />
        <SRow
          title={t('settings.capabilities.shell')}
          kw="terminal bash command"
          description={t('settings.capabilities.runCommandsInATerminal')}
          control={<Toggle checked={c.shellTool} label={t('settings.capabilities.shell')} onChange={tg('shellTool')} />}
        />
        <SRow
          title={t('settings.capabilities.browserAndWeb')}
          kw="fetch search internet websites"
          description={t('settings.capabilities.fetchWebPagesAndSearch')}
          control={<Toggle checked={c.browserTools} label={t('settings.capabilities.browserAndWeb')} onChange={tg('browserTools')} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title={t('settings.capabilities.autoOpenFilesNimbusWrites')}
          kw="html images pdf"
          description={t('settings.capabilities.htmlImagesPdfsAndVideos')}
          control={<Toggle checked={c.autoOpenFiles} disabled={!c.browserTools} label={t('settings.capabilities.autoOpenFiles')} onChange={tg('autoOpenFiles')} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title={t('settings.capabilities.keepCookies')}
          description={t('settings.capabilities.browserTabsKeepCookiesAnd')}
          control={<Select width={180} value={c.keepCookies} disabled={!c.browserTools} aria-label={t('settings.capabilities.keepCookies')} options={cookieOptions(t)} onChange={(v) => ctx.patch('capabilities.keepCookies', v)} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title={t('settings.capabilities.realChromeBridge')}
          kw="chrome extension native messaging browser bridge"
          description={t('settings.capabilities.offByDefaultWhenOn')}
          control={
            <span className="st-inline-gap">
              <Toggle checked={Boolean(c.chromeBridge)} disabled={!c.browserTools} label={t('settings.capabilities.enableChromeBridge')} onChange={(v) => ctx.patch('capabilities.chromeBridge', v)} />
              <Button disabled={!c.browserTools || !c.chromeBridge} onClick={() => { void api.chromeOpenExtension().then(() => toast({ title: t('settings.capabilities.extensionFolderOpened'), body: t('settings.capabilities.extensionFolderOpenedBody') })) }}>{t('settings.capabilities.openExtensionFolder')}</Button>
            </span>
          }
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title={t('settings.capabilities.allowedWebsites')}
          description={siteSummary(c.allowedSites, t)}
          control={<Button disabled={!c.browserTools} onClick={() => setSites(true)}>{t('settings.capabilities.manage')}</Button>}
        />
      </Section>

      <Section title={t('settings.capabilities.computerUse')}>
        <SRow
          title={t('settings.capabilities.computerUse')}
          kw="accessibility screen recording control apps desktop"
          description={t('settings.capabilities.letNimbusSeeAndOperate')}
          control={<Toggle checked={c.computerUse} label={t('settings.capabilities.computerUse')} onChange={tg('computerUse')} />}
        >
          {c.computerUse && (
            <Notice tone="warn">{t('settings.capabilities.computerUseIsOnNimbus')}{' '}</Notice>
          )}
        </SRow>
        {c.computerUse && (
          <>
            <SRow title={t('settings.capabilities.perAppAlwaysAllow')} kw="computer use allowed apps" description={t('settings.capabilities.appsListedHereCanBe')} control={<Button size="sm" onClick={() => { void api.computerAllowFrontApp().then((l) => { setAllowedApps(l); toast({ title: t('settings.capabilities.frontAppAllowed') }) }).catch((e) => toast({ title: t('settings.capabilities.couldNotIdentifyFrontApp'), body: errMsg(e), kind: 'error' })) }}>{t('settings.capabilities.allowFrontApp')}</Button>} />
            {allowedApps.map((x) => <SRow key={x.bundleId} title={x.name} description={x.bundleId} control={<Button size="sm" variant="ghost" onClick={() => { void api.computerRemoveAllowedApp(x.bundleId).then(setAllowedApps) }}>{t('settings.capabilities.remove')}</Button>} />)}
            <SRow title={t('settings.capabilities.recordASkill')} kw="watch record screen ocr teach" description={recording.recording ? t('settings.capabilities.recordingScreen', { frames: recording.frames }) : t('settings.capabilities.recordSkillDescription')} control={<Button variant={recording.recording ? 'primary' : undefined} onClick={() => { if (recording.recording) { void api.watchStop().then(async (r: any) => { setRecording({ recording: false, frames: 0 }); let g: any = null; if (!r.error && r.id) { try { g = await (window as any).nimbus.watchGenerateSkill(r.id) } catch (e) { r.error = errMsg(e) } } toast({ title: g ? t('settings.capabilities.skillCreated', { skill: g.skill }) : t('settings.capabilities.recordingStopped'), body: r.error || (g && g.file) || '', kind: r.error ? 'warning' : 'success', duration: 7000 }) }).catch((e) => toast({ title: t('settings.capabilities.couldNotStopRecording'), body: errMsg(e), kind: 'error' })) } else { void api.watchStart().then((s) => { setRecording(s); toast({ title: t('settings.capabilities.watchingScreen'), body: t('settings.capabilities.watchingScreenBody') }) }).catch((e) => toast({ title: t('settings.capabilities.couldNotStartRecording'), body: errMsg(e), kind: 'error' })) } }}>{recording.recording ? t('settings.capabilities.stopAndMakeSkill') : t('settings.capabilities.recordASkill')}</Button>} />
          </>
        )}
      </Section>

      <Section
        title={t('settings.capabilities.permissions')}
        description={t('settings.capabilities.macosAccessNimbusNeedsFor')}
        action={<Button size="sm" icon={permsBusy ? <Spinner size={13} /> : <RefreshCw size={13} />} onClick={() => void loadPerms()}>{t('settings.capabilities.refresh')}</Button>}
      >
        {permsErr && <Notice tone="warn">{t('settings.capabilities.couldntCheckPermissions')}{' '}{permsErr}</Notice>}
        <SRow
          title={t('settings.capabilities.accessibility')}
          kw="macos permission accessibility control apps"
          description={perms?.accessibility === 'denied' ? t('settings.capabilities.accessibilityDescription') + deniedHint : t('settings.capabilities.accessibilityDescription')}
          control={perms ? permBadge(perms.accessibility, t) : <Badge size="md">{t('settings.capabilities.checking')}</Badge>}
        />
        <SRow
          title={t('settings.capabilities.screenRecording')}
          kw="macos permission screen recording see screen"
          description={perms?.screenRecording === 'denied' ? t('settings.capabilities.screenRecordingDescription') + deniedHint : t('settings.capabilities.screenRecordingDescription')}
          control={perms ? permBadge(perms.screenRecording, t) : <Badge size="md">{t('settings.capabilities.checking')}</Badge>}
        />
      </Section>

      <Section title={t('settings.capabilities.connectors')}>
        <SRow
          title={t('settings.capabilities.mcpServers')}
          kw="connectors plugins tools"
          description={
            <span className="st-inline">
              {total === 0 ? (
                t('settings.capabilities.noMcpServers')
              ) : (
                <>
                  <Dot tone={ready > 0 ? 'ok' : 'idle'} />
                  {t('settings.capabilities.mcpSummary', { enabled, total })}{mcp ? t('settings.capabilities.mcpSummaryExtra', { ready, tools }) : ''}.
                </>
              )}{' '}
              <Link onClick={() => ctx.goto('plugins')}>{t('settings.capabilities.manageInPlugins')}</Link>
            </span>
          }
          control={<Button onClick={() => ctx.goto('plugins')}>{t('settings.capabilities.openPlugins')}</Button>}
        />
      </Section>
      <Section
        title={t('settings.capabilities.voice')}
        description={t('settings.capabilities.dictationAndReadAloudRun')}
        action={<Button size="sm" icon={vBusy ? <Spinner size={13} /> : <RefreshCw size={13} />} onClick={() => void loadVoice()}>{t('settings.capabilities.refresh')}</Button>}
      >
        <SRow
          title={t('settings.capabilities.dictation')}
          description={t('settings.capabilities.showAMicrophoneButtonIn')}
          control={<Toggle checked={v.dictation} label={t('settings.capabilities.dictation')} onChange={(val) => ctx.patch('capabilities.voice.dictation', val)} />}
        />
        <SRow
          title={t('settings.capabilities.globalDictationHud')}
          kw="hud overlay hotkey anywhere global dictation"
          description={t('settings.capabilities.pressSpaceAnywhereToOpen')}
          control={<Button onClick={() => { void api.dictationToggle() }}>{t('settings.capabilities.tryHud')}</Button>}
        />
        <SRow
          title={t('settings.capabilities.microphone')}
          description={t('settings.capabilities.whichMicrophoneDictationRecordsFrom')}
          control={<Select width={240} value={v.micDeviceId} aria-label={t('settings.capabilities.microphone')} options={micOptions} onChange={(val) => ctx.patch('capabilities.voice.micDeviceId', val)} />}
        />
        <SRow
          title={t('settings.capabilities.readRepliesAloud')}
          description={t('settings.capabilities.speakEachReplyWhenIt')}
          control={<Toggle checked={v.readAloud} label={t('settings.capabilities.readRepliesAloud')} onChange={(val) => ctx.patch('capabilities.voice.readAloud', val)} />}
        />
        <SRow
          title={t('settings.capabilities.spokenLanguage')}
          description={t('settings.capabilities.languageForDictationAndSpeech')}
          control={<Select width={190} value={v.language} aria-label={t('settings.capabilities.spokenLanguage')} options={mapOpts(VOICE_LANGS as unknown as readonly { value: string; k: string }[], t)} onChange={(val) => ctx.patch('capabilities.voice.language', val)} />}
        />
        <SRow
          title={t('settings.capabilities.style')}
          description={t('settings.capabilities.theMacosVoiceUsedTo')}
          control={<Select width={230} value={v.voiceName} aria-label={t('settings.capabilities.voiceStyle')} options={voiceOptions} onChange={(val) => ctx.patch('capabilities.voice.voiceName', val)} />}
        />
        <SRow
          title={t('settings.capabilities.speed')}
          description={t('settings.capabilities.howFastRepliesAreSpoken')}
          control={<Select width={150} value={v.speed} aria-label={t('settings.capabilities.speakingSpeed')} options={mapOpts(VOICE_SPEEDS as unknown as readonly { value: string; k: string }[], t)} onChange={(val) => ctx.patch('capabilities.voice.speed', val)} />}
        />
        <SRow
          title={t('settings.capabilities.whisperModel')}
          description={engineText + micText}
          control={<Select width={240} value={v.whisperModel} aria-label={t('settings.capabilities.whisperModel')} options={mapOpts(WHISPER_MODELS as unknown as readonly { value: string; k: string }[], t)} onChange={(val) => ctx.patch('capabilities.voice.whisperModel', val)} />}
        />
        <SRow
          title={t('settings.capabilities.testVoice')}
          description={t('settings.capabilities.hearTheSelectedVoiceAnd')}
          control={(
            <>
              <Button size="sm" onClick={() => { void speakText(t('settings.capabilities.sampleText'), v) }}>{t('settings.capabilities.playSample')}</Button>{' '}
              <Button size="sm" variant="ghost" onClick={() => stopSpeakingAll()}>{t('settings.capabilities.stop')}</Button>
            </>
          )}
        />
      </Section>
      <AllowedSitesModal open={sites} onClose={() => setSites(false)} ctx={ctx} />
    </>
  )
}
