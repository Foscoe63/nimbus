// Buddy webhook: fire-and-forget POST of run lifecycle events to config.code.buddyWebhook.
import { notify } from './notify'
import { getConfigSync } from '../store'
import { log } from './log'

let lastWarnAt = 0

export function postBuddy(e: { event: string; sessionId: string; title: string; status: string; time: string }): void {
  let url = ''
  try { url = getConfigSync().code.buddyWebhook || '' } catch { return }
  if (!url || !/^https?:\/\//i.test(url)) return
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 5000)
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(e),
    signal: ac.signal
  }).then((res) => {
    clearTimeout(timer)
    if (!res.ok) throw new Error('HTTP ' + res.status)
  }).catch((err) => {
    clearTimeout(timer)
    const now = Date.now()
    if (now - lastWarnAt > 60000) {
      lastWarnAt = now
      log.warn('Buddy webhook failed:', err instanceof Error ? err.message : err)
      notify('Buddy webhook failed', 'Could not reach the configured webhook URL.', { silent: true })
    }
  })
}
