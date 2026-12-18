import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowUpRight, Bot, CalendarDays, ChevronDown, Copy, Ellipsis, FileText, FolderOpen, Globe, HardDrive, LayoutGrid, ListFilter, Mail, Plug, Plus, Puzzle, RotateCw, Sheet, Sparkles, Trash2, Pencil, Power, Upload } from 'lucide-react'
import {
  Badge, Button, ConfirmDialog, EmptyState, IconButton, Menu, Modal, SearchInput, Segmented, Select, Spinner, TextArea, TextField, Toggle, toast,
  type MenuItem
} from '../../common'
import { api, uid } from '../../../lib/api'
import { MCP_PRESETS, presetToConfig } from '../../../lib/mcpPresets'
import type { AgentDef, Conversation, McpServerConfig, McpServerState, PluginInfo, SkillInfo } from '../../../lib/types'
import { DText, Dot, Link, Mono, Notice, basename, errMsg, matches, type PageCtx } from '../kit'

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
    if (!m) return { env, error: 'Line ' + (i + 1) + ': use KEY=VALUE' }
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
    if (!m) return { headers, error: 'Line ' + (i + 1) + ': use KEY=VALUE' }
    headers[m[1]] = m[2].trim()
  }
  return { headers }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server'
const clean = (s: McpServerConfig): McpServerConfig => ({ id: s.id, name: s.name, command: s.command ?? '', args: s.args ?? [], env: s.env ?? {}, cwd: s.cwd || undefined, enabled: s.enabled, url: s.url || undefined, headers: s.headers && Object.keys(s.headers).length ? s.headers : undefined, transport: s.transport })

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
  type Transport = 'stdio' | 'http' | 'sse'
  const [name, setName] = useState('')
  const [transport, setTransport] = useState<Transport>('stdio')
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
    if (!n) e.name = 'Give the server a name'
    else if (existing.some((x) => x.id !== initial?.id && x.name.trim().toLowerCase() === n.toLowerCase())) e.name = 'A server with this name already exists'
    if (transport === 'stdio') {
      const cmd = command.trim()
      if (!cmd) e.command = 'Enter the command that starts the server'
      else if (/[\r\n]/.test(cmd)) e.command = 'The command must be a single line. Put arguments below.'
      const pe = parseEnv(env)
      if (pe.error) e.env = pe.error
    } else {
      const u = url.trim()
      if (!u) e.url = 'Enter the server URL'
      else {
        let ok = false
        try { const parsed = new URL(u); ok = parsed.protocol === 'http:' || parsed.protocol === 'https:' } catch { ok = false }
        if (!ok) e.url = 'Enter a valid URL starting with https:// (http:// works too)'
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
      onSave({ id, name: n, command: command.trim(), args: parseArgs(args), env: pe.env, cwd: cwd.trim() || undefined, enabled, transport: 'stdio', url: undefined, headers: undefined })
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
    <Modal open={open} onClose={onClose} title={editing ? 'Edit MCP server' : 'Add MCP server'} width={600} bodyScroll>
      <div className="st-form">
        {!initial && (
          <div className="st-examples">
            <span className="st-faint">Start from an example:</span>
            {EXAMPLES.map((x) => (
              <button key={x.label} type="button" className="st-chip" onClick={() => { setName(x.name); setTransport('stdio'); setCommand(x.command); setArgs(x.args); setTried(false) }}>{x.label}</button>
            ))}
          </div>
        )}
        <TextField data-autofocus label="Name" value={name} onValueChange={setName} placeholder="e.g. Filesystem" error={showErr('name')} onBlur={blur('name')} />
        <div>
          <div className="nb-field-label" style={{ marginBottom: 6 }}>Transport</div>
          <Segmented<Transport> aria-label="Transport" value={transport} onChange={(v) => { setTransport(v); setTried(false) }}
            options={[{ value: 'stdio', label: 'Stdio' }, { value: 'http', label: 'HTTP' }, { value: 'sse', label: 'SSE' }]} />
        </div>
        {!remote ? (
          <>
            <TextField label="Command" mono value={command} onValueChange={setCommand} placeholder="npx" error={showErr('command')} onBlur={blur('command')} hint="The program Nimbus runs. It talks to the server over stdin/stdout." />
            <TextArea label="Arguments" mono rows={3} value={args} onValueChange={setArgs} placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/Users/me/projects'} hint="One per line, or separated by spaces. Use quotes around an argument that contains spaces." />
            <TextArea label="Environment variables" mono rows={3} value={env} onValueChange={setEnv} placeholder={'API_KEY=…\nDEBUG=1'} error={showErr('env')} hint="One KEY=VALUE per line. Stored on this Mac." />
            <div className="st-cwd">
              <TextField label="Working folder (optional)" mono value={cwd} onValueChange={setCwd} placeholder="Defaults to your home folder" />
              <Button onClick={async () => { try { const p = await api.pickFolder(); if (p) setCwd(p) } catch { /* cancelled */ } }}>Browse…</Button>
            </div>
            {command.trim() && (
              <div className="st-preview"><span className="st-faint">Runs:</span> <Mono>{[command.trim(), ...parsedArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a))].join(' ')}</Mono></div>
            )}
          </>
        ) : (
          <>
            <TextField label="URL" mono value={url} onValueChange={setUrl} placeholder={transport === 'sse' ? 'https://example.com/sse' : 'https://example.com/mcp'} error={showErr('url')} onBlur={blur('url')} hint={transport === 'sse' ? 'Legacy SSE endpoint of the MCP server.' : 'Streamable HTTP endpoint of the MCP server.'} />
            <TextArea label="Headers" mono rows={3} value={headersText} onValueChange={setHeadersText} placeholder={'Authorization=Bearer …\nX-Api-Key=…'} error={showErr('headers')} hint="One KEY=VALUE per line. A bearer token goes in as Authorization: Bearer … — headers are stored on this Mac." />
            {url.trim() && (
              <div className="st-preview"><span className="st-faint">Connects to</span> <Mono>{url.trim()}</Mono> <span className="st-faint">over {transport === 'http' ? 'streamable HTTP' : 'SSE'}</span></div>
            )}
          </>
        )}
        <div className="st-mgr-foot">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid} onClick={submit}>{editing ? 'Save' : 'Add server'}</Button>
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
  if (p.includes('.claude/plugins')) return { label: 'Claude', color: '#b97a0f' }
  if (p.includes('/.nimbus/plugins/')) return { label: 'Nimbus', color: C_PLUGIN }
  return { label: 'Project', color: C_AGENT }
}

type GoogleKind = 'gmail' | 'calendar' | 'sheets' | 'docs' | 'drive'
type GoogleStatus = Awaited<ReturnType<typeof api.googleStatus>>
const GOOGLE_KINDS: { kind: GoogleKind; name: string; icon: ReactNode; color: string; blurb: string }[] = [
  { kind: 'gmail', name: 'Gmail', icon: <Mail size={17} />, color: '#d93025', blurb: 'Read and send Gmail messages' },
  { kind: 'calendar', name: 'Google Calendar', icon: <CalendarDays size={17} />, color: '#2f7fc1', blurb: 'Read and create calendar events' },
  { kind: 'sheets', name: 'Google Sheets', icon: <Sheet size={17} />, color: '#188038', blurb: 'Read and append spreadsheet rows' },
  { kind: 'docs', name: 'Google Docs', icon: <FileText size={17} />, color: '#1a73e8', blurb: 'Create and find documents' },
  { kind: 'drive', name: 'Google Drive', icon: <HardDrive size={17} />, color: '#1d9e75', blurb: 'Browse, search and upload files' }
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
  return (
    <div className={'st-plug' + (onClick ? ' is-clickable' : '')} onClick={onClick}>
      {icon}
      <div className="st-plug-main">
        <div className="st-plug-name"><span title={name}>{name}</span>{badges}</div>
        <div className="st-plug-sub">{sub}</div>
      </div>
      <div className="st-plug-side" onClick={(e) => e.stopPropagation()}>
        {toggle ? <Toggle checked={toggle.checked} label={toggle.label} onChange={toggle.onChange} /> : !active && <Badge>Disabled</Badge>}
        {!toggle && !active && onEnable && <Button size="sm" onClick={onEnable}>Enable</Button>}
        {menu && menu.length > 0 && (
          <Menu items={menu} placement="bottom-end" minWidth={180} trigger={(p) => <IconButton {...p} label="More actions" icon={<Ellipsis size={16} />} />} />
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
const statusLabel: Record<McpServerState['status'], string> = { ready: 'Ready', starting: 'Starting…', error: 'Error', stopped: 'Stopped' }

function toolsSummary(a: AgentDef): string {
  if (a.tools === 'all') return 'All tools'
  if (!a.tools.length) return 'No tools'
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
    if (!n) e.name = 'Give the skill a name'
    else if (/[\\/]/.test(n)) e.name = 'The name can’t contain slashes'
    if (!body.trim()) e.body = 'Write the instructions Nimbus should follow'
    if (Object.keys(e).length) { setErrors(e); return }
    const ok = await onCreate({ name: n, description: description.trim(), body: body.trim() })
    if (ok) onClose()
  }

  return (
    <Modal open={open} onClose={onClose} title="Create skill" width={620} bodyScroll>
      <div className="st-form">
        <TextField data-autofocus label="Name" value={name} onValueChange={setName} placeholder="e.g. pdf-forms" error={errors.name} hint="Used as the skill name. Saved in your skills folder." />
        <TextField label="Description" value={description} onValueChange={setDescription} placeholder="One line shown in the skill list" />
        <TextArea label="Instructions" rows={9} value={body} onValueChange={(v) => { setBody(v); setErrors((x) => ({ ...x, body: '' })) }} error={errors.body}
          placeholder={'# pdf-forms\n\nWhen the user asks to fill a form:\n1. Read the form fields first\n2. …'} />
        <div className="st-mgr-foot">
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>Create skill</Button>
        </div>
      </div>
    </Modal>
  )
}

function skillSourceNote(s: SkillInfo): string {
  const src = s.source as string
  if (src === 'builtin') return 'Built-in skills can’t be deleted.'
  if (src === 'mcp') return 'This prompt comes from an MCP server. Manage it in Connectors above.'
  if (src === 'plugin') return 'Plugin skills are managed by disabling the plugin.'
  return 'Only your own skills can be deleted.'
}

/* ------------------------------------ page --------------------------------- */

export function PluginsPage({ ctx }: { ctx: PageCtx }) {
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
    try { setMcp(await api.mcpApply(next.map(clean))); setMcpErr('') } catch (e) { setMcpErr(errMsg(e)); toast({ title: 'Couldn’t update MCP servers', body: errMsg(e), kind: 'error' }) }
  }
  const defs = (): McpServerConfig[] => servers.map(clean)
  const setEnabled = (id: string, enabled: boolean) => void applyServers(defs().map((s) => (s.id === id ? { ...s, enabled } : s)))
  const restart = async (id: string) => {
    const base = defs()
    try {
      await api.mcpApply(base.map((s) => (s.id === id ? { ...s, enabled: false } : s)))
      setMcp(await api.mcpApply(base.map((s) => (s.id === id ? { ...s, enabled: true } : s))))
      toast({ title: 'Server restarted' })
    } catch (e) { toast({ title: 'Couldn’t restart', body: errMsg(e), kind: 'error' }) }
  }
  const saveServer = (s: McpServerConfig) => {
    const base = defs()
    const exists = base.some((x) => x.id === s.id)
    void applyServers(exists ? base.map((x) => (x.id === s.id ? s : x)) : [...base, s])
    setEditor({ open: false, server: null })
    toast({ title: exists ? 'Server updated' : 'Server added', body: s.name, kind: 'success' })
  }
  const togglePlugin = async (p: PluginInfo, on: boolean) => {
    const base = plugins ?? []
    const ids = base.filter((x) => (x.id === p.id ? on : x.enabled)).map((x) => x.id)
    try {
      const next = await api.pluginsSetEnabled(ids)
      setPlugins(next)
      ctx.patch('capabilities.disabledPlugins', next.filter((x) => !x.enabled).map((x) => x.id))
    } catch (e) {
      toast({ title: 'Couldn’t update plugin', body: errMsg(e), kind: 'error' })
      void loadPlugins()
    }
  }
  const openPluginsFolder = async () => {
    try { await api.openPluginsFolder() } catch (e) { toast({ title: 'Couldn’t open the plugins folder', body: errMsg(e), kind: 'error' }); return }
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
        toast({ title: 'Signed in to Google', body: r.email, kind: 'success' })
        await loadGoogle()
        void loadMcp()
      } else {
        toast({ title: 'Couldn’t connect', body: r.error || 'Sign-in didn’t finish. Check your Client ID and secret, then try again.', kind: 'error' })
      }
    } catch (e) {
      toast({ title: 'Couldn’t connect', body: errMsg(e), kind: 'error' })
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
      toast({ title: 'Disconnected', kind: 'success' })
      await loadGoogle()
      void loadMcp()
    } catch (e) {
      toast({ title: 'Couldn’t disconnect', body: errMsg(e), kind: 'error' })
    } finally {
      setGBusy(false)
    }
  }
  const toggleSkill = (id: string, on: boolean) => {
    const dis = new Set(config.capabilities.disabledSkills)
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
      toast({ title: 'Skill deleted', body: sk.name, kind: 'success' })
    } catch (e) {
      toast({ title: 'Couldn’t delete skill', body: errMsg(e), kind: 'error' })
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
      toast({ title: 'Skill created', body: input.name, kind: 'success' })
      return true
    } catch (e) {
      toast({ title: 'Couldn’t create skill', body: errMsg(e), kind: 'error' })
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
      if (next.length > before) toast({ title: 'Skill imported', kind: 'success' })
    } catch (e) {
      toast({ title: 'Import failed', body: errMsg(e), kind: 'error' })
    }
  }
  const openSkillsFolder = async () => {
    try { await api.openSkillsFolder() } catch (e) { toast({ title: 'Couldn’t open the skills folder', body: errMsg(e), kind: 'error' }) }
  }

  const agentsDir = home ? home + '/.nimbus/agents' : ''
  const revealAgents = async () => {
    try {
      if (!agentsDir) throw new Error('no home')
      await api.revealPath(agentsDir)
    } catch {
      toast({ title: 'Agents folder doesn’t exist yet', body: 'Create it with: mkdir -p ~/.nimbus/agents', kind: 'warning' })
    }
  }
  const copyExample = async () => {
    try { await navigator.clipboard.writeText(AGENT_EXAMPLE); toast({ title: 'Example agent copied', body: 'Save it as ~/.nimbus/agents/code-reviewer.md', kind: 'success' }) }
    catch { toast({ title: 'Couldn’t copy', kind: 'error' }) }
  }

  /* ---- filtering / sorting ---- */
  const cmpName = (a: { name: string }, b: { name: string }) => (sort === 'name-desc' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name))
  const fServers = servers.filter((s) => matches(filter, s.name + ' ' + (s.command ?? '') + ' ' + (s.args ?? []).join(' ') + ' ' + (s.url ?? '') + ' ' + (s.transport ?? '') + ' connector mcp server remote http sse')).sort((a, b) => (sort === 'status' ? statusRank[a.status] - statusRank[b.status] || cmpName(a, b) : cmpName(a, b)))
  const disabledSkills = new Set(config.capabilities.disabledSkills)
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
    const menu: MenuItem[] = [
      { id: 'edit', label: 'Edit', icon: <Pencil size={14} />, onSelect: () => setEditor({ open: true, server: clean(s) }) },
      ...(s.enabled ? [{ id: 'restart', label: 'Restart', icon: <RotateCw size={14} />, onSelect: () => void restart(s.id) }] : []),
      { id: 'toggle', label: s.enabled ? 'Disable' : 'Enable', icon: <Power size={14} />, onSelect: () => setEnabled(s.id, !s.enabled) },
      { id: 'sep', type: 'separator' },
      { id: 'remove', label: 'Remove', icon: <Trash2 size={14} />, danger: true, onSelect: () => setRemoving(clean(s)) }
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
    const stateText = !s.enabled ? 'Disabled' : statusLabel[st]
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
              aria-label={t.name + ' permission'}
              onChange={(v) => setToolPolicy(s.id, t.name, v)}
              options={[
                { value: 'ask', label: 'Needs approval' },
                { value: 'allow', label: 'Always allowed' },
                { value: 'deny', label: 'Blocked' }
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
              <Badge>{remoteT ? 'Remote MCP server' : 'Local MCP server'}</Badge>
              {remoteT && <KindBadge label={remoteT === 'http' ? 'HTTP' : 'SSE'} color={remoteT === 'http' ? C_CONN : '#8b5cf6'} />}
              {pluginName && pluginName !== s.name && <Badge>{pluginName}</Badge>}
            </div>
            <div className="st-plug-sub">
              {remoteT ? <span title={s.url}><Mono>{s.url}</Mono></span> : <Mono>{s.command} {(s.args ?? []).join(' ')}</Mono>}
            </div>
          </div>
          <div className="st-plug-side">
            <span className="st-mcp-state">{stateText}</span>
            <Toggle checked={s.enabled} label={s.name} onChange={(v) => setEnabled(s.id, v)} />
            <Menu items={menu} placement="bottom-end" minWidth={180} trigger={(p) => <IconButton {...p} label="More actions" icon={<Ellipsis size={16} />} />} />
            <IconButton
              label={expanded ? 'Collapse tools' : 'Expand tools'}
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
                Connect the server to see its tools.
                {s.enabled && st === 'error' && s.error && <span className="st-err"> {s.error}</span>}
                {!s.enabled && <span className="st-faint"> Enable the server above to connect.</span>}
              </div>
            ) : (
              <>
                <div className="st-mcp-summary">
                  <span>Tools ({tools.length}) · {allowN} always allowed · {denyN} blocked</span>
                  <span className="st-inline-gap">
                    <Button size="sm" variant="ghost" onClick={() => setAllToolPolicies(s.id, tools, 'allow')}>Allow all</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAllToolPolicies(s.id, tools, 'ask')}>Ask for all</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAllToolPolicies(s.id, tools, 'deny')}>Block all</Button>
                  </span>
                </div>
                {readTools.length > 0 && toolGroup('Read-only tools', readTools)}
                {writeTools.length > 0 && toolGroup('Write/delete tools', writeTools)}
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
        badges={<><Badge>Skill</Badge><Badge>{src === 'builtin' ? 'Built in' : src === 'mcp' ? 'MCP prompt' : 'Installed locally'}</Badge></>}
        sub={<span className="st-clamp" title={s.description}>{s.description || 'No description'}</span>}
        menu={[
          { id: 'view', label: 'View details', icon: <Sparkles size={14} />, onSelect: () => setSkillDetail(s) },
          { id: 'toggle', label: on ? 'Disable' : 'Enable', icon: <Power size={14} />, onSelect: () => toggleSkill(s.id, !on) },
          ...(s.path ? [{ id: 'reveal', label: 'Show in Finder', icon: <FolderOpen size={14} />, onSelect: () => void api.revealPath(s.path).catch(() => toast({ title: 'File not found', kind: 'warning' })) }] : []),
          ...(deletableSkill(s) ? [
            { id: 'sep-del', type: 'separator' as const },
            { id: 'delete', label: 'Delete skill', icon: <Trash2 size={14} />, danger: true, onSelect: () => setDeletingSkill(s) }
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
          <Badge variant={a.source === 'builtin' ? 'neutral' : 'accent'}>{a.source === 'builtin' ? 'Built in' : a.source === 'user' ? 'User' : 'Project'}</Badge>
          {a.readOnly && <Badge>Read-only</Badge>}
        </>
      }
      sub={<><span className="st-clamp" title={a.description}>{a.description}</span><span className="st-faint">{toolsSummary(a)}{a.model ? ' · ' + a.model : ''}</span></>}
      menu={[
        { id: 'view', label: 'View details', onSelect: () => setDetail(a) },
        ...(a.path ? [{ id: 'reveal', label: 'Show in Finder', icon: <FolderOpen size={14} />, onSelect: () => void api.revealPath(a.path!).catch(() => undefined) }] : [])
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
                {p.skills > 0 && <span className="st-count-chip" style={chip('#d97706')}><Sparkles size={11} />{p.skills} skill{p.skills === 1 ? '' : 's'}</span>}
                {p.agents > 0 && <span className="st-count-chip" style={chip('#0e9384')}><Bot size={11} />{p.agents} agent{p.agents === 1 ? '' : 's'}</span>}
                {p.mcpServers > 0 && <span className="st-count-chip" style={chip(C_CONN)}><Plug size={11} />{p.mcpServers} server{p.mcpServers === 1 ? '' : 's'}</span>}
                <span className="st-plug-pathmono" title={p.path}><Mono>{p.path}</Mono></span>
              </span>
            </>
          }
          menu={[
            { id: 'folder', label: 'Show in Finder', icon: <FolderOpen size={14} />, onSelect: () => void api.revealPath(p.path).catch(() => toast({ title: 'Folder not found', body: p.path, kind: 'warning' })) },
            { id: 'toggle', label: p.enabled ? 'Disable' : 'Enable', icon: <Power size={14} />, onSelect: () => void togglePlugin(p, !p.enabled) }
          ]}
        />
        {expanded && (
          <div className="st-plug-detail">
            {pSkills.length > 0 && (
              <>
                <SectionHead inline icon={<Sparkles size={13} />} color={C_SKILL} label="Skills" count={pSkills.length} />
                {pSkills.map((sk) => detailRow('sk:' + sk.id, <Sparkles size={14} />, '#d97706', sk.name, sk.description || '', { checked: !disabledSkills.has(sk.id), label: sk.name, onChange: (v) => toggleSkill(sk.id, v) }))}
              </>
            )}
            {pAgents.length > 0 && (
              <>
                <SectionHead inline icon={<Bot size={13} />} color={C_AGENT} label="Agents" count={pAgents.length} />
                {pAgents.map((ag) => detailRow('ag:' + ag.name, <Bot size={14} />, '#0e9384', ag.name, ag.description || '', { checked: !disabledAgents.has(ag.name), label: ag.name, onChange: (v) => toggleAgent(ag.name, v) }))}
              </>
            )}
            {pServers.length > 0 && (
              <>
                <SectionHead inline icon={<Plug size={13} />} color={C_CONN} label="MCP servers" count={pServers.length} />
                {pServers.map((sv) => (
                  <div key={sv.id} className="st-plug-detail-row">
                    <Tile glyph={<Plug size={14} />} color={C_CONN} sm />
                    <div className="st-mgr-text">
                      <div className="st-mgr-name st-mono-name">{sv.name}</div>
                      <div className="st-mgr-sub">{sv.enabled ? sv.status : 'disabled'}{sv.tools.length ? ' · ' + sv.tools.length + ' tools' : ''}</div>
                    </div>
                  </div>
                ))}
                <div className="st-faint st-plug-detail-hint">Per-tool permissions for these servers are managed on their cards below.</div>
              </>
            )}
            {pSkills.length === 0 && pAgents.length === 0 && pServers.length === 0 && (
              <div className="st-faint">No skills, agents or MCP servers found in this plugin folder yet.</div>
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
    { id: 'mcp', label: 'Add MCP server…', icon: <Plug size={14} />, onSelect: () => setEditor({ open: true, server: null }) },
    { id: 'skills', label: 'Open skills folder', icon: <FolderOpen size={14} />, onSelect: () => void openSkillsFolder() },
    { id: 'skill-new', label: 'Create skill…', icon: <Sparkles size={14} />, onSelect: () => setCreatingSkill(true) },
    { id: 'skill-import', label: 'Import skill…', icon: <Upload size={14} />, onSelect: () => void importSkillFlow() },
    { id: 'agents', label: 'Show agents folder', icon: <FolderOpen size={14} />, onSelect: () => void revealAgents() },
    { id: 'plugins', label: 'Open plugins folder', icon: <FolderOpen size={14} />, onSelect: () => void openPluginsFolder() }
  ]
  const sortMenu: MenuItem[] = [
    { id: 'name', label: 'Name (A–Z)', checked: sort === 'name', onSelect: () => setSort('name') },
    { id: 'name-desc', label: 'Name (Z–A)', checked: sort === 'name-desc', onSelect: () => setSort('name-desc') },
    { id: 'status', label: 'Needs attention first', checked: sort === 'status', onSelect: () => setSort('status') }
  ]

  return (
    <div className="st-plugins">
      <div className="st-plug-bar">
        <SearchInput variant="outlined" value={filter} onChange={setFilter} placeholder="Filter your plugins" />
        <Segmented<Kind> size="md" aria-label="Plugin type" value={kind} onChange={setKind}
          options={[{ value: 'all', label: 'All', icon: <LayoutGrid size={14} /> }, { value: 'connectors', label: 'Connectors', icon: <Plug size={14} /> }, { value: 'skills', label: 'Skills', icon: <Sparkles size={14} /> }, { value: 'agents', label: 'Agents', icon: <Bot size={14} /> }]} />
        <Menu items={sortMenu} placement="bottom-end" minWidth={190} trigger={(p) => <IconButton {...p} size="md" label="Sort" icon={<ListFilter size={17} />} />} />
        <Menu items={addMenu} placement="bottom-end" minWidth={200} trigger={(p) => <Button {...p} variant="primary" icon={<Plus size={14} />}>Add</Button>} />
      </div>

      {mcpErr && showC && (
        <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadMcp()}>Try again</Button>}>Couldn’t reach the MCP service ({mcpErr}). Your saved servers are shown, but their status is unknown.</Notice>
      )}
      {skillsErr && showS && <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadSkills()}>Try again</Button>}>Couldn’t read skills: {skillsErr}</Notice>}
      {agentsErr && showA && <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadAgents(projectDir)}>Try again</Button>}>Couldn’t read agents: {agentsErr}</Notice>}

      {loading && <div className="st-loading"><Spinner size={16} /> Loading plugins…</div>}

      {showP && (
        <section className="st-plug-section">
          <div className="st-plug-head">
            <span className="st-inline-gap">
              <span className="st-sec-chip st-sec-chip-lg" style={{ background: 'color-mix(in srgb, ' + C_PLUGIN + ' 18%, transparent)', color: C_PLUGIN }} aria-hidden><Puzzle size={15} /></span>
              <h3 className="nb-section-title">Local plugins</h3>
            </span>
            <Button size="sm" icon={<FolderOpen size={13} />} onClick={openPluginsFolder}>Open plugins folder</Button>
          </div>
          <p className="st-plug-hint">Claude plugin folders in ~/.claude/plugins are discovered automatically.</p>
          {pluginsErr && <Notice tone="warn" actions={<Button size="sm" onClick={() => void loadPlugins()}>Try again</Button>}>Couldn’t read local plugins: {pluginsErr}</Notice>}
          {plugins === null && !pluginsErr ? (
            <div className="st-loading"><Spinner size={16} /> Loading local plugins…</div>
          ) : fPlugins.length ? (
            fPlugins.map(pluginRow)
          ) : (
            <EmptyState compact icon={<Puzzle size={22} />} title={filter ? 'No plugins match “' + filter + '”' : 'No local plugins yet'} description={filter ? undefined : 'Plugins bundle skills, agents and MCP servers. Open the plugins folder to add one.'} action={!filter ? <Button size="sm" icon={<FolderOpen size={13} />} onClick={openPluginsFolder}>Open plugins folder</Button> : undefined} />
          )}
        </section>
      )}

      {showC && (
        <section className="st-plug-section">
          <SectionHead icon={<Globe size={13} />} color={C_GOOGLE} label="Google connectors" />
          <div className="st-google-creds">
            <DText
              label="Client ID"
              mono
              value={config.capabilities.googleConnectors.clientId}
              placeholder="… .apps.googleusercontent.com"
              aria-label="Google Client ID"
              onCommit={(v) => ctx.patch('capabilities.googleConnectors.clientId', v.trim())}
            />
            <DText
              label="Client Secret"
              mono
              type="password"
              autoComplete="off"
              value={config.capabilities.googleConnectors.clientSecret}
              placeholder="GOCSPX-…"
              aria-label="Google Client Secret"
              onCommit={(v) => ctx.patch('capabilities.googleConnectors.clientSecret', v.trim())}
            />
          </div>
          <p className="st-hint">
            One sign-in unlocks Gmail, Calendar, Sheets, Docs and Drive. Create an OAuth &ldquo;Desktop app&rdquo; client in Google Cloud Console, enable those five APIs, and add this exact redirect URI (no trailing slash) under Authorized redirect URIs:{' '}
            <Mono>http://127.0.0.1:8765</Mono>{' '}
            <Link onClick={() => { void navigator.clipboard?.writeText('http://127.0.0.1:8765').catch(() => undefined); toast({ title: 'Redirect URI copied' }) }}>Copy</Link>{' · '}
            <Link onClick={() => void api.openExternal('https://console.cloud.google.com/apis/credentials')}>Open Google Cloud Console <ArrowUpRight size={12} className="st-inline-icon" /></Link>
          </p>
          {gErr && <Notice tone="warn">Couldn’t read Google connection status: {gErr}</Notice>}
          {(() => {
            const credsMissing = !config.capabilities.googleConnectors.clientId.trim() || !config.capabilities.googleConnectors.clientSecret.trim()
            const anyConnected = GOOGLE_KINDS.some((g) => gStatus?.[g.kind]?.connected)
            const allConnected = GOOGLE_KINDS.every((g) => gStatus?.[g.kind]?.connected)
            return (
              <div className="st-google-actions">
                {!allConnected && (
                  <Button variant="primary" loading={gBusy} disabled={credsMissing || gBusy} title={credsMissing ? 'Enter your Client ID and Client Secret above first' : undefined} onClick={() => void googleConnectFlow()}>Sign in with Google</Button>
                )}
                {anyConnected && (
                  <Button variant="danger" disabled={gBusy} onClick={() => setGDisconnect(true)}>Disconnect Google</Button>
                )}
                {anyConnected && !allConnected && <span className="st-faint">Some services are missing from this sign-in — sign in again to grant them all.</span>}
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
                  <div className="st-plug-name"><span title={g.name}>{g.name}</span>{connected && <KindBadge label="Connected" color="#1d9e75" />}</div>
                  <div className="st-plug-sub">
                    <span className="st-inline"><Dot tone={connected ? 'ok' : 'idle'} />{st ? connected ? 'Connected as ' + (st.email || 'your Google account') : 'Not connected' : 'Checking…'}</span>
                    <span className="st-faint"> · {g.blurb}</span>
                  </div>
                </div>
              </div>
            )
          })}
          <p className="st-google-note">Tools appear under Connectors below once connected — manage per-tool permissions there.</p>
        </section>
      )}

      {showC && (
        <section className="st-plug-section">
          <SectionHead icon={<Plug size={13} />} color={C_CONN} label="Presets" count={MCP_PRESETS.length} />
          <p className="st-plug-hint">Start from a preset — it opens in the MCP editor, ready to finish and enable.</p>
          {MCP_PRESETS.map((preset) => (
            <div key={preset.id} className="st-plug">
              <Tile glyph={<Plug size={17} />} color={C_CONN} />
              <div className="st-plug-main">
                <div className="st-plug-name"><span title={preset.name}>{preset.name}</span></div>
                <div className="st-plug-sub">{preset.blurb}</div>
              </div>
              <div className="st-plug-side">
                <Button size="sm" icon={<Plus size={13} />} onClick={() => setEditor({ open: true, server: presetToConfig(preset) })}>Add</Button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="st-plug-section">
        <h3 className="nb-section-title">Active</h3>
        {showC && activeServers.length > 0 && <><SectionHead icon={<Plug size={13} />} color={C_CONN} label="Connectors" count={activeServers.length} />{activeServers.map(serverRow)}</>}
        {showS && (
          <>
            <div className="st-plug-head">
              <SectionHead inline icon={<Sparkles size={13} />} color={C_SKILL} label="Skills" count={activeSkills.length} />
              <span className="st-inline-gap">
                <Button size="sm" icon={<Upload size={13} />} onClick={() => void importSkillFlow()}>Import skill</Button>
                <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void openSkillsFolder()}>Open folder</Button>
                <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => setCreatingSkill(true)}>Add skill</Button>
              </span>
            </div>
            {activeSkills.map(skillRow)}
          </>
        )}
        {showA && fAgents.length > 0 && (
          <>
            <SectionHead icon={<Bot size={13} />} color={C_AGENT} label={'Agents' + (projectDir ? ' · project: ' + basename(projectDir) : '')} count={fAgents.length} />
            {fAgents.map(agentRow)}
          </>
        )}
        {!loading && activeCount === 0 && (
          <EmptyState
            compact
            icon={<Plug size={22} />}
            title={filter ? 'Nothing matches “' + filter + '”' : 'Nothing active yet'}
            description={filter ? undefined : 'Add an MCP server to give Nimbus new tools, or drop a skill into your skills folder.'}
            action={!filter ? <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditor({ open: true, server: null })}>Add MCP server</Button> : undefined}
          />
        )}
      </section>

      {offCount > 0 && (
        <section className="st-plug-section">
          <h3 className="nb-section-title">Not active</h3>
          {showC && offServers.length > 0 && <><SectionHead icon={<Plug size={13} />} color={C_CONN} label="Connectors" count={offServers.length} />{offServers.map(serverRow)}</>}
          {showS && offSkills.length > 0 && <><SectionHead icon={<Sparkles size={13} />} color={C_SKILL} label="Skills" count={offSkills.length} />{offSkills.map(skillRow)}</>}
        </section>
      )}

      {showA && !filter && (
        <Notice
          icon={<Bot size={18} />}
          actions={
            <>
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={revealAgents}>Show agents folder</Button>
              <Button size="sm" icon={<Copy size={13} />} onClick={copyExample}>Copy example agent</Button>
            </>
          }
        >
          Add your own agents as Markdown files in <Mono>~/.nimbus/agents</Mono> (every project) or <Mono>&lt;project&gt;/.nimbus/agents</Mono> (one project). A project agent overrides a user agent, which overrides a built-in one with the same name.
        </Notice>
      )}

      <div className="st-plug-foot">
        <Link onClick={() => void api.openExternal(MCP_HOME)}>Find and add more plugins <ArrowUpRight size={13} className="st-inline-icon" /></Link>
      </div>

      <McpModal open={editor.open} initial={editor.server} existing={servers} onClose={() => setEditor({ open: false, server: null })} onSave={saveServer} />
      <ConfirmDialog
        open={!!removing}
        danger
        title={'Remove ' + (removing?.name ?? 'server') + '?'}
        description="Nimbus stops the server and forgets its settings. Your files are not touched."
        confirmLabel="Remove"
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) void applyServers(defs().filter((s) => s.id !== removing.id)); setRemoving(null) }}
      />
      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail?.name ?? ''} width={620} bodyScroll>
        {detail && (
          <div className="st-form">
            <div className="st-inline-gap">
              <Badge variant={detail.source === 'builtin' ? 'neutral' : 'accent'}>{detail.source === 'builtin' ? 'Built in' : detail.source === 'user' ? 'User agent' : 'Project agent'}</Badge>
              {detail.readOnly && <Badge>Read-only</Badge>}
              {detail.permissionMode && detail.permissionMode !== 'default' && <Badge>{detail.permissionMode} mode</Badge>}
            </div>
            <p className="st-agent-desc">{detail.description}</p>
            <div className="st-kv"><span>Tools</span><span>{detail.tools === 'all' ? 'Every tool except Agent' : detail.tools.join(', ') || 'None'}</span></div>
            <div className="st-kv"><span>Model</span><span>{detail.model || 'Same as the session'}</span></div>
            {detail.path && <div className="st-kv"><span>File</span><span><Mono>{detail.path}</Mono></span></div>}
            <div className="st-kv is-col"><span>Instructions</span><pre className="st-pre">{detail.systemPrompt.length > 1500 ? detail.systemPrompt.slice(0, 1500) + '…' : detail.systemPrompt || '(empty)'}</pre></div>
            <div className="st-mgr-foot">
              {detail.path && <Button icon={<FolderOpen size={14} />} onClick={() => void api.revealPath(detail.path!).catch(() => undefined)}>Show in Finder</Button>}
              <Button onClick={() => setDetail(null)}>Close</Button>
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!skillDetail} onClose={() => setSkillDetail(null)} title={skillDetail?.name ?? ''} width={620} bodyScroll>
        {skillDetail && (
          <div className="st-form">
            <div className="st-inline-gap">
              <Badge variant={skillDetail.source === 'builtin' ? 'neutral' : 'accent'}>{skillDetail.source === 'builtin' ? 'Built in' : skillDetail.source === 'mcp' ? 'MCP prompt' : 'User skill'}</Badge>
              {!disabledSkills.has(skillDetail.id) ? <Badge variant="success">Enabled</Badge> : <Badge>Disabled</Badge>}
            </div>
            <p className="st-agent-desc">{skillDetail.description || 'No description.'}</p>
            {skillDetail.path && <div className="st-kv"><span>File</span><span><Mono>{skillDetail.path}</Mono></span></div>}
            <div className="st-kv is-col">
              <span>Instructions</span>
              {skBody?.loading ? (
                <div className="st-loading"><Spinner size={15} /> Reading skill…</div>
              ) : skBody?.error ? (
                <Notice tone="danger">Couldn’t read this skill file: {skBody.error}</Notice>
              ) : skBodyText ? (
                <>
                  <pre className="st-pre">{skBodyShown}</pre>
                  {skBodyText.length > 2500 && <span className="st-faint">Showing the first 2,500 of {skBodyText.length.toLocaleString()} characters.</span>}
                </>
              ) : (
                <span className="st-faint">No instructions in this skill file.</span>
              )}
            </div>
            {!deletableSkill(skillDetail) && <Notice>{skillSourceNote(skillDetail)}</Notice>}
            <div className="st-mgr-foot">
              {deletableSkill(skillDetail) && <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => setDeletingSkill(skillDetail)}>Delete skill</Button>}
              <span className="st-spacer" />
              {skillDetail.path && <Button icon={<FolderOpen size={14} />} onClick={() => void api.revealPath(skillDetail.path).catch(() => undefined)}>Show in Finder</Button>}
              <Button onClick={() => toggleSkill(skillDetail.id, disabledSkills.has(skillDetail.id))}>{disabledSkills.has(skillDetail.id) ? 'Enable' : 'Disable'}</Button>
              <Button variant="primary" onClick={() => setSkillDetail(null)}>Close</Button>
            </div>
          </div>
        )}
      </Modal>
      <SkillCreateModal open={creatingSkill} busy={skillBusy} onClose={() => setCreatingSkill(false)} onCreate={createSkillFlow} />
      <ConfirmDialog
        open={gDisconnect}
        danger
        title="Disconnect Google?"
        description="Nimbus forgets your Google sign-in (Gmail, Calendar, Sheets, Docs and Drive all share it) and revokes it; the Google tools disappear. Your Google account and data are untouched — reconnect any time."
        confirmLabel="Disconnect"
        onCancel={() => setGDisconnect(false)}
        onConfirm={() => void googleDisconnectFlow()}
      />
      <ConfirmDialog
        open={!!deletingSkill}
        danger
        title={'Delete "' + (deletingSkill?.name ?? 'skill') + '"?'}
        description="The skill is removed from your skills folder and Nimbus stops using it right away. This can't be undone."
        confirmLabel={skillBusy ? 'Deleting…' : 'Delete skill'}
        onCancel={() => setDeletingSkill(null)}
        onConfirm={() => { if (!skillBusy) void confirmDeleteSkill() }}
      />
    </div>
  )
}
