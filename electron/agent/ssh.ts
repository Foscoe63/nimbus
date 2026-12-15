// SSH transport (pure): ssh://[user@]host[:port]/abs/path sessions over execFile ssh/scp/rsync.
// No shell injection: every remote argument is single-quote escaped.
import { execFile } from 'child_process'
import { childEnv } from './env'

export interface SshTarget {
  dest: string // user@host (or host) for ssh
  port?: number
  remotePath: string
}

export function parseSshUrl(url: string): SshTarget | null {
  const m = /^ssh:\/\/([^/]+)(\/.*)?$/.exec(url || '')
  if (!m) return null
  let authority = m[1]
  let port: number | undefined
  // user@host:port — port split only when a trailing :digits follows the host part
  const at = authority.lastIndexOf('@')
  const userPart = at >= 0 ? authority.slice(0, at + 1) : ''
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority
  const pm = /^(.*):(\d+)$/.exec(hostPort)
  if (pm) { authority = userPart + pm[1]; port = Number(pm[2]) }
  else authority = userPart + hostPort
  return { dest: authority, port, remotePath: m[2] || '/' }
}

export function isSshCwd(cwd: string): boolean {
  return typeof cwd === 'string' && cwd.startsWith('ssh://')
}

export function sshUrlFor(target: SshTarget, remotePath: string): string {
  const [user, host] = splitDest(target.dest)
  const authority = (user ? user + '@' : '') + host + (target.port ? ':' + target.port : '')
  return 'ssh://' + authority + remotePath
}

export function splitDest(dest: string): [string, string] {
  const at = dest.lastIndexOf('@')
  return at >= 0 ? [dest.slice(0, at), dest.slice(at + 1)] : ['', dest]
}

/** POSIX single-quote escaping for one argument. */
export function shQuote(s: string): string {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}

interface ExecResult { code: number; stdout: string; stderr: string }

function runFile(bin: string, args: string[], input?: string | Buffer, timeout = 60000): Promise<ExecResult & { stdoutBuf: Buffer }> {
  return new Promise((resolve) => {
    const child = execFile(bin, args, { env: childEnv(), timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
      const buf = (stdout as unknown as Buffer) || Buffer.alloc(0)
      resolve({
        code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0,
        stdout: buf.toString('utf8'),
        stdoutBuf: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout || '')),
        stderr: String(stderr || '')
      })
    })
    child.stdin?.on('error', () => undefined)
    if (input !== undefined) { try { child.stdin?.end(input) } catch { /* ignore */ } }
  })
}

export class SshTransport {
  constructor(public target: SshTarget) {}

  static fromUrl(url: string): SshTransport | null {
    const t = parseSshUrl(url)
    return t ? new SshTransport(t) : null
  }

  private sshArgs(remoteCmd: string): string[] {
    const a = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10']
    if (this.target.port) a.push('-p', String(this.target.port))
    a.push(this.target.dest, remoteCmd)
    return a
  }

  async exec(remoteDir: string, command: string, input?: string, timeout = 120000): Promise<ExecResult> {
    const remote = (remoteDir ? 'cd ' + shQuote(remoteDir) + ' && ' : '') + command
    const r = await runFile('ssh', this.sshArgs(remote), input, timeout)
    return r
  }

  async readFile(remotePath: string, maxBytes = 2 * 1024 * 1024): Promise<string> {
    const r = await runFile('ssh', this.sshArgs('cat -- ' + shQuote(remotePath)), undefined, 60000)
    if (r.code !== 0) throw new Error('Cannot read ' + remotePath + ' on ' + this.target.dest + ': ' + (r.stderr || 'exit ' + r.code).trim().slice(0, 300))
    const buf = r.stdoutBuf.length > maxBytes ? r.stdoutBuf.subarray(0, maxBytes) : r.stdoutBuf
    return buf.toString('utf8')
  }

  async writeFile(remotePath: string, content: string): Promise<void> {
    const r = await runFile('ssh', this.sshArgs('cat > ' + shQuote(remotePath)), content, 60000)
    if (r.code !== 0) throw new Error('Cannot write ' + remotePath + ': ' + (r.stderr || 'exit ' + r.code).trim().slice(0, 300))
  }

  async listDir(remotePath: string): Promise<Array<{ name: string; path: string; isDir: boolean; size?: number }>> {
    // python3 one-liner emitting JSON lines (portable); falls back to ls -1A names with isDir unknown=false
    const script = "import os,sys,json\np=sys.argv[1]\nfor n in sorted(os.listdir(p)):\n q=os.path.join(p,n)\n try: st=os.stat(q)\n except: continue\n print(json.dumps({'name':n,'isDir':os.path.isdir(q),'size':st.st_size if os.path.isfile(q) else None}))\n"
    const r = await this.exec('', 'python3 -c ' + shQuote(script) + ' ' + shQuote(remotePath))
    if (r.code === 0 && r.stdout.trim()) {
      return r.stdout.split('\n').filter(Boolean).map((l) => {
        const o = JSON.parse(l)
        return { name: o.name, path: remotePath.replace(/\/$/, '') + '/' + o.name, isDir: Boolean(o.isDir), size: o.size ?? undefined }
      })
    }
    const r2 = await this.exec('', 'ls -1A -- ' + shQuote(remotePath))
    if (r2.code !== 0) throw new Error('Cannot list ' + remotePath + ': ' + (r2.stderr || 'exit ' + r2.code).trim().slice(0, 300))
    return r2.stdout.split('\n').filter(Boolean).map((name) => ({ name, path: remotePath.replace(/\/$/, '') + '/' + name, isDir: name.endsWith('/') }))
  }

  async glob(remoteDir: string, pattern: string): Promise<string[]> {
    const r = await this.exec(remoteDir, "find . -type f -not -path './.git/*' -not -path './node_modules/*' 2>/dev/null | head -n 20000")
    if (r.code !== 0 && !r.stdout) throw new Error('Remote find failed: ' + (r.stderr || '').trim().slice(0, 300))
    const re = globToRegExp(pattern.replace(/^\.\//, ''))
    const out: string[] = []
    for (const line of r.stdout.split('\n')) {
      const rel = line.replace(/^\.\//, '')
      if (!rel) continue
      if (re.test(rel) || (!pattern.includes('/') && re.test(rel.split('/').pop() || rel))) out.push(rel)
    }
    return out.sort()
  }

  async grep(remoteDir: string, pattern: string, targetPath?: string, glob?: string): Promise<string> {
    const pathArg = targetPath && targetPath.startsWith('/') ? targetPath : remoteDir
    const globArg = glob ? '--include=' + shQuote(glob) : ''
    const cmd = 'grep -rnE --exclude-dir=.git --exclude-dir=node_modules -e ' + shQuote(pattern) + ' ' + globArg + ' -- ' + shQuote(pathArg) + ' 2>/dev/null | head -n 250'
    const r = await this.exec('', cmd, undefined, 60000)
    if (r.code === 1) return ''
    if (r.code !== 0 && !r.stdout) throw new Error('Remote grep failed: ' + (r.stderr || '').trim().slice(0, 300))
    return r.stdout
  }

  async stat(remotePath: string): Promise<{ exists: boolean; isDir?: boolean; size?: number }> {
    const r = await this.exec('', 'python3 -c ' + shQuote("import os,sys\np=sys.argv[1]\nprint('missing' if not os.path.exists(p) else ('dir' if os.path.isdir(p) else str(os.path.getsize(p))))\n") + ' ' + shQuote(remotePath))
    if (r.code !== 0) return { exists: false }
    const out = r.stdout.trim()
    if (out === 'missing' || !out) return { exists: false }
    if (out === 'dir') return { exists: true, isDir: true }
    return { exists: true, isDir: false, size: Number(out) || undefined }
  }

  /** rsync local dir -> remote dir (used for remote isolation). */
  async rsyncPush(localDir: string, remoteDir: string): Promise<{ ok: boolean; error?: string }> {
    const [user, host] = splitDest(this.target.dest)
    const dest = (user ? user + '@' : '') + host + ':' + remoteDir
    const args = ['-az', '--exclude', 'node_modules', '--exclude', '.git', '-e', 'ssh -o BatchMode=yes' + (this.target.port ? ' -p ' + this.target.port : '')]
    args.push(localDir.replace(/\/?$/, '/'), dest.replace(/\/?$/, '/'))
    const r = await runFile('rsync', args, undefined, 600000)
    return r.code === 0 ? { ok: true } : { ok: false, error: (r.stderr || r.stdout || 'rsync push failed').trim().slice(0, 400) }
  }

  async rsyncPull(remoteDir: string, localDir: string, dryRunItemize = false): Promise<{ ok: boolean; stdout: string; error?: string }> {
    const [user, host] = splitDest(this.target.dest)
    const src = (user ? user + '@' : '') + host + ':' + remoteDir
    const args = ['-az', '--exclude', 'node_modules', '--exclude', '.git', '-e', 'ssh -o BatchMode=yes' + (this.target.port ? ' -p ' + this.target.port : '')]
    if (dryRunItemize) args.push('-n', '--itemize-changes')
    args.push(src.replace(/\/?$/, '/'), localDir.replace(/\/?$/, '/'))
    const r = await runFile('rsync', args, undefined, 600000)
    return { ok: r.code === 0, stdout: r.stdout, error: r.code === 0 ? undefined : (r.stderr || 'rsync pull failed').trim().slice(0, 400) }
  }
}

/** ssh connectivity test used by the sshTest IPC. */
export async function sshTest(destOrUrl: string): Promise<{ ok: boolean; error?: string }> {
  const parsed = parseSshUrl(destOrUrl.startsWith('ssh://') ? destOrUrl : 'ssh://' + destOrUrl + '/')
  const dest = parsed ? parsed.dest : destOrUrl
  const port = parsed?.port
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5']
  if (port) args.push('-p', String(port))
  args.push(dest, 'true')
  const r = await runFile('ssh', args, undefined, 15000)
  return r.code === 0 ? { ok: true } : { ok: false, error: (r.stderr || r.stdout || 'ssh failed with exit ' + r.code).trim().slice(0, 300) }
}

function globToRegExp(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { i++; re += '(?:.*/)?' } else re += '.*' }
      else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const j = glob.indexOf('}', i)
      if (j > i) { re += '(?:' + glob.slice(i + 1, j).split(',').map((x) => x.replace(/[.+^$()|\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|') + ')'; i = j } else re += '\\{'
    } else if (c === '[') {
      const j = glob.indexOf(']', i)
      if (j > i) { re += glob.slice(i, j + 1); i = j } else re += '\\['
    } else if ('.+^$()|\\}]'.includes(c)) re += '\\' + c
    else re += c
  }
  return new RegExp('^' + re + '$')
}
