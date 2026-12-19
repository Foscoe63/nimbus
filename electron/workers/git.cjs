'use strict'
// Git worker: status/diff orchestration and parsing off the main thread (execFile stays async inside the worker).
const { parentPort } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const MAX_OUT = 4 * 1024 * 1024

function run(cmd, args, cwd, env, opts) {
  opts = opts || {}
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd, env: env || process.env, maxBuffer: MAX_OUT, timeout: opts.timeout || 30000 },
      (err, stdout, stderr) => {
        const e = err
        resolve({
          code: !e ? 0 : typeof e.code === 'number' ? e.code : null,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          missing: Boolean(e && e.code === 'ENOENT')
        })
      }
    )
    if (opts.input != null && child.stdin) child.stdin.end(opts.input)
  })
}

function git(cwd, args, env, opts) {
  return run('git', ['-c', 'core.quotepath=off', ...args], cwd, env, opts)
}

async function repoRoot(cwd, env) {
  const r = await git(cwd, ['rev-parse', '--show-toplevel'], env)
  return r.code === 0 ? r.stdout.trim() : null
}

function parseBranchLine(line) {
  const body = line.replace(/^##\s*/, '')
  let m = /^No commits yet on (.+)$/.exec(body)
  if (m) return { branch: m[1] }
  m = /^HEAD \(no branch\)/.exec(body)
  if (m) return { branch: 'HEAD (detached)' }
  const bm = /^(.*?)(?:\.\.\.(\S+))?(?:\s+\[(.*)\])?$/.exec(body)
  if (!bm) return { branch: body.split(/\s/)[0] }
  const out = { branch: bm[1] }
  if (bm[3]) {
    const a = /ahead (\d+)/.exec(bm[3])
    const b = /behind (\d+)/.exec(bm[3])
    if (a) out.ahead = Number(a[1])
    if (b) out.behind = Number(b[1])
  }
  return out
}

function countLines(file) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size > 1000000) return 0
    const buf = fs.readFileSync(file)
    if (buf.includes(0)) return 0
    let n = 0
    for (const b of buf) if (b === 10) n++
    if (buf.length && buf[buf.length - 1] !== 10) n++
    return n
  } catch { return 0 }
}

async function numstat(cwd, staged, env) {
  const r = await git(cwd, ['diff', ...(staged ? ['--cached'] : []), '--numstat', '--no-renames', '-z'], env)
  const map = new Map()
  if (r.code !== 0) return map
  for (const rec of r.stdout.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(rec)
    if (m) map.set(m[3], { a: m[1] === '-' ? 0 : Number(m[1]), d: m[2] === '-' ? 0 : Number(m[2]) })
  }
  return map
}

async function gitStatus(p) {
  const cwd = String((p && p.cwd) || '')
  const env = p && p.env
  if (!cwd || !fs.existsSync(cwd)) return { isRepo: false, files: [] }
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree'], env)
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return { isRepo: false, files: [] }
  const st = await git(cwd, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all'], env)
  const files = []
  let branch
  let ahead
  let behind
  const top = (await repoRoot(cwd, env)) || cwd
  const results = await Promise.all([numstat(cwd, false, env), numstat(cwd, true, env)])
  const unstagedStat = results[0]
  const stagedStat = results[1]
  const recs = st.stdout.split('\0')
  let untrackedCount = 0
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i]
    if (!rec) continue
    if (rec.startsWith('## ')) {
      const b = parseBranchLine(rec)
      branch = b.branch
      ahead = b.ahead
      behind = b.behind
      continue
    }
    const x = rec[0]
    const y = rec[1]
    const file = rec.slice(3)
    if (x === 'R' || x === 'C') i++
    if (x === '?' && y === '?') {
      const lines = untrackedCount++ < 200 ? countLines(path.join(top, file)) : 0
      files.push({ path: file, status: '?', staged: false, additions: lines, deletions: 0 })
      continue
    }
    if (x !== ' ' && x !== '?') {
      const s = stagedStat.get(file)
      files.push({ path: file, status: x, staged: true, additions: s ? s.a : 0, deletions: s ? s.d : 0 })
    }
    if (y !== ' ' && y !== '?') {
      const s = unstagedStat.get(file)
      files.push({ path: file, status: y, staged: false, additions: s ? s.a : 0, deletions: s ? s.d : 0 })
    }
  }
  return { isRepo: true, branch, ahead, behind, files }
}

async function isTracked(cwd, file, env) {
  const r = await git(cwd, ['ls-files', '--error-unmatch', '--', file], env)
  return r.code === 0
}

async function syntheticAddedDiff(cwd, file, env) {
  const abs = path.isAbsolute(file) ? file : path.join(cwd, file)
  const r = await run('git', ['-c', 'core.quotepath=off', 'diff', '--no-index', '--no-color', '--', '/dev/null', abs], cwd, env)
  let out = r.stdout
  if (!out) return ''
  const rel = path.relative(cwd, abs).split(path.sep).join('/')
  out = out.split(abs).join(rel)
  return out
}

async function gitDiff(p) {
  const cwd = String((p && p.cwd) || '')
  const file = p && p.file ? String(p.file) : undefined
  const staged = Boolean(p && p.staged)
  const env = p && p.env
  const args = ['diff', '--no-color', ...(staged ? ['--cached'] : []), ...(file ? ['--', file] : [])]
  const r = await git(cwd, args, env)
  let out = r.code === 0 ? r.stdout : ''
  if (!staged) {
    if (file) {
      if (!out && !(await isTracked(cwd, file, env))) out = await syntheticAddedDiff(cwd, file, env)
    } else {
      const u = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], env)
      const names = u.stdout.split('\0').filter(Boolean).slice(0, 100)
      for (const n of names) {
        const top = (await repoRoot(cwd, env)) || cwd
        const d = await syntheticAddedDiff(top, n, env)
        if (d) out += (out && !out.endsWith('\n') ? '\n' : '') + d
      }
    }
  }
  return out.length > 2000000 ? out.slice(0, 2000000) + '\n… (diff truncated)' : out
}

const handlers = { gitStatus, gitDiff }

parentPort.on('message', async (msg) => {
  const { id, type, payload } = msg || {}
  const fn = handlers[type]
  if (!fn) {
    parentPort.postMessage({ id, ok: false, error: { message: 'Unknown git worker task: ' + String(type), handlerError: true } })
    return
  }
  try {
    const result = await fn(payload || {})
    parentPort.postMessage({ id, ok: true, result })
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: { message: e && e.message ? String(e.message) : String(e), stack: e && e.stack ? String(e.stack) : undefined, handlerError: true } })
  }
})
