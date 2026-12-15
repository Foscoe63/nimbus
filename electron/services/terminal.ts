// Terminal sessions: node-pty (prebuilt N-API) with a /usr/bin/script pipe fallback.
import { app } from 'electron'
import type { WebContents } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import { childEnv } from '../agent/env'
import { log } from './log'

interface PtyLike {
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}
interface Session {
  id: string
  owner: WebContents
  impl: PtyLike
}

const sessions = new Map<string, Session>()
let seq = 0
let nodePty: typeof import('node-pty') | null | undefined

function loadPty(): typeof import('node-pty') | null {
  if (nodePty !== undefined) return nodePty
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('node-pty') as typeof import('node-pty')
    ensureHelperExecutable()
    nodePty = mod
  } catch (e) {
    log.warn('node-pty failed to load; using the script(1) fallback (no resize):', e)
    nodePty = null
  }
  return nodePty
}

/** In a packaged app the helper lives in app.asar.unpacked; make sure it keeps its execute bit. */
function ensureHelperExecutable(): void {
  try {
    const base = path.dirname(require.resolve('node-pty/package.json')).replace('app.asar', 'app.asar.unpacked')
    for (const dir of [path.join(base, 'prebuilds', process.platform + '-' + process.arch), path.join(base, 'build', 'Release')]) {
      const helper = path.join(dir, 'spawn-helper')
      if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
    }
  } catch { /* best effort */ }
}

function shellPath(): string {
  const s = process.env.SHELL
  return s && fs.existsSync(s) ? s : '/bin/zsh'
}

function termEnv(): Record<string, string> {
  const env = childEnv({ TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Nimbus' }) as Record<string, string>
  if (!env.LANG) env.LANG = 'en_US.UTF-8'
  return env
}

export function termOpen(owner: WebContents, opts: { cwd?: string; cols: number; rows: number }): string {
  const id = 'term' + ++seq + '_' + Math.random().toString(36).slice(2, 6)
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir()
  const cols = Math.max(2, opts.cols || 80)
  const rows = Math.max(2, opts.rows || 24)
  const send = (channel: string, ...args: unknown[]): void => {
    if (!owner.isDestroyed()) owner.send(channel, ...args)
  }
  const pty = loadPty()
  let impl: PtyLike | null = null
  if (pty) {
    try {
      const p = pty.spawn(shellPath(), ['-l', '-i'], { name: 'xterm-256color', cols, rows, cwd, env: termEnv() })
      p.onData((d) => send('term:data', id, d))
      p.onExit((e) => { sessions.delete(id); send('term:exit', id, e.exitCode) })
      impl = { write: (d) => p.write(d), resize: (c, r) => { try { p.resize(Math.max(2, c), Math.max(2, r)) } catch { /* closed */ } }, kill: () => { try { p.kill() } catch { /* gone */ } } }
    } catch (e) {
      log.warn('pty spawn failed, falling back to script(1):', e)
    }
  }
  if (!impl) {
    const child: ChildProcess = spawn('/usr/bin/script', ['-q', '/dev/null', shellPath(), '-l', '-i'], { cwd, env: termEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdout?.on('data', (d: Buffer) => send('term:data', id, d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => send('term:data', id, d.toString('utf8')))
    child.on('close', (code) => { sessions.delete(id); send('term:exit', id, code) })
    child.on('error', (e) => { send('term:data', id, 'Failed to start shell: ' + e.message + '\r\n'); sessions.delete(id); send('term:exit', id, 1) })
    impl = { write: (d) => { try { child.stdin?.write(d) } catch { /* closed */ } }, resize: () => undefined, kill: () => { try { child.kill('SIGHUP') } catch { /* gone */ } } }
  }
  sessions.set(id, { id, owner, impl })
  owner.once('destroyed', () => termClose(id))
  return id
}

export function termWrite(id: string, data: string): void {
  sessions.get(id)?.impl.write(data)
}
export function termResize(id: string, cols: number, rows: number): void {
  sessions.get(id)?.impl.resize(cols, rows)
}
export function termClose(id: string): void {
  const s = sessions.get(id)
  if (!s) return
  sessions.delete(id)
  s.impl.kill()
}
export function closeAllTerminals(): void {
  for (const id of Array.from(sessions.keys())) termClose(id)
}
void app
