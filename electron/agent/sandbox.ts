// macOS Seatbelt sandbox profiles for Bash + RunCode (sandbox-exec). Pure string building, electron-free.
import fs from 'fs'
import os from 'os'
import path from 'path'

export type SandboxMode = 'off' | 'sandbox' | 'strict'

export function sandboxExecPath(): string | null {
  const p = '/usr/bin/sandbox-exec'
  try { fs.accessSync(p, fs.constants.X_OK); return p } catch { return null }
}

function sbplEscape(p: string): string {
  return p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function regexEscape(p: string): string {
  return p.replace(/[\\^$.|?*+()\[\]{}]/g, '\\$&')
}

/** Credential/private stores a sandboxed shell should not read unless cwd explicitly lives there. */
const PROTECTED_READ_DIRS = [
  path.join(os.homedir(), '.ssh'), path.join(os.homedir(), '.aws'), path.join(os.homedir(), '.gnupg'),
  path.join(os.homedir(), '.kube'), path.join(os.homedir(), '.docker'), path.join(os.homedir(), '.config', 'gh'),
  path.join(os.homedir(), '.netrc'), path.join(os.homedir(), '.npmrc'), path.join(os.homedir(), '.pypirc'),
  path.join(os.homedir(), 'Library', 'Keychains'), path.join(os.homedir(), 'Library', 'Cookies'),
  path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
  path.join(os.homedir(), 'Library', 'Application Support', 'Firefox'),
  '/Library/Keychains'
]

/** Seatbelt profile: allow default; deny writes outside writable roots; block credential stores; strict denies all network. */
export function buildSandboxProfile(cwd: string, mode: SandboxMode, tmpdir: string = os.tmpdir()): string {
  const roots = new Set<string>()
  const add = (p: string) => { if (p) { roots.add(path.resolve(p)); try { roots.add(fs.realpathSync(p)) } catch { /* unresolved */ } } }
  add(cwd)
  add(tmpdir)
  add('/tmp')
  add('/private/tmp')
  const alternation = [...roots].map((r) => regexEscape(r.replace(/\/+$/, '')) + '/').join('|') + '|/dev/null$'
  const pattern = sbplEscape('^(' + alternation + ')')
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*',
    '    (require-not (regex #"' + pattern + '"))',
    ')'
  ]
  const cwdAbs = path.resolve(cwd)
  for (const dir of PROTECTED_READ_DIRS) {
    const abs = path.resolve(dir)
    if (cwdAbs === abs || cwdAbs.startsWith(abs + path.sep)) continue
    lines.push('(deny file-read* (subpath "' + sbplEscape(abs) + '"))')
  }
  if (mode === 'strict') lines.push('(deny network*)')
  return lines.join('\n')
}

/** Wrap a shell command for sandbox-exec. Returns null when sandboxing should not be applied. */
export function sandboxWrap(command: string, cwd: string, mode: SandboxMode, dangerouslyDisableSandbox?: boolean): { bin: string; args: string[]; profile: string } | null {
  if (process.platform !== 'darwin' || mode === 'off' || dangerouslyDisableSandbox === true) return null
  const bin = sandboxExecPath()
  if (!bin) return null
  const profile = buildSandboxProfile(cwd, mode)
  return { bin, args: ['-p', profile, '/bin/zsh', '-lc', command], profile }
}

/** Restricted Seatbelt profile for the RunCode / browser_repl guest.
 *  The guest (system jsc, or legacy Electron-as-node) needs some default services (deny-default SIGTRAPs), so we
 *  allow default and then deny network, filesystem writes, credential stores, shared temp dirs and the whole
 *  home directory except the explicitly granted roots (the guest worker/temp dir) and runtime binary. An escaped
 *  guest therefore cannot reach user files, temp files outside its own dir, or the network. */
export function buildCodeModeProfile(runtime: string, script: string, roots: string[]): string {
  const exclusions = roots.map((_, i) => ' (require-not (subpath (param "ROOT' + i + '")))').join('')
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null"))',
    '(deny file-read* (require-all (subpath "/Users")' + exclusions + '))',
    '(deny file-read* (require-all (subpath "/private/tmp")' + exclusions + '))',
    '(deny file-read* (require-all (subpath "/tmp")' + exclusions + '))',
    '(deny file-read* (require-all (subpath "/private/var/folders")' + exclusions + '))',
    '(deny file-read* (subpath "/private/var/root") (subpath "/private/var/db") (subpath "/var/db") (subpath "/Library/Keychains"))'
  ]
  if (runtime) lines.push('(allow file-read* (literal "' + sbplEscape(runtime) + '"))')
  if (script) lines.push('(allow file-read* (literal "' + sbplEscape(script) + '"))')
  return lines.join('\n')
}

export function sandboxAvailable(): boolean {
  return process.platform === 'darwin' && sandboxExecPath() !== null
}

/** Mandatory Seatbelt policy for untrusted processes. Do not use the best-effort
 * shell wrapper here: these launches must never inherit the host's authority. */
export function restrictedCommand(executable: string, args: string[], reads: string[], writes: string[] = []) {
  const bin = sandboxExecPath()
  if (!bin || process.platform !== 'darwin') throw new Error('Required macOS sandbox-exec is unavailable')
  const executablePath = fs.realpathSync(executable)
  if (!fs.statSync(executablePath).isFile()) throw new Error('Invalid sandbox executable')
  // system.sb supplies the Darwin bootstrap and dyld services. Reset its broad
  // file grants before adding only runtime files and the per-launch capabilities.
  const lines = [
    '(version 1)',
    '(deny default)',
    '(import "system.sb")',
    '(deny network* file-write* file-read* mach-lookup)',
    '(allow process-exec process-fork sysctl-read file-map-executable)',
    '(allow file-read* (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/usr/bin") (subpath "/bin")',
    '  (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))',
    '(allow file-write* (literal "/dev/null"))',
    // Homebrew Node resolves libraries through opt symlinks into the Cellar.
    '(allow file-read-metadata (subpath "/opt/homebrew") (subpath "/usr/local"))',
    '(allow file-read* (regex #"^/(opt/homebrew|usr/local)/Cellar/[^/]+/[^/]+/lib/.*[.]dylib$")',
    '  (regex #"^/(opt/homebrew|usr/local)/etc/openssl[^/]*/openssl[.]cnf$"))'
  ]
  const defs: string[] = []
  const parents = new Set<string>()
  const params = new Map<string, string>()
  function param(value: string): string {
    let name = params.get(value)
    if (!name) {
      name = 'PATH' + params.size
      params.set(value, name)
      defs.push('-D', name + '=' + value)
    }
    return '(param "' + name + '")'
  }
  function grant(file: string, write: boolean): void {
    const real = fs.realpathSync(file)
    if (real === '/') throw new Error('Refusing to sandbox with a filesystem root grant')
    const filter = fs.statSync(real).isDirectory() ? 'subpath' : 'literal'
    lines.push(`(allow file-read*${write ? ' file-write*' : ''} (${filter} ${param(real)}))`)
    // Runtimes resolve symlinks in parent components when loading a script.
    for (let parent = path.dirname(real); ; parent = path.dirname(parent)) {
      if (parents.has(parent)) break
      parents.add(parent)
      lines.push(`(allow file-read-metadata (literal ${param(parent)}))`)
      if (parent === '/') break
    }
  }
  grant(executablePath, false)
  for (const file of reads) grant(file, false)
  for (const dir of writes) grant(dir, true)
  return { bin, args: ['-p', lines.join('\n'), ...defs, executablePath, ...args] }
}

export function sandboxTemp() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nimbus-guest-'))
  const cleanup = (): void => {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* already gone */ }
  }
  return { dir, cleanup }
}

export function sandboxEnv(dir: string): NodeJS.ProcessEnv {
  return { HOME: dir, TMPDIR: dir, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin', LANG: 'en_US.UTF-8' }
}