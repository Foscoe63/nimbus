// Permission policy for agent tool calls. Pure Node (no electron imports) so it can be tested directly.
import os from 'os'
import path from 'path'
import type { PermissionMode, PermissionRequest } from '../../shared/types'
import { expandHome } from './env'

type Kind = PermissionRequest['kind'] | 'android'

/** Summaries that must never be classifier-approved (still ask or deny per policy). */
export function classifierBlocked(summary: string): boolean {
  return /\bsudo\b|unsandboxed|sandbox escape|rm\s+-rf|force-push|git\s+push[^\n]*(--force|\s-f\b|\+\S)|curl[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh|wget[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh|mkfs|dd\s+[^\n]*of=\/dev|diskutil\s+(erase|partition)|recursively deletes/i.test(summary)
}

export interface PolicyOptions {
  /** active Bash sandbox mode (for sandbox-escape prompts) */
  sandbox?: string
  /** spill-output directory: reads inside are always allowed */
  toolOutputsRoot?: string
  artifactsRoot?: string
  /** full MCP tool names auto-allowed by per-tool policy ('allow') */
  toolAllow?: Set<string>
  /** app dirs (userData + ~/.nimbus): readable always; writes auto-allowed */
  appDirs?: string[]
  mode: PermissionMode
  bypass: boolean
  /** allow edits/writes inside the project without asking even in manual mode (subagent mode acceptEdits) */
  acceptEdits?: boolean
  /** turn every would-be prompt into a denial (subagent mode dontAsk) */
  dontAsk?: boolean
  cwd: string
  trusted: string[]
  allowedSites: () => string[]
  /** invoked when a memo is newly remembered (services layer persists it to config) */
  onRemember?: (memo: Memo) => void
}

export type Verdict =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }
  | { decision: 'ask'; kind: PermissionRequest['kind']; summary: string; memo: Memo }

/** What "Always allow" remembers for the rest of the run. */
export interface Memo {
  kind: Kind
  /** bash: command prefixes; path kinds: directory; network: host; mcp: exposed tool name */
  keys: string[]
  /** risky operations are never covered by a remembered allow */
  risky: boolean
}

// ---------------------------------------------------------------- helpers
const SYSTEM_PREFIXES = ['/etc', '/usr', '/bin', '/sbin', '/System', '/Library', '/Applications', '/private/etc', '/var/root', '/opt', '/dev', '/boot']
const ROOT_CLASS = new Set([
  '/', '/Users', '/System', '/Library', '/usr', '/etc', '/bin', '/sbin', '/var', '/Applications', '/private', '/opt', '/dev', '/home', '/Volumes'
])
const SENSITIVE_NAMES = new Set(['.zshrc', '.zprofile', '.zshenv', '.bashrc', '.bash_profile', '.profile', '.npmrc', '.netrc', '.gitconfig', '.pypirc'])
const SENSITIVE_DIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config', '.claude']

export function normalizeRoots(cwd: string, trusted: string[]): string[] {
  return [cwd, ...trusted].filter(Boolean).map((p) => path.resolve(expandHome(p)))
}

export function isInside(p: string, roots: string[]): boolean {
  const abs = path.resolve(p)
  return roots.some((r) => abs === r || abs.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
}

function isSystemPath(abs: string): boolean {
  return SYSTEM_PREFIXES.some((p) => abs === p || abs.startsWith(p + '/')) && !abs.startsWith('/private/var/folders')
}

/** Dotfiles / dotdirs that are risky to modify: shell rc files, ssh/cloud config, .git internals, anything dot-level in $HOME. */
export function isSensitivePath(abs: string, cwd: string): boolean {
  if (isSystemPath(abs)) return true
  const home = os.homedir()
  const parts = abs.split('/').filter(Boolean)
  if (parts.includes('.git') && /\/\.git(\/|$)/.test(abs) && !/\/\.git\/info\/exclude$/.test(abs)) return true
  const base = path.basename(abs)
  if (SENSITIVE_NAMES.has(base)) return true
  if (parts.some((p) => SENSITIVE_DIRS.includes(p)) && (abs.startsWith(home + '/') || !abs.startsWith(cwd))) return true
  if (abs.startsWith(home + '/')) {
    const rel = abs.slice(home.length + 1)
    if (rel.startsWith('.') && !abs.startsWith(cwd + '/') && cwd !== abs) return true
  }
  return false
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase() } catch { return '' }
}

export function siteAllowed(url: string, sites: string[]): boolean {
  const host = hostOf(url)
  if (!host) return false
  for (let s of sites) {
    s = s.trim().toLowerCase()
    if (!s) continue
    if (s.includes('://')) s = hostOf(s)
    s = s.replace(/^\*\./, '').replace(/\/.*$/, '')
    if (host === s || host.endsWith('.' + s)) return true
  }
  return false
}

// ---------------------------------------------------------------- shell analysis
export interface SimpleCommand {
  words: string[]
  redirects: string[]
}

/** Very small shell tokenizer: splits on ; && || | & newline, strips quotes, collects redirect targets. */
export function parseShell(cmd: string): SimpleCommand[] {
  const out: SimpleCommand[] = []
  let words: string[] = []
  let redirects: string[] = []
  let cur = ''
  let has = false
  let quote: '' | "'" | '"' = ''
  let pendingRedirect = false
  const endWord = (): void => {
    if (!has) return
    if (pendingRedirect) { redirects.push(cur); pendingRedirect = false }
    else if (/^\d*>>?&?\d*$/.test(cur) || cur === '&>' ) pendingRedirect = !/&\d+$/.test(cur)
    else if (/^\d*>>?[^&]/.test(cur)) redirects.push(cur.replace(/^\d*>>?/, ''))
    else words.push(cur)
    cur = ''
    has = false
  }
  const endCmd = (): void => {
    endWord()
    if (words.length || redirects.length) out.push({ words, redirects })
    words = []
    redirects = []
    pendingRedirect = false
  }
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && i + 1 < cmd.length) cur += cmd[++i]
      else cur += c
      continue
    }
    if (c === "'" || c === '"') { quote = c; has = true; continue }
    if (c === '\\' && i + 1 < cmd.length) { cur += cmd[++i]; has = true; continue }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && cmd[i + 1] !== '>' && cmd[i - 1] !== '>')) {
      endCmd()
      if ((c === '|' || c === '&') && cmd[i + 1] === c) i++
      continue
    }
    if (c === ' ' || c === '\t') { endWord(); continue }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      // subshell/group delimiters when standalone; keep inside words like ${VAR}
      if (!has && (c === '(' || c === '{') && (cmd[i + 1] === ' ' || cmd[i + 1] === undefined)) continue
      if (!has && (c === ')' || c === '}')) continue
    }
    cur += c
    has = true
  }
  endCmd()
  return out
}

const WRAPPERS = new Set(['sudo', 'doas', 'command', 'env', 'nohup', 'time', 'exec', 'nice', 'xargs', 'builtin'])

function stripWrappers(words: string[]): { words: string[]; sudo: boolean } {
  let i = 0
  let sudo = false
  while (i < words.length) {
    const w = words[i]
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue }
    if (WRAPPERS.has(w)) {
      if (w === 'sudo' || w === 'doas') sudo = true
      i++
      while (i < words.length && words[i].startsWith('-') && w !== 'xargs') i++
      continue
    }
    break
  }
  return { words: words.slice(i), sudo }
}

function resolveToken(tok: string, cwd: string): { abs: string; unknown: boolean } {
  let t = tok.replace(/^\$\{?HOME\}?(?=\/|$)/, os.homedir())
  t = expandHome(t)
  let unknown = false
  if (/[$`]/.test(t)) unknown = true
  const g = t.search(/[*?[{]/)
  if (g >= 0) t = t.slice(0, g) || '.'
  const abs = path.resolve(cwd, t)
  return { abs: g >= 0 ? abs : abs, unknown }
}

const MUTATING = new Set(['rm', 'rmdir', 'mv', 'cp', 'mkdir', 'touch', 'ln', 'chmod', 'chown', 'chgrp', 'tee', 'truncate', 'install', 'unlink', 'trash', 'rsync', 'shred'])
const SENSITIVE_CMDS = new Set(['launchctl', 'crontab', 'systemsetup', 'networksetup', 'defaults', 'scutil', 'pmset', 'csrutil', 'spctl', 'dscl', 'visudo', 'passwd', 'shutdown', 'reboot', 'halt', 'diskutil'])

function isRecursiveRm(args: string[]): boolean {
  return args.some((a) => a === '--recursive' || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a))
}
function isForceRm(args: string[]): boolean {
  return args.some((a) => a === '--force' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a))
}

function isRootClassTarget(tok: string, cwd: string): boolean {
  const t = expandHome(tok.replace(/^\$\{?HOME\}?(?=\/|$)/, os.homedir())).replace(/\/+$/, '') || '/'
  const star = t.endsWith('/*') ? t.slice(0, -2) || '/' : t
  const abs = path.resolve(cwd, star)
  return ROOT_CLASS.has(abs) || abs === os.homedir() || abs === path.dirname(os.homedir())
}

export interface CommandAnalysis {
  hardDeny?: string
  risks: string[]
  prefixes: string[]
  /** true if the command contains substitution / unparsed constructs → remembered prefixes never apply */
  opaque: boolean
}

export function analyzeBash(command: string, cwd: string, roots: string[], depth = 0): CommandAnalysis {
  const res: CommandAnalysis = { risks: [], prefixes: [], opaque: /\$\(|`|<\(/.test(command) }
  if (/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:/.test(command)) res.hardDeny = 'fork bomb'
  if (/\bcurl\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/.test(command) || /\bwget\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/.test(command)) {
    res.risks.push('pipes a download into a shell')
  }
  if (/\bsudo\b/.test(command)) res.risks.push('uses sudo')
  if (/\bgit\s+push\b[^|;&]*(--force\b|--force-with-lease|\s-[a-zA-Z]*f\b|\s\+\S)/.test(command)) res.risks.push('force-pushes with git')
  if (/(^|[;&|\s])(mkfs(\.\w+)?|fdisk|newfs\w*)\b/.test(command)) res.hardDeny = 'formats a disk'
  if (/\bdd\b[^;&|]*\bof=\/dev\/(r?disk|sd)/.test(command)) res.hardDeny = 'writes to a raw disk'
  if (/\bdiskutil\s+(erase|partition|zero|secure)/.test(command)) res.hardDeny = 'erases a disk'
  if (/>\s*\/dev\/(r?disk|sd)/.test(command)) res.hardDeny = 'writes to a raw disk'

  for (const sc of parseShell(command)) {
    const { words, sudo } = stripWrappers(sc.words)
    if (sudo) res.risks.push('uses sudo')
    for (const r of sc.redirects) {
      if (r === '/dev/null' || r.startsWith('&')) continue
      const { abs, unknown } = resolveToken(r, cwd)
      if (unknown || !isInside(abs, roots)) res.risks.push('writes to ' + abs)
      else if (isSensitivePath(abs, cwd)) res.risks.push('writes to a sensitive path ' + abs)
    }
    if (!words.length) continue
    const cmd = path.basename(words[0])
    const args = words.slice(1)
    // prefix for "always allow": command + first non-flag word
    const sub = args.find((a) => !a.startsWith('-'))
    res.prefixes.push(sub && !/[/.~$]/.test(sub[0]) ? cmd + ' ' + sub : cmd)

    if (['bash', 'sh', 'zsh', 'dash'].includes(cmd) && depth < 3) {
      const ci = args.indexOf('-c')
      const ciCombined = args.findIndex((a) => /^-[a-z]*c$/.test(a))
      const idx = ci >= 0 ? ci : ciCombined
      if (idx >= 0 && args[idx + 1]) {
        const inner = analyzeBash(args[idx + 1], cwd, roots, depth + 1)
        if (inner.hardDeny) res.hardDeny = inner.hardDeny
        res.risks.push(...inner.risks)
        res.opaque = true
      }
    }
    if (cmd === 'eval') res.opaque = true

    if (cmd === 'rm') {
      const targets = args.filter((a) => !a.startsWith('-'))
      const recursive = isRecursiveRm(args)
      if (recursive && args.includes('--no-preserve-root')) res.hardDeny = 'rm --no-preserve-root'
      if (recursive) {
        for (const t of targets) {
          if (isRootClassTarget(t, cwd)) res.hardDeny = 'recursively deletes ' + t
        }
      }
      for (const t of targets) {
        const { abs, unknown } = resolveToken(t, cwd)
        if (unknown || !isInside(abs, roots)) res.risks.push('deletes outside the project: ' + t)
      }
      if (recursive && isForceRm(args) && targets.some((t) => t.includes('..'))) res.risks.push('rm -rf with a parent path')
    } else if (MUTATING.has(cmd)) {
      for (const a of args) {
        if (a.startsWith('-')) continue
        if (cmd === 'chmod' && /^[0-7ugoa+=-]+[rwxXst0-7,]*$/.test(a)) continue
        if (cmd === 'chown' && /^[\w.-]*:?[\w.-]*$/.test(a) && !a.includes('/')) continue
        const { abs, unknown } = resolveToken(a, cwd)
        if (unknown || !isInside(abs, roots)) res.risks.push(cmd + ' touches ' + (unknown ? a : abs))
        else if (isSensitivePath(abs, cwd)) res.risks.push(cmd + ' touches a sensitive path ' + abs)
      }
    } else if (cmd === 'sed' && args.some((a) => a === '-i' || a.startsWith('-i'))) {
      for (const a of args.filter((x) => !x.startsWith('-')).slice(1)) {
        const { abs, unknown } = resolveToken(a, cwd)
        if (unknown || !isInside(abs, roots)) res.risks.push('sed -i edits ' + abs)
      }
    } else if (cmd === 'dd') {
      const of = args.find((a) => a.startsWith('of='))
      if (of) {
        const { abs } = resolveToken(of.slice(3), cwd)
        if (!isInside(abs, roots)) res.risks.push('dd writes to ' + abs)
      }
    }
    if (SENSITIVE_CMDS.has(cmd)) res.risks.push(cmd + ' changes system state')
  }
  return res
}

/** Commands blocked outright, even with bypass-permissions. */
export function hardDenyReason(command: string, cwd: string): string | undefined {
  return analyzeBash(command, cwd, [cwd]).hardDeny
}

// ---------------------------------------------------------------- policy
function trunc(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s
}

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep'])

export class PermissionPolicy {
  private roots: string[]
  private remembered: Memo[]
  constructor(private opts: PolicyOptions & { remembered?: Memo[] }) {
    this.roots = [...normalizeRoots(opts.cwd, opts.trusted), ...((opts.appDirs || []).map((p) => path.resolve(expandHome(p))))]
    this.remembered = opts.remembered || []
  }

  setCwd(cwd: string): void {
    this.opts.cwd = cwd
    this.roots = [...normalizeRoots(cwd, this.opts.trusted), ...((this.opts.appDirs || []).map((p) => path.resolve(expandHome(p))))]
  }
  private inAppDirs(target: string): boolean {
    return (this.opts.appDirs || []).some((d) => { const r = path.resolve(expandHome(d)); return target === r || target.startsWith(r.endsWith(path.sep) ? r : r + path.sep) })
  }
  addRoot(dir: string): void {
    const r = path.resolve(dir)
    if (!this.roots.includes(r)) this.roots.push(r)
  }
  get acceptEdits(): boolean { return Boolean(this.opts.acceptEdits) }
  get dontAsk(): boolean { return Boolean(this.opts.dontAsk) }
  setMode(mode: PermissionMode): void {
    this.opts.mode = mode
  }
  get mode(): PermissionMode {
    return this.opts.mode
  }

  private resolvePath(p: unknown): string {
    const s = typeof p === 'string' && p ? p : '.'
    return path.resolve(this.opts.cwd, expandHome(s))
  }

  private isRemembered(kind: Kind, key: string): boolean {
    return this.remembered.some((m) => {
      if (m.kind !== kind) return false
      if (kind === 'write' || kind === 'edit' || kind === 'read-outside') return m.keys.some((k) => key === k || key.startsWith(k + path.sep))
      return m.keys.includes(key)
    })
  }

  private bashRemembered(prefixes: string[]): boolean {
    const mem = this.remembered.filter((m) => m.kind === 'bash').flatMap((m) => m.keys)
    return prefixes.length > 0 && prefixes.every((p) => mem.includes(p))
  }

  remember(memo: Memo): void {
    if (memo.risky) return
    this.remembered.push(memo)
    this.opts.onRemember?.(memo)
  }

  /** Decide what to do with a tool call. `dontAsk` turns every "ask" into a denial. */
  evaluate(tool: string, input: Record<string, unknown>, mcp?: { serverId: string; tool: string; policy?: 'allow' | 'ask' | 'deny' }): Verdict {
    // A live binding supersedes startup aliases and memoizes only the raw identity.
    if (mcp) {
      const summary = mcp.serverId + ' → ' + mcp.tool
      if (mcp.policy === 'deny') return { decision: 'deny', reason: 'Denied by MCP policy: ' + summary }
      if (mcp.policy === 'allow') return { decision: 'allow' }
      const key = JSON.stringify([mcp.serverId, mcp.tool])
      if (mcp.policy !== 'ask' && (this.opts.bypass || this.isRemembered('mcp', key) ||
        (this.opts.mode === 'auto' && !/(send_message|create_event|delete_event|create_draft)/.test(mcp.tool)))) return { decision: 'allow' }
      if (this.opts.dontAsk) return { decision: 'deny', reason: 'This agent may not ask: ' + summary }
      return { decision: 'ask', kind: 'mcp', summary, memo: { kind: 'mcp', keys: [key], risky: mcp.policy === 'ask' } }
    }
    const v = this.evaluateInner(tool, input)
    if (v.decision === 'ask' && this.opts.toolAllow && this.opts.toolAllow.has(tool)) return { decision: 'allow' }
    if (v.decision === 'ask' && this.opts.dontAsk) return { decision: 'deny', reason: 'Not permitted without asking, and this agent may not ask: ' + v.summary }
    return v
  }

  private evaluateInner(tool: string, input: Record<string, unknown>): Verdict {
    const { mode, bypass, cwd } = this.opts
    const auto = mode === 'auto'

    // Collapsed device tools (simulator/android/computer) evaluate as their legacy per-action tool.
    if (tool === 'simulator' || tool === 'android' || tool === 'computer') {
      const action = String(input.action || '').trim()
      if (!action) return { decision: 'deny', reason: 'Missing action for the ' + tool + ' tool.' }
      const inner: Record<string, unknown> = { ...input }
      delete inner.action
      if (tool === 'simulator' && action === 'gesture' && inner.gesture !== undefined) {
        inner.action = inner.gesture
        delete inner.gesture
      }
      return this.evaluateInner(tool + '_' + action, inner)
    }

    if (tool === 'Bash' || tool === 'Monitor') {
      const command = String(input.command || '')
      if (!command) return { decision: 'allow' }
      const a = analyzeBash(command, cwd, this.roots)
      if (a.hardDeny) return { decision: 'deny', reason: 'Blocked: this command ' + a.hardDeny + ' and is never allowed.' }
      if (this.opts.sandbox && this.opts.sandbox !== 'off' && input.dangerouslyDisableSandbox === true && !bypass) {
        return { decision: 'ask', kind: 'bash', summary: 'Run unsandboxed (sandbox escape): ' + trunc(command, 500), memo: { kind: 'bash', keys: [], risky: true } }
      }
      if (bypass) return { decision: 'allow' }
      const risky = a.risks.length > 0
      const memo: Memo = { kind: 'bash', keys: a.opaque ? [] : a.prefixes, risky: risky || a.opaque }
      if (!risky && !a.opaque && this.bashRemembered(a.prefixes)) return { decision: 'allow' }
      if (auto && !risky) return { decision: 'allow' }
      const note = risky ? ' (' + Array.from(new Set(a.risks)).join('; ') + ')' : ''
      return { decision: 'ask', kind: 'bash', summary: trunc(command, 600) + note, memo }
    }

    if (bypass) return { decision: 'allow' }

    if (cwd.startsWith('ssh://')) {
      const remoteDir = cwd.replace(/^ssh:\/\/[^/]+/, '') || '/'
      const rp = (v: unknown): string => { const s = typeof v === 'string' && v ? v : '.'; return s.startsWith('/') ? s : remoteDir.replace(/\/$/, '') + '/' + s.replace(/^\.\//, '') }
      const insideR = (target: string): boolean => target === remoteDir || target.startsWith(remoteDir.replace(/\/$/, '') + '/')
      if (READ_TOOLS.has(tool)) {
        const target = rp(input.path || input.file_path)
        return insideR(target) ? { decision: 'allow' } : { decision: 'ask', kind: 'read-outside', summary: target, memo: { kind: 'read-outside', keys: [remoteDir], risky: false } }
      }
      if (tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') {
        const target = rp(input.file_path || input.notebook_path)
        if (insideR(target) && (auto || this.opts.acceptEdits)) return { decision: 'allow' }
        return { decision: 'ask', kind: tool === 'Write' ? 'write' : 'edit', summary: target, memo: { kind: 'write', keys: [remoteDir], risky: !insideR(target) } }
      }
    }

    if (tool === 'ListRoutines') return { decision: 'allow' }

    // Live-artifact tools are self-contained: they only ever write inside artifactsRoot.
    if ((tool === 'CreateArtifact' || tool === 'UpdateArtifact' || tool === 'ReadArtifact' || tool === 'ListArtifacts') && this.opts.artifactsRoot) {
      return { decision: 'allow' }
    }

    if (READ_TOOLS.has(tool)) {
      let target = this.resolvePath(input.path || input.file_path)
      if (this.opts.toolOutputsRoot && isInside(target, [path.resolve(this.opts.toolOutputsRoot)])) return { decision: 'allow' }
      if (this.opts.artifactsRoot && isInside(target, [path.resolve(this.opts.artifactsRoot)])) return { decision: 'allow' }
      if (tool === 'Glob' && typeof input.pattern === 'string' && path.isAbsolute(input.pattern) && !input.path) {
        const g = input.pattern.search(/[*?[{]/)
        target = path.resolve(g >= 0 ? path.dirname(input.pattern.slice(0, g) + 'x') : input.pattern)
      }
      if (isInside(target, this.roots)) return { decision: 'allow' }
      const dir = tool === 'Read' ? path.dirname(target) : target
      if (this.isRemembered('read-outside', target)) return { decision: 'allow' }
      return { decision: 'ask', kind: 'read-outside', summary: target, memo: { kind: 'read-outside', keys: [dir], risky: false } }
    }

    if (tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') {
      const kind: Kind = tool === 'Write' ? 'write' : 'edit'
      const target = this.resolvePath(input.file_path || input.notebook_path)
      const outside = !isInside(target, this.roots)
      const sensitive = this.inAppDirs(target) ? false : isSensitivePath(target, cwd)
      const risky = outside || sensitive
      if (!risky && (auto || this.opts.acceptEdits)) return { decision: 'allow' }
      if (!risky && (this.isRemembered('write', target) || this.isRemembered('edit', target))) return { decision: 'allow' }
      if (risky && !sensitive && this.isRemembered('write', target)) return { decision: 'allow' }
      return { decision: 'ask', kind, summary: target, memo: { kind: 'write', keys: [path.dirname(target)], risky: sensitive } }
    }

    const SIM_READONLY = new Set(['simulator_list', 'simulator_list_runtimes', 'simulator_list_device_types', 'simulator_bridge_status'])
    if (tool.startsWith('simulator_') && !SIM_READONLY.has(tool)) {
      if (bypass) return { decision: 'allow' }
      if (tool === 'simulator_create' || tool === 'simulator_delete' || tool === 'simulator_reset') {
        const summary = tool === 'simulator_create'
          ? 'Create iOS Simulator device ' + trunc(String(input.name || ''), 80)
          : tool === 'simulator_delete'
            ? 'Delete iOS Simulator device ' + trunc(String(input.udid || ''), 80)
            : 'Reset iOS Simulator device ' + trunc(String(input.udid || ''), 80)
        return { decision: 'ask', kind: 'simulator', summary, memo: { kind: 'simulator', keys: [], risky: true } }
      }
      const rawDev = input.udid ?? input.device ?? input.name ?? ''
      const dev = (typeof rawDev === 'string' && rawDev.trim() ? rawDev.trim() : 'device').slice(0, 100)
      if (this.isRemembered('simulator', dev)) return { decision: 'allow' }
      const label = tool === 'simulator_screenshot' ? 'Screenshot simulator ' + dev
        : tool === 'simulator_ui' ? 'Inspect simulator UI ' + dev
          : tool === 'simulator_build' || tool === 'simulator_build_run' ? 'Build iOS app for simulator ' + dev + ' (' + tool + ')'
            : 'Use iOS Simulator device ' + dev + ' (' + tool + ')'
      return { decision: 'ask', kind: 'simulator', summary: label, memo: { kind: 'simulator', keys: [dev], risky: false } }
    }

    if (tool === 'android_list' || tool === 'android_avd_images' || tool === 'android_sdk_status') {
      if (bypass) return { decision: 'allow' }
      if (this.isRemembered('android', 'android:list')) return { decision: 'allow' }
      return { decision: 'ask', kind: 'android' as PermissionRequest['kind'], summary: tool === 'android_list' ? 'List Android emulators and adb devices' : tool === 'android_sdk_status' ? 'Check Android SDK status' : 'List installed Android system images', memo: { kind: 'android', keys: ['android:list'], risky: false } }
    }

    if (tool.startsWith('android_')) {
      if (bypass) return { decision: 'allow' }
      const rawTarget = input.serial ?? input.avd ?? input.cwd ?? input.project_path ?? ''
      const target = (typeof rawTarget === 'string' && rawTarget.trim() ? rawTarget.trim() : 'default').slice(0, 120)
      if (tool === 'android_avd_create' || tool === 'android_avd_delete' || tool === 'android_avd_reset' || tool === 'android_sdk_install') {
        const summary = tool === 'android_avd_create'
          ? 'Create Android AVD "' + trunc(String(input.name || ''), 64) + '" from image ' + trunc(String(input.image || input.image_id || ''), 120)
          : tool === 'android_avd_delete'
            ? 'Delete Android AVD "' + trunc(String(input.name || ''), 64) + '"'
            : tool === 'android_avd_reset'
              ? 'Reset Android AVD "' + trunc(String(input.name || ''), 64) + '" (erase data)'
              : 'Download and install Android SDK components (verified from Google)'
        return { decision: 'ask', kind: 'android' as PermissionRequest['kind'], summary, memo: { kind: 'android', keys: [], risky: true } }
      }
      const readOnly = tool === 'android_ui' || tool === 'android_screenshot' || tool === 'android_apps' || tool === 'android_current_focus' || tool === 'android_setup'
      const key = readOnly ? 'ro:' + target : tool + ':' + target
      if (this.isRemembered('android', key)) return { decision: 'allow' }
      const summary = tool === 'android_build' || tool === 'android_build_run'
        ? 'Build Android app in ' + target + ' (' + tool + ')'
        : (readOnly ? 'Inspect Android device ' : 'Use Android device ') + target + ' (' + tool + ')'
      return { decision: 'ask', kind: 'android' as PermissionRequest['kind'], summary, memo: { kind: 'android', keys: [key], risky: false } }
    }

    if (tool.startsWith('computer_')) {
      if (bypass) return { decision: 'allow' }
      let summary: string
      if (tool === 'computer_clipboard_read') {
        summary = 'Read the text currently on the clipboard'
      } else if (tool === 'computer_clipboard_write') {
        summary = 'Write ' + String(typeof input.text === 'string' ? input.text.length : 0) + ' characters to the clipboard'
      } else if (tool === 'computer_batch') {
        const steps = Array.isArray(input.steps) ? input.steps : []
        const actions = steps.map((s) => (s && typeof s === 'object' ? String((s as Record<string, unknown>).action || '?') : '?')).join(', ')
        summary = 'Run ' + steps.length + ' computer step(s) in sequence' + (actions ? ': ' + actions : '')
      } else if (tool.startsWith('computer_app_') && input.app) {
        summary = tool + ' ' + String(input.app) + ' ' + JSON.stringify(input).slice(0, 160)
      } else {
        summary = tool + ' ' + JSON.stringify(input).slice(0, 200)
      }
      return { decision: 'ask', kind: 'computer', summary: trunc(summary, 400), memo: { kind: 'computer', keys: [], risky: true } }
    }

    if (tool === 'browser_open') {
      const url = String(input.url || '')
      const host = hostOf(url)
      if (auto && siteAllowed(url, this.opts.allowedSites())) return { decision: 'allow' }
      if (host && this.isRemembered('network', host)) return { decision: 'allow' }
      return { decision: 'ask', kind: 'network', summary: url, memo: { kind: 'network', keys: [host], risky: false } }
    }

    if (tool === 'WebFetch') {
      const url = String(input.url || '')
      const host = hostOf(url)
      if (auto && siteAllowed(url, this.opts.allowedSites())) return { decision: 'allow' }
      if (host && this.isRemembered('network', host)) return { decision: 'allow' }
      return { decision: 'ask', kind: 'network', summary: url, memo: { kind: 'network', keys: [host], risky: false } }
    }
    if (tool === 'WebSearch') {
      if (auto || this.isRemembered('network', 'web-search')) return { decision: 'allow' }
      return { decision: 'ask', kind: 'network', summary: 'Web search: ' + trunc(String(input.query || ''), 200), memo: { kind: 'network', keys: ['web-search'], risky: false } }
    }

    if (tool.startsWith('chrome_')) {
      // Real-Chrome control is host-scoped. Every action asks unless the host/read scope was remembered;
      // arbitrary page JS (chrome_eval) is treated as risky and is never auto-remembered.
      if (tool === 'chrome_eval') {
        return { decision: 'ask', kind: 'network', summary: 'Evaluate JavaScript in a real Chrome tab: ' + trunc(String(input.code || ''), 240), memo: { kind: 'network', keys: [], risky: true } }
      }
      if (tool === 'chrome_navigate') {
        const url = String(input.url || '')
        const host = hostOf(url)
        if (host && auto && siteAllowed(url, this.opts.allowedSites())) return { decision: 'allow' }
        if (host && this.isRemembered('network', host)) return { decision: 'allow' }
        return { decision: 'ask', kind: 'network', summary: 'Navigate real Chrome to: ' + trunc(url, 400), memo: { kind: 'network', keys: host ? [host] : [], risky: !host } }
      }
      if (this.isRemembered('network', 'chrome:read')) return { decision: 'allow' }
      return { decision: 'ask', kind: 'network', summary: 'Use the real Chrome bridge (' + tool.replace('chrome_', '') + ')', memo: { kind: 'network', keys: ['chrome:read'], risky: false } }
    }

    if (tool.startsWith('mcp__') || tool === 'ListMcpResources' || tool === 'ReadMcpResource') {
      if (/(send_message|create_event|delete_event|create_draft)/.test(tool) && !this.isRemembered('mcp', tool)) {
        return { decision: 'ask', kind: 'mcp', summary: tool.replace(/^mcp__/, '').replace('__', ' \u2192 '), memo: { kind: 'mcp', keys: [tool], risky: false } }
      }
      if (auto) return { decision: 'allow' }
      const key = tool === 'ReadMcpResource' || tool === 'ListMcpResources' ? tool : tool
      if (this.isRemembered('mcp', key)) return { decision: 'allow' }
      return { decision: 'ask', kind: 'mcp', summary: tool.replace(/^mcp__/, '').replace('__', ' → '), memo: { kind: 'mcp', keys: [key], risky: false } }
    }

    if (tool === 'list_sessions' || tool === 'read_transcript' || tool === 'get_session' || tool === 'stop_session') return { decision: 'allow' }

    if (tool === 'send_message') {
      if (auto || this.isRemembered('bash', 'session_message')) return { decision: 'allow' }
      return { decision: 'ask', kind: 'bash', summary: 'Send a message to session ' + trunc(String(input.session_id || ''), 60) + ': ' + trunc(String(input.message || ''), 160), memo: { kind: 'bash', keys: ['session_message'], risky: false } }
    }

    if (tool === 'start_session' || tool === 'hand_off_to_session') {
      if (auto || this.isRemembered('bash', 'start_session')) return { decision: 'allow' }
      const title = trunc(String(input.title || 'linked session'), 80)
      return { decision: 'ask', kind: 'bash', summary: (tool === 'hand_off_to_session' ? 'Hand off to a new linked session: ' : 'Start a linked session: ') + title, memo: { kind: 'bash', keys: ['start_session'], risky: false } }
    }

    if (tool === 'Workflow') {
      if (this.isRemembered('bash', 'workflow')) return { decision: 'allow' }
      const desc = String(input.description || input.title || input.name || '').trim()
      const script = String(input.script || '').trim().split('\n')[0] || ''
      const detail = desc || script
      return { decision: 'ask', kind: 'bash', summary: 'Run a dynamic workflow' + (detail ? ': ' + trunc(detail, 240) : ' (parallel subagents)'), memo: { kind: 'bash', keys: ['workflow'], risky: false } }
    }

    if (tool === 'EnterPlanMode') {
      if (auto || this.isRemembered('plan', 'plan')) return { decision: 'allow' }
      return { decision: 'ask', kind: 'plan', summary: 'Switch to plan mode (read-only exploration, no changes until you approve a plan)', memo: { kind: 'plan', keys: ['plan'], risky: false } }
    }

    if (tool === 'EnterWorktree' || tool === 'ExitWorktree') {
      if (auto) return { decision: 'allow' }
      return { decision: 'ask', kind: 'bash', summary: tool === 'EnterWorktree' ? 'Switch into a git worktree' : 'Leave the git worktree (' + String(input.action || '') + ')', memo: { kind: 'bash', keys: [], risky: true } }
    }

    return { decision: 'allow' }
  }
}
