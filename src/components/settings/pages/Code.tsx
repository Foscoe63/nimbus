import { useEffect, useState } from 'react'
import { Plus, Server, Trash2, TriangleAlert, X } from 'lucide-react'
import { Badge, Button, ConfirmDialog, IconButton, LocalOnlyBadge, Modal, Section, Segmented, Select, TextField, Toggle, toast } from '../../common'
import { api, uid } from '../../../lib/api'
import type { AppConfig, HookConfig, SshHostConfig } from '../../../lib/types'
import { DText, Dot, Mono, NumberField, Notice, SRow, errMsg, type PageCtx } from '../kit'
import { AllowedSitesModal, TrustedFoldersModal, siteSummary } from '../managers'
import { COOKIE_OPTIONS } from './Capabilities'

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
    if (!n) e.name = 'Give the host a name'
    const h = host.trim()
    if (!h) e.host = 'Enter the SSH host, like me@build-server.local'
    else if (/\s/.test(h) || /\//.test(h) || !/^[^@\s/]+@[^@\s/]+(:\d+)?$|^[a-z0-9.-]+(:\d+)?$/i.test(h)) e.host = 'Use user@host (a :port at the end is fine)'
    if (Object.keys(e).length) { setErrors(e); return }
    onSave({ id: initial?.id ?? 'ssh-' + uid(), name: n, host: h, remoteDir: remoteDir.trim() || undefined })
  }

  return (
    <Modal open={open} onClose={onClose} title={initial ? 'Edit SSH host' : 'Add SSH host'} width={540} bodyScroll>
      <div className="st-form">
        <TextField data-autofocus label="Name" value={name} onValueChange={setName} placeholder="e.g. Build server" error={errors.name} />
        <TextField label="Host" mono value={host} onValueChange={setHost} placeholder="me@build-server.local" error={errors.host} hint="Passed to ssh. Add your key to ~/.ssh or ssh-agent as usual." />
        <TextField label="Remote directory (optional)" mono value={remoteDir} onValueChange={setRemoteDir} placeholder="Default working folder on that host" />
        <div className="st-mgr-foot">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit}>{initial ? 'Save' : 'Add host'}</Button>
        </div>
      </div>
    </Modal>
  )
}

interface TestState { busy: boolean; ok?: boolean; msg?: string }

function SshHostsSection({ ctx }: { ctx: PageCtx }) {
  const hosts = ctx.config.code.sshHosts ?? []
  const [editor, setEditor] = useState<{ open: boolean; host: SshHostConfig | null }>({ open: false, host: null })
  const [removing, setRemoving] = useState<SshHostConfig | null>(null)
  const [tests, setTests] = useState<Record<string, TestState>>({})

  const save = (h: SshHostConfig) => {
    const exists = hosts.some((x) => x.id === h.id)
    ctx.patch('code.sshHosts', exists ? hosts.map((x) => (x.id === h.id ? h : x)) : [...hosts, h])
    setEditor({ open: false, host: null })
    toast({ title: exists ? 'SSH host updated' : 'SSH host added', body: h.name + ' · ' + h.host, kind: 'success' })
  }
  const test = async (h: SshHostConfig) => {
    setTests((t) => ({ ...t, [h.id]: { busy: true } }))
    try {
      const r = await api.sshTest(h.host)
      setTests((t) => ({ ...t, [h.id]: r.ok ? { busy: false, ok: true, msg: 'Connected' } : { busy: false, ok: false, msg: r.error || 'Connection failed' } }))
    } catch (e) {
      setTests((t) => ({ ...t, [h.id]: { busy: false, ok: false, msg: errMsg(e) } }))
    }
  }

  return (
    <Section
      title="SSH hosts"
      description="Sessions on an SSH environment run tools over SSH on that host instead of this Mac."
      action={<Button size="sm" icon={<Plus size={13} />} onClick={() => setEditor({ open: true, host: null })}>Add host</Button>}
    >
      <SRow title="Environments" kw="remote ssh hosts server environments" description="Pick one of these hosts when you start a session, and Nimbus works in a folder there.">
        {hosts.length === 0 ? (
          <div className="st-hint">No SSH hosts yet. Add one to run Code sessions on another machine you can reach over SSH.</div>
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
                  <Button size="sm" loading={ts?.busy} onClick={() => void test(h)}>Test</Button>
                  <Button size="sm" onClick={() => setEditor({ open: true, host: h })}>Edit</Button>
                  <IconButton label={'Remove ' + h.name} icon={<Trash2 size={15} />} danger onClick={() => setRemoving(h)} />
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
        title={'Remove ' + (removing?.name ?? 'host') + '?'}
        description="Nimbus forgets this SSH host. Nothing on the remote machine is touched."
        confirmLabel="Remove"
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) ctx.patch('code.sshHosts', hosts.filter((x) => x.id !== removing.id)); setRemoving(null) }}
      />
    </Section>
  )
}

/* ---------------------------------- hooks --------------------------------- */

function HooksSection({ ctx }: { ctx: PageCtx }) {
  const hooks = ctx.config.code.hooks ?? []
  const [event, setEvent] = useState<HookConfig['event']>('PostToolUse')
  const [matcher, setMatcher] = useState('')
  const [command, setCommand] = useState('')
  const [err, setErr] = useState('')

  const add = () => {
    const cmd = command.trim()
    if (!cmd) { setErr('Enter the command to run'); return }
    const hook: HookConfig = { event, matcher: matcher.trim() || undefined, command: cmd }
    ctx.patch('code.hooks', [...hooks, hook])
    setCommand('')
    setErr('')
  }
  const remove = (i: number) => ctx.patch('code.hooks', hooks.filter((_, j) => j !== i))

  return (
    <Section title="Hooks" description="Commands Nimbus runs at lifecycle events, like after a tool finishes. Matcher is a regular expression matched against the tool or agent name.">
      {hooks.length === 0 ? (
        <div className="st-hint">No hooks yet.</div>
      ) : (
        <ul className="st-ssh-list">
          {hooks.map((h, i) => (
            <li key={i} className="st-ssh-row">
              <Badge>{h.event}</Badge>
              <div className="st-mgr-text">
                <div className="st-hook-cmd"><Mono>{h.command}</Mono></div>
                {h.matcher && <div className="st-mgr-sub">when <Mono>{h.matcher}</Mono> matches</div>}
              </div>
              <IconButton label="Remove hook" icon={<X size={15} />} danger onClick={() => remove(i)} />
            </li>
          ))}
        </ul>
      )}
      <div className="st-hooks-add">
        <Select<HookConfig['event']> searchable width="100%" value={event} aria-label="Hook event" options={HOOK_EVENTS.map((e) => ({ value: e, label: e }))} onChange={setEvent} />
        <TextField value={matcher} placeholder="matcher (optional)" aria-label="Hook matcher" mono onValueChange={setMatcher} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
        <TextField value={command} placeholder="command, e.g. git diff --check" aria-label="Hook command" mono error={err || undefined} onValueChange={(v) => { setCommand(v); setErr('') }} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
        <Button variant="primary" icon={<Plus size={14} />} disabled={!command.trim()} onClick={add}>Add</Button>
      </div>
    </Section>
  )
}

/* ----------------------------------- page ---------------------------------- */

const BUILTIN_OUTPUT_STYLES = [{ value: 'default', label: 'Default' }, { value: 'concise', label: 'Concise' }, { value: 'explanatory', label: 'Explanatory' }, { value: 'learning', label: 'Learning' }]

export function CodePage({ ctx }: { ctx: PageCtx }) {
  const { config } = ctx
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
        toast({ title: 'No Claude configs found', body: 'No Claude Desktop or Claude Code config found on this Mac.' })
      } else {
        toast({
          title: 'Imported ' + pl(r.mcpServers, 'MCP server') + ' and ' + pl(r.hooks, 'hook'),
          body: pl(r.skills, 'skill') + ' and ' + pl(r.agents, 'agent') + ' discovered',
          kind: r.mcpServers || r.hooks ? 'success' : 'info'
        })
      }
    } catch (e) {
      toast({ title: 'Import failed', body: errMsg(e), kind: 'error' })
    } finally {
      setImporting(false)
    }
  }
  const tg = (k: keyof Code) => (v: boolean) => ctx.patch('code.' + k, v)
  const tc = (k: keyof AppConfig['capabilities']) => (v: boolean) => ctx.patch('capabilities.' + k, v)
  const L = <LocalOnlyBadge />

  return (
    <>
      <Section title="Your setup">
        <SRow title="Personal instructions" badge={L} description="Applies to all your projects." control={<Button onClick={() => ctx.goto('your-nimbus')}>Edit</Button>} />
        <SRow title="Auto memory" badge={L} description="Nimbus saves and uses notes. Applies to all your projects." control={<Toggle checked={c.autoMemory} label="Auto memory" onChange={tg('autoMemory')} />} />
        <SRow title="Project memory" badge={L} kw="agents.md claude.md instructions hierarchy" description="Load AGENTS.md / CLAUDE.md instructions from the project." control={<Toggle checked={c.projectMemory} label="Project memory" onChange={tg('projectMemory')} />} />
        <SRow title="Auto-best model" badge={L} kw="strongest model automatic pick" description="Pick the strongest available model when a session has none chosen." control={<Toggle checked={c.autoBestModel} label="Auto-best model" onChange={tg('autoBestModel')} />} />
        <SRow title="Auto-approve borderline calls" badge={L} kw="classifier auto mode approval" description="Let a classifier approve borderline Auto-mode calls instead of asking you each time." control={<Toggle checked={c.autoClassifier} label="Auto-approve borderline calls" onChange={tg('autoClassifier')} />} />
        <SRow
          title="Output style"
          description="How Nimbus structures its responses in new Code sessions."
          control={
            <Select<Code['outputStyle']> width={190} value={c.outputStyle} aria-label="Output style" onChange={(v) => ctx.patch('code.outputStyle', v)}
              options={outputStyleOptions} />
          }
        />
        <SRow
          title="Code Mode (experimental)"
          kw="javascript orchestration runcode experimental"
          description="Lets the agent write JavaScript that calls its tools (RunCode). It runs with your permissions outside the Bash sandbox; enable only when you trust the task."
          control={<Toggle checked={Boolean(c.codeMode)} label="Code Mode" onChange={(v) => ctx.patch('code.codeMode', v)} />}
        />
        <SRow
          title="Settings file"
          badge={L}
          kw="config json nimbus-config.json"
          description="Your Nimbus settings on this computer are saved in nimbus-config.json inside the data folder."
          control={<Button onClick={() => void api.revealDataFolder()}>Open config file</Button>}
        />
      </Section>

      <Section title="Import from Claude">
        <SRow
          title="MCP servers and hooks"
          kw="import claude merge migrate claude desktop claude code configs"
          description="Bring in MCP servers and hooks from Claude Desktop and Claude Code configs. Skills and agents under ~/.claude are discovered automatically."
          control={<Button loading={importing} onClick={() => setAskImport(true)}>Import…</Button>}
        >
          <div className="st-import-sources">
            <span className="st-faint">Checked:</span>
            <Mono>~/.claude/settings.json</Mono>
            <Mono>~/.claude.json</Mono>
            <Mono>~/Library/Application Support/Claude/claude_desktop_config.json</Mono>
          </div>
        </SRow>
      </Section>

      <Section title="Code sessions">
        <SRow title="Branch prefix" description="Added to the start of every branch name Nimbus creates." control={<DText className="st-w-190" value={c.branchPrefix} placeholder="nimbus" aria-label="Branch prefix" onCommit={(v) => ctx.patch('code.branchPrefix', v.trim().replace(/[\s~^:?*[\\]+/g, '-').replace(/\/+$/, ''))} />} />
        <SRow title="Label sessions by status" description="Nimbus marks each session as blocked, ready for review, or done." control={<Toggle checked={c.labelSessions} label="Label sessions by status" onChange={tg('labelSessions')} />} />
        <SRow
          title="Default transcript view"
          description="How much detail new sessions show."
          control={
            <Segmented<Code['defaultTranscriptView']> aria-label="Default transcript view" value={c.defaultTranscriptView} onChange={(v) => ctx.patch('code.defaultTranscriptView', v)}
              options={[{ value: 'normal', label: 'Normal' }, { value: 'focus', label: 'Focus' }, { value: 'thinking', label: 'Thinking' }, { value: 'verbose', label: 'Verbose' }]} />
          }
        />
        <SRow title="Code theme and font" description="Change how code looks in files, diffs, and the terminal." control={<Button onClick={() => ctx.goto('appearance')}>Open Appearance</Button>} />
        <SRow title="Dynamic workflows" badge={L} description="Let Nimbus run several agents at once on complex tasks. Uses your model faster." control={<Toggle checked={c.dynamicWorkflows} label="Dynamic workflows" onChange={tg('dynamicWorkflows')} />} />
        <SRow title="Prompt suggestions" badge={L} description="Suggest a next prompt after Nimbus replies. Applies to new sessions. Suggestions stay hidden while the summary and next steps are showing." control={<Toggle checked={c.promptSuggestions} label="Prompt suggestions" onChange={tg('promptSuggestions')} />} />
        <SRow title="Summary and next steps" badge={L} description="Show a short summary and suggested next steps after Nimbus finishes. Applies to new sessions." control={<Toggle checked={c.summaryAndNextSteps} label="Summary and next steps" onChange={tg('summaryAndNextSteps')} />} />
        <SRow
          title="When you ask for an unrelated task"
          badge={L}
          description="What happens when you ask for something the session isn't working on."
          control={
            <Select<Code['unrelatedTask']> width={190} value={c.unrelatedTask} aria-label="Unrelated task" onChange={(v) => ctx.patch('code.unrelatedTask', v)}
              options={[{ value: 'ask', label: 'Ask me' }, { value: 'ignore', label: 'Ignore' }, { value: 'new-chat', label: 'Start a new chat' }]} />
          }
        />
        <SRow
          title="Max agent steps"
          kw="loop limit iterations tool calls"
          description="The most tool-using turns Nimbus takes before stopping and handing back to you."
          control={<NumberField value={c.maxAgentSteps} min={1} max={500} onCommit={(n) => ctx.patch('code.maxAgentSteps', n)} />}
        />
      </Section>

      <Section title="Pull requests">
        <SRow title="Draft pull-request text" kw="gh github pr" description="When Nimbus proposes code changes, it finishes with a ready-to-paste pull request title and description. You open the PR yourself." control={<Toggle checked={c.autoPRs} label="Draft pull-request text" onChange={tg('autoPRs')} />} />
        <SRow indent={1} disabled={!c.autoPRs} title="Prefix as draft" description="Prefixes the suggested pull-request title with [Draft]." control={<Toggle checked={c.prAsDraft} disabled={!c.autoPRs} label="Prefix as draft" onChange={tg('prAsDraft')} />} />
      </Section>

      <Section title={<span className="st-title-badge">Tools Nimbus can use {L}</span>}>
        <SRow title="File tools" kw="read write edit" description="Read, search and edit files." control={<Toggle checked={caps.fileTools} label="File tools" onChange={tc('fileTools')} />} />
        <SRow title="Shell tool" kw="terminal bash" description="Run commands in a terminal." control={<Toggle checked={caps.shellTool} label="Shell tool" onChange={tc('shellTool')} />} />
        <SRow title="Browser tools" kw="web fetch internet" description="Let Nimbus fetch pages, browse the web, and check its changes in a built-in browser." control={<Toggle checked={caps.browserTools} label="Browser tools" onChange={tc('browserTools')} />} />
        <SRow title="iOS Simulator" kw="simulator ios iphone simctl device" description="Let Nimbus run and test your app in the iOS Simulator. Nimbus asks before using each device." control={<Toggle checked={caps.iosSimulator} label="iOS Simulator" onChange={tc('iosSimulator')} />} />
        <SRow indent={1} disabled={!caps.browserTools} title="Auto-open files Nimbus writes" description="HTML, images, PDFs, and videos Nimbus writes open in the built-in browser." control={<Toggle checked={caps.autoOpenFiles} disabled={!caps.browserTools} label="Auto-open files" onChange={tc('autoOpenFiles')} />} />
        <SRow indent={1} disabled={!caps.browserTools} title="Keep cookies" description="Browser tabs keep cookies and logins across restarts. Per session gives each Code session its own copy." control={<Select width={180} value={caps.keepCookies} disabled={!caps.browserTools} aria-label="Keep cookies" options={COOKIE_OPTIONS} onChange={(v) => ctx.patch('capabilities.keepCookies', v)} />} />
        <SRow indent={1} disabled={!caps.browserTools} title="Allowed sites" description={siteSummary(caps.allowedSites)} control={<Button disabled={!caps.browserTools} onClick={() => setSites(true)}>Manage</Button>} />
      </Section>

      <Section title={<span className="st-title-badge">Local development {L}</span>}>
        <SRow
          title="Allow bypass permissions mode"
          kw="dangerous skip permission checks"
          description="Lets sessions use Bypass permissions, where Nimbus skips all permission checks. That's risky: it can lead to data loss or system damage, for example through prompt injection."
          control={<Toggle checked={c.bypassPermissions} label="Allow bypass permissions mode" onChange={(v) => (v ? setAskBypass(true) : ctx.patch('code.bypassPermissions', false))} />}
        >
          {c.bypassPermissions && (
            <Notice tone="danger" icon={<TriangleAlert size={18} />}>
              Bypass permissions is available. Nimbus can run any command and change any file the session can reach without asking. Only use it in a throwaway folder or a virtual machine.
            </Notice>
          )}
        </SRow>
        <SRow
          title="Archive inactive sessions"
          description="Archive sessions after a stretch with no activity. Running sessions are never archived."
          control={
            <Select<Code['archiveInactive']> width={190} value={c.archiveInactive} aria-label="Archive inactive sessions" onChange={(v) => ctx.patch('code.archiveInactive', v)}
              options={[{ value: 'never', label: 'Never' }, { value: '7d', label: 'After 7 days' }, { value: '30d', label: 'After 30 days' }]} />
          }
        />
        <SRow
          title="Worktree location"
          description="Where Git worktrees are stored on this computer."
          control={
            <Select<Code['worktreeLocation']> width={190} value={c.worktreeLocation} aria-label="Worktree location" onChange={(v) => ctx.patch('code.worktreeLocation', v)}
              options={[{ value: 'inside', label: 'Inside project' }, { value: 'home', label: 'Home folder' }]} />
          }
        />
        <SRow
          title="Sandbox"
          kw="seatbelt sandbox writes network dangerouslyDisableSandbox isolated"
          description="Run shell commands in a macOS Seatbelt sandbox. Sandbox confines writes to the workspace and temp folders; Strict also blocks network access. A command that needs to escape the sandbox asks with dangerouslyDisableSandbox, and Nimbus asks you for approval first."
          control={
            <Select<Code['sandbox']> width={210} value={c.sandbox} aria-label="Sandbox" onChange={(v) => ctx.patch('code.sandbox', v)}
              options={[{ value: 'off', label: 'Off' }, { value: 'sandbox', label: 'Sandbox' }, { value: 'strict', label: 'Strict' }]} />
          }
        />
        <SRow
          title="Trusted folders"
          description={c.trustedFolders.length ? c.trustedFolders.length + (c.trustedFolders.length === 1 ? ' folder' : ' folders') + ' Nimbus can use without asking in Auto mode.' : 'Folders Nimbus can use without asking in Auto mode.'}
          control={<Button onClick={() => setTrusted(true)}>Manage</Button>}
        />
        <SRow
          title="Buddy webhook"
          kw="webhook desk device notifier events post"
          description="POST session events (started/finished/needs input) to this URL — for desk devices/notifiers. Empty = off."
          control={<DText className="st-w-260" mono value={c.buddyWebhook} placeholder="https://…" aria-label="Buddy webhook" onCommit={(v) => ctx.patch('code.buddyWebhook', v.trim())} />}
        />
      </Section>

      <SshHostsSection ctx={ctx} />

      <Section title="Sleep">
        <SRow title="Keep computer awake while Nimbus works" badge={L} description="Stop your computer from sleeping while a Code session runs. Closing the lid still puts it to sleep." control={<Toggle checked={c.keepAwake} label="Keep computer awake" onChange={tg('keepAwake')} />} />
        <SRow indent={1} disabled={!c.keepAwake} title="Keep awake on battery power" control={<Toggle checked={c.keepAwakeOnBattery} disabled={!c.keepAwake} label="Keep awake on battery power" onChange={tg('keepAwakeOnBattery')} />} />
      </Section>

      <HooksSection ctx={ctx} />

      <TrustedFoldersModal open={trusted} onClose={() => setTrusted(false)} ctx={ctx} />
      <AllowedSitesModal open={sites} onClose={() => setSites(false)} ctx={ctx} />
      <ConfirmDialog
        open={askImport}
        title="Import from Claude?"
        description="Import MCP servers and hooks from your Claude configs? Existing entries are kept; duplicates are skipped."
        confirmLabel="Import"
        onCancel={() => setAskImport(false)}
        onConfirm={() => { if (!importing) void doImport() }}
      />
      <ConfirmDialog
        open={askBypass}
        danger
        title="Allow bypass permissions mode?"
        description="In this mode Nimbus can run commands and change files without asking. A mistake or a malicious web page could delete data. You can turn it off any time."
        confirmLabel="Allow"
        onCancel={() => setAskBypass(false)}
        onConfirm={() => { ctx.patch('code.bypassPermissions', true); setAskBypass(false) }}
      />
    </>
  )
}
