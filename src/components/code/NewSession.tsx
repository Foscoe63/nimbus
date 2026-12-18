import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Cloud, Laptop, PanelRight, Check, Server } from 'lucide-react'
import { Checkbox, IconButton, Menu, toast, Tooltip, type MenuItem } from '../common'
import { api, uid } from '../../lib/api'
import type { AppConfig, Attachment, Conversation, Effort, PermissionMode, SkillInfo, SshHostConfig } from '../../lib/types'
import { accelFor } from '../../../shared/shortcuts'
import { Composer, type ComposerHandle } from './Composer'
import { SLASH_META, type SlashCommand } from './slash'
import { startSession } from './useAgentRun'
import { FEEDBACK_URL, basename, coworkDirFor, dirname, isSshCwd, sshCwdFor, sshHostOf, titleFromPrompt } from './util'
import { runModCommand, useModsInfo } from '../mods/store'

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

const SUGGESTIONS = [
  'Explain how this project is organized',
  'Find and fix bugs in the most recently changed files',
  'Write tests for the main untested module',
  'Review my uncommitted changes',
  'Summarize the last 10 commits'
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
  const items: MenuItem[] = [
    ...envs.map((e) => ({ id: e.cwd, label: e.name, icon: <Laptop size={15} />, checked: e.cwd === env, description: undefined, onSelect: () => onPick(e.cwd) })),
    ...(sshHosts.length ? [
      { id: 'ssh-h', type: 'header' as const, label: 'SSH environments' },
      ...sshHosts.map((h) => ({ id: 'ssh:' + h.id, label: h.name || h.host, icon: <Server size={15} />, checked: isSshCwd(env) && sshHostOf(env) === h.host, description: h.host, onSelect: () => onPick(sshCwdFor(h)) }))
    ] : []),
    { id: 'sep', type: 'separator' as const },
    { id: 'choose', label: 'Choose environment…', alwaysShow: true, onSelect: () => { void api.pickFolder().then((f) => { if (f) onPick(f) }) } }
  ]
  const cur = envs.find((e) => e.cwd === env)
  const sshName = isSshCwd(env) ? (sshHosts.find((h) => h.host === sshHostOf(env))?.name || sshHostOf(env)) : ''
  return (
    <Menu
      searchable
      searchPlaceholder="Search environments"
      emptyText="No matching environments"
      placement={placement}
      minWidth={big ? 320 : 280}
      items={items}
      trigger={(t) => (
        <button type="button" className={big ? 'cd-env-big' : 'cd-chip-btn is-env'} {...t} title={env || 'Choose environment'}>
          {isSshCwd(env) ? <Server size={big ? 16 : 13} /> : <Laptop size={big ? 16 : 13} />}
          <span className="nb-truncate">{sshName || cur?.name || (env ? basename(env) : 'Choose environment')}</span>
          {isSshCwd(env) && <span className="cd-badge-ssh">SSH</span>}
          <ChevronDown size={big ? 14 : 12} className="cd-pill-chev" />
        </button>
      )}
    />
  )
}

export function NewSession(p: NewSessionProps) {
  const { config } = p
  const comp = useRef<ComposerHandle>(null)
  const [providerId, setProviderId] = useState(config.defaults.providerId || config.defaultProviderId)
  const [model, setModel] = useState(config.defaults.model || config.providers[config.defaults.providerId]?.model || '')
  const [effort, setEffort] = useState<Effort>(config.defaults.effort)
  const [perm, setPerm] = useState<PermissionMode>(config.defaults.permissionMode)
  const [worktree, setWorktree] = useState(false)
  const [sandbox, setSandbox] = useState(false)
  const [plan, setPlan] = useState(false)
  const [isRepo, setIsRepo] = useState<boolean | null>(null)


  useEffect(() => {
    if (p.initialPrompt?.text) comp.current?.setText(p.initialPrompt.text)
  }, [p.initialPrompt?.n]) // eslint-disable-line react-hooks/exhaustive-deps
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
    const prompt = text || (atts.length ? 'See the attached files.' : '')
    const useWt = worktree && isRepo === true && !sandbox && !isSshCwd(p.env)
    const created = p.onCreateSession({ cwd: p.env, title: titleFromPrompt(prompt), worktree: useWt, prompt })
    const base: Conversation = {
      ...created, mode: 'code', cwd: p.env, providerId, model, effort, permissionMode: perm, worktree: useWt,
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
  const run = (n: string, f: (a: string) => void): SlashCommand => {
    const m = SLASH_META.find((x) => x.name === n)!
    return { ...m, run: f }
  }
  const commands: SlashCommand[] = [
    run('mcp', () => p.onOpenSettings('plugins')),
    run('plugin', () => p.onOpenSettings('plugins')),
    run('feedback', () => void api.openExternal(FEEDBACK_URL)),
    run('model', () => comp.current?.openMenu('model')),
    run('effort', (a) => { const e = a.trim().toLowerCase(); if (e === 'low' || e === 'medium' || e === 'high') setEffort(e); else comp.current?.openMenu('model') }),
    run('fast', () => setEffort(effort === 'low' ? 'medium' : 'low')),
    run('focus', () => p.onToggleFocus()),
    run('plan', () => setPlan((v) => !v)),
    // Session-only commands: make it clear they need an open session instead of sending '/clear' to the model.
    ...(['btw', 'ultrareview', 'rewind', 'fork', 'subtask', 'compact', 'clear'] as const).map((n) => run(n, () => toast({ title: '/' + n + ' needs an open session', body: 'Start a session first, then run /' + n + ' from its composer.', kind: 'info', duration: 3000 }))),
    // Mod commands (e.g. /mods) — same list as in a session; results toast here since there is no transcript yet.
    ...modInfo.commands.map((c): SlashCommand => ({
      name: c.name,
      description: c.description || 'Mod command',
      arg: c.argumentHint ? c.argumentHint : undefined,
      mod: true,
      run: (a: string) => {
        void runModCommand(c.plugin, c.name, a).then((r) => {
          if (r.text.trim()) toast({ title: '/' + c.name, body: r.text, kind: 'info', duration: 8000 })
        })
      }
    }))
  ]

  const envSel = !!p.env
  return (
    <div className="cd-new">
      <header className="cd-header">
        <span className="cd-header-title">New session</span>
        <div className="cd-header-spacer" />
        {!p.panelOpen && <IconButton label="Show side panel" shortcut={accelFor('toggle-side-panel', config.desktop.shortcuts)} icon={<PanelRight size={16} />} onClick={p.onTogglePanel} />}
      </header>
      <div className="cd-new-center">
        <div className="cd-new-glyph" aria-hidden><Cloud size={34} strokeWidth={1.6} /></div>
        <h1 className="cd-new-title">What are we working on?</h1>
        <EnvPicker envs={envs} env={p.env} onPick={p.onEnv} big sshHosts={config.code.sshHosts} />
        {p.env && <div className="cd-new-path" title={p.env}>{p.env}</div>}
        {envSel && (
          <div className="cd-cowork-check">
            <Checkbox checked={sandbox} onChange={setSandbox} label="Sandbox workspace (Cowork)" />
            <p>Runs in an isolated copy with its own home folder; review and apply changes when done.</p>
          </div>
        )}
        {config.code.promptSuggestions && envSel && (
          <div className="cd-suggest" role="list" aria-label="Prompt suggestions">
            {SUGGESTIONS.map((s) => <button key={s} type="button" role="listitem" className="cd-suggest-chip" onClick={() => comp.current?.setText(s)}>{s}</button>)}
          </div>
        )}
        {!envSel && <p className="cd-new-hint">Pick the folder Nimbus should work in. Files, commands and git all run there.</p>}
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
          onSkill={(name, args) => send('/' + name + (args ? ' ' + args : ''), [], 'cmd:skill:' + name + ':' + uid())}
          onOpenSettings={p.onOpenSettings}
          placeholder="Describe a task or ask a question"
          disabled={!envSel}
          disabledReason="Choose an environment to start"
          autoFocus
          footerLeft={
            <>
              <EnvPicker envs={envs} env={p.env} onPick={p.onEnv} placement="top-start" sshHosts={config.code.sshHosts} />
              <Tooltip label={isRepo === false ? 'This folder is not a git repository' : 'Work in an isolated git worktree on a new branch'} side="top">
                <span className="cd-wt">
                  <Checkbox checked={worktree} onChange={setWorktree} disabled={!envSel || isRepo !== true} label="Worktree" />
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
