// Permission policy for agent tool calls. Pure Node (no electron imports) so it can be tested directly.
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { PermissionMode, PermissionRequest } from '../../shared/types'
import { expandHome } from './env'
import { describeChanges, isEveryday, parseChanges } from './selfConfig'
import { nameProblem, readsOnly, splitName } from './pluginInstall'
import { commandConcern, isInterpreter, LOADER_VAR, mentionsCredentials, READERS } from './commandRules'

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
  /** app dirs (userData + ~/.nimbus): readable always; writes need the user, except in work folders (see APP_WORK_DIRS) */
  appDirs?: string[]
  /** the installed app that is running (…/Nimbus.app): never changed from here, in any mode. A source checkout is an ordinary project. */
  appBundle?: string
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
  | { decision: 'ask'; kind: PermissionRequest['kind']; summary: string; memo: Memo; /** only the user may approve: never the auto-mode classifier */ userOnly?: boolean }

/** What "Always allow" remembers for the rest of the run. */
export interface Memo {
  kind: Kind
  /** bash: command prefixes; path kinds: directory; network: host; mcp: exposed tool name */
  keys: string[]
  /** risky operations are never covered by a remembered allow */
  risky: boolean
}

/** Would "Always allow" save a rule for this? Risky or keyless operations are never remembered. */
export const canRemember = (memo: Memo | undefined): boolean => !!memo && !memo.risky && memo.keys.length > 0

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

/** Folders inside the app dirs that hold work output rather than settings, code or instructions Nimbus loads. */
const APP_WORK_DIRS = ['artifacts', 'chat-workspace', 'routines-workspace', 'tool-outputs', 'cowork', 'worktrees', 'mods-data', 'mods-state', 'handoffs']

/** Follow symlinks for the part of the path that exists. */
function realPath(abs: string): string {
  let dir = abs
  const rest: string[] = []
  for (;;) {
    try { return path.join(fs.realpathSync.native(dir), ...rest) } catch { /* try the parent */ }
    const up = path.dirname(dir)
    if (up === dir) return abs
    rest.unshift(path.basename(dir))
    dir = up
  }
}

/** Nimbus's own config, mods, skills, plugins and routines. Changing them changes what the agent may do. */
export function isProtectedAppPath(abs: string, appDirs: string[]): boolean {
  // macOS volumes are usually case-insensitive, so compare in lower case
  const targets = [abs, realPath(abs)].map((p) => p.toLowerCase())
  return appDirs.some((d) => {
    const lexical = path.resolve(expandHome(d))
    return [lexical, realPath(lexical)].some((root) => {
      const base = root.toLowerCase()
      return targets.some((t) => {
        if (t === base) return true
        if (!t.startsWith(base + path.sep)) return false
        return !APP_WORK_DIRS.includes(t.slice(base.length + 1).split(path.sep)[0])
      })
    })
  })
}

const CONFIG_FILE = 'nimbus-config.json'
/** Is this path the folder `root` or something in it, ignoring case and following symlinks? */
function within(abs: string, root: string): boolean {
  const roots = [root, realPath(root)].map((r) => r.toLowerCase())
  return [abs, realPath(abs)].map((p) => p.toLowerCase()).some((p) => roots.some((r) => p === r || p.startsWith(r + path.sep)))
}

/** Does this command write into the installed app? */
function changesBundle(cmd: string, args: string[], cwd: string, bundle: string): boolean {
  const abs = (a: string): string => resolveToken(a, cwd).abs
  const files = args.filter((a) => !a.startsWith('-'))
  const hit = (a: string | undefined): boolean => !!a && within(abs(a), bundle)
  if (['rm', 'rmdir', 'mv', 'chmod', 'chown', 'touch', 'tee', 'truncate', 'unlink', 'trash', 'mkdir'].includes(cmd) && files.some(hit)) return true
  if (['cp', 'mv', 'ditto', 'rsync', 'install', 'ln'].includes(cmd)) {
    const to = files[files.length - 1]
    if (hit(to)) return true
    return !!to && abs(to).toLowerCase() === path.dirname(bundle).toLowerCase() && files.slice(0, -1).some((f) => path.basename(f).toLowerCase() === path.basename(bundle).toLowerCase())
  }
  if (cmd === 'sed' && args.some((a) => a.startsWith('-i'))) return files.some(hit)
  return cmd === 'dd' && args.some((a) => a.startsWith('of=') && hit(a.slice(3)))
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
  /** files read with < */
  inputs?: string[]
}

/** Index of the ) that closes the ( at `open`, honouring quotes; -1 when unclosed. */
function closingParen(s: string, open: number): number {
  let depth = 0
  let quote = ''
  for (let i = open; i < s.length; i++) {
    const c = s[i]
    if (c === '\\' && quote !== "'") { i++; continue }
    if (quote) { if (c === quote) quote = ''; continue }
    if (c === "'" || c === '"') quote = c
    else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i
  }
  return -1
}

/** Pure arithmetic such as $((i+1)). Anything that could be a command is not. */
function isArithmetic(inner: string): boolean {
  return /^\([\w\s+\-*/%<>=!?:,$]*\)$/.test(inner) && !/[A-Za-z_]\w*\s+\S/.test(inner)
}

const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'fi', 'while', 'until', 'do', 'done', 'esac', '!', '{', '}', 'time'])

export interface ParsedShell {
  commands: SimpleCommand[]
  /** unclosed quote, substitution or heredoc: the parse cannot be trusted */
  incomplete: boolean
}

/**
 * Small shell tokenizer. Splits on ; && || | & newline and ( ), strips quotes, comments, keywords and heredoc bodies,
 * collects redirect targets, and returns the commands inside $( ), backticks and <( ) as commands of their own.
 */
export function parseShellFull(cmd: string, nesting = 0): ParsedShell {
  const out: SimpleCommand[] = []
  let incomplete = nesting > 8
  if (incomplete) return { commands: out, incomplete }
  let words: string[] = []
  let redirects: string[] = []
  let inputs: string[] = []
  let cur = ''
  let has = false
  let quoted = false
  let next: 'word' | 'out' | 'in' | 'skip' = 'word'
  const heredocs: { end: string; raw: boolean; tabs: boolean }[] = []
  const nested = (inner: string): void => {
    const p = parseShellFull(inner, nesting + 1)
    out.push(...p.commands)
    if (p.incomplete) incomplete = true
  }
  const endWord = (): void => {
    if (!has) return
    if (next === 'out') redirects.push(cur)
    else if (next === 'in') inputs.push(cur)
    else if (next === 'word' && !(words.length === 0 && !quoted && KEYWORDS.has(cur))) words.push(cur)
    next = 'word'
    cur = ''
    has = false
    quoted = false
  }
  const endCmd = (): void => {
    endWord()
    // "for x in a b" and "case x in" only name data
    if (words[0] === 'for' || words[0] === 'case' || words[0] === 'select') words = []
    if (words.length || redirects.length || inputs.length) out.push({ words, redirects, ...(inputs.length ? { inputs } : {}) })
    words = []
    redirects = []
    inputs = []
    next = 'word'
  }
  /** Handle $( and backticks at i; returns the index of the last consumed character, or -1 when there is none here. */
  const substitution = (i: number): number => {
    if (cmd[i] === '`') {
      let j = i + 1
      while (j < cmd.length && cmd[j] !== '`') j += cmd[j] === '\\' ? 2 : 1
      if (j >= cmd.length) incomplete = true
      nested(cmd.slice(i + 1, j).replace(/\\([`$\\])/g, '$1'))
      cur += '$()'
      has = true
      return Math.min(j, cmd.length - 1)
    }
    if (cmd[i] === '$' && cmd[i + 1] === '(') {
      const end = closingParen(cmd, i + 1)
      if (end < 0) { incomplete = true; nested(cmd.slice(i + 2)); return cmd.length - 1 }
      const inner = cmd.slice(i + 2, end)
      if (!isArithmetic(inner)) nested(inner)
      cur += '$()'
      has = true
      return end
    }
    return -1
  }
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1)
      if (end < 0) incomplete = true
      cur += cmd.slice(i + 1, end < 0 ? undefined : end)
      has = quoted = true
      i = end < 0 ? cmd.length : end
      continue
    }
    if (c === '$' && cmd[i + 1] === "'") {
      // $'…' can spell anything with escapes, so keep the $ to mark the word as not literal
      let j = i + 2
      while (j < cmd.length && cmd[j] !== "'") j += cmd[j] === '\\' ? 2 : 1
      if (j >= cmd.length) incomplete = true
      cur += '$' + cmd.slice(i + 2, j)
      has = quoted = true
      i = j
      continue
    }
    if (c === '"') {
      has = quoted = true
      let closed = false
      for (i++; i < cmd.length; i++) {
        if (cmd[i] === '"') { closed = true; break }
        const at = substitution(i)
        if (at >= 0) { i = at; continue }
        if (cmd[i] === '\\' && i + 1 < cmd.length) { i++; if (cmd[i] !== '\n') cur += cmd[i] } else cur += cmd[i]
      }
      if (!closed) incomplete = true
      continue
    }
    if (c === '\\' && i + 1 < cmd.length) {
      i++
      if (cmd[i] !== '\n') { cur += cmd[i]; has = quoted = true }
      continue
    }
    const at = substitution(i)
    if (at >= 0) { i = at; continue }
    if (c === '#' && !has) {
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++
      continue
    }
    if (c === '<' || c === '>') {
      if (cmd[i + 1] === '(') {
        const end = closingParen(cmd, i + 1)
        if (end < 0) incomplete = true
        nested(cmd.slice(i + 2, end < 0 ? undefined : end))
        cur += '$()'
        has = true
        i = end < 0 ? cmd.length : end
        continue
      }
      if (has && !quoted && /^(\d+|&)$/.test(cur)) { cur = ''; has = false } else endWord()
      if (c === '<') {
        if (cmd.startsWith('<<<', i)) { i += 2; next = 'skip'; continue }
        if (cmd[i + 1] === '<') {
          const m = /^<<(-?)[ \t]*((?:'[^']*'|"[^"]*"|\\.|[^\s;|&<>()'"\\])+)/.exec(cmd.slice(i))
          if (!m) { incomplete = true; i++; continue }
          heredocs.push({ end: m[2].replace(/['"\\]/g, ''), raw: /['"\\]/.test(m[2]), tabs: m[1] === '-' })
          i += m[0].length - 1
          continue
        }
        if (cmd[i + 1] === '&') { i++; next = 'skip'; continue }
        if (cmd[i + 1] === '>') { i++; next = 'out'; continue }
        next = 'in'
        continue
      }
      if (cmd[i + 1] === '>') i++
      if (cmd[i + 1] === '|' || cmd[i + 1] === '!') i++
      else if (cmd[i + 1] === '&') {
        i++
        if (/^[\d-]/.test(cmd[i + 1] || '')) { next = 'skip'; continue }
      }
      next = 'out'
      continue
    }
    if (c === '&' && cmd[i + 1] === '>') { endWord(); cur = '&'; has = true; continue }
    if (c === '\n' && heredocs.length) {
      endCmd()
      for (const h of heredocs.splice(0)) {
        let found = false
        const body: string[] = []
        while (i < cmd.length) {
          const stop = cmd.indexOf('\n', i + 1)
          const line = cmd.slice(i + 1, stop < 0 ? undefined : stop)
          i = stop < 0 ? cmd.length : stop
          if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.end) { found = true; break }
          body.push(line)
        }
        if (!found) incomplete = true
        // an unquoted delimiter still expands substitutions in the body
        if (!h.raw) {
          const text = body.join('\n')
          for (let k = 0; k < text.length; k++) {
            if (text[k] === '\\') { k++; continue }
            if (text[k] === '`') {
              const e = text.indexOf('`', k + 1)
              if (e < 0) { incomplete = true; break }
              nested(text.slice(k + 1, e))
              k = e
            } else if (text[k] === '$' && text[k + 1] === '(') {
              const e = closingParen(text, k + 1)
              if (e < 0) { incomplete = true; break }
              if (!isArithmetic(text.slice(k + 2, e))) nested(text.slice(k + 2, e))
              k = e
            }
          }
        }
      }
      i-- // let the newline that ended the last body separate commands
      if (i + 1 >= cmd.length) break
      continue
    }
    if (c === ';' || c === '\n' || c === '|' || c === '&' || c === '(' || c === ')') {
      endCmd()
      if ((c === '|' || c === '&') && (cmd[i + 1] === c || (c === '|' && cmd[i + 1] === '&'))) i++
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); continue }
    cur += c
    has = true
  }
  endCmd()
  if (heredocs.length) incomplete = true
  return { commands: out, incomplete }
}

export function parseShell(cmd: string): SimpleCommand[] {
  return parseShellFull(cmd).commands
}

const WRAPPERS = new Set(['sudo', 'doas', 'command', 'env', 'nohup', 'time', 'exec', 'nice', 'xargs', 'builtin'])

function stripWrappers(words: string[]): { words: string[]; sudo: boolean; xargs: boolean; loader: boolean } {
  let i = 0
  let xargs = false
  let loader = false
  let sudo = false
  while (i < words.length) {
    const w = words[i]
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { if (LOADER_VAR.test(w)) loader = true; i++; continue }
    if (WRAPPERS.has(w)) {
      if (w === 'sudo' || w === 'doas') sudo = true
      if (w === 'xargs') xargs = true
      i++
      while (i < words.length && words[i].startsWith('-')) i++
      continue
    }
    break
  }
  return { words: words.slice(i), sudo, xargs, loader }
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

const MUTATING = new Set(['rm', 'rmdir', 'mv', 'cp', 'mkdir', 'touch', 'ln', 'chmod', 'chown', 'chgrp', 'tee', 'truncate', 'install', 'unlink', 'trash', 'rsync', 'shred', 'tar', 'zip', 'unzip', 'gzip', 'gunzip'])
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
  const abs = path.resolve(cwd, star === '*' ? '.' : star)
  return ROOT_CLASS.has(abs) || abs === os.homedir() || abs === path.dirname(os.homedir())
}

export interface CommandAnalysis {
  hardDeny?: string
  risks: string[]
  prefixes: string[]
  /** true if the command contains substitution / unparsed constructs → remembered prefixes never apply */
  opaque: boolean
  /** commands auto mode does not know to be routine */
  unknown: string[]
  /** touches credentials or Nimbus itself, or deletes elsewhere: only the user may approve */
  userOnly: boolean
}

const TEMP_DIRS = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
const BIN_DIRS = new Set(['/bin', '/usr/bin', '/sbin', '/usr/sbin', '/usr/local/bin', '/opt/homebrew/bin'])

/** The path in an argument such as ../x, ~/x, /x, --out=/x or -o/x; undefined for plain words. */
function pathArg(arg: string): string | undefined {
  const v = /^--?[\w-]+=/.test(arg) ? arg.slice(arg.indexOf('=') + 1) : /^-[A-Za-z][/~]/.test(arg) ? arg.slice(2) : arg
  return /^(\/|~|\$\{?HOME\b)/.test(v) || /(^|\/)\.\.(\/|$)/.test(v) ? v : undefined
}

export function analyzeBash(command: string, startCwd: string, roots: string[], depth = 0, appDirs: string[] = [], appBundle?: string): CommandAnalysis {
  const parsed = parseShellFull(command)
  const res: CommandAnalysis = { risks: [], prefixes: [], opaque: parsed.incomplete || /\$\(|`|[<>]\(/.test(command), unknown: [], userOnly: false }
  const userRisk = (why: string): void => { res.risks.push(why); res.userOnly = true }
  // cd changes what later relative paths mean. Only an && chain guarantees it took effect, so otherwise check both folders.
  const sequential = !/[(|`;\n]|(^|[^&>])&([^&>]|$)/.test(command)
  let cwd = startCwd
  const outside = (tok: string): boolean => {
    const dirs = sequential || cwd === startCwd ? [cwd] : [cwd, startCwd]
    return dirs.some((d) => { const { abs, unknown } = resolveToken(tok, d); return unknown || !isInside(abs, roots) })
  }
  const isProtected = (tok: string): boolean => appDirs.length > 0 && isProtectedAppPath(resolveToken(tok, cwd).abs, appDirs)
  if (parsed.incomplete) res.risks.push('could not be fully analysed')
  if (mentionsCredentials(command)) userRisk('uses stored credentials')
  const downloads = parsed.commands.some((c) => c.words.some((w) => w === 'curl' || w === 'wget'))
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

  for (const sc of parsed.commands) {
    const { words, sudo, xargs, loader } = stripWrappers(sc.words)
    if (sudo) res.risks.push('uses sudo')
    if (loader || (words[0] === 'export' && words.some((w) => LOADER_VAR.test(w)))) res.risks.push('changes how programs are loaded')
    if ([...sc.words, ...sc.redirects, ...(sc.inputs || [])].some(mentionsCredentials)) userRisk('uses stored credentials')
    for (const f of sc.inputs || []) if (outside(f) && f !== '/dev/null') res.risks.push('reads outside the project: ' + f)
    for (const r of sc.redirects) {
      if (r === '/dev/null' || r === '/dev/stderr' || r === '/dev/stdout') continue
      const { abs } = resolveToken(r, cwd)
      if (appBundle && within(abs, appBundle)) res.hardDeny = 'changes the installed Nimbus app'
      if (isProtected(r)) userRisk('changes Nimbus itself: ' + r)
      else if (outside(r)) res.risks.push('writes to ' + abs)
      else if (isSensitivePath(abs, cwd)) res.risks.push('writes to a sensitive path ' + abs)
    }
    if (!words.length) continue
    const cmd = path.basename(words[0])
    const args = words.slice(1)
    const concern = commandConcern(cmd, args)
    // a program given by path is only known when it is a system tool or the project's own
    const byPath = words[0].includes('/')
    const own = byPath && !BIN_DIRS.has(path.dirname(words[0])) && !outside(words[0])
    if (/[$*?`]/.test(words[0]) || (byPath && !own && !BIN_DIRS.has(path.dirname(words[0])))) res.unknown.push(words[0])
    else if (concern.unknown && !own && !MUTATING.has(cmd)) res.unknown.push(cmd)
    res.risks.push(...concern.risks)
    if (xargs && !READERS.has(cmd)) res.risks.push('runs ' + cmd + ' on a generated list')
    if (downloads && isInterpreter(cmd)) res.risks.push('downloads and runs code')
    const changes = !READERS.has(cmd) || concern.risks.length > 0
    if (changes && (isProtected('.') || [words[0], ...args].some((a) => isProtected(pathArg(a) ?? a)))) userRisk('may change Nimbus itself')
    if (appBundle && changesBundle(cmd, args, cwd, appBundle)) res.hardDeny = 'changes the installed Nimbus app'
    else if (appBundle && changes && (within(cwd, appBundle) || args.some((a) => within(resolveToken(pathArg(a) ?? a, cwd).abs, appBundle)))) userRisk('uses the installed Nimbus app')
    if (cmd === 'cd' || cmd === 'pushd') {
      const dir = args.find((a) => !a.startsWith('-')) || '~'
      if (outside(dir)) res.risks.push('works outside the project: ' + dir)
      cwd = resolveToken(dir, cwd).abs
      continue
    }
    if (cmd === 'popd') res.risks.push('works in an unknown folder')
    if (!MUTATING.has(cmd)) {
      const reads = READERS.has(cmd)
      for (const a of args) {
        const p = pathArg(a)
        // patterns such as /foo/ are not paths; the first plain argument of these is the program or pattern
        if (!p || (['sed', 'awk', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'jq', 'tr', 'echo', 'printf'].includes(cmd) && a === args.find((x) => !x.startsWith('-')))) continue
        if (cmd === 'echo' || cmd === 'printf' || !outside(p)) continue
        const { abs } = resolveToken(p, cwd)
        if ((!isInterpreter(cmd) && isInside(abs, TEMP_DIRS)) || p === '/dev/null') continue
        if (reads && isSystemPath(abs) && !concern.risks.length) continue
        res.risks.push('uses a path outside the project: ' + p)
      }
    }
    // prefix for "always allow": command + first non-flag word
    const sub = args.find((a) => !a.startsWith('-'))
    res.prefixes.push(sub && !/[/.~$]/.test(sub[0]) ? cmd + ' ' + sub : cmd)

    if (['bash', 'sh', 'zsh', 'dash'].includes(cmd) && depth < 3) {
      const ci = args.indexOf('-c')
      const ciCombined = args.findIndex((a) => /^-[a-z]*c$/.test(a))
      const idx = ci >= 0 ? ci : ciCombined
      if (idx >= 0 && args[idx + 1]) {
        const inner = analyzeBash(args[idx + 1], cwd, roots, depth + 1, appDirs, appBundle)
        if (inner.hardDeny) res.hardDeny = inner.hardDeny
        res.risks.push(...inner.risks)
        res.unknown.push(...inner.unknown)
        if (inner.userOnly) res.userOnly = true
        res.opaque = true
      }
    } else if (['bash', 'sh', 'zsh', 'dash'].includes(cmd)) res.risks.push('nests too many shells')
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
        if (!outside(t)) continue
        if (resolveToken(t, cwd).unknown) res.risks.push('deletes an unknown path: ' + t)
        else userRisk('deletes outside the project: ' + t)
      }
      if (recursive && isForceRm(args) && targets.some((t) => t.includes('..'))) res.risks.push('rm -rf with a parent path')
    } else if (MUTATING.has(cmd)) {
      for (const a of args) {
        if (a.startsWith('-')) continue
        if (cmd === 'chmod' && /^[0-7ugoa+=-]+[rwxXst0-7,]*$/.test(a)) continue
        if (cmd === 'chown' && /^[\w.-]*:?[\w.-]*$/.test(a) && !a.includes('/')) continue
        const { abs, unknown } = resolveToken(a, cwd)
        if (outside(a)) res.risks.push(cmd + ' touches ' + (unknown ? a : abs))
        else if (isSensitivePath(abs, cwd)) res.risks.push(cmd + ' touches a sensitive path ' + abs)
      }
    } else if (cmd === 'sed' && args.some((a) => a === '-i' || a.startsWith('-i'))) {
      for (const a of args.filter((x) => !x.startsWith('-')).slice(1)) {
        if (outside(a)) res.risks.push('sed -i edits ' + a)
      }
    } else if (cmd === 'dd') {
      const of = args.find((a) => a.startsWith('of='))
      if (of) {
        if (outside(of.slice(3))) res.risks.push('dd writes to ' + of.slice(3))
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
  /** May a subagent be started in this folder? It would become a folder that agent can edit freely. */
  allowsDir(dir: string): boolean {
    if (this.opts.bypass || this.opts.cwd.startsWith('ssh://')) return true
    const abs = this.resolvePath(dir)
    return isInside(realPath(abs), this.roots.map(realPath)) && !isProtectedAppPath(abs, this.opts.appDirs || [])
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
    if (!canRemember(memo)) return
    this.remembered.push(memo)
    this.opts.onRemember?.(memo)
  }

  /** A hook wants the user to confirm this call: turn anything but a denial into a question only the user can answer. */
  confirm(v: Verdict, tool: string, input: Record<string, unknown>, reason: string, mcp = false): Verdict {
    if (v.decision === 'deny') return v
    const what = v.decision === 'ask' ? v.summary : tool + ' ' + trunc(String(input.command || input.file_path || input.url || JSON.stringify(input)), 500)
    const summary = what + ' (hook: ' + trunc(reason, 300) + ')'
    if (this.opts.dontAsk) return { decision: 'deny', reason: 'A hook wants this confirmed, and this agent may not ask: ' + summary }
    const kind = v.decision === 'ask' ? v.kind : mcp ? 'mcp' : tool === 'Bash' || tool === 'Monitor' ? 'bash' : tool === 'Write' ? 'write' : tool === 'Edit' ? 'edit' : tool.startsWith('Web') ? 'network' : 'app'
    return { decision: 'ask', kind, summary, memo: { kind: 'bash', keys: [], risky: true }, userOnly: true }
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
    if (v.decision === 'ask' && !v.userOnly && this.opts.toolAllow && this.opts.toolAllow.has(tool)) return { decision: 'allow' }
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
      const a = analyzeBash(command, cwd, this.roots, 0, this.opts.appDirs, this.opts.appBundle)
      if (a.hardDeny) return { decision: 'deny', reason: 'Blocked: this command ' + a.hardDeny + ' and is never allowed.' }
      if (this.opts.sandbox && this.opts.sandbox !== 'off' && input.dangerouslyDisableSandbox === true && !bypass) {
        return { decision: 'ask', kind: 'bash', summary: 'Run unsandboxed (sandbox escape): ' + trunc(command, 500), memo: { kind: 'bash', keys: [], risky: true } }
      }
      if (bypass) return { decision: 'allow' }
      const risky = a.risks.length > 0
      const memo: Memo = { kind: 'bash', keys: a.opaque ? [] : a.prefixes, risky: risky || a.opaque }
      if (!risky && !a.opaque && this.bashRemembered(a.prefixes)) return { decision: 'allow' }
      if (auto && !risky && !a.unknown.length) return { decision: 'allow' }
      const why = [...a.risks, ...(auto && a.unknown.length ? ['not a known routine command: ' + a.unknown.join(', ')] : [])]
      const note = why.length ? ' (' + Array.from(new Set(why)).join('; ') + ')' : ''
      return { decision: 'ask', kind: 'bash', summary: trunc(command, 600) + note, memo, ...(a.userOnly ? { userOnly: true } : {}) }
    }

    if ((tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') && !cwd.startsWith('ssh://')) {
      const target = this.resolvePath(input.file_path || input.notebook_path)
      if (this.opts.appBundle && within(target, this.opts.appBundle)) return { decision: 'deny', reason: 'The installed Nimbus app cannot be edited. Change its source in a local repository and build it instead.' }
      if ((this.opts.appDirs || []).some((d) => within(target, path.join(path.resolve(expandHome(d)), CONFIG_FILE)))) return { decision: 'deny', reason: 'Nimbus keeps its settings in memory, so edits to this file are lost. Use the NimbusSettings tool (action "set") instead.' }
    }

    if (bypass) return { decision: 'allow' }

    if (tool === 'NimbusSettings') {
      const r = input.action === 'set' ? parseChanges(input.changes) : undefined
      if (!r || 'error' in r) return { decision: 'allow' } // reading, or a request the tool will refuse
      const everyday = isEveryday(r.changes)
      if (everyday && (auto || this.opts.acceptEdits || this.isRemembered('app', 'settings'))) return { decision: 'allow' }
      return { decision: 'ask', kind: 'app', summary: describeChanges(r.changes), memo: { kind: 'app', keys: everyday ? ['settings'] : [], risky: !everyday }, ...(everyday ? {} : { userOnly: true }) }
    }
    if (tool === 'NimbusPlugins') {
      if (readsOnly(input.action)) return { decision: 'allow' }
      // a name the tool will refuse: let it say why instead of asking first
      if (input.action === 'install' && nameProblem(splitName({ action: 'install', name: String(input.name || '') }).name || '')) return { decision: 'allow' }
      const what = String(input.action || '').replace('_', ' ') + ' ' + trunc(String(input.name || ''), 200) + (input.marketplace ? ' from ' + trunc(String(input.marketplace), 200) : '')
      const note = ['install', 'update', 'migrate', 'enable'].includes(String(input.action)) ? ' (plugins can add skills, MCP servers and hooks that run on this Mac)' : ''
      return { decision: 'ask', kind: 'app', summary: 'Plugins: ' + what + note, memo: { kind: 'app', keys: [], risky: true }, userOnly: true }
    }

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
      if (mentionsCredentials(target) || mentionsCredentials(realPath(target))) {
        return { decision: 'ask', kind: 'read-outside', summary: target + ' (stored credentials)', memo: { kind: 'read-outside', keys: [], risky: true }, userOnly: true }
      }
      if (isInside(target, this.roots)) return { decision: 'allow' }
      const dir = tool === 'Read' ? path.dirname(target) : target
      if (this.isRemembered('read-outside', target)) return { decision: 'allow' }
      return { decision: 'ask', kind: 'read-outside', summary: target, memo: { kind: 'read-outside', keys: [dir], risky: false } }
    }

    if (tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit') {
      const kind: Kind = tool === 'Write' ? 'write' : 'edit'
      const target = this.resolvePath(input.file_path || input.notebook_path)
      if (isProtectedAppPath(target, this.opts.appDirs || [])) {
        return { decision: 'ask', kind, summary: target + ' (changes Nimbus itself)', memo: { kind: 'write', keys: [], risky: true }, userOnly: true }
      }
      // a symlink inside the project may lead out of it
      const outside = !isInside(target, this.roots) || !isInside(realPath(target), this.roots.map(realPath))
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
