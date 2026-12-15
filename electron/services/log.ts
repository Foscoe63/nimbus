// Rolling log file in app.getPath('logs'). Hooks console.* and uncaught errors.
import { app } from 'electron'
import fs from 'fs'
import path from 'path'

const MAX_BYTES = 2 * 1024 * 1024
let file = ''
let stream: fs.WriteStream | null = null

export function logFilePath(): string {
  if (!file) file = path.join(app.getPath('logs'), 'nimbus.log')
  return file
}

function open(): void {
  const f = logFilePath()
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true })
    try {
      if (fs.statSync(f).size > MAX_BYTES) fs.renameSync(f, f + '.1')
    } catch { /* no file yet */ }
    stream = fs.createWriteStream(f, { flags: 'a' })
    stream.on('error', () => { stream = null })
  } catch { stream = null }
}

function write(level: string, args: unknown[]): void {
  if (!stream) return
  const msg = args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : safeJson(a))).join(' ')
  try { stream.write(new Date().toISOString() + ' [' + level + '] ' + msg + '\n') } catch { /* ignore */ }
}

function safeJson(v: unknown): string {
  try { return JSON.stringify(v) } catch { return String(v) }
}

export const log = {
  info: (...a: unknown[]) => write('info', a),
  warn: (...a: unknown[]) => write('warn', a),
  error: (...a: unknown[]) => write('error', a)
}

export function initLogging(): void {
  open()
  for (const lvl of ['log', 'info', 'warn', 'error'] as const) {
    const orig = console[lvl].bind(console)
    console[lvl] = (...args: unknown[]): void => {
      write(lvl === 'log' ? 'info' : lvl, args)
      try { orig(...args) } catch { /* stdout closed */ }
    }
  }
  process.on('uncaughtException', (e) => write('fatal', ['uncaughtException', e]))
  process.on('unhandledRejection', (e) => write('error', ['unhandledRejection', e]))
  log.info('Nimbus starting', app.getVersion(), 'electron', process.versions.electron)
}

export function tailLog(lines = 200): string {
  try {
    const text = fs.readFileSync(logFilePath(), 'utf8')
    return text.split('\n').slice(-lines).join('\n')
  } catch { return '' }
}
