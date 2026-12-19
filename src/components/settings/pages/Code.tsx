import { useEffect, useState } from 'react'
import { Plus, Server, Trash2, TriangleAlert, X } from 'lucide-react'
import { Badge, Button, ConfirmDialog, IconButton, LocalOnlyBadge, Modal, Section, Segmented, Select, TextField, Toggle, toast } from '../../common'
import { api, uid } from '../../../lib/api'
import type { AppConfig, HookActionType, HookConfig, SshHostConfig } from '../../../lib/types'
import { DText, Dot, Mono, NumberField, Notice, SRow, errMsg, type PageCtx } from '../kit'
import { AllowedSitesModal, TrustedFoldersModal, siteSummary } from '../managers'
import { cookieOptions } from './Capabilities'
import { useT } from '../../../lib/i18n/useT'

type Code = AppConfig['code']

const HOOK_EVENTS: HookConfig['event'][] = [
  'PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'StopFailure', 'Setup', 'UserPromptSubmit', 'Stop',
  'SubagentStart', 'SubagentStop', 'PermissionRequest', 'Notification', 'PreCompact', 'PostCompact', 'TaskCreated',
  'TaskCompleted', 'FileChanged', 'InstructionsLoaded', 'CwdChanged', 'Elicitation'
]

/* ------------------------------- SSH hosts -------------------------------- */

function SshHostModal({ open, initial, onClose, onSave }: {
  open: boolean
  initial: SshHostConfig | null
  onClose(): void
  onSave(h: SshHostConfig): void
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [host, setHost] = useState('')
  const [remoteDir, setRemoteDir] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!open) return
    setName(initial?.name ?? '')
    setHost(initial?.host ?? '')
    setRemoteDir(initial?.remoteDir ?? '')
    setErrors({})
  }, [open, initial])

  const submit = () => {
    const e: Record<string, string> = {}
    const n = name.trim()
    if (!n) e.name = t('settings.code.giveHostName')
    const h = host.trim()
    if (!h) e.host = t('settings.code.enterSshHost')
    else if (/\s/.test(h) || /\//.test(h) || !/^[^@\s/]+@[^@\s/]+(:\d+)?$|^[a-z0-9.-]+(:\d+)?$/i.test(h)) e.host = t('settings.code.useUserHost')
    if (Object.keys(e).length) { setErrors(e); return }
    onSave({ id: initial?.id ?? 'ssh-' + uid(), name: n, host: h, remoteDir: remoteDir.trim() || undefined })
  }

  return (
    <Modal open={open} onClose={onClose} title={initial ? t('settings.code.editSshHost') : t('settings.code.addSshHost')} width={540} bodyScroll>
      <div className="st-form">
        <TextField data-autofocus label={t('settings.code.name')} value={name} onValueChange={setName} placeholder={t('settings.code.eGBuildServer')} error={errors.name} />
        <TextField label={t('settings.code.host')} mono value={host} onValueChange={setHost} placeholder={t('settings.code.meBuildServerLocal')} error={errors.host} hint={t('settings.code.passedToSshAddYour')} />
        <TextField label={t('settings.code.remoteDirectoryOptional')} mono value={remoteDir} onValueChange={setRemoteDir} placeholder={t('settings.code.defaultWorkingFolderOnThat')} />
        <div className="st-mgr-foot">
          <Button onClick={onClose}>{t('settings.code.cancel')}</Button>
          <Button variant="primary" onClick={submit}>{initial ? t('settings.code.save') : t('settings.code.addHost2')}</Button>
        </div>
      </div>
    </Modal>
  )
}

interface TestState { busy: boolean; ok?: boolean; msg?: string }

function SshHostsSection({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const hosts = ctx.config.code.sshHosts ?? []
  const [editor, setEditor] = useState<{ open: boolean; host: SshHostConfig | null }>({ open: false, host: null })
  const [removing, setRemoving] = useState<SshHostConfig | null>(null)
  const [tests, setTests] = useState<Record<string, TestState>>({})

  const save = (h: SshHostConfig) => {
    const exists = hosts.some((x) => x.id === h.id)
    ctx.patch('code.sshHosts', exists ? hosts.map((x) => (x.id === h.id ? h : x)) : [...hosts, h])
    setEditor({ open: false, host: null })
    toast({ title: exists ? t('settings.code.sshHostUpdated') : t('settings.code.sshHostAdded'), body: h.name + ' · ' + h.host, kind: 'success' })
  }
  const test = async (h: SshHostConfig) => {
    setTests((prev) => ({ ...prev, [h.id]: { busy: true } }))
    try {
      const r = await api.sshTest(h.host)
      setTests((prev) => ({ ...prev, [h.id]: r.ok ? { busy: false, ok: true, msg: t('settings.code.connected') } : { busy: false, ok: false, msg: r.error || t('settings.code.connectionFailed') } }))
    } catch (e) {
      setTests((prev) => ({ ...prev, [h.id]: { busy: false, ok: false, msg: errMsg(e) } }))
    }
  }

  return (
    <Section
      title={t('settings.code.sshHosts')}
      description={t('settings.code.sessionsOnAnSshEnvironment')}
      action={<Button size="sm" icon={<Plus size={13} />} onClick={() => setEditor({ open: true, host: null })}>{t('settings.code.addHost')}</Button>}
    >
      <SRow title={t('settings.code.environments')} kw="remote ssh hosts server environments" description={t('settings.code.pickOneOfTheseHosts')}>
        {hosts.length === 0 ? (
          <div className="st-hint">{t('settings.code.noSshHostsYetAdd')}</div>
        ) : (
          <ul className="st-ssh-list">
            {hosts.map((h) => {
              const ts = tests[h.id]
              return (
                <li key={h.id} className="st-ssh-row">
                  <span className="st-plug-icon"><Server size={16} /></span>
                  <div className="st-mgr-text">
                    <div className="st-mgr-name">{h.name}</div>
                    <div className="st-mgr-sub"><Mono>{h.host}</Mono>{h.remoteDir ? <span> · {h.remoteDir}</span> : null}</div>
                    {ts && !ts.busy && ts.msg && (
                      <div className={'st-ssh-result' + (ts.ok ? '' : ' is-error')}>
                        <Dot tone={ts.ok ? 'ok' : 'error'} /> {ts.msg}
                      </div>
                    )}
                  </div>
                  <Button size="sm" loading={ts?.busy} onClick={() => void test(h)}>{t('settings.code.test')}</Button>
                  <Button size="sm" onClick={() => setEditor({ open: true, host: h })}>{t('settings.code.edit')}</Button>
                  <IconButton label={t('settings.code.removeHost', { name: h.name })} icon={<Trash2 size={15} />} danger onClick={() => setRemoving(h)} />
                </li>
              )
            })}
          </ul>
        )}
      </SRow>
      <SshHostModal open={editor.open} initial={editor.host} onClose={() => setEditor({ open: false, host: null })} onSave={save} />
      <ConfirmDialog
        open={!!removing}
        danger
        title={t('settings.code.removeHostTitle', { name: removing?.name ?? t('settings.code.host') })}
        description={t('settings.code.nimbusForgetsThisSshHost')}
        confirmLabel={t('settings.code.remove')}
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) ctx.patch('code.sshHosts', hosts.filter((x) => x.id !== removing.id)); setRemoving(null) }}
      />
    </Section>
  )
}

/* ---------------------------------- hooks --------------------------------- */

const HOOK_ACTIONS: HookActionType[] = ['command', 'agent', 'prompt', 'http', 'mcp_tool']

function HooksSection({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const hooks = ctx.config.code.hooks ?? []
  const [event, setEvent] = useState<HookConfig['event']>('PostToolUse')
  const [matcher, setMatcher] = useState('')
  const [kind, setKind] = useState<HookActionType>('command')
  const [command, setCommand] = useState('')
  const [agentType, setAgentType] = useState('')
  const [prompt, setPrompt] = useState('')
  const [url, setUrl] = useState('')
  const [tool, setTool] = useState('')
  const [err, setErr] = useState('')

  const add = () => {
    const cmd = command.trim()
    if (kind === 'command' && !cmd) { setErr(t('settings.code.enterCommandToRun')); return }
    if ((kind === 'agent' || kind === 'prompt') && !prompt.trim()) { setErr(t('settings.code.hookNeedPrompt')); return }
    if (kind === 'http' && !url.trim()) { setErr(t('settings.code.hookNeedUrl')); return }
    if (kind === 'mcp_tool' && !tool.trim()) { setErr(t('settings.code.hookNeedTool')); return }
    const base: HookConfig = { event, matcher: matcher.trim() || undefined, command: '', ...(kind !== 'command' ? { type: kind } : {}) }
    let hook: HookConfig
    if (kind === 'command') hook = { event, matcher: matcher.trim() || undefined, command: cmd }
    else if (kind === 'agent') hook = { ...base, prompt: prompt.trim(), agentType: agentType.trim() || 'general-purpose' }
    else if (kind === 'prompt') hook = { ...base, prompt: prompt.trim() }
    else if (kind === 'http') hook = { ...base, url: url.trim() }
    else hook = { ...base, tool: tool.trim() }
    ctx.patch('code.hooks', [...hooks, hook])
    setCommand(''); setPrompt(''); setUrl(''); setTool('')
    setErr('')
  }
  const remove = (i: number) => ctx.patch('code.hooks', hooks.filter((_, j) => j !== i))
  const canAdd = kind === 'command' ? !!command.trim() : kind === 'http' ? !!url.trim() : kind === 'mcp_tool' ? !!tool.trim() : !!prompt.trim()
  const summaryOf = (h: HookConfig): string => {
    const k = h.type || 'command'
    if (k === 'command') return h.command || ''
    if (k === 'agent') return (h.agentType || 'general-purpose') + (h.prompt ? ' · ' + h.prompt : '')
    if (k === 'prompt') return h.prompt || ''
    if (k === 'http') return (h.method || 'POST') + ' ' + (h.url || '')
    return h.tool || ''
  }

  return (
    <Section title={t('settings.code.hooks')} description={t('settings.code.hookActionDesc')}>
      {hooks.length === 0 ? (
        <div className="st-hint">{t('settings.code.noHooksYet')}</div>
      ) : (
        <ul className="st-ssh-list">
          {hooks.map((h, i) => {
            const k = h.type || 'command'
            return (
              <li key={i} className="st-ssh-row">
                <Badge>{h.event}</Badge>
                {k !== 'command' && <Badge>{t('settings.code.hookType.' + k)}</Badge>}
                <div className="st-mgr-text">
                  <div className="st-hook-cmd"><Mono>{summaryOf(h)}</Mono></div>
                  {h.matcher && <div className="st-mgr-sub">{t('settings.code.when')} <Mono>{h.matcher}</Mono> {t('settings.code.matches')}</div>}
                </div>
                <IconButton label={t('settings.code.removeHook')} icon={<X size={15} />} danger onClick={() => remove(i)} />
              </li>
            )
          })}
        </ul>
      )}
      <div className="st-hooks-add">
        <Select<HookConfig['event']> searchable width="100%" value={event} aria-label={t('settings.code.hookEvent')} options={HOOK_EVENTS.map((e) => ({ value: e, label: e }))} onChange={setEvent} />
        <TextField value={matcher} placeholder={t('settings.code.matcherOptional')} aria-label={t('settings.code.hookMatcher')} mono onValueChange={setMatcher} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
        <Select<HookActionType> width="100%" value={kind} aria-label={t('settings.code.hookAction')} options={HOOK_ACTIONS.map((k) => ({ value: k, label: t('settings.code.hookType.' + k) }))} onChange={(v) => { setKind(v); setErr('') }} />
        {kind === 'command' && <TextField value={command} placeholder={t('settings.code.commandEGGitDiff')} aria-label={t('settings.code.hookCommand')} mono error={err || undefined} onValueChange={(v) => { setCommand(v); setErr('') }} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />}
        {kind === 'agent' && (
          <>
            <TextField value={agentType} placeholder={t('settings.code.hookAgentType')} aria-label={t('settings.code.hookAgentType')} mono onValueChange={setAgentType} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
            <TextField value={prompt} placeholder={t('settings.code.hookAgentPrompt')} aria-label={t('settings.code.hookAgentPrompt')} mono error={err || undefined} onValueChange={(v) => { setPrompt(v); setErr('') }} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
          </>
        )}
        {kind === 'prompt' && <TextField value={prompt} placeholder={t('settings.code.hookPrompt')} aria-label={t('settings.code.hookPrompt')} mono error={err || undefined} onValueChange={(v) => { setPrompt(v); setErr('') }} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />}
        {kind === 'http' && <TextField value={url} placeholder={t('settings.code.hookUrl')} aria-label={t('settings.code.hookUrl')} mono error={err || undefined} onValueChange={(v) => { setUrl(v); setErr('') }} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />}
        {kind === 'mcp_tool' && <TextField value={tool} placeholder={t('settings.code.hookTool')} aria-label={t('settings.code.hookTool')} mono error={err || undefined} onValueChange={(v) => { setTool(v); setErr('') }} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />}
        <Button variant="primary" icon={<Plus size={14} />} disabled={!canAdd} onClick={add}>{t('settings.code.add')}</Button>
      </div>
    </Section>
  )
}

/* ----------------------------------- page ---------------------------------- */

export function CodePage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const { config } = ctx
  const BUILTIN_OUTPUT_STYLES = [{ value: 'default', label: t('settings.code.styleDefault') }, { value: 'concise', label: t('settings.code.styleConcise') }, { value: 'explanatory', label: t('settings.code.styleExplanatory') }, { value: 'learning', label: t('settings.code.styleLearning') }]
  const [outputStyleOptions, setOutputStyleOptions] = useState(BUILTIN_OUTPUT_STYLES)
  useEffect(() => { void api.outputStylesList().then((l) => { if (Array.isArray(l) && l.length) setOutputStyleOptions(l.map((x) => ({ value: x.id, label: x.name }))) }).catch(() => undefined) }, [])
  const c = config.code
  const caps = config.capabilities
  const [trusted, setTrusted] = useState(false)
  const [sites, setSites] = useState(false)
  const [askBypass, setAskBypass] = useState(false)
  const [askImport, setAskImport] = useState(false)
  const [importing, setImporting] = useState(false)
  const doImport = async () => {
    setAskImport(false)
    setImporting(true)
    const pl = (n: number, w: string) => n + ' ' + w + (n === 1 ? '' : 's')
    try {
      const r = await api.importClaudeConfig()
      if (!r.sources?.length) {
        toast({ title: t('settings.code.noClaudeConfigs'), body: t('settings.code.noClaudeConfigsBody') })
      } else {
        toast({
          title: t('settings.code.importedSummary', { servers: pl(r.mcpServers, t('settings.code.mcpServer')), hooks: pl(r.hooks, t('settings.code.hook')) }),
          body: t('settings.code.discoveredSummary', { skills: pl(r.skills, t('settings.code.skill')), agents: pl(r.agents, t('settings.code.agent')) }),
          kind: r.mcpServers || r.hooks ? 'success' : 'info'
        })
      }
    } catch (e) {
      toast({ title: t('settings.code.importFailed'), body: errMsg(e), kind: 'error' })
    } finally {
      setImporting(false)
    }
  }
  const tg = (k: keyof Code) => (v: boolean) => ctx.patch('code.' + k, v)
  const tc = (k: keyof AppConfig['capabilities']) => (v: boolean) => ctx.patch('capabilities.' + k, v)
  const L = <LocalOnlyBadge />

  return (
    <>
      <Section title={t('settings.code.yourSetup')}>
        <SRow title={t('settings.code.personalInstructions')} badge={L} description={t('settings.code.appliesToAllYourProjects')} control={<Button onClick={() => ctx.goto('your-nimbus')}>{t('settings.code.edit')}</Button>} />
        <SRow title={t('settings.code.autoMemory')} badge={L} description={t('settings.code.nimbusSavesAndUsesNotes')} control={<Toggle checked={c.autoMemory} label={t('settings.code.autoMemory')} onChange={tg('autoMemory')} />} />
        <SRow title={t('settings.code.projectMemory')} badge={L} kw="agents.md claude.md instructions hierarchy" description={t('settings.code.loadAgentsMdClaudeMd')} control={<Toggle checked={c.projectMemory} label={t('settings.code.projectMemory')} onChange={tg('projectMemory')} />} />
        <SRow title={t('settings.code.autoBestModel')} badge={L} kw="strongest model automatic pick" description={t('settings.code.pickTheStrongestAvailableModel')} control={<Toggle checked={c.autoBestModel} label={t('settings.code.autoBestModel')} onChange={tg('autoBestModel')} />} />
        <SRow title={t('settings.code.autoApproveBorderlineCalls')} badge={L} kw="classifier auto mode approval" description={t('settings.code.letAClassifierApproveBorderline')} control={<Toggle checked={c.autoClassifier} label={t('settings.code.autoApproveBorderlineCalls')} onChange={tg('autoClassifier')} />} />
        <SRow
          title={t('settings.code.outputStyle')}
          description={t('settings.code.howNimbusStructuresItsResponses')}
          control={
            <Select<Code['outputStyle']> width={190} value={c.outputStyle} aria-label={t('settings.code.outputStyle')} onChange={(v) => ctx.patch('code.outputStyle', v)}
              options={outputStyleOptions} />
          }
        />
        <SRow
          title={t('settings.code.codeModeExperimental')}
          kw="javascript orchestration runcode experimental"
          description={t('settings.code.letsTheAgentWriteJavascript')}
          control={<Toggle checked={Boolean(c.codeMode)} label={t('settings.code.codeMode')} onChange={(v) => ctx.patch('code.codeMode', v)} />}
        />
        <SRow
          title={t('settings.code.settingsFile')}
          badge={L}
          kw="config json nimbus-config.json"
          description={t('settings.code.yourNimbusSettingsOnThis')}
          control={<Button onClick={() => void api.revealDataFolder()}>{t('settings.code.openConfigFile')}</Button>}
        />
      </Section>

      <Section title={t('settings.code.importFromClaude')}>
        <SRow
          title={t('settings.code.mcpServersAndHooks')}
          kw="import claude merge migrate claude desktop claude code configs"
          description={t('settings.code.bringInMcpServersAnd')}
          control={<Button loading={importing} onClick={() => setAskImport(true)}>{t('settings.code.import')}</Button>}
        >
          <div className="st-import-sources">
            <span className="st-faint">{t('settings.code.checked')}</span>
            <Mono>{t('settings.code.claudeSettingsJson')}</Mono>
            <Mono>{t('settings.code.claudeJson')}</Mono>
            <Mono>{t('settings.code.libraryApplicationSupportClaudeClaude')}</Mono>
          </div>
        </SRow>
      </Section>

      <Section title={t('settings.code.codeSessions')}>
        <SRow title={t('settings.code.branchPrefix')} description={t('settings.code.addedToTheStartOf')} control={<DText className="st-w-190" value={c.branchPrefix} placeholder={t('settings.code.branchPrefixPlaceholder')} aria-label={t('settings.code.branchPrefix')} onCommit={(v) => ctx.patch('code.branchPrefix', v.trim().replace(/[\s~^:?*[\\]+/g, '-').replace(/\/+$/, ''))} />} />
        <SRow title={t('settings.code.labelSessionsByStatus')} description={t('settings.code.nimbusMarksEachSessionAs')} control={<Toggle checked={c.labelSessions} label={t('settings.code.labelSessionsByStatus')} onChange={tg('labelSessions')} />} />
        <SRow
          title={t('settings.code.defaultTranscriptView')}
          description={t('settings.code.howMuchDetailNewSessions')}
          control={
            <Segmented<Code['defaultTranscriptView']> aria-label={t('settings.code.defaultTranscriptView')} value={c.defaultTranscriptView} onChange={(v) => ctx.patch('code.defaultTranscriptView', v)}
              options={[{ value: 'normal', label: t('settings.code.viewNormal') }, { value: 'focus', label: t('settings.code.viewFocus') }, { value: 'thinking', label: t('settings.code.viewThinking') }, { value: 'verbose', label: t('settings.code.viewVerbose') }]} />
          }
        />
        <SRow title={t('settings.code.codeThemeAndFont')} description={t('settings.code.changeHowCodeLooksIn')} control={<Button onClick={() => ctx.goto('appearance')}>{t('settings.code.openAppearance')}</Button>} />
        <SRow title={t('settings.code.dynamicWorkflows')} badge={L} description={t('settings.code.letNimbusRunSeveralAgents')} control={<Toggle checked={c.dynamicWorkflows} label={t('settings.code.dynamicWorkflows')} onChange={tg('dynamicWorkflows')} />} />
        <SRow title={t('settings.code.promptSuggestions')} badge={L} description={t('settings.code.suggestANextPromptAfter')} control={<Toggle checked={c.promptSuggestions} label={t('settings.code.promptSuggestions')} onChange={tg('promptSuggestions')} />} />
        <SRow title={t('settings.code.summaryAndNextSteps')} badge={L} description={t('settings.code.showAShortSummaryAnd')} control={<Toggle checked={c.summaryAndNextSteps} label={t('settings.code.summaryAndNextSteps')} onChange={tg('summaryAndNextSteps')} />} />
        <SRow
          title={t('settings.code.whenYouAskForAn')}
          badge={L}
          description={t('settings.code.whatHappensWhenYouAsk')}
          control={
            <Select<Code['unrelatedTask']> width={190} value={c.unrelatedTask} aria-label={t('settings.code.unrelatedTask')} onChange={(v) => ctx.patch('code.unrelatedTask', v)}
              options={[{ value: 'ask', label: t('settings.code.unrelatedAsk') }, { value: 'ignore', label: t('settings.code.unrelatedIgnore') }, { value: 'new-chat', label: t('settings.code.unrelatedNewChat') }]} />
          }
        />
        <SRow
          title={t('settings.code.maxAgentSteps')}
          kw="loop limit iterations tool calls"
          description={t('settings.code.theMostToolUsingTurns')}
          control={<NumberField value={c.maxAgentSteps} min={1} max={500} onCommit={(n) => ctx.patch('code.maxAgentSteps', n)} />}
        />
      </Section>

      <Section title={t('settings.code.pullRequests')}>
        <SRow title={t('settings.code.draftPullRequestText')} kw="gh github pr" description={t('settings.code.whenNimbusProposesCodeChanges')} control={<Toggle checked={c.autoPRs} label={t('settings.code.draftPullRequestText')} onChange={tg('autoPRs')} />} />
        <SRow indent={1} disabled={!c.autoPRs} title={t('settings.code.prefixAsDraft')} description={t('settings.code.prefixesTheSuggestedPullRequest')} control={<Toggle checked={c.prAsDraft} disabled={!c.autoPRs} label={t('settings.code.prefixAsDraft')} onChange={tg('prAsDraft')} />} />
      </Section>

      <Section title={<span className="st-title-badge">{t('settings.code.toolsNimbusCanUse')}{' '}{L}</span>}>
        <SRow title={t('settings.code.fileTools')} kw="read write edit" description={t('settings.code.readSearchAndEditFiles')} control={<Toggle checked={caps.fileTools} label={t('settings.code.fileTools')} onChange={tc('fileTools')} />} />
        <SRow title={t('settings.code.shellTool')} kw="terminal bash" description={t('settings.code.runCommandsInATerminal')} control={<Toggle checked={caps.shellTool} label={t('settings.code.shellTool')} onChange={tc('shellTool')} />} />
        <SRow title={t('settings.code.browserTools')} kw="web fetch internet" description={t('settings.code.letNimbusFetchPagesBrowse')} control={<Toggle checked={caps.browserTools} label={t('settings.code.browserTools')} onChange={tc('browserTools')} />} />
        <SRow title={t('settings.code.iosSimulator')} kw="simulator ios iphone simctl device" description={t('settings.code.letNimbusRunAndTest')} control={<Toggle checked={caps.iosSimulator} label={t('settings.code.iosSimulator')} onChange={tc('iosSimulator')} />} />
        <SRow indent={1} disabled={!caps.browserTools} title={t('settings.code.autoOpenFilesNimbusWrites')} description={t('settings.code.htmlImagesPdfsAndVideos')} control={<Toggle checked={caps.autoOpenFiles} disabled={!caps.browserTools} label={t('settings.code.autoOpenFiles')} onChange={tc('autoOpenFiles')} />} />
        <SRow indent={1} disabled={!caps.browserTools} title={t('settings.code.keepCookies')} description={t('settings.code.browserTabsKeepCookiesAnd')} control={<Select width={180} value={caps.keepCookies} disabled={!caps.browserTools} aria-label={t('settings.code.keepCookies')} options={cookieOptions(t)} onChange={(v) => ctx.patch('capabilities.keepCookies', v)} />} />
        <SRow indent={1} disabled={!caps.browserTools} title={t('settings.code.allowedSites')} description={siteSummary(caps.allowedSites, t)} control={<Button disabled={!caps.browserTools} onClick={() => setSites(true)}>{t('settings.code.manage')}</Button>} />
      </Section>

      <Section title={<span className="st-title-badge">{t('settings.code.localDevelopment')}{' '}{L}</span>}>
        <SRow
          title={t('settings.code.allowBypassPermissionsMode')}
          kw="dangerous skip permission checks"
          description={t('settings.code.letsSessionsUseBypassPermissions')}
          control={<Toggle checked={c.bypassPermissions} label={t('settings.code.allowBypassPermissionsMode')} onChange={(v) => (v ? setAskBypass(true) : ctx.patch('code.bypassPermissions', false))} />}
        >
          {c.bypassPermissions && (
            <Notice tone="danger" icon={<TriangleAlert size={18} />}>{t('settings.code.bypassPermissionsIsAvailableNimbus')}{' '}</Notice>
          )}
        </SRow>
        <SRow
          title={t('settings.code.archiveInactiveSessions')}
          description={t('settings.code.archiveSessionsAfterAStretch')}
          control={
            <Select<Code['archiveInactive']> width={190} value={c.archiveInactive} aria-label={t('settings.code.archiveInactiveSessions')} onChange={(v) => ctx.patch('code.archiveInactive', v)}
              options={[{ value: 'never', label: t('settings.code.archiveNever') }, { value: '7d', label: t('settings.code.archive7d') }, { value: '30d', label: t('settings.code.archive30d') }]} />
          }
        />
        <SRow
          title={t('settings.code.worktreeLocation')}
          description={t('settings.code.whereGitWorktreesAreStored')}
          control={
            <Select<Code['worktreeLocation']> width={190} value={c.worktreeLocation} aria-label={t('settings.code.worktreeLocation')} onChange={(v) => ctx.patch('code.worktreeLocation', v)}
              options={[{ value: 'inside', label: t('settings.code.worktreeInside') }, { value: 'home', label: t('settings.code.worktreeHome') }]} />
          }
        />
        <SRow
          title={t('settings.code.sandbox')}
          kw="seatbelt sandbox writes network dangerouslyDisableSandbox isolated"
          description={t('settings.code.runShellCommandsInA')}
          control={
            <Select<Code['sandbox']> width={210} value={c.sandbox} aria-label={t('settings.code.sandbox')} onChange={(v) => ctx.patch('code.sandbox', v)}
              options={[{ value: 'off', label: t('settings.code.sandboxOff') }, { value: 'sandbox', label: t('settings.code.sandboxNormal') }, { value: 'strict', label: t('settings.code.sandboxStrict') }]} />
          }
        />
        <SRow
          title={t('settings.code.trustedFolders')}
          description={c.trustedFolders.length ? (c.trustedFolders.length === 1 ? t('settings.code.trustedFoldersCountOne', { count: c.trustedFolders.length }) : t('settings.code.trustedFoldersCountMany', { count: c.trustedFolders.length })) : t('settings.code.trustedFoldersNone')}
          control={<Button onClick={() => setTrusted(true)}>{t('settings.code.manage')}</Button>}
        />
        <SRow
          title={t('settings.code.buddyWebhook')}
          kw="webhook desk device notifier events post"
          description={t('settings.code.postSessionEventsStartedFinished')}
          control={<DText className="st-w-260" mono value={c.buddyWebhook} placeholder={t('settings.code.webhookPlaceholder')} aria-label={t('settings.code.buddyWebhook')} onCommit={(v) => ctx.patch('code.buddyWebhook', v.trim())} />}
        />
      </Section>

      <SshHostsSection ctx={ctx} />

      <Section title={t('settings.code.sleep')}>
        <SRow title={t('settings.code.keepComputerAwakeWhileNimbus')} badge={L} description={t('settings.code.stopYourComputerFromSleeping')} control={<Toggle checked={c.keepAwake} label={t('settings.code.keepComputerAwake')} onChange={tg('keepAwake')} />} />
        <SRow indent={1} disabled={!c.keepAwake} title={t('settings.code.keepAwakeOnBatteryPower')} control={<Toggle checked={c.keepAwakeOnBattery} disabled={!c.keepAwake} label={t('settings.code.keepAwakeOnBatteryPower')} onChange={tg('keepAwakeOnBattery')} />} />
      </Section>

      <HooksSection ctx={ctx} />

      <TrustedFoldersModal open={trusted} onClose={() => setTrusted(false)} ctx={ctx} />
      <AllowedSitesModal open={sites} onClose={() => setSites(false)} ctx={ctx} />
      <ConfirmDialog
        open={askImport}
        title={t('settings.code.importFromClaude2')}
        description={t('settings.code.importMcpServersAndHooks')}
        confirmLabel={t('settings.code.importLabel')}
        onCancel={() => setAskImport(false)}
        onConfirm={() => { if (!importing) void doImport() }}
      />
      <ConfirmDialog
        open={askBypass}
        danger
        title={t('settings.code.allowBypassPermissionsMode2')}
        description={t('settings.code.inThisModeNimbusCan')}
        confirmLabel={t('settings.code.allow')}
        onCancel={() => setAskBypass(false)}
        onConfirm={() => { ctx.patch('code.bypassPermissions', true); setAskBypass(false) }}
      />
    </>
  )
}
