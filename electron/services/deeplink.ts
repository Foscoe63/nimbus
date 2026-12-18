// nimbus:// deep links.
import { app } from 'electron'
import path from 'path'
import { APP_PROTOCOL } from '../constants'
import { sendToMain } from './windows'
import { log } from './log'

const queue: string[] = []
let ready = false

export function registerProtocol(): void {
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(APP_PROTOCOL, process.execPath, [path.resolve(process.argv[1])])
    } else app.setAsDefaultProtocolClient(APP_PROTOCOL)
  } catch (e) { log.warn('setAsDefaultProtocolClient failed', e) }
}

export function parseDeepLink(raw: string): string | null {
  try {
    const u = new URL(raw)
    if (u.protocol !== APP_PROTOCOL + ':') return null
    const key = u.hostname + u.pathname.replace(/\/$/, '')
    if (!['chat/new', 'code/new', 'code/continue', 'code/needs-input', 'chat/open', 'code/open', 'artifact', 'artifact/open', 'search', 'settings'].includes(key)) return null
    return u.toString()
  } catch { return null }
}

export function findDeepLink(argv: string[]): string | null {
  for (const a of argv) if (a.startsWith(APP_PROTOCOL + '://')) return parseDeepLink(a)
  return null
}

export function handleDeepLink(raw: string): void {
  const url = parseDeepLink(raw)
  if (!url) { log.warn('Ignoring invalid deep link', raw); return }
  if (!ready) { queue.push(url); return }
  sendToMain({ id: 'deep-link', payload: { url } }, { focus: true })
}

export function deepLinksReady(): void {
  ready = true
  for (const u of queue.splice(0)) sendToMain({ id: 'deep-link', payload: { url: u } }, { focus: true })
}
