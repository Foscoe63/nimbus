import { spawn } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { buildCodeModeProfile, sandboxExecPath } from '../sandbox'
import type { Tool } from '../instance'

const WORKER_SOURCE = String.raw`'use strict';
const vm = require('vm');
const readline = require('readline');
const pending = new Map();
let seq = 0;
let started = false;
const logs = [];
let logChars = 0;
function pushLog(args) {
  if (logs.length >= 200 || logChars >= 100000) return;
  let s = args.map((x) => typeof x === 'string' ? x : (() => { try { return JSON.stringify(x) } catch { return String(x) } })()).join(' ');
  if (s.length > 2000) s = s.slice(0, 2000) + '…';
  if (logChars + s.length > 100000) s = s.slice(0, Math.max(0, 100000 - logChars));
  logs.push(s);
  logChars += s.length;
}
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function formatValue(value) {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}
function finish(ok, output) {
  send({ type: 'done', ok, output: String(output || '').slice(0, 100000) });
  try { process.stdin.destroy(); } catch (e) {}
  setTimeout(() => process.exit(0), 10);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch (e) { return; }
  if (msg.type === 'result') {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.content); else p.reject(new Error(msg.error || 'Tool call failed'));
    return;
  }
  if (msg.type === 'start' && !started) {
    started = true;
    runProgram(msg.code);
  }
});
function runProgram(code) {
  const tools = {
    call: (name, args) => new Promise((resolve, reject) => {
      if (typeof name !== 'string' || !name) { reject(new Error('tools.call(name, args) needs a tool name')); return; }
      let clean;
      try { clean = JSON.parse(JSON.stringify(args || {})); } catch (e) { reject(new Error('tools.call args must be JSON-serializable')); return; }
      const id = ++seq;
      pending.set(id, { resolve, reject });
      send({ type: 'call', id, name, args: clean });
    })
  };
  const consoleObj = {
    log: (...a) => pushLog(a), info: (...a) => pushLog(a), warn: (...a) => pushLog(a), error: (...a) => pushLog(a)
  };
  const sandbox = vm.createContext({
    tools, console: consoleObj,
    JSON, Math, Date, String, Number, Boolean, Array, Object, Map, Set, URL, URLSearchParams,
    Promise, Error, TypeError, RangeError, SyntaxError, RegExp, isNaN, isFinite, parseInt, parseFloat
  });
  let script;
  try { script = new vm.Script('(async () => { ' + code + ' })()', { filename: 'code-mode.js' }); }
  catch (e) { finish(false, 'RunCode failed: ' + (e && e.message ? e.message : String(e))); return; }
  let result;
  try { result = script.runInContext(sandbox, { timeout: 120000 }); }
  catch (e) { finish(false, 'RunCode failed: ' + (e && e.message ? e.message : String(e)) + (logs.length ? '\nLogs:\n' + logs.join('\n') : '')); return; }
  Promise.resolve(result).then((value) => {
    const out = formatValue(value);
    const text = (logs.length ? logs.join('\n') + (out ? '\n' : '') : '') + (out || '(no result)');
    finish(true, text);
  }, (e) => {
    finish(false, 'RunCode failed: ' + (e && e.message ? e.message : String(e)) + (logs.length ? '\nLogs:\n' + logs.join('\n') : ''));
  });
}
`

function ensureWorkerScript(): string {
  const dir = path.join(os.tmpdir(), 'nimbus-code-mode')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const hash = crypto.createHash('sha256').update(WORKER_SOURCE).digest('hex').slice(0, 16)
  const file = path.join(dir, 'worker-' + hash + '.cjs')
  if (!fs.existsSync(file)) fs.writeFileSync(file, WORKER_SOURCE, { mode: 0o700 })
  return file
}

function appRuntimeRoots(): string[] {
  const roots = new Set<string>()
  const exe = process.execPath
  const m = /^(.*?\.app)(?:\/|$)/.exec(exe)
  if (m) roots.add(m[1])
  roots.add(path.dirname(exe))
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resourcesPath) roots.add(resourcesPath)
  return [...roots].filter(Boolean)
}

export const RunCode: Tool = {
  name: 'RunCode',
  group: 'core',
  readOnly: false,
  parallel: false,
  available: (inst) => Boolean(inst.ctx.deps.config().codeMode) && Boolean(inst.nestedExec),
  description: () => 'Experimental Code Mode: run a JavaScript snippet that orchestrates other tools through "await tools.call(name, args)". Return a value or print with console.log; the last result is returned. Runs in an isolated guest process with memory/CPU limits, no network and no filesystem access; use tools.call for all file and shell work.',
  schema: { type: 'object', properties: { code: { type: 'string', description: 'JavaScript async function body. Use await tools.call("Read", { file_path: "..." }) etc.; return a string/JSONable result.' } }, required: ['code'] },
  async run(inst, input) {
    const code = String(input.code || '')
    if (!code.trim()) return { output: 'code is required', isError: true }
    if (!inst.nestedExec) return { output: 'Code Mode runtime is unavailable in this session.', isError: true }

    const scriptPath = ensureWorkerScript()
    const node = process.execPath
    const roots = appRuntimeRoots()
    const sandbox = sandboxExecPath()
    let cmd = node
    let args: string[] = [scriptPath]
    if (sandbox) {
      const profile = buildCodeModeProfile(node, scriptPath, roots)
      const defs = ['-D', 'NODE=' + node, '-D', 'SCRIPT=' + scriptPath]
      roots.forEach((r, i) => defs.push('-D', 'ROOT' + i + '=' + r))
      cmd = sandbox
      args = ['-p', profile, ...defs, node, scriptPath]
    }

    return await new Promise((resolve) => {
      let finished = false
      let stderr = ''
      let buffer = ''
      const child = spawn(cmd, args, {
        cwd: '/',
        env: { ELECTRON_RUN_AS_NODE: '1', HOME: '/nonexistent', PATH: '/usr/bin:/bin' },
        stdio: ['pipe', 'pipe', 'pipe']
      })
      const finish = (output: string, isError = false): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        try { child.kill('SIGKILL') } catch { /* already gone */ }
        resolve({ output, ...(isError ? { isError: true } : {}) })
      }
      const send = (obj: unknown): void => {
        try { child.stdin.write(JSON.stringify(obj) + '\n') } catch { /* closed */ }
      }
      const handleLine = async (line: string): Promise<void> => {
        let msg: any
        try { msg = JSON.parse(line) } catch { return }
        if (msg.type === 'call') {
          try {
            const r = await inst.nestedExec!(String(msg.name || ''), (msg.args && typeof msg.args === 'object') ? msg.args : {})
            send({ type: 'result', id: msg.id, ok: true, content: r.isError ? { isError: true, output: r.content } : r.content })
          } catch (e) {
            send({ type: 'result', id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) })
          }
        } else if (msg.type === 'done') {
          finish(String(msg.output || ''), !msg.ok)
        }
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d: string) => {
        buffer += d
        if (buffer.length > 4 * 1024 * 1024) { finish('RunCode failed: program output exceeded the 4 MB limit.', true); return }
        let idx: number
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 1)
          void handleLine(line)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (d: string) => { if (stderr.length < 4000) stderr += d })
      child.on('error', (e) => finish('RunCode failed: could not start guest: ' + e.message, true))
      child.on('close', (code, signal) => {
        if (!finished) {
          const extra = stderr.trim() ? '\n' + stderr.trim().slice(0, 1000) : ''
          finish('RunCode failed: guest process exited unexpectedly (' + (signal || 'code ' + code) + ').' + extra, true)
        }
      })
      const timer = setTimeout(() => finish('RunCode failed: timed out after 120 seconds.', true), 120000)
      const sig = (inst as unknown as { signal?: AbortSignal }).signal
      const onAbort = (): void => finish('RunCode failed: aborted.', true)
      if (sig) {
        if (sig.aborted) { onAbort(); return }
        sig.addEventListener('abort', onAbort, { once: true })
      }
      send({ type: 'start', code })
    })
  }
}
