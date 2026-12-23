import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Cloud, Laptop, PanelRight, Check, Server } from 'lucide-react'
import { Checkbox, IconButton, Menu, toast, Tooltip, type MenuItem } from '../common'
import { api, uid } from '../../lib/api'
import { runPluginCommand } from '../../lib/pluginCommand'
import type { AppConfig, Attachment, Conversation, Effort, PermissionMode, SkillInfo, SshHostConfig } from '../../lib/types'
import { accelFor } from '../../../shared/shortcuts'
import { Composer, type ComposerHandle } from './Composer'
import { buildSlashCommands, type CodeSlashHandler, type CodeSlashName, type SlashCommand } from './slash'
import { TeamOptions } from './TeamOptions'
import { startSession } from './useAgentRun'
import { FEEDBACK_URL, basename, coworkDirFor, dirname, isSshCwd, sshCwdFor, sshHostOf, titleFromPrompt } from './util'
import { runModCommand, useModsInfo } from '../mods/store'
import { useT } from '../../lib/i18n/useT'

let cachedUserData: string | null = null
async function userDataDir(): Promise<string> {
  if (cachedUserData) return cachedUserData
  try { cachedUserData = (await api.getAppInfo()).userData } catch { cachedUserData = '' }
  return cachedUserData
}

export interface NewSessionProps {
  config: AppConfig
  sessions: Conversation[]
  models: Record<string, string[]>
  env: string
  onEnv(cwd: string): void
  panelOpen: boolean
  onTogglePanel(): void
  onCreateSession(init: { cwd: string; title?: string; worktree?: boolean; prompt?: string }): Conversation
  onSessionChange(c: Conversation): void
  onConfigChange(c: AppConfig): void
  onOpenSettings(page?: string): void
  onRequestModels(providerId: string): void
  skills: SkillInfo[]
  onToggleFocus(): void
  initialPrompt?: { text: string; n: number } | null
}

const SUGGESTION_KEYS = [
  'code.new.suggestion.organize',
  'code.new.suggestion.bugfix',
  'code.new.suggestion.tests',
  'code.new.suggestion.review',
  'code.new.suggestion.summarize'
]

export function knownEnvironments(sessions: Conversation[], pinned: string[], current: string): Array<{ cwd: string; name: string; pinned: boolean }> {
  const last = new Map<string, number>()
  for (const s of sessions) if (s.cwd) last.set(s.cwd, Math.max(last.get(s.cwd) || 0, s.updatedAt))
  for (const p of pinned) if (!last.has(p)) last.set(p, 0)
  if (current && !last.has(current)) last.set(current, 0)
  const arr = [...last.entries()].map(([cwd, t]) => ({ cwd, t, pinned: pinned.includes(cwd) }))
  arr.sort((a, b) => (a.pinned === b.pinned ? b.t - a.t : a.pinned ? -1 : 1))
  const counts = new Map<string, number>()
  for (const a of arr) counts.set(basename(a.cwd), (counts.get(basename(a.cwd)) || 0) + 1)
  return arr.map((a) => ({ cwd: a.cwd, pinned: a.pinned, name: (counts.get(basename(a.cwd)) || 0) > 1 ? basename(a.cwd) + ' (' + basename(dirname(a.cwd)) + ')' : basename(a.cwd) || a.cwd }))
}

export function EnvPicker({ envs, env, onPick, big, placement = 'bottom-start', sshHosts = [] }: {
  envs: ReturnType<typeof knownEnvironments>; env: string; onPick(cwd: string): void; big?: boolean; placement?: 'bottom-start' | 'top-start'; sshHosts?: SshHostConfig[]
}) {
  const t = useT()
  const items: MenuItem[] = [
    ...envs.map((e) => ({ id: e.cwd, label: e.name, icon: <Laptop size={15} />, checked: e.cwd === env, description: undefined, onSelect: () => onPick(e.cwd) })),
    ...(sshHosts.length ? [
      { id: 'ssh-h', type: 'header' as const, label: t('code.new.sshEnvironments') },
      ...sshHosts.map((h) => ({ id: 'ssh:' + h.id, label: h.name || h.host, icon: <Server size={15} />, checked: isSshCwd(env) && sshHostOf(env) === h.host, description: h.host, onSelect: () => onPick(sshCwdFor(h)) }))
    ] : []),
    { id: 'sep', type: 'separator' as const },
    { id: 'choose', label: t('code.new.chooseEnvironment'), alwaysShow: true, onSelect: () => { void api.pickFolder().then((f) => { if (f) onPick(f) }) } }
  ]
  const cur = envs.find((e) => e.cwd === env)
  const sshName = isSshCwd(env) ? (sshHosts.find((h) => h.host === sshHostOf(env))?.name || sshHostOf(env)) : ''
  return (
    <Menu
      searchable
      searchPlaceholder={t('code.new.searchEnvironments')}
      emptyText={t('code.new.noMatchingEnvironments')}
      placement={placement}
      minWidth={big ? 320 : 280}
      items={items}
      trigger={(tp) => (
        <button type="button" className={big ? 'cd-env-big' : 'cd-chip-btn is-env'} {...tp} title={env || t('code.new.chooseEnvironment')}>
          {isSshCwd(env) ? <Server size={big ? 16 : 13} /> : <Laptop size={big ? 16 : 13} />}
          <span className="nb-truncate">{sshName || cur?.name || (env ? basename(env) : t('code.new.chooseEnvironment'))}</span>
          {isSshCwd(env) && <span className="cd-badge-ssh">SSH</span>}
          <ChevronDown size={big ? 14 : 12} className="cd-pill-chev" />
        </button>
      )}
    />
  )
}

export function NewSession(p: NewSessionProps) {
  const t = useT()
  const { config } = p
  const comp = useRef<ComposerHandle>(null)
  const [providerId, setProviderId] = useState(config.defaults.providerId || config.defaultProviderId)
  const [model, setModel] = useState(config.defaults.model || config.providers[config.defaults.providerId]?.model || '')
  const [effort, setEffort] = useState<Effort>(config.defaults.effort)
  const [perm, setPerm] = useState<PermissionMode>(config.defaults.permissionMode)
  const [worktree, setWorktree] = useState(false)
  const [sandbox, setSandbox] = useState(false)
  const [team, setTeam] = useState<Conversation['team']>()
  const [plan, setPlan] = useState(false)
  const [isRepo, setIsRepo] = useState<boolean | null>(null)


  useEffect(() => {
    if (p.initialPrompt?.text) comp.current?.setText(p.initialPrompt.text)
  }, [p.initialPrompt?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  // follow the default provider/model when it is changed (e.g. in Settings) while this screen is open
  useEffect(() => {
    const id = config.defaults.providerId || config.defaultProviderId
    setProviderId(id)
    setModel(config.defaults.model || config.providers[id]?.model || '')
  }, [config.defaults.providerId, config.defaults.model]) // eslint-disable-line react-hooks/exhaustive-deps
  // fall back to the first loaded model when none is configured
  useEffect(() => {
    if (!model) {
      const first = (p.models[providerId] || [])[0]
      if (first) setModel(first)
    }
  }, [model, providerId, p.models])
  useEffect(() => { if (!(p.models[providerId] || []).length) p.onRequestModels(providerId) }, [providerId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setWorktree(false)
    if (!p.env || isSshCwd(p.env)) { setIsRepo(false); return }
    let dead = false
    setIsRepo(null)
    api.gitStatus(p.env).then((s) => { if (!dead) setIsRepo(s.isRepo) }).catch(() => { if (!dead) setIsRepo(false) })
    return () => { dead = true }
  }, [p.env])

  const envs = useMemo(() => knownEnvironments(p.sessions, config.code.pinnedFolders, p.env), [p.sessions, config.code.pinnedFolders, p.env])

  const send = (text: string, atts: Attachment[], msgId?: string): void => {
    if (!p.env) return
    const prompt = text || (atts.length ? t('code.new.attachedFilesFallback') : '')
    const useWt = worktree && isRepo === true && !sandbox && !isSshCwd(p.env)
    const created = p.onCreateSession({ cwd: p.env, title: titleFromPrompt(prompt), worktree: useWt, prompt })
    const base: Conversation = {
      ...created, team, mode: 'code', cwd: p.env, providerId, model, effort, permissionMode: perm, worktree: useWt,
      title: created.title && created.title !== 'New chat' ? created.title : titleFromPrompt(prompt), autoRenamed: true, status: 'running', messages: created.messages || []
    }
    if (sandbox) {
      // materialize the Cowork sandbox dir for this session, then run inside it
      void userDataDir().then((userData) => {
        const full: Conversation = { ...base, sandboxed: true, coworkDir: coworkDirFor(userData, created.id), coworkApplied: false }
        p.onSessionChange(full)
        void startSession(full, prompt, atts, { worktree: false, planMode: plan, msgId })
      })
      return
    }
    p.onSessionChange(base)
    void startSession(base, prompt, atts, { worktree: useWt, planMode: plan, msgId })
  }

  const modInfo = useModsInfo()
  const needsSession = (n: string): void => {
    toast({ title: t('code.new.needsSessionTitle', { name: n }), body: t('code.new.needsSessionBody', { name: n }), kind: 'info', duration: 3000 })
  }
  const handlers: Record<CodeSlashName, CodeSlashHandler> = {
    btw: () => needsSession('btw'),
    ultrareview: () => needsSession('ultrareview'),
    rewind: () => needsSession('rewind'),
    fork: () => needsSession('fork'),
    subtask: () => needsSession('subtask'),
    compact: () => needsSession('compact'),
    clear: () => needsSession('clear'),
    mcp: () => p.onOpenSettings('plugins'),
    plugin: (a) => { runPluginCommand(a, p.onOpenSettings) },
    feedback: () => void api.openExternal(FEEDBACK_URL),
    model: () => comp.current?.openMenu('model'),
    effort: (a) => { const e = a.trim().toLowerCase(); if (e === 'low' || e === 'medium' || e === 'high') setEffort(e); else comp.current?.openMenu('model') },
    fast: () => setEffort(effort === 'low' ? 'medium' : 'low'),
    focus: () => p.onToggleFocus(),
    plan: () => setPlan((v) => !v)
  }
  const commands: SlashCommand[] = buildSlashCommands(handlers, modInfo.commands.map((c): SlashCommand => ({
    name: c.name,
    description: c.description || t('code.new.modCommand'),
    arg: c.argumentHint ? c.argumentHint : undefined,
    mod: true,
    run: (a: string) => {
      void runModCommand(c.plugin, c.name, a).then((r) => {
        if (r.text.trim()) toast({ title: '/' + c.name, body: r.text, kind: 'info', duration: 8000 })
      })
    }
  })))

  const envSel = !!p.env
  return (
    <div className="cd-new">
      <header className="cd-header">
        <span className="cd-header-title">{t('code.new.title')}</span>
        <div className="cd-header-spacer" />
        <TeamOptions value={team} onChange={setTeam} model={model} />
        {!p.panelOpen && <IconButton label={t('code.new.showSidePanel')} shortcut={accelFor('toggle-side-panel', config.desktop.shortcuts)} icon={<PanelRight size={16} />} onClick={p.onTogglePanel} />}
      </header>
      <div className="cd-new-center">
        <div className="cd-new-glyph" aria-hidden><Cloud size={34} strokeWidth={1.6} /></div>
        <h1 className="cd-new-title">{t('code.new.heading')}</h1>
        <EnvPicker envs={envs} env={p.env} onPick={p.onEnv} big sshHosts={config.code.sshHosts} />
        {p.env && <div className="cd-new-path" title={p.env}>{p.env}</div>}
        {envSel && (
          <div className="cd-cowork-check">
            <Checkbox checked={sandbox} onChange={setSandbox} label={t('code.new.sandboxCowork')} />
            <p>{t('code.new.sandboxDesc')}</p>
          </div>
        )}
        {config.code.promptSuggestions && envSel && (
          <div className="cd-suggest" role="list" aria-label={t('code.new.suggestionsAria')}>
            {SUGGESTION_KEYS.map((k) => { const s = t(k); return <button key={k} type="button" role="listitem" className="cd-suggest-chip" onClick={() => comp.current?.setText(s)}>{s}</button> })}
          </div>
        )}
        {!envSel && <p className="cd-new-hint">{t('code.new.pickFolderHint')}</p>}
      </div>
      <div className="cd-composer-dock">
        <Composer
          ref={comp}
          variant="new"
          config={config}
          models={p.models}
          providerId={providerId}
          model={model}
          effort={effort}
          permissionMode={perm}
          onModel={(pid, m) => { setProviderId(pid); setModel(m) }}
          onEffort={setEffort}
          onPermission={setPerm}
          onRequestModels={p.onRequestModels}
          planMode={plan}
          onTogglePlan={() => setPlan((v) => !v)}
          running={false}
          onSend={(t, a) => send(t, a)}
          onStop={() => undefined}
          commands={commands}
          skills={p.skills}
          onSkill={(name, args, atts) => {
            if (!p.env) {
              toast({ title: t('code.new.chooseEnvFirstTitle'), body: t('code.new.chooseEnvFirstBody'), kind: 'info', duration: 2500 })
              return
            }
            send('/' + name + (args ? ' ' + args : ''), atts || [], 'cmd:skill:' + name + ':' + uid())
          }}
          onOpenSettings={p.onOpenSettings}
          placeholder={t('code.new.placeholder')}
          disabled={!envSel}
          disabledReason={t('code.new.disabledReason')}
          autoFocus
          footerLeft={
            <>
              <EnvPicker envs={envs} env={p.env} onPick={p.onEnv} placement="top-start" sshHosts={config.code.sshHosts} />
              <Tooltip label={isRepo === false ? t('code.new.notGitRepo') : t('code.new.worktreeTooltip')} side="top">
                <span className="cd-wt">
                  <Checkbox checked={worktree} onChange={setWorktree} disabled={!envSel || isRepo !== true} label={t('code.new.worktree')} />
                </span>
              </Tooltip>
            </>
          }
        />
      </div>
    </div>
  )
}

export { Check }
