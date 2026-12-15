// macOS Seatbelt sandbox profiles for Bash execution (sandbox-exec). Pure string building, electron-free.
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

/** Seatbelt profile: allow default; deny writes outside writable roots; strict also denies network. */
function regexEscape(p: string): string {
  return p.replace(/[\\^$.|?*+()\[\]{}]/g, '\\$&')
}

export function buildSandboxProfile(cwd: string, mode: SandboxMode, tmpdir: string = os.tmpdir()): string {
  const roots = new Set<string>()
  const add = (p: string): void => { if (p) { roots.add(path.resolve(p)); try { roots.add(fs.realpathSync(p)) } catch { /* unresolved */ } } }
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

export function sandboxAvailable(): boolean {
  return process.platform === 'darwin' && sandboxExecPath() !== null
}
