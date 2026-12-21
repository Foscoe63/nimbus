import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import type { AgentInstance, Tool, ToolHandle } from '../instance'
import { beginCommand } from '../commandEvidence'
import { childEnv } from '../env'
import { readOnlyBashViolation } from '../readonly'
import { isInside, normalizeRoots } from '../permissions'
import { truncateMiddle } from './util'
import { restrictedCommand, sandboxAvailable, sandboxEnv, sandboxTemp, sandboxWrap } from '../sandbox'

export class OutBuf {
  private s = ''
  private cut = false
  push(chunk: string): void {
    this.s += chunk
    if (this.s.length > 2_000_000) {
      this.s = this.s.slice(0, 500_000) + '\n… [output truncated] …\n' + this.s.slice(this.s.length - 1_000_000)
      this.cut = true
    }
  }
  text(): string {
    return this.s
  }
  get truncated(): boolean {
    return this.cut
  }
}

export function killTree(proc: ChildProcess): void {
  if (!proc.pid) return
  try { process.kill(-proc.pid, 'SIGTERM') } catch { try { proc.kill('SIGTERM') } catch { /* gone */ } }
  const pid = proc.pid
  setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL') } catch { /* already gone */ }
  }, 2000).unref()
}

type ShellWrap = { bin: string; args: string[]; env?: NodeJS.ProcessEnv; cleanup?: () => void }

export function spawnShell(command: string, cwd: string, cwdFile?: string, wrap?: ShellWrap | null, envExtra?: Record<string, string>): ChildProcess {
  const script = cwdFile ? "trap 'pwd -P > \"" + cwdFile + "\"' EXIT\n" + command : command
  if (wrap) {
    const args = [...wrap.args]
    args[args.length - 1] = script
    try {
      const proc = spawn(wrap.bin, args, {
        cwd,
        env: wrap.env || childEnv({ GIT_TERMINAL_PROMPT: '0', PAGER: 'cat', GIT_PAGER: 'cat', NIMBUS_AGENT: '1', ...(envExtra || {}) }),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      if (wrap.cleanup) proc.once('close', wrap.cleanup)
      return proc
    } catch (error) {
      wrap.cleanup?.()
      throw error
    }
  }
  return spawn('/bin/zsh', ['-lc', script], {
    cwd,
    env: childEnv({ GIT_TERMINAL_PROMPT: '0', PAGER: 'cat', GIT_PAGER: 'cat', NIMBUS_AGENT: '1', ...(envExtra || {}) }),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function notifyOwner(inst: AgentInstance, text: string): void {
  const target = inst.ended ? inst.ctx.root : inst
  target.push(text)
}

function shellId(inst: AgentInstance): string {
  return inst.ctx.newId('sh_')
}

function startBackground(inst: AgentInstance, command: string, description: string, kind: 'shell' | 'monitor', timeoutMs?: number, dangerouslyDisableSandbox?: boolean): string {
  const id = shellId(inst)
  const proc = spawnShell(command, inst.shellCwd, undefined, bashWrap(inst, dangerouslyDisableSandbox), inst.ctx.envHome ? { HOME: inst.ctx.envHome } : undefined)
  const buf = new OutBuf()
  const task = {
    id,
    kind,
    description,
    status: 'running' as 'running' | 'done' | 'error' | 'stopped',
    get output() { return buf.text() },
    set output(_v: string) { /* read-only view */ },
    exitCode: undefined as number | null | undefined,
    startedAt: Date.now(),
    endedAt: undefined as number | undefined,
    ownerRunId: inst.ctx.req.runId,
    stop: () => { stopped = true; killTree(proc) }
  }
  let stopped = false
  let timedOut = false
  inst.ctx.deps.tasks.add(task)
  // line batching for monitors
  let pending = ''
  let flushes = 0
  const flush = (): void => {
    if (!pending) return
    const text = pending.length > 4000 ? pending.slice(0, 4000) + '\n… [more output omitted]' : pending
    pending = ''
    if (++flushes > 60) return
    notifyOwner(inst, '[Monitor "' + description + '" (task ' + id + ')]\n' + text.trimEnd() + (flushes === 60 ? '\n(further monitor output is suppressed; use TaskGet to read it)' : ''))
  }
  const timer = kind === 'monitor' ? setInterval(flush, 1000) : undefined
  const to = timeoutMs ? setTimeout(() => { timedOut = true; killTree(proc) }, timeoutMs) : undefined
  const onData = (d: Buffer): void => {
    const s = d.toString('utf8')
    buf.push(s)
    if (kind === 'monitor') pending += s
  }
  proc.stdout?.on('data', onData)
  proc.stderr?.on('data', onData)
  const finish = (code: number | null): void => {
    if (task.status !== 'running') return
    if (timer) clearInterval(timer)
    if (to) clearTimeout(to)
    flush()
    task.exitCode = code
    task.endedAt = Date.now()
    task.status = stopped ? 'stopped' : code === 0 ? 'done' : 'error'
    const tail = buf.text().slice(-3000)
    const why = stopped ? 'was stopped' : timedOut ? 'timed out' : 'exited with code ' + code
    if (!(stopped && kind === 'shell')) {
      notifyOwner(inst, '[Background ' + (kind === 'monitor' ? 'monitor' : 'shell task') + ' ' + id + ' ("' + description + '") ' + why + '.]' + (kind === 'shell' && tail ? '\nLast output:\n' + tail : ''))
    }
    inst.ctx.emitRoot({ type: 'notice', level: 'info', message: (kind === 'monitor' ? 'Monitor' : 'Background task') + ' "' + description + '" ' + why })
  }
  proc.on('close', finish)
  proc.on('error', (e) => { buf.push(String(e)); finish(1) })
  return id
}

async function sshBash(inst: AgentInstance, command: string, input: Record<string, any>, record?: (code: number | null) => void): Promise<{ output: string; isError?: boolean }> {
  const ssh = (inst.sshOverride || inst.ctx.ssh) as any
  const remoteDir = inst.cwd.replace(/^ssh:\/\/[^/]+/, '') || '/'
  if (input.run_in_background) {
    const id = shellId(inst)
    const out = '/tmp/nimbus-bg-' + id + '.out'
    const pidFile = '/tmp/nimbus-bg-' + id + '.pid'
    const start = await ssh.exec(remoteDir, 'nohup sh -c ' + shellQuoteLocal(command) + ' > ' + shellQuoteLocal(out) + ' 2>&1 & echo $! > ' + shellQuoteLocal(pidFile) + '; cat ' + shellQuoteLocal(pidFile), undefined, 30000)
    const pid = start.stdout.trim().split(/\s+/).pop() || ''
    const task: any = { id, kind: 'shell', description: String(input.description || command.slice(0, 60)), status: 'running', output: '', startedAt: Date.now(), ownerRunId: inst.ctx.req.runId, stop: () => { void ssh.exec(remoteDir, 'kill ' + shellQuoteLocal(pid) + ' 2>/dev/null; true') } }
    inst.ctx.deps.tasks.add(task)
    const poll = async (): Promise<void> => {
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500))
        if (task.status !== 'running') return
        const alive = await ssh.exec(remoteDir, 'kill -0 ' + shellQuoteLocal(pid) + ' 2>/dev/null && echo alive || echo done')
        task.output = (await ssh.exec(remoteDir, 'cat ' + shellQuoteLocal(out) + ' 2>/dev/null')).stdout.slice(-20000)
        if (!alive.stdout.includes('alive')) { task.status = 'done'; task.endedAt = Date.now(); notifyOwner(inst, '[Background shell task ' + id + ' finished.]\nLast output:\n' + task.output.slice(-3000)); inst.ctx.emitRoot({ type: 'notice', level: 'info', message: 'Background task finished' }); return }
        if (inst.signal.aborted) { task.stop(); task.status = 'stopped'; return }
      }
    }
    void poll()
    return { output: 'Started remote background task ' + id + ' (pid ' + pid + '). Completion will be reported on a later turn.' }
  }
  const timeout = Math.min(Math.max(Number(input.timeout) || 120000, 1000), 600000)
  const r = await ssh.exec(remoteDir, command, undefined, timeout)
  record?.(r.code)
  let out = (r.stdout + r.stderr).replace(/\s+$/, '')
  if (r.code !== 0) out += (out ? '\n' : '') + 'Exit code: ' + r.code
  return { output: truncateMiddle(out || '(no output)'), isError: r.code !== 0 }
}

function shellQuoteLocal(s: string): string { return "'" + String(s).replace(/'/g, "'\\''") + "'" }

export const Bash: Tool = {
  name: 'Bash',
  group: 'shell',
  readOnly: true, // allowed in plan mode but restricted to read-only commands there
  parallel: false,
  description: (inst) =>
    (inst.ctx.req?.team?.sandbox
      ? 'Run zsh in a required local sandbox with a fresh environment and no network or SSH. Working directory changes do not persist. '
      : 'Run a shell command (zsh, login environment) in the working directory; returns combined stdout/stderr and exit code. Working directory persists between calls. ') +
    'Prefer dedicated tools (Read, Glob, Grep, Edit, Write) over cat/find/grep/sed. Quote paths with spaces. Default timeout 120000 ms (max 600000). ' +
    'Set run_in_background for long-running processes (dev servers, watchers, builds): returns a task id, you are notified when it finishes (TaskGet reads output, TaskStop stops it). ' +
    'Oversized output is spilled to a file (path in the result) — Read it with offset/limit instead of re-running. ' + (!inst.ctx.req?.team?.sandbox && inst.ctx.deps.config().sandbox !== 'off' ? 'Commands run sandboxed (writes confined to the project unless dangerouslyDisableSandbox is set, which asks first). ' : '') + (isReadOnlyShell(inst) ? ' In this mode only read-only commands are permitted (no redirects, no writes, no mutating git).' : ''),
  schema: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      timeout: { type: 'number', description: 'Timeout in milliseconds' },
      description: { type: 'string', description: 'Short (5-10 word) description of what the command does' },
      run_in_background: { type: 'boolean' },
      dangerouslyDisableSandbox: { type: 'boolean' }
    },
    required: ['command']
  },
  async run(inst, input, h: ToolHandle) {
    const command = String(input.command || '')
    const remote = inst.sshOverride || inst.ctx.ssh
    const cwd = remote ? inst.cwd : inst.shellCwd
    const record = beginCommand(inst, command, cwd, Boolean(input.run_in_background))
    if (!command.trim()) return { output: 'command is required', isError: true }
    if (isReadOnlyShell(inst)) {
      const v = readOnlyBashViolation(command)
      if (v) return { output: 'Rejected: ' + v + '. This agent is read-only; use Glob/Grep/Read or a read-only command.', isError: true }
    }
    const blocked = sandboxBlock(inst)
    if (blocked) return { output: blocked, isError: true }
    if (remote) return sshBash(inst, command, input, record)
    if (input.run_in_background) {
      const id = startBackground(inst, command, String(input.description || command.slice(0, 60)), 'shell', undefined, input.dangerouslyDisableSandbox === true)
      return { output: 'Started background task ' + id + '. You will be notified when it finishes; use TaskGet with taskId "' + id + '" to read its output or TaskStop to stop it.' }
    }
    const timeout = Math.min(Math.max(Number(input.timeout) || 120000, 1000), 600000)
    // Never read a guest-controlled path back into the host for mandatory isolation.
    const cwdFile = inst.ctx.req?.team?.sandbox ? undefined : path.join(os.tmpdir(), 'nimbus-cwd-' + Math.random().toString(36).slice(2))
    const proc = spawnShell(command, cwd, cwdFile, bashWrap(inst, input.dangerouslyDisableSandbox === true), inst.ctx.envHome ? { HOME: inst.ctx.envHome } : undefined)
    const buf = new OutBuf()
    let timedOut = false
    let aborted = false
    let lastPush = 0
    const push = (d: Buffer): void => {
      buf.push(d.toString('utf8'))
      const now = Date.now()
      if (now - lastPush > 300) { lastPush = now; h.progress(truncateMiddle(buf.text(), 8000)) }
    }
    proc.stdout?.on('data', push)
    proc.stderr?.on('data', push)
    const onAbort = (): void => { aborted = true; killTree(proc) }
    inst.signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => { timedOut = true; killTree(proc) }, timeout)
    const code = await new Promise<number | null>((resolve) => {
      proc.on('close', (c) => resolve(c))
      proc.on('error', (e) => { buf.push(String(e)); resolve(1) })
    })
    clearTimeout(timer)
    record?.(timedOut || aborted ? null : code)
    inst.signal.removeEventListener('abort', onAbort)
    if (cwdFile) {
      try {
        const wd = fs.readFileSync(cwdFile, 'utf8').trim()
        fs.unlinkSync(cwdFile)
        if (wd && fs.existsSync(wd) && isInside(wd, normalizeRoots(inst.cwd, inst.ctx.trusted))) inst.shellCwd = wd
        else inst.shellCwd = inst.cwd
      } catch { /* shell did not write cwd (killed) */ }
    }
    let out = buf.text().replace(/\s+$/, '')
    if (timedOut) out += (out ? '\n' : '') + '[Command timed out after ' + timeout + ' ms and was killed]'
    else if (aborted) out += (out ? '\n' : '') + '[Command aborted]'
    else if (code !== 0) out += (out ? '\n' : '') + 'Exit code: ' + code
    if (!out) out = '(no output)'
    return { output: truncateMiddle(out, 2_000_000), isError: Boolean(timedOut || aborted || code !== 0) }
  }
}

function sandboxBlock(inst: AgentInstance): string | undefined {
  if (!inst.ctx.req?.team?.sandbox) return
  if (inst.sshOverride || inst.ctx.ssh || inst.cwd?.startsWith('ssh://')) return 'Required local sandbox cannot run over SSH.'
  if (!sandboxAvailable()) return 'Required macOS sandbox-exec is unavailable.'
}

export function bashWrap(inst: AgentInstance, dangerouslyDisableSandbox?: boolean): ShellWrap | null {
  if (inst.ctx.req?.team?.sandbox) {
    const temp = sandboxTemp()
    try {
      const launch = restrictedCommand('/bin/zsh', ['-fc', ''], [], [inst.cwd, temp.dir])
      return { ...launch, env: sandboxEnv(temp.dir), cleanup: temp.cleanup }
    } catch (error) {
      temp.cleanup()
      throw error
    }
  }
  const mode = inst.ctx.sandboxMode || inst.ctx.deps.config().sandbox
  if (!mode || mode === 'off' || dangerouslyDisableSandbox === true) return null
  const wrap = sandboxWrap('', inst.shellCwd, mode)
  if (!wrap && !inst.ctx.sandboxWarned) {
    inst.ctx.sandboxWarned = true
    inst.emit({ type: 'notice', level: 'warn', message: 'sandbox-exec is unavailable; Bash commands are running unsandboxed.' })
  }
  return wrap
}

export function isReadOnlyShell(inst: AgentInstance): boolean {
  return inst.planMode || Boolean(inst.def && inst.def.readOnly)
}

export const Monitor: Tool = {
  name: 'Monitor',
  group: 'shell',
  readOnly: false,
  parallel: false,
  description: () =>
    'Run a long-lived command in the background and receive its output lines as notifications on later turns, until it exits or timeout_ms elapses (e.g. tailing a log, watching a build). Returns a task id immediately; stop it with TaskStop.',
  schema: {
    type: 'object',
    properties: {
      description: { type: 'string' },
      timeout_ms: { type: 'number', description: 'Stop watching after this many milliseconds' },
      command: { type: 'string' },
      ws: { type: 'object', description: 'WebSocket monitoring is not supported' }
    },
    required: ['description', 'timeout_ms']
  },
  async run(inst, input) {
    if (input.ws) return { output: 'WebSocket monitors are not supported; pass a shell command instead.', isError: true }
    const command = String(input.command || '')
    if (!command) return { output: 'command is required', isError: true }
    const timeout = Math.min(Math.max(Number(input.timeout_ms) || 60000, 1000), 3_600_000)
    const blocked = sandboxBlock(inst)
    if (blocked) return { output: blocked, isError: true }
    const id = startBackground(inst, command, String(input.description || command.slice(0, 60)), 'monitor', timeout)
    return { output: 'Monitor started (task ' + id + ', stops after ' + Math.round(timeout / 1000) + 's). Output lines will arrive as notifications.' }
  }
}
