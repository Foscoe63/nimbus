import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowUpRight, Bot, CalendarDays, ChevronDown, Copy, Ellipsis, FileText, FolderOpen, Globe, HardDrive, LayoutGrid, ListFilter, Mail, Plug, Plus, Puzzle, RotateCw, Sheet, Sparkles, Trash2, Pencil, Power, Upload } from 'lucide-react'
import {
  Badge, Button, ConfirmDialog, EmptyState, IconButton, Menu, Modal, SearchInput, Segmented, Select, Spinner, TextArea, TextField, Toggle, toast,
  type MenuItem
} from '../../common'
import { api, uid } from '../../../lib/api'
import { canonicalDisabled } from '../../../lib/skillProfiles'
import { MCP_PRESETS, presetToConfig } from '../../../lib/mcpPresets'
import type { AgentDef, Conversation, McpServerConfig, McpServerState, PluginInfo, SkillInfo } from '../../../lib/types'
import { DText, Dot, Link, Mono, Notice, basename, errMsg, matches, type PageCtx } from '../kit'
import { getT } from '../../../lib/i18n'
import { useT } from '../../../lib/i18n/useT'
import { onPluginCheck, takePluginCheck } from '../../../lib/pluginCommand'
import { PluginMigrateModal } from '../PluginMigrateModal'

type Kind = 'all' | 'connectors' | 'skills' | 'agents'
type Sort = 'name' | 'name-desc' | 'status'

const MCP_HOME = 'https://modelcontextprotocol.io/'

/* --------------------------- argument / env parsing ------------------------- */

export function parseArgs(text: string): string[] {
  const t = text.trim()
  if (!t) return []
  if (t.includes('\n')) return t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(t))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

export function parseEnv(text: string): { env: Record<string, string>; error?: string } {
  const env: Record<string, string> = {}
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim()
    if (!l || l.startsWith('#')) continue
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l)
    if (!m) return { env, error: getT()('plugins.validation.lineKV', { line: i + 1 }) }
    env[m[1]] = m[2]
  }
  return { env }
}

/** HTTP headers: names allow hyphens (X-Api-Key) unlike env vars. Same KEY=VALUE-per-line shape. */
export function parseHeaders(text: string): { headers: Record<string, string>; error?: string } {
  const headers: Record<string, string> = {}
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim()
    if (!l || l.startsWith('#')) continue
    const m = /^([A-Za-z0-9][A-Za-z0-9_-]*)=(.*)$/.exec(l)
    if (!m) return { headers, error: getT()('plugins.validation.lineKV', { line: i + 1 }) }
    headers[m[1]] = m[2].trim()
  }
  return { headers }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server'
const clean = (s: McpServerConfig): McpServerConfig => ({ id: s.id, name: s.name, command: s.command ?? '', args: s.args ?? [], env: s.env ?? {}, cwd: s.cwd || undefined, enabled: s.enabled, url: s.url || undefined, headers: s.headers && Object.keys(s.headers).length ? s.headers : undefined, transport: s.transport, sandbox: !s.url && (!s.transport || s.transport === 'stdio') ? s.sandbox : undefined })

const EXAMPLES: { label: string; name: string; command: string; args: string }[] = [
  { label: 'Filesystem', name: 'Filesystem', command: 'npx', args: '-y\n@modelcontextprotocol/server-filesystem\n~/' },
  { label: 'Memory', name: 'Memory', command: 'npx', args: '-y\n@modelcontextprotocol/server-memory' },
  { label: 'Fetch', name: 'Fetch', command: 'uvx', args: 'mcp-server-fetch' }
]

/* ------------------------------ add / edit modal ---------------------------- */

function McpModal({ open, initial, existing, onClose, onSave }: {
  open: boolean
  initial: McpServerConfig | null
  existing: McpServerConfig[]
  onClose(): void
  onSave(s: McpServerConfig): void
}) {
  const tr = useT()
  type Transport = 'stdio' | 'http' | 'sse'
  const [name, setName] = useState('')
  const [transport, setTransport] = useState<Transport>('stdio')
  const [sandbox, setSandbox] = useState(false)
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [env, setEnv] = useState('')
  const [cwd, setCwd] = useState('')
  const [url, setUrl] = useState('')
  const [headersText, setHeadersText] = useState('')
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [tried, setTried] = useState(false)

  const kvText = (rec?: Record<string, string>) => Object.entries(rec ?? {}).map(([k, v]) => k + '=' + v).join('\n')

  useEffect(() => {
    if (!open) return
    setName(initial?.name ?? '')
    setTransport(initial?.transport ?? (initial?.url ? 'http' : 'stdio'))
    setSandbox(!!initial?.sandbox)
    setCommand(initial?.command ?? '')
    setArgs((initial?.args ?? []).join('\n'))
    setEnv(kvText(initial?.env))
    setCwd(initial?.cwd ?? '')
    setUrl(initial?.url ?? '')
    setHeadersText(kvText(initial?.headers))
    setTouched({})
    setTried(false)
  }, [open, initial])

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {}
    const n = name.trim()
    if (!n) e.name = tr('plugins.mcp.nameRequired')
    else if (existing.some((x) => x.id !== initial?.id && x.name.trim().toLowerCase() === n.toLowerCase())) e.name = tr('plugins.mcp.nameExists')
    if (transport === 'stdio') {
      const cmd = command.trim()
      if (!cmd) e.command = tr('plugins.mcp.commandRequired')
      else if (/[\r\n]/.test(cmd)) e.command = tr('plugins.mcp.commandSingleLine')
      const pe = parseEnv(env)
      if (pe.error) e.env = pe.error
    } else {
      const u = url.trim()
      if (!u) e.url = tr('plugins.mcp.urlRequired')
      else {
        let ok = false
        try { const parsed = new URL(u); ok = parsed.protocol === 'http:' || parsed.protocol === 'https:' } catch { ok = false }
        if (!ok) e.url = tr('plugins.mcp.urlInvalid')
      }
      const ph = parseHeaders(headersText)
      if (ph.error) e.headers = ph.error
    }
    return e
  }
  const errors = validate()
  const valid = Object.keys(errors).length === 0
  const showErr = (key: string): string | undefined => {
    const msg = errors[key]
    if (!msg) return undefined
    const filled = key === 'url' ? !!url.trim() : key === 'command' ? !!command.trim() : key === 'headers' ? !!headersText.trim() : key === 'env' ? !!env.trim() : !!name.trim()
    return tried || touched[key] || filled ? msg : undefined
  }
  const blur = (key: string) => () => setTouched((t) => ({ ...t, [key]: true }))

  const submit = () => {
    setTried(true)
    if (!valid) return
    const n = name.trim()
    const id = initial?.id ?? slug(n) + '-' + uid().slice(-4)
    const enabled = initial?.enabled ?? true
    if (transport === 'stdio') {
      const pe = parseEnv(env)
      onSave({ id, name: n, command: command.trim(), args: parseArgs(args), env: pe.env, cwd: cwd.trim() || undefined, enabled, transport: 'stdio', sandbox: sandbox || undefined, url: undefined, headers: undefined })
    } else {
      const ph = parseHeaders(headersText)
      const hdrs = Object.keys(ph.headers).length ? ph.headers : undefined
      onSave({ id, name: n, command: '', args: [], env: {}, cwd: undefined, enabled, transport, url: url.trim(), headers: hdrs })
    }
  }

  // A preset arrives with a fresh, not-yet-saved id, so it is an Add rather than an Edit even though initial prefills the form.
  const editing = !!initial && existing.some((x) => x.id === initial.id)
  const parsedArgs = parseArgs(args)
  const remote = transport !== 'stdio'
  return (
    <Modal open={open} onClose={onClose} title={editing ? tr('plugins.mcp.editTitle') : tr('plugins.mcp.addTitle')} width={600} bodyScroll>
      <div className="st-form">
        {!initial && (
          <div className="st-examples">
            <span className="st-faint">{tr('plugins.mcp.startExample')}</span>
            {EXAMPLES.map((x) => (
              <button key={x.label} type="button" className="st-chip" onClick={() => { setName(x.name); setTransport('stdio'); setCommand(x.command); setArgs(x.args); setTried(false) }}>{x.label}</button>
            ))}
          </div>
        )}
        <TextField data-autofocus label={tr('plugins.mcp.name')} value={name} onValueChange={setName} placeholder={tr('plugins.mcp.namePlaceholder')} error={showErr('name')} onBlur={blur('name')} />
        <div>
          <div className="nb-field-label" style={{ marginBottom: 6 }}>{tr('plugins.mcp.transport')}</div>
          <Segmented<Transport> aria-label={tr('plugins.mcp.transportAria')} value={transport} onChange={(v) => { setTransport(v); setTried(false) }}
            options={[{ value: 'stdio', label: 'Stdio' }, { value: 'http', label: 'HTTP' }, { value: 'sse', label: 'SSE' }]} />
        </div>
        {!remote ? (
          <>
            <TextField label={tr('plugins.mcp.command')} mono value={command} onValueChange={setCommand} placeholder="npx" error={showErr('command')} onBlur={blur('command')} hint={tr('plugins.mcp.commandHint')} />
            <TextArea label={tr('plugins.mcp.arguments')} mono rows={3} value={args} onValueChange={setArgs} placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/me/projects'} hint={tr('plugins.mcp.argumentsHint')} />
            <TextArea label={tr('plugins.mcp.envVars')} mono rows={3} value={env} onValueChange={setEnv} placeholder={'API_KEY=…\nDEBUG=1'} error={showErr('env')} hint={tr('plugins.mcp.envHint')} />
            <div className="st-cwd">
              <TextField label={tr('plugins.mcp.workingFolder')} mono value={cwd} onValueChange={setCwd} placeholder={tr('plugins.mcp.workingFolderPlaceholder')} />
              <Button onClick={async () => { try { const p = await api.pickFolder(); if (p) setCwd(p) } catch { /* cancelled */ } }}>{tr('plugins.mcp.browse')}</Button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span className="nb-field-label">{tr('code.team.mcpSandbox')}</span>
              <Toggle label={tr('code.team.mcpSandbox')} checked={sandbox} onChange={setSandbox} />
            </div>
            {command.trim() && (
              <div className="st-preview"><span className="st-faint">{tr('plugins.mcp.runs')}</span> <Mono>{[command.trim(), ...parsedArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(' ')}</Mono></div>
            )}
          </>
        ) : (
          <>
            <TextField label={tr('plugins.mcp.url')} mono value={url} onValueChange={setUrl} placeholder={transport === 'sse' ? 'https://example.com/sse' : 'https://example.com/mcp'} error={showErr('url')} onBlur={blur('url')} hint={transport === 'sse' ? tr('plugins.mcp.urlHintSse') : tr('plugins.mcp.urlHintHttp')} />
            <TextArea label={tr('plugins.mcp.headers')} mono rows={3} value={headersText} onValueChange={setHeadersText} placeholder={'Authorization=Bearer …\nX-Api-Key=…'} error={showErr('headers')} hint={tr('plugins.mcp.headersHint')} />
            {url.trim() && (
              <div className="st-preview"><span className="st-faint">{tr('plugins.mcp.connectsTo')}</span> <Mono>{url.trim()}</Mono> <span className="st-faint">{tr('plugins.mcp.over')} {transport === 'http' ? tr('plugins.mcp.streamableHttp') : tr('plugins.mcp.sse')}</span></div>
            )}
          </>
        )}
        <div className="st-mgr-foot">
          <Button onClick={onClose}>{tr('plugins.mcp.cancel')}</Button>
          <Button variant="primary" disabled={!valid} onClick={submit}>{editing ? tr('plugins.mcp.save') : tr('plugins.mcp.addServer')}</Button>
        </div>
      </div>
    </Modal>
  )
}

/* ----------------------------------- rows ---------------------------------- */

const C_PLUGIN = '#7c5cd6'
const C_CONN = '#2f7fc1'
const C_SKILL = '#c47f12'
const C_AGENT = '#0e9384'
const C_GOOGLE = '#4285f4'

const TILE_PALETTE = ['#7c5cd6', '#2f7fc1', '#0e9384', '#d97706', '#d64560', '#3f8f5f', '#5b6ee1', '#b3541e']
function hueFor(name: string): string {
  let h = 5381
  for (let i = 0; i < name.length; i++) h = ((h * 33) ^ name.charCodeAt(i)) >>> 0
  return TILE_PALETTE[h % TILE_PALETTE.length]
}
function initialOf(name: string): string { return (name.trim()[0] || '?').toUpperCase() }

/** Colored leading tile: tinted bg + glyph, or solid bg + white glyph (initial letter). */
function Tile({ glyph, color, solid, sm }: { glyph: ReactNode; color: string; solid?: boolean; sm?: boolean }) {
  return (
    <span
      className={'st-tile' + (sm ? ' st-tile-sm' : '')}
      style={solid ? { background: color, color: '#fff' } : { background: 'color-mix(in srgb, ' + color + ' 20%, transparent)', color }}
      aria-hidden
    >{glyph}</span>
  )
}

function SectionHead({ icon, color, label, count, inline }: { icon: ReactNode; color: string; label: string; count?: number; inline?: boolean }) {
  return (
    <div className={'st-sec-head' + (inline ? ' is-inline' : '')}>
      <span className="st-sec-chip" style={{ background: 'color-mix(in srgb, ' + color + ' 18%, transparent)', color }} aria-hidden>{icon}</span>
      <span className="st-sec-label" style={{ color }}>{label}</span>
      {count != null && <span className="st-sec-count">{count}</span>}
    </div>
  )
}

function KindBadge({ label, color }: { label: string; color: string }) {
  return <span className="st-kind-badge" style={{ background: 'color-mix(in srgb, ' + color + ' 16%, transparent)', color }}>{label}</span>
}

function pluginKind(path: string): { label: string; color: string } {
  const p = path.replace(/\\/g, '/')
  if (p.includes('.claude/plugins')) return { label: getT()('plugins.kind.claude'), color: '#b97a0f' }
  if (p.includes('/.nimbus/plugins/')) return { label: getT()('plugins.kind.nimbus'), color: C_PLUGIN }
  return { label: getT()('plugins.kind.project'), color: C_AGENT }
}

type GoogleKind = 'gmail' | 'calendar' | 'sheets' | 'docs' | 'drive'
type GoogleStatus = Awaited<ReturnType<typeof api.googleStatus>>
const GOOGLE_KINDS: { kind: GoogleKind; name: string; icon: ReactNode; color: string; blurbKey: string }[] = [
  { kind: 'gmail', name: 'Gmail', icon: <Mail size={17} />, color: '#d93025', blurbKey: 'plugins.google.blurb.gmail' },
  { kind: 'calendar', name: 'Google Calendar', icon: <CalendarDays size={17} />, color: '#2f7fc1', blurbKey: 'plugins.google.blurb.calendar' },
  { kind: 'sheets', name: 'Google Sheets', icon: <Sheet size={17} />, color: '#188038', blurbKey: 'plugins.google.blurb.sheets' },
  { kind: 'docs', name: 'Google Docs', icon: <FileText size={17} />, color: '#1a73e8', blurbKey: 'plugins.google.blurb.docs' },
  { kind: 'drive', name: 'Google Drive', icon: <HardDrive size={17} />, color: '#1d9e75', blurbKey: 'plugins.google.blurb.drive' }
]

function PluginRow({ icon, name, badges, sub, active, onEnable, toggle, menu, onClick }: {
  icon: ReactNode
  name: string
  badges?: ReactNode
  sub: ReactNode
  active: boolean
  onEnable?: () => void
  /** When set, renders a switch (instead of the Disabled badge + Enable button). */
  toggle?: { checked: boolean; onChange(v: boolean): void; label: string }
  menu?: MenuItem[]
  onClick?: () => void
}) {
  const tr = useT()
  return (
    <div className={'st-plug' + (onClick ? ' is-clickable' : '')} onClick={onClick}>
      {icon}
      <div className="st-plug-main">
        <div className="st-plug-name"><span title={name}>{name}</span>{badges}</div>
        <div className="st-plug-sub">{sub}</div>
      </div>
      <div className="st-plug-side" onClick={(e) => e.stopPropagation()}>
        {toggle ? <Toggle checked={toggle.checked} label={toggle.label} onChange={toggle.onChange} /> : !active && <Badge>{tr('plugins.row.disabled')}</Badge>}
        {!toggle && !active && onEnable && <Button size="sm" onClick={onEnable}>{tr('plugins.row.enable')}</Button>}
        {menu && menu.length > 0 && (
          <Menu items={menu} placement="bottom-end" minWidth={180} trigger={(p) => <IconButton {...p} label={tr('plugins.row.moreActions')} icon={<Ellipsis size={16} />} />} />
        )}
      </div>
    </div>
  )
}

type ToolPolicy = 'allow' | 'ask' | 'deny'

const READ_RE = /(search|read|list|get|fetch|find|describe|view|show|query|look|check|inspect|count|open)/
const WRITE_RE = /(create|update|delete|send|write|edit|run|execute|post|put|patch|remove|move|upload|draft|insert|kill|stop|deploy|publish|merge)/
/** Write/delete tools are those matching write verbs without read verbs; ambiguous names count as read-only. */
function isWriteTool(t: { name: string; description?: string }): boolean {
  const hay = (t.name + ' ' + (t.description ?? '')).toLowerCase()
  return WRITE_RE.test(hay) && !READ_RE.test(hay)
}

function loadExpanded(key: string): Set<string> {
  try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []) } catch { return new Set() }
}
function saveExpanded(key: string, set: Set<string>): void {
  try { localStorage.setItem(key, JSON.stringify([...set])) } catch { /* private mode */ }
}

const statusRank: Record<McpServerState['status'], number> = { error: 0, starting: 1, ready: 2, stopped: 3 }
const statusLabelKey: Record<McpServerState['status'], string> = { ready: 'plugins.status.ready', starting: 'plugins.status.starting', error: 'plugins.status.error', stopped: 'plugins.status.stopped' }

function toolsSummary(a: AgentDef): string {
  if (a.tools === 'all') return getT()('plugins.tools.all')
  if (!a.tools.length) return getT()('plugins.tools.none')
  return a.tools.length <= 4 ? a.tools.join(', ') : a.tools.slice(0, 4).join(', ') + ' +' + (a.tools.length - 4)
}

const AGENT_EXAMPLE = `---
name: code-reviewer
description: Reviews a set of changes for bugs, risky edits and style problems. Use after finishing a change.
tools: Read, Grep, Glob, Bash
---
You are a careful code reviewer. Read the changed files, look for bugs and missing tests,
and reply with a short, prioritized list of findings. Do not edit files.
`

/* ------------------------------ create skill modal -------------------------- */

function SkillCreateModal({ open, busy, onClose, onCreate }: {
  open: boolean
  busy: boolean
  onClose(): void
  onCreate(input: { name: string; description: string; body: string }): Promise<boolean> | boolean
}) {
  const tr = useT()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!open) return
    setName('')
    setDescription('')
    setBody('')
    setErrors({})
  }, [open])

  const submit = async () => {
    const e: Record<string, string> = {}
    const n = name.trim()
    if (!n) e.name = tr('plugins.skill.nameRequired')
    else if (/[\\/]/.test(n)) e.name = tr('plugins.skill.nameNoSlashes')
    if (!body.trim()) e.body = tr('plugins.skill.bodyRequired')
    if (Object.keys(e).length) { setErrors(e); return }
    const ok = await onCreate({ name: n, description: description.trim(), body: body.trim() })
    if (ok) onClose()
  }

  return (
    <Modal open={open} onClose={onClose} title={tr('plugins.skill.createTitle')} width={620} bodyScroll>
      <div className="st-form">
        <TextField data-autofocus label={tr('plugins.skill.name')} value={name} onValueChange={setName} placeholder={tr('plugins.skill.namePlaceholder')} error={errors.name} hint={tr('plugins.skill.nameHint')} />
        <TextField label={tr('plugins.skill.description')} value={description} onValueChange={setDescription} placeholder={tr('plugins.skill.descriptionPlaceholder')} />
        <TextArea label={tr('plugins.skill.instructions')} rows={9} value={body} onValueChange={(v) => { setBody(v); setErrors((x) => ({ ...x, body: '' })) }} error={errors.body}
          placeholder={'# pdf-forms\n\nWhen the user asks to fill a form:\n1. Read the form fields first\n2. …'} />
        <div className="st-mgr-foot">
          <Button onClick={onClose} disabled={busy}>{tr('plugins.skill.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{tr('plugins.skill.create')}</Button>
        </div>
      </div>
    </Modal>
  )
}

function skillSourceNote(s: SkillInfo): string {
  const t = getT()
  const src = s.source as string
  if (src === 'builtin') return t('plugins.skill.srcBuiltin')
  if (src === 'mcp') return t('plugins.skill.srcMcp')
  if (src === 'plugin') return t('plugins.skill.srcPlugin')
  return t('plugins.skill.srcUser')
}

/* ------------------------------------ page --------------------------------- */

export function PluginsPage({ ctx }: { ctx: PageCtx }) {
  const tr = useT()
  const { config } = ctx
  const [filter, setFilter] = useState('')
  const [kind, setKind] = useState<Kind>(ctx.sub === 'connectors' || ctx.sub === 'skills' || ctx.sub === 'agents' ? (ctx.sub as Kind) : 'all')
  const [sort, setSort] = useState<Sort>('name')

  const [mcp, setMcp] = useState<McpServerState[]>([])
  const [mcpErr, setMcpErr] = useState('')
  const [mcpLoaded, setMcpLoaded] = useState(false)
  const [skills, setSkills] = useState<SkillInfo[] | null>(null)
  const [skillsErr, setSkillsErr] = useState('')
  const [agents, setAgents] = useState<AgentDef[] | null>(null)
  const [agentsErr, setAgentsErr] = useState('')
  const [plugins, setPlugins] = useState<PluginInfo[] | null>(null)
  const [pluginsErr, setPluginsErr] = useState('')
  /** plugin shown in the check-and-migrate window; '' to ask for one */
  const [migrating, setMigrating] = useState<{ target: string; n: number } | null>(null)
  const openMigrate = useCallback((target: string) => setMigrating((m) => ({ target, n: (m?.n ?? 0) + 1 })), [])
  useEffect(() => {
    const show = (): void => { const t = takePluginCheck(); if (t !== null) openMigrate(t) }
    show()
    return onPluginCheck(show)
  }, [openMigrate])
  const [projectDir, setProjectDir] = useState<string | undefined>()
  const [home, setHome] = useState('')

  const [skillDetail, setSkillDetail] = useState<SkillInfo | null>(null)
  const [skillBody, setSkillBody] = useState<{ path: string; loading: boolean; text?: string; error?: string } | null>(null)
  const [deletingSkill, setDeletingSkill] = useState<SkillInfo | null>(null)
  const [creatingSkill, setCreatingSkill] = useState(false)
  const [skillBusy, setSkillBusy] = useState(false)
  const [editor, setEditor] = useState<{ open: boolean; server: McpServerConfig | null }>({ open: false, server: null })
  const [removing, setRemoving] = useState<McpServerConfig | null>(null)
  const [detail, setDetail] = useState<AgentDef | null>(null)
  const [expandedServers, setExpandedServers] = useState<Set<string>>(() => loadExpanded('nimbus.settings.mcpExpanded'))
  const [expandedPlugins, setExpandedPlugins] = useState<Set<string>>(new Set())
  const [gStatus, setGStatus] = useState<GoogleStatus | null>(null)
  const [gBusy, setGBusy] = useState(false)
  const [gErr, setGErr] = useState('')
  const [gDisconnect, setGDisconnect] = useState(false)
  const toggleExpanded = (set: Set<string>, apply: (n: Set<string>) => void, id: string, persistKey?: string) => {
    const next = new Set(set)
    if (next.has(id)) next.delete(id); else next.add(id)
    apply(next)
    if (persistKey) saveExpanded(persistKey, next)
  }

  useEffect(() => { if (ctx.sub === 'connectors' || ctx.sub === 'skills' || ctx.sub === 'agents') setKind(ctx.sub as Kind) }, [ctx.sub])

  useEffect(() => {
    if (!skillDetail?.path) { setSkillBody(null); return }
    const p = skillDetail.path
    let live = true
    setSkillBody({ path: p, loading: true })
    api.readTextFile(p, 262144)
      .then((t) => { if (live) setSkillBody({ path: p, loading: false, text: t }) })
      .catch((e) => { if (live) setSkillBody({ path: p, loading: false, error: errMsg(e) }) })
    return () => { live = false }
  }, [skillDetail])

  const loadMcp = useCallback(async () => {
    try { setMcp(await api.mcpList()); setMcpErr('') } catch (e) { setMcpErr(errMsg(e)) } finally { setMcpLoaded(true) }
  }, [])
  const loadSkills = useCallback(async () => {
    try { setSkills(await api.skillsList()); setSkillsErr('') } catch (e) { setSkillsErr(errMsg(e)); setSkills([]) }
  }, [])
  const loadPlugins = useCallback(async () => {
    try { setPlugins(await api.pluginsList()); setPluginsErr('') } catch (e) { setPluginsErr(errMsg(e)); setPlugins((p) => p ?? []) }
  }, [])
  const loadAgents = useCallback(async (cwd?: string) => {
    try { setAgents(await api.agentsList(cwd)); setAgentsErr('') } catch (e) { setAgentsErr(errMsg(e)); setAgents([]) }
  }, [])

  useEffect(() => {
    void loadMcp()
    void loadSkills()
    void loadPlugins()
    api.getAppInfo().then((i) => setHome(i.userData.includes('/Library/') ? i.userData.split('/Library/')[0] : '')).catch(() => undefined)
    // pick up project agents from the most recently used Code folder
    api.getConversations().then((cs: Conversation[]) => {
      const last = cs.filter((c) => c.mode === 'code' && c.cwd).sort((a, b) => b.updatedAt - a.updatedAt)[0]
      setProjectDir(last?.cwd)
      void loadAgents(last?.cwd)
    }).catch(() => void loadAgents(undefined))
  }, [loadMcp, loadSkills, loadAgents, loadPlugins])

  // keep polling while a server is starting
  const anyStarting = mcp.some((s) => s.status === 'starting')
  useEffect(() => {
    if (!anyStarting) return
    const t = window.setInterval(() => void loadMcp(), 1500)
    return () => window.clearInterval(t)
  }, [anyStarting, loadMcp])

  /* merged definitions: the config is the source of truth, live state decorates it */
  const servers = useMemo<McpServerState[]>(() => {
    const live = new Map(mcp.map((s) => [s.id, s]))
    const list = config.capabilities.mcpServers.map((c) => ({ status: 'stopped' as const, tools: [], ...(live.get(c.id) ?? {}), ...c }) as McpServerState)
    for (const s of mcp) if (!config.capabilities.mcpServers.some((c) => c.id === s.id)) list.push(s)
    return list
  }, [mcp, config.capabilities.mcpServers])

  const applyServers = async (next: McpServerConfig[]) => {
    ctx.patch('capabilities.mcpServers', next)
    try { setMcp(await api.mcpApply(next.map(clean))); setMcpErr('') } catch (e) { setMcpErr(errMsg(e)); toast({ title: tr('plugins.toast.mcpUpdateFailed'), body: errMsg(e), kind: 'error' }) }
  }
  const defs = (): McpServerConfig[] => config.capabilities.mcpServers.map(clean)
  const setEnabled = (id: string, enabled: boolean) => void applyServers(defs().map((s) => (s.id === id ? { ...s, enabled } : s)))
  const restart = async (id: string) => {
    const base = defs()
    try {
      await api.mcpApply(base.map((s) => (s.id === id ? { ...s, enabled: false } : s)))
      setMcp(await api.mcpApply(base.map((s) => (s.id === id ? { ...s, enabled: true } : s))))
      toast({ title: tr('plugins.toast.restarted') })
    } catch (e) { toast({ title: tr('plugins.toast.restartFailed'), body: errMsg(e), kind: 'error' }) }
  }
  const saveServer = (s: McpServerConfig) => {
    const base = defs()
    const exists = base.some((x) => x.id === s.id)
    void applyServers(exists ? base.map((x) => (x.id === s.id ? s : x)) : [...base, s])
    setEditor({ open: false, server: null })
    toast({ title: exists ? tr('plugins.toast.serverUpdated') : tr('plugins.toast.serverAdded'), body: s.name, kind: 'success' })
  }
  const togglePlugin = async (p: PluginInfo, on: boolean) => {
    const base = plugins ?? []
    const ids = base.filter((x) => (x.id === p.id ? on : x.enabled)).map((x) => x.id)
    try {
      const next = await api.pluginsSetEnabled(ids)
      setPlugins(next)
      void loadSkills()
      void loadMcp()
      void loadAgents(projectDir)
      ctx.patch('capabilities.disabledPlugins', next.filter((x) => !x.enabled).map((x) => x.id))
    } catch (e) {
      toast({ title: tr('plugins.toast.pluginUpdateFailed'), body: errMsg(e), kind: 'error' })
      void loadPlugins()
    }
  }
  const pluginsChanged = async () => {
    void loadSkills()
    void loadMcp()
    void loadAgents(projectDir)
    try {
      const next = await api.pluginsList()
      setPlugins(next)
      ctx.patch('capabilities.disabledPlugins', next.filter((x) => !x.enabled).map((x) => x.id))
    } catch (e) { setPluginsErr(errMsg(e)) }
  }
  const openPluginsFolder = async () => {
    try { await api.openPluginsFolder() } catch (e) { toast({ title: tr('plugins.toast.pluginsFolderFailed'), body: errMsg(e), kind: 'error' }); return }
    void loadPlugins()
  }
  const loadGoogle = useCallback(async () => {
    try { setGStatus(await api.googleStatus()); setGErr('') } catch (e) { setGErr(errMsg(e)) }
  }, [])
  useEffect(() => { void loadGoogle() }, [loadGoogle])
  const googleConnectFlow = async () => {
    setGBusy(true)
    try {
      const r = await api.googleConnect()
      if (r.ok) {
        toast({ title: tr('plugins.toast.googleSignedIn'), body: r.email, kind: 'success' })
        await loadGoogle()
        void loadMcp()
      } else {
        toast({ title: tr('plugins.toast.connectFailed'), body: r.error || tr('plugins.toast.googleSignInIncomplete'), kind: 'error' })
      }
    } catch (e) {
      toast({ title: tr('plugins.toast.connectFailed'), body: errMsg(e), kind: 'error' })
    } finally {
      setGBusy(false)
    }
  }
  const googleDisconnectFlow = async () => {
    if (!gDisconnect) return
    setGDisconnect(false)
    setGBusy(true)
    try {
      await api.googleDisconnect()
      toast({ title: tr('plugins.toast.disconnected'), kind: 'success' })
      await loadGoogle()
      void loadMcp()
    } catch (e) {
      toast({ title: tr('plugins.toast.disconnectFailed'), body: errMsg(e), kind: 'error' })
    } finally {
      setGBusy(false)
    }
  }
  const toggleSkill = (id: string, on: boolean) => {
    const dis = canonicalDisabled(skills ?? [], config.capabilities.disabledSkills)
    if (on) dis.delete(id); else dis.add(id)
    ctx.patch('capabilities.disabledSkills', [...dis])
  }
  const deletableSkill = (sk: SkillInfo) => (sk.source as string) === 'user'
  const confirmDeleteSkill = async () => {
    const sk = deletingSkill
    if (!sk) return
    setSkillBusy(true)
    try {
      const next = await api.deleteSkill(sk.path)
      setSkills(next)
      if (config.capabilities.disabledSkills.includes(sk.id)) {
        ctx.patch('capabilities.disabledSkills', config.capabilities.disabledSkills.filter((x) => x !== sk.id))
      }
      if (skillDetail?.id === sk.id) setSkillDetail(null)
      setDeletingSkill(null)
      toast({ title: tr('plugins.toast.skillDeleted'), body: sk.name, kind: 'success' })
    } catch (e) {
      toast({ title: tr('plugins.toast.skillDeleteFailed'), body: errMsg(e), kind: 'error' })
      setDeletingSkill(null)
    } finally {
      setSkillBusy(false)
    }
  }
  const createSkillFlow = async (input: { name: string; description: string; body: string }): Promise<boolean> => {
    setSkillBusy(true)
    try {
      const next = await api.createSkill(input)
      setSkills(next)
      setSkillsErr('')
      toast({ title: tr('plugins.toast.skillCreated'), body: input.name, kind: 'success' })
      return true
    } catch (e) {
      toast({ title: tr('plugins.toast.skillCreateFailed'), body: errMsg(e), kind: 'error' })
      return false
    } finally {
      setSkillBusy(false)
    }
  }
  const importSkillFlow = async () => {
    try {
      const next = await api.importSkill()
      const before = (skills ?? []).length
      setSkills(next)
      setSkillsErr('')
      if (next.length > before) toast({ title: tr('plugins.toast.skillImported'), kind: 'success' })
    } catch (e) {
      toast({ title: tr('plugins.toast.importFailed'), body: errMsg(e), kind: 'error' })
    }
  }
  const openSkillsFolder = async () => {
    try { await api.openSkillsFolder() } catch (e) { toast({ title: tr('plugins.toast.skillsFolderFailed'), body: errMsg(e), kind: 'error' }) }
  }

  const agentsDir = home ? home + '/.nimbus/agents' : ''
  const revealAgents = async () => {
    try {
      if (!agentsDir) throw new Error('no home')
      await api.revealPath(agentsDir)
    } catch {
      toast({ title: tr('plugins.toast.agentsFolderMissing'), body: tr('plugins.toast.agentsFolderHint'), kind: 'warning' })
    }
  }
  const copyExample = async () => {
    try { await navigator.clipboard.writeText(AGENT_EXAMPLE); toast({ title: tr('plugins.toast.exampleCopied'), body: tr('plugins.toast.exampleSaved'), kind: 'success' }) }
    catch { toast({ title: tr('plugins.toast.copyFailed'), kind: 'error' }) }
  }

  /* ---- filtering / sorting ---- */
  const cmpName = (a: { name: string }, b: { name: string }) => (sort === 'name-desc' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name))
  const fServers = servers.filter((s) => matches(filter, s.name + ' ' + (s.command ?? '') + ' ' + (s.args ?? []).join(' ') + ' ' + (s.url ?? '') + ' ' + (s.transport ?? '') + ' connector mcp server remote http sse')).sort((a, b) => (sort === 'status' ? statusRank[a.status] - statusRank[b.status] || cmpName(a, b) : cmpName(a, b)))
  const disabledSkills = canonicalDisabled(skills ?? [], config.capabilities.disabledSkills)
  const disabledAgents = new Set(config.capabilities.disabledAgents ?? [])
  const toggleAgent = (name: string, on: boolean) => {
    const cur = config.capabilities.disabledAgents ?? []
    ctx.patch('capabilities.disabledAgents', on ? cur.filter((x) => x !== name) : [...new Set([...cur, name])])
  }
  const fSkills = (skills ?? []).filter((s) => matches(filter, s.name + ' ' + s.description + ' skill')).sort(cmpName)
  const fAgents = (agents ?? []).filter((a) => matches(filter, a.name + ' ' + a.description + ' ' + a.source + ' agent subagent')).sort((a, b) => (a.source === b.source ? cmpName(a, b) : a.source === 'builtin' ? -1 : b.source === 'builtin' ? 1 : a.source === 'user' ? -1 : 1))
  const fPlugins = (plugins ?? []).filter((p) => matches(filter, p.name + ' ' + (p.description ?? '') + ' ' + p.path + ' local plugin')).sort((a, b) => (sort === 'status' ? Number(b.enabled) - Number(a.enabled) || cmpName(a, b) : cmpName(a, b)))
  const showP = kind === 'all'

  const showC = kind === 'all' || kind === 'connectors'
  const showS = kind === 'all' || kind === 'skills'
  const showA = kind === 'all' || kind === 'agents'

  const setToolPolicy = (serverId: string, toolName: string, pol: ToolPolicy) => {
    ctx.update((cfg) => ({
      ...cfg,
      capabilities: {
        ...cfg.capabilities,
        mcpToolPolicies: {
          ...(cfg.capabilities.mcpToolPolicies ?? {}),
          [serverId]: { ...(cfg.capabilities.mcpToolPolicies?.[serverId] ?? {}), [toolName]: pol }
        }
      }
    }))
  }
  const setAllToolPolicies = (serverId: string, tools: McpServerState['tools'], pol: ToolPolicy) => {
    ctx.update((cfg) => ({
      ...cfg,
      capabilities: {
        ...cfg.capabilities,
        mcpToolPolicies: {
          ...(cfg.capabilities.mcpToolPolicies ?? {}),
          [serverId]: Object.fromEntries(tools.map((t) => [t.name, pol]))
        }
      }
    }))
  }

  const serverRow = (s: McpServerState) => {
    const editable = config.capabilities.mcpServers.some(c => c.id === s.id)
    const menu: MenuItem[] = [
      { id: 'edit', label: tr('plugins.mcp.edit'), icon: <Pencil size={14} />, onSelect: () => setEditor({ open: true, server: clean(s) }) },
      ...(s.enabled ? [{ id: 'restart', label: tr('plugins.mcp.restart'), icon: <RotateCw size={14} />, onSelect: () => void restart(s.id) }] : []),
      { id: 'toggle', label: s.enabled ? tr('plugins.mcp.disable') : tr('plugins.mcp.enable'), icon: <Power size={14} />, onSelect: () => setEnabled(s.id, !s.enabled) },
      { id: 'sep', type: 'separator' },
      { id: 'remove', label: tr('plugins.mcp.remove'), icon: <Trash2 size={14} />, danger: true, onSelect: () => setRemoving(clean(s)) }
    ]
    const st = s.enabled ? s.status : 'stopped'
    const remoteT: 'http' | 'sse' | null = s.transport === 'http' || s.transport === 'sse' ? s.transport : s.transport === 'stdio' ? null : s.url ? 'http' : null
    const expanded = expandedServers.has(s.id)
    const tools = s.tools ?? []
    const pols = config.capabilities.mcpToolPolicies?.[s.id] ?? {}
    const allowN = tools.filter((t) => pols[t.name] === 'allow').length
    const denyN = tools.filter((t) => pols[t.name] === 'deny').length
    const readTools = tools.filter((t) => !isWriteTool(t))
    const writeTools = tools.filter((t) => isWriteTool(t))
    const pluginName = s.id.includes(':') ? s.id.split(':')[0] : s.id.includes('__') ? s.id.split('__')[0] : null
    const stateText = !s.enabled ? tr('plugins.status.disabled') : tr(statusLabelKey[st])
    const dotTone = !s.enabled ? 'idle' : st === 'ready' ? 'ok' : st === 'starting' ? 'warn' : st === 'error' ? 'error' : 'idle'

    const toolGroup = (title: string, list: McpServerState['tools']) => (
      <div className="st-tool-group">
        <div className="st-sublabel">{title} <span className="st-faint">({list.length})</span></div>
        {list.map((t) => (
          <div key={t.name} className="st-tool-row">
            <span className="st-tool-name" title={t.name}>{t.name}</span>
            <span className="st-tool-desc st-clamp2" title={t.description}>{t.description || ''}</span>
            <Select<ToolPolicy>
              width={178}
              value={pols[t.name] ?? 'ask'}
              aria-label={tr('plugins.mcp.toolPermissionAria', { name: t.name })}
              onChange={(v) => setToolPolicy(s.id, t.name, v)}
              options={[
                { value: 'ask', label: tr('plugins.mcp.permAsk') },
                { value: 'allow', label: tr('plugins.mcp.permAllow') },
                { value: 'deny', label: tr('plugins.mcp.permDeny') }
              ]}
            />
          </div>
        ))}
      </div>
    )

    return (
      <div key={s.id} className="st-mcp-card">
        <div className="st-plug st-mcp-head">
          <Tile glyph={initialOf(s.name)} color={hueFor(s.name)} solid />
          <div className="st-plug-main">
            <div className="st-plug-name">
              <Dot tone={dotTone} />
              <span className="st-mono-name" title={s.name}>{s.name}</span>
              <Badge>{remoteT ? tr('plugins.mcp.remoteServer') : tr('plugins.mcp.localServer')}</Badge>
              {remoteT && <KindBadge label={remoteT === 'http' ? 'HTTP' : 'SSE'} color={remoteT === 'http' ? C_CONN : '#8b5cf6'} />}
              {pluginName && pluginName !== s.name && <Badge>{pluginName}</Badge>}
            </div>
            <div className="st-plug-sub">
              {remoteT ? <span title={s.url}><Mono>{s.url}</Mono></span> : <Mono>{s.command} {(s.args ?? []).join(' ')}</Mono>}
            </div>
          </div>
          <div className="st-plug-side">
            <span className="st-mcp-state">{stateText}</span>
            {editable && <Toggle checked={s.enabled} label={s.name} onChange={(v) => setEnabled(s.id, v)} />}
            {editable && <Menu items={menu} placement="bottom-end" minWidth={180} trigger={(p) => <IconButton {...p} label={tr('plugins.row.moreActions')} icon={<Ellipsis size={16} />} />} />}
            <IconButton
              label={expanded ? tr('plugins.mcp.collapseTools') : tr('plugins.mcp.expandTools')}
              icon={<ChevronDown size={16} className={'st-chev' + (expanded ? ' is-open' : '')} />}
              active={expanded}
              onClick={() => toggleExpanded(expandedServers, setExpandedServers, s.id, 'nimbus.settings.mcpExpanded')}
            />
          </div>
        </div>
        {expanded && (
          <div className="st-mcp-tools">
            {tools.length === 0 ? (
              <div className="st-mcp-empty">
                {tr('plugins.mcp.connectToSeeTools')}
                {s.enabled && st === 'error' && s.error && <span className="st-err"> {s.error}</span>}
                {!s.enabled && <span className="st-faint">{tr('plugins.mcp.enableToConnect')}</span>}
              </div>
            ) : (
              <>
                <div className="st-mcp-summary">
                  <span>{tr('plugins.mcp.toolsSummary', { count: tools.length, allow: allowN, deny: denyN })}</span>
                  <span className="st-inline-gap">
                    <Button size="sm" variant="ghost" onClick={() => setAllToolPolicies(s.id, tools, 'allow')}>{tr('plugins.mcp.allowAll')}</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAllToolPolicies(s.id, tools, 'ask')}>{tr('plugins.mcp.askAll')}</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAllToolPolicies(s.id, tools, 'deny')}>{tr('plugins.mcp.blockAll')}</Button>
                  </span>
                </div>
                {readTools.length > 0 && toolGroup(tr('plugins.mcp.readOnlyTools'), readTools)}
                {writeTools.length > 0 && toolGroup(tr('plugins.mcp.writeTools'), writeTools)}
              </>
            )}
          </div>
        )}
      </div>
    )
  }

  const skillRow = (s: SkillInfo) => {
    const on = !disabledSkills.has(s.id)
    const src = s.source as string
    return (
      <PluginRow
        key={s.id}
        icon={<Tile glyph={<Sparkles size={17} />} color="#d97706" />}
        name={s.name}
        active={on}
        onClick={() => setSkillDetail(s)}
        onEnable={() => toggleSkill(s.id, true)}
        badges={<><Badge>{tr('plugins.skill.badgeSkill')}</Badge><Badge>{src === 'builtin' ? tr('plugins.skill.badgeBuiltin') : src === 'mcp' ? tr('plugins.skill.badgeMcp') : tr('plugins.skill.badgeLocal')}</Badge></>}
        sub={<span className="st-clamp" title={s.description}>{s.description || tr('plugins.skill.noDescription')}</span>}
        menu={[
          { id: 'view', label: tr('plugins.skill.viewDetails'), icon: <Sparkles size={14} />, onSelect: () => setSkillDetail(s) },
          { id: 'toggle', label: on ? tr('plugins.mcp.disable') : tr('plugins.mcp.enable'), icon: <Power size={14} />, onSelect: () => toggleSkill(s.id, !on) },
          ...(s.path ? [{ id: 'reveal', label: tr('plugins.skill.showInFinder'), icon: <FolderOpen size={14} />, onSelect: () => void api.revealPath(s.path).catch(() => toast({ title: tr('plugins.skill.fileNotFound'), kind: 'warning' })) }] : []),
          ...(deletableSkill(s) ? [
            { id: 'sep-del', type: 'separator' as const },
            { id: 'delete', label: tr('plugins.skill.deleteSkill'), icon: <Trash2 size={14} />, danger: true, onSelect: () => setDeletingSkill(s) }
          ] : [])
        ]}
      />
    )
  }

  const agentRow = (a: AgentDef) => (
    <PluginRow
      key={a.source + ':' + a.name}
      icon={<Tile glyph={<Bot size={17} />} color="#0e9384" />}
      name={a.name}
      active
      onClick={() => setDetail(a)}
      badges={
        <>
          <Badge variant={a.source === 'builtin' ? 'neutral' : 'accent'}>{a.source === 'builtin' ? tr('plugins.skill.badgeBuiltin') : a.source === 'user' ? tr('plugins.agent.badgeUser') : tr('plugins.agent.badgeProject')}</Badge>
          {a.readOnly && <Badge>{tr('plugins.agent.badgeReadOnly')}</Badge>}
        </>
      }
      sub={<><span className="st-clamp" title={a.description}>{a.description}</span><span className="st-faint">{toolsSummary(a)}{a.model ? ' · ' + a.model : ''}</span></>}
      menu={[
        { id: 'view', label: tr('plugins.skill.viewDetails'), onSelect: () => setDetail(a) },
        ...(a.path ? [{ id: 'reveal', label: tr('plugins.plugin.showInFinder'), icon: <FolderOpen size={14} />, onSelect: () => void api.revealPath(a.path!).catch(() => undefined) }] : [])
      ]}
    />
  )

  const pluginRow = (p: PluginInfo) => {
    const kind = pluginKind(p.path)
    const chip = (color: string) => ({ background: 'color-mix(in srgb, ' + color + ' 16%, transparent)', color })
    const expanded = expandedPlugins.has(p.id)
    const under = (path?: string) => !!path && !!p.path && (path === p.path || path.startsWith(p.path.replace(/\/+$/, '') + '/'))
    const pSkills = (skills ?? []).filter((sk) => under(sk.path))
    const pAgents = (agents ?? []).filter((ag) => under(ag.path))
    const pServers = servers.filter((sv) => sv.id === p.id || sv.id.startsWith(p.id + ':') || sv.id.startsWith(p.id + '__') || sv.id.startsWith(p.name + ':') || sv.id.startsWith(p.name + '__'))
    const detailRow = (key: string, icon: ReactNode, color: string, title: string, sub: string, toggle: { checked: boolean; label: string; onChange(v: boolean): void }) => (
      <div key={key} className="st-plug-detail-row">
        <Tile glyph={icon} color={color} sm />
        <div className="st-mgr-text">
          <div className="st-mgr-name">{title}</div>
          {sub && <div className="st-mgr-sub st-clamp2" title={sub}>{sub}</div>}
        </div>
        <Toggle checked={toggle.checked} label={toggle.label} onChange={toggle.onChange} />
      </div>
    )
    return (
      <div key={p.id} className="st-plug-wrap">
        <PluginRow
          icon={<Tile glyph={initialOf(p.name)} color={hueFor(p.name)} solid />}
          name={p.name}
          active={p.enabled}
          onClick={() => toggleExpanded(expandedPlugins, setExpandedPlugins, p.id)}
          toggle={{ checked: p.enabled, label: p.name, onChange: (v) => void togglePlugin(p, v) }}
          badges={<><KindBadge label={kind.label} color={kind.color} /><ChevronDown size={14} className={'st-chev' + (expanded ? ' is-open' : '')} aria-hidden /></>}
          sub={
            <>
              {p.description ? <span className="st-clamp" title={p.description}>{p.description}</span> : null}
              <span className="st-plug-meta">
                {p.skills > 0 && <span className="st-count-chip" style={chip('#d97706')}><Sparkles size={11} />{p.skills === 1 ? tr('plugins.plugin.skillOne', { count: p.skills }) : tr('plugins.plugin.skillsMany', { count: p.skills })}</span>}
                {p.agents > 0 && <span className="st-count-chip" style={chip('#0e9384')}><Bot size={11} />{p.agents === 1 ? tr('plugins.plugin.agentOne', { count: p.agents }) : tr('plugins.plugin.agentsMany', { count: p.agents })}</span>}
                {p.mcpServers > 0 && <span className="st-count-chip" style={chip(C_CONN)}><Plug size={11} />{p.mcpServers === 1 ? tr('plugins.plugin.serverOne', { count: p.mcpServers }) : tr('plugins.plugin.serversMany', { count: p.mcpServers })}</span>}
                <span className="st-plug-pathmono" title={p.path}><Mono>{p.path}</Mono></span>
              </span>
            </>
          }
          menu={[
            { id: 'folder', label: tr('plugins.plugin.showInFinder'), icon: <FolderOpen size={14} />, onSelect: () => void api.revealPath(p.path).catch(() => toast({ title: tr('plugins.plugin.folderNotFound'), body: p.path, kind: 'warning' })) },
            { id: 'migrate', label: tr('plugins.migrate.menu'), icon: <RotateCw size={14} />, onSelect: () => openMigrate(p.path) },
            { id: 'toggle', label: p.enabled ? tr('plugins.mcp.disable') : tr('plugins.mcp.enable'), icon: <Power size={14} />, onSelect: () => void togglePlugin(p, !p.enabled) }
          ]}
        />
        {expanded && (
          <div className="st-plug-detail">
            {pSkills.length > 0 && (
              <>
                <SectionHead inline icon={<Sparkles size={13} />} color={C_SKILL} label={tr('plugins.plugin.skills')} count={pSkills.length} />
                {pSkills.map((sk) => detailRow('sk:' + sk.id, <Sparkles size={14} />, '#d97706', sk.name, sk.description || '', { checked: !disabledSkills.has(sk.id), label: sk.name, onChange: (v) => toggleSkill(sk.id, v) }))}
              </>
            )}
            {pAgents.length > 0 && (
              <>
                <SectionHead inline icon={<Bot size={13} />} color={C_AGENT} label={tr('plugins.plugin.agents')} count={pAgents.length} />
                {pAgents.map((ag) => detailRow('ag:' + ag.name, <Bot size={14} />, '#0e9384', ag.name, ag.description || '', { checked: !disabledAgents.has(ag.name), label: ag.name, onChange: (v) => toggleAgent(ag.name, v) }))}
              </>
            )}
            {pServers.length > 0 && (
              <>
                <SectionHead inline icon={<Plug size={13} />} color={C_CONN} label={tr('plugins.plugin.mcpServers')} count={pServers.length} />
                {pServers.map((sv) => (
                  <div key={sv.id} className="st-plug-detail-row">
                    <Tile glyph={<Plug size={14} />} color={C_CONN} sm />
                    <div className="st-mgr-text">
                      <div className="st-mgr-name st-mono-name">{sv.name}</div>
                      <div className="st-mgr-sub">{sv.enabled ? sv.status : tr('plugins.plugin.statusDisabled')}{sv.tools.length ? tr('plugins.plugin.toolsCount', { count: sv.tools.length }) : ''}</div>
                    </div>
                  </div>
                ))}
                <div className="st-faint st-plug-detail-hint">{tr('plugins.plugin.permissionsHint')}</div>
              </>
            )}
            {!!p.unsupportedHooks?.length && <div className="st-faint st-plug-detail-hint">{tr('plugins.plugin.unsupportedHooks', { list: p.unsupportedHooks.join(', ') })}</div>}
            {pSkills.length === 0 && pAgents.length === 0 && pServers.length === 0 && !p.unsupportedHooks?.length && (
              <div className="st-faint">{tr('plugins.plugin.emptyDetail')}</div>
            )}
          </div>
        )}
      </div>
    )
  }

  const activeServers = fServers.filter((s) => s.enabled)
  const offServers = fServers.filter((s) => !s.enabled)
  const activeSkills = fSkills.filter((s) => !disabledSkills.has(s.id))
  const offSkills = fSkills.filter((s) => disabledSkills.has(s.id))

  const activeCount = (showC ? activeServers.length : 0) + (showS ? activeSkills.length : 0) + (showA ? fAgents.length : 0)
  const offCount = (showC ? offServers.length : 0) + (showS ? offSkills.length : 0)
  const loading = !mcpLoaded || skills === null || agents === null

  const skBody = skillDetail && skillBody?.path === skillDetail.path ? skillBody : null
  const skBodyText = skBody?.text ?? ''
  const skBodyShown = skBodyText.length > 2500 ? skBodyText.slice(0, 2500) + '\n…' : skBodyText

  const addMenu: MenuItem[] = [
    { id: 'mcp', label: tr('plugins.menu.addMcp'), icon: <Plug size={14} />, onSelect: () => setEditor({ open: true, server: null }) },
    { id: 'skills', label: tr('plugins.menu.openSkillsFolder'), icon: <FolderOpen size={14} />, onSelect: () => void openSkillsFolder() },
    { id: 'skill-new', label: tr('plugins.menu.createSkill'), icon: <Sparkles size={14} />, onSelect: () => setCreatingSkill(true) },
    { id: 'skill-import', label: tr('plugins.menu.importSkill'), icon: <Upload size={14} />, onSelect: () => void importSkillFlow() },
    { id: 'agents', label: tr('plugins.menu.showAgentsFolder'), icon: <FolderOpen size={14} />, onSelect: () => void revealAgents() },
    { id: 'plugins', label: tr('plugins.menu.openPluginsFolder'), icon: <FolderOpen size={14} />, onSelect: () => void openPluginsFolder() }
  ]
  const sortMenu: MenuItem[] = [
    { id: 'name', label: tr('plugins.sort.nameAsc'), checked: sort === 'name', onSelect: () => setSort('name') },
    { id: 'name-desc', label: tr('plugins.sort.nameDesc'), checked: sort === 'name-desc', onSelect: () => setSort('name-desc') },
    { id: 'status', label: tr('plugins.sort.attentionFirst'), checked: sort === 'status', onSelect: () => setSort('status') }
  ]

  return (
    <div className="st-plugins">
      {migrating && <PluginMigrateModal key={migrating.n} initial={migrating.target} onClose={() => setMigrating(null)} onChanged={() => void pluginsChanged()} />}
      <div className="st-plug-bar">
        <SearchInput variant="outlined" value={filter} onChange={setFilter} placeholder={tr('plugins.filter.placeholder')} />
        <Segmented<Kind> size="md" aria-label={tr('plugins.typeAria')} value={kind} onChange={setKind}
          options={[{ value: 'all', label: tr('plugins.kind.all'), icon: <LayoutGrid size={14} /> }, { value: 'connectors', label: tr('plugins.kind.connectors'), icon: <Plug size={14} /> }, { value: 'skills', label: tr('plugins.kind.skills'), icon: <Sparkles size={14} /> }, { value: 'agents', label: tr('plugins.kind.agents'), icon: <Bot size={14} /> }]} />
        <Menu items={sortMenu} placement="bottom-end" minWidth={190} trigger={(p) => <IconButton {...p} size="md" label={tr('plugins.sort.label')} icon={<ListFilter size={17} />} />} />
        <Menu items={addMenu} placement="bottom-end" minWidth={200} trigger={(p) => <Button {...p} variant="primary" icon={<Plus size={14} />}>{tr('plugins.add')}</Button>} />
      </div>

      {mcpErr && showC && (
        <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadMcp()}>{tr('plugins.tryAgain')}</Button>}>{tr('plugins.notice.mcpUnreachable', { error: mcpErr })}</Notice>
      )}
      {skillsErr && showS && <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadSkills()}>{tr('plugins.tryAgain')}</Button>}>{tr('plugins.notice.skillsReadFailed', { error: skillsErr })}</Notice>}
      {agentsErr && showA && <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadAgents(projectDir)}>{tr('plugins.tryAgain')}</Button>}>{tr('plugins.notice.agentsReadFailed', { error: agentsErr })}</Notice>}

      {loading && <div className="st-loading"><Spinner size={16} /> {tr('plugins.loading')}</div>}

      {showP && (
        <section className="st-plug-section">
          <div className="st-plug-head">
            <span className="st-inline-gap">
              <span className="st-sec-chip st-sec-chip-lg" style={{ background: 'color-mix(in srgb, ' + C_PLUGIN + ' 18%, transparent)', color: C_PLUGIN }} aria-hidden><Puzzle size={15} /></span>
              <h3 className="nb-section-title">{tr('plugins.local.title')}</h3>
            </span>
            <span className="st-inline-gap">
              <Button size="sm" icon={<RotateCw size={13} />} onClick={() => openMigrate('')}>{tr('plugins.migrate.menu')}</Button>
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={openPluginsFolder}>{tr('plugins.local.openFolder')}</Button>
            </span>
          </div>
          <p className="st-plug-hint">{tr('plugins.local.hint')}</p>
          {pluginsErr && <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadPlugins()}>{tr('plugins.tryAgain')}</Button>}>{tr('plugins.local.readFailed', { error: pluginsErr })}</Notice>}
          {plugins === null && !pluginsErr ? (
            <div className="st-loading"><Spinner size={16} /> {tr('plugins.local.loading')}</div>
          ) : fPlugins.length ? (
            fPlugins.map(pluginRow)
          ) : (
            <EmptyState compact icon={<Puzzle size={22} />} title={filter ? tr('plugins.local.noMatch', { filter }) : tr('plugins.local.none')} description={filter ? undefined : tr('plugins.local.noneDesc')} action={!filter ? <Button size="sm" icon={<FolderOpen size={13} />} onClick={openPluginsFolder}>{tr('plugins.local.openFolder')}</Button> : undefined} />
          )}
        </section>
      )}

      {showC && (
        <section className="st-plug-section">
          <SectionHead icon={<Globe size={13} />} color={C_GOOGLE} label={tr('plugins.google.section')} />
          <div className="st-google-creds">
            <DText
              label={tr('plugins.google.clientId')}
              mono
              value={config.capabilities.googleConnectors.clientId}
              placeholder="… .apps.googleusercontent.com"
              aria-label={tr('plugins.google.clientIdAria')}
              onCommit={(v) => ctx.patch('capabilities.googleConnectors.clientId', v.trim())}
            />
            <DText
              label={tr('plugins.google.clientSecret')}
              mono
              type="password"
              autoComplete="off"
              value={config.capabilities.googleConnectors.clientSecret}
              placeholder="GOCSPX-…"
              aria-label={tr('plugins.google.clientSecretAria')}
              onCommit={(v) => ctx.patch('capabilities.googleConnectors.clientSecret', v.trim())}
            />
          </div>
          <p className="st-hint">
            {tr('plugins.google.hintBefore')}
            <Mono>http://127.0.0.1:8765</Mono>{' '}
            <Link onClick={() => { void navigator.clipboard?.writeText('http://127.0.0.1:8765').catch(() => undefined); toast({ title: tr('plugins.google.redirectCopied') }) }}>{tr('plugins.google.copy')}</Link>{' · '}
            <Link onClick={() => void api.openExternal('https://console.cloud.google.com/apis/credentials')}>{tr('plugins.google.openConsole')} <ArrowUpRight size={12} className="st-inline-icon" /></Link>
          </p>
          {gErr && <Notice tone="warn">{tr('plugins.google.statusReadFailed', { error: gErr })}</Notice>}
          {(() => {
            const credsMissing = !config.capabilities.googleConnectors.clientId.trim() || !config.capabilities.googleConnectors.clientSecret.trim()
            const anyConnected = GOOGLE_KINDS.some((g) => gStatus?.[g.kind]?.connected)
            const allConnected = GOOGLE_KINDS.every((g) => gStatus?.[g.kind]?.connected)
            return (
              <div className="st-google-actions">
                {!allConnected && (
                  <Button variant="primary" loading={gBusy} disabled={credsMissing || gBusy} title={credsMissing ? tr('plugins.google.credentialsNeeded') : undefined} onClick={() => void googleConnectFlow()}>{tr('plugins.google.signIn')}</Button>
                )}
                {anyConnected && (
                  <Button variant="danger" disabled={gBusy} onClick={() => setGDisconnect(true)}>{tr('plugins.google.disconnect')}</Button>
                )}
                {anyConnected && !allConnected && <span className="st-faint">{tr('plugins.google.someMissing')}</span>}
              </div>
            )
          })()}
          {GOOGLE_KINDS.map((g) => {
            const st = gStatus?.[g.kind]
            const connected = !!st?.connected
            return (
              <div key={g.kind} className="st-plug">
                <Tile glyph={g.icon} color={g.color} />
                <div className="st-plug-main">
                  <div className="st-plug-name"><span title={g.name}>{g.name}</span>{connected && <KindBadge label={tr('plugins.google.connected')} color="#1d9e75" />}</div>
                  <div className="st-plug-sub">
                    <span className="st-inline"><Dot tone={connected ? 'ok' : 'idle'} />{st ? connected ? tr('plugins.google.connectedAs', { email: st.email || tr('plugins.google.yourAccount') }) : tr('plugins.google.notConnected') : tr('plugins.google.checking')}</span>
                    <span className="st-faint"> · {tr(g.blurbKey)}</span>
                  </div>
                </div>
              </div>
            )
          })}
          <p className="st-google-note">{tr('plugins.google.note')}</p>
        </section>
      )}

      {showC && (
        <section className="st-plug-section">
          <SectionHead icon={<Plug size={13} />} color={C_CONN} label={tr('plugins.presets.section')} count={MCP_PRESETS.length} />
          <p className="st-plug-hint">{tr('plugins.presets.hint')}</p>
          {MCP_PRESETS.map((preset) => (
            <div key={preset.id} className="st-plug">
              <Tile glyph={<Plug size={17} />} color={C_CONN} />
              <div className="st-plug-main">
                <div className="st-plug-name"><span title={preset.name}>{preset.name}</span></div>
                <div className="st-plug-sub">{preset.blurb}</div>
              </div>
              <div className="st-plug-side">
                <Button size="sm" icon={<Plus size={13} />} onClick={() => setEditor({ open: true, server: presetToConfig(preset) })}>{tr('plugins.add')}</Button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="st-plug-section">
        <h3 className="nb-section-title">{tr('plugins.active')}</h3>
        {showC && activeServers.length > 0 && <><SectionHead icon={<Plug size={13} />} color={C_CONN} label={tr('plugins.section.connectors')} count={activeServers.length} />{activeServers.map(serverRow)}</>}
        {showS && (
          <>
            <div className="st-plug-head">
              <SectionHead inline icon={<Sparkles size={13} />} color={C_SKILL} label={tr('plugins.section.skills')} count={activeSkills.length} />
              <span className="st-inline-gap">
                <Button size="sm" icon={<Upload size={13} />} onClick={() => void importSkillFlow()}>{tr('plugins.skills.import')}</Button>
                <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void openSkillsFolder()}>{tr('plugins.skills.openFolder')}</Button>
                <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => setCreatingSkill(true)}>{tr('plugins.skills.add')}</Button>
              </span>
            </div>
            {activeSkills.map(skillRow)}
          </>
        )}
        {showA && fAgents.length > 0 && (
          <>
            <SectionHead icon={<Bot size={13} />} color={C_AGENT} label={projectDir ? tr('plugins.section.agentsProject', { name: basename(projectDir) }) : tr('plugins.section.agents')} count={fAgents.length} />
            {fAgents.map(agentRow)}
          </>
        )}
        {!loading && activeCount === 0 && (
          <EmptyState
            compact
            icon={<Plug size={22} />}
            title={filter ? tr('plugins.empty.noMatch', { filter }) : tr('plugins.empty.noneActive')}
            description={filter ? undefined : tr('plugins.empty.noneActiveDesc')}
            action={!filter ? <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditor({ open: true, server: null })}>{tr('plugins.addMcp')}</Button> : undefined}
          />
        )}
      </section>

      {offCount > 0 && (
        <section className="st-plug-section">
          <h3 className="nb-section-title">{tr('plugins.notActive')}</h3>
          {showC && offServers.length > 0 && <><SectionHead icon={<Plug size={13} />} color={C_CONN} label={tr('plugins.section.connectors')} count={offServers.length} />{offServers.map(serverRow)}</>}
          {showS && offSkills.length > 0 && <><SectionHead icon={<Sparkles size={13} />} color={C_SKILL} label={tr('plugins.section.skills')} count={offSkills.length} />{offSkills.map(skillRow)}</>}
        </section>
      )}

      {showA && !filter && (
        <Notice
          icon={<Bot size={18} />}
          actions={
            <>
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={revealAgents}>{tr('plugins.agents.showFolder')}</Button>
              <Button size="sm" icon={<Copy size={13} />} onClick={copyExample}>{tr('plugins.agents.copyExample')}</Button>
            </>
          }
        >
          {tr('plugins.agents.noticeA')}<Mono>~/.nimbus/agents</Mono>{tr('plugins.agents.noticeB')}<Mono>&lt;project&gt;/.nimbus/agents</Mono>{tr('plugins.agents.noticeC')}
        </Notice>
      )}

      <div className="st-plug-foot">
        <Link onClick={() => void api.openExternal(MCP_HOME)}>{tr('plugins.footer.findMore')} <ArrowUpRight size={13} className="st-inline-icon" /></Link>
      </div>

      <McpModal open={editor.open} initial={editor.server} existing={servers} onClose={() => setEditor({ open: false, server: null })} onSave={saveServer} />
      <ConfirmDialog
        open={!!removing}
        danger
        title={tr('plugins.remove.title', { name: removing?.name ?? tr('plugins.remove.serverFallback') })}
        description={tr('plugins.remove.desc')}
        confirmLabel={tr('plugins.remove.confirm')}
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) void applyServers(defs().filter((s) => s.id !== removing.id)); setRemoving(null) }}
      />
      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail?.name ?? ''} width={620} bodyScroll>
        {detail && (
          <div className="st-form">
            <div className="st-inline-gap">
              <Badge variant={detail.source === 'builtin' ? 'neutral' : 'accent'}>{detail.source === 'builtin' ? tr('plugins.skill.badgeBuiltin') : detail.source === 'user' ? tr('plugins.agentDetail.userAgent') : tr('plugins.agentDetail.projectAgent')}</Badge>
              {detail.readOnly && <Badge>{tr('plugins.agent.badgeReadOnly')}</Badge>}
              {detail.permissionMode && detail.permissionMode !== 'default' && <Badge>{tr('plugins.agentDetail.modeBadge', { mode: detail.permissionMode })}</Badge>}
            </div>
            <p className="st-agent-desc">{detail.description}</p>
            <div className="st-kv"><span>{tr('plugins.agentDetail.tools')}</span><span>{detail.tools === 'all' ? tr('plugins.agentDetail.allExceptAgent') : detail.tools.join(', ') || tr('plugins.agentDetail.none')}</span></div>
            <div className="st-kv"><span>{tr('plugins.agentDetail.model')}</span><span>{detail.model || tr('plugins.agentDetail.sameAsSession')}</span></div>
            {detail.path && <div className="st-kv"><span>{tr('plugins.agentDetail.file')}</span><span><Mono>{detail.path}</Mono></span></div>}
            <div className="st-kv is-col"><span>{tr('plugins.agentDetail.instructions')}</span><pre className="st-pre">{detail.systemPrompt.length > 1500 ? detail.systemPrompt.slice(0, 1500) + '…' : detail.systemPrompt || tr('plugins.agentDetail.empty')}</pre></div>
            <div className="st-mgr-foot">
              {detail.path && <Button icon={<FolderOpen size={14} />} onClick={() => void api.revealPath(detail.path!).catch(() => undefined)}>{tr('plugins.plugin.showInFinder')}</Button>}
              <Button onClick={() => setDetail(null)}>{tr('plugins.agentDetail.close')}</Button>
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!skillDetail} onClose={() => setSkillDetail(null)} title={skillDetail?.name ?? ''} width={620} bodyScroll>
        {skillDetail && (
          <div className="st-form">
            <div className="st-inline-gap">
              <Badge variant={skillDetail.source === 'builtin' ? 'neutral' : 'accent'}>{skillDetail.source === 'builtin' ? tr('plugins.skill.badgeBuiltin') : skillDetail.source === 'mcp' ? tr('plugins.skill.badgeMcp') : tr('plugins.skillDetail.userSkill')}</Badge>
              {!disabledSkills.has(skillDetail.id) ? <Badge variant="success">{tr('plugins.skillDetail.enabled')}</Badge> : <Badge>{tr('plugins.skillDetail.disabled')}</Badge>}
            </div>
            <p className="st-agent-desc">{skillDetail.description || tr('plugins.skillDetail.noDescription')}</p>
            {skillDetail.path && <div className="st-kv"><span>{tr('plugins.agentDetail.file')}</span><span><Mono>{skillDetail.path}</Mono></span></div>}
            <div className="st-kv is-col">
              <span>{tr('plugins.agentDetail.instructions')}</span>
              {skBody?.loading ? (
                <div className="st-loading"><Spinner size={15} /> {tr('plugins.skillDetail.reading')}</div>
              ) : skBody?.error ? (
                <Notice tone="danger">{tr('plugins.skillDetail.readFailed', { error: skBody.error })}</Notice>
              ) : skBodyText ? (
                <>
                  <pre className="st-pre">{skBodyShown}</pre>
                  {skBodyText.length > 2500 && <span className="st-faint">{tr('plugins.skillDetail.showingFirst', { shown: '2,500', total: skBodyText.length.toLocaleString() })}</span>}
                </>
              ) : (
                <span className="st-faint">{tr('plugins.skillDetail.noInstructions')}</span>
              )}
            </div>
            {!deletableSkill(skillDetail) && <Notice>{skillSourceNote(skillDetail)}</Notice>}
            <div className="st-mgr-foot">
              {deletableSkill(skillDetail) && <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => setDeletingSkill(skillDetail)}>{tr('plugins.skill.deleteSkill')}</Button>}
              <span className="st-spacer" />
              {skillDetail.path && <Button icon={<FolderOpen size={14} />} onClick={() => void api.revealPath(skillDetail.path).catch(() => undefined)}>{tr('plugins.plugin.showInFinder')}</Button>}
              <Button onClick={() => toggleSkill(skillDetail.id, disabledSkills.has(skillDetail.id))}>{disabledSkills.has(skillDetail.id) ? tr('plugins.mcp.enable') : tr('plugins.mcp.disable')}</Button>
              <Button variant="primary" onClick={() => setSkillDetail(null)}>{tr('plugins.agentDetail.close')}</Button>
            </div>
          </div>
        )}
      </Modal>
      <SkillCreateModal open={creatingSkill} busy={skillBusy} onClose={() => setCreatingSkill(false)} onCreate={createSkillFlow} />
      <ConfirmDialog
        open={gDisconnect}
        danger
        title={tr('plugins.google.disconnectTitle')}
        description={tr('plugins.google.disconnectDesc')}
        confirmLabel={tr('plugins.google.disconnectConfirm')}
        onCancel={() => setGDisconnect(false)}
        onConfirm={() => void googleDisconnectFlow()}
      />
      <ConfirmDialog
        open={!!deletingSkill}
        danger
        title={tr('plugins.skill.deleteTitle', { name: deletingSkill?.name ?? tr('plugins.skill.skillFallback') })}
        description={tr('plugins.skill.deleteDesc')}
        confirmLabel={skillBusy ? tr('plugins.skill.deleting') : tr('plugins.skill.deleteSkill')}
        onCancel={() => setDeletingSkill(null)}
        onConfirm={() => { if (!skillBusy) void confirmDeleteSkill() }}
      />
    </div>
  )
}
