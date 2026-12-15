// Environment for child processes. GUI apps on macOS start with a minimal PATH (no Homebrew, nvm, …),
// so we resolve the user's login-shell PATH once and add the usual locations as a fallback.
import { execFile } from 'child_process'
import os from 'os'

let shellPath: string | null = null
const EXTRA = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin']

export function loadShellPath(): Promise<string | null> {
  return new Promise((resolve) => {
    const sh = process.env.SHELL || '/bin/zsh'
    try {
      execFile(sh, ['-lc', 'printf %s "$PATH"'], { timeout: 4000, env: { ...process.env, TERM: 'dumb' } }, (err, stdout) => {
        if (!err && stdout && stdout.includes('/')) shellPath = stdout.trim()
        resolve(shellPath)
      })
    } catch {
      resolve(null)
    }
  })
}

export function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const parts = (shellPath || process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':')
  for (const e of EXTRA) if (!parts.includes(e)) parts.push(e)
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra, PATH: parts.join(':') }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_NO_ATTACH_CONSOLE
  return env
}

export function expandHome(p: string): string {
  if (p === '~') return os.homedir()
  if (p.startsWith('~/')) return os.homedir() + p.slice(1)
  return p
}
