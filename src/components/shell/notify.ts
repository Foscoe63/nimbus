import { api } from '../../lib/api'
import { playChime } from '../../lib/chime'
import type { AppConfig, NotifyWhen } from '../../lib/types'

export type NotifyKind = 'chat-finished' | 'code-finished' | 'permission' | 'question'

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((x) => parseInt(x, 10))
  return (h || 0) * 60 + (m || 0)
}

/** True while Settings > Wellbeing > Quiet hours applies (days[0] = Sunday; overnight ranges belong to the day they start on). */
export function inQuietHours(cfg: AppConfig, now = new Date()): boolean {
  const q = cfg.wellbeing?.quietHours
  if (!q || !q.days.some(Boolean)) return false
  const t = now.getHours() * 60 + now.getMinutes()
  const from = minutes(q.from)
  const to = minutes(q.to)
  const day = now.getDay()
  const prev = (day + 6) % 7
  if (from === to) return false
  if (from < to) return !!q.days[day] && t >= from && t < to
  return (!!q.days[day] && t >= from) || (!!q.days[prev] && t < to)
}

function allowed(when: NotifyWhen): boolean {
  if (when === 'off') return false
  if (when === 'always') return true
  return !document.hasFocus()
}

/**
 * Decides (from Settings > Notifications) whether to alert, then plays the chime and/or posts a desktop notification.
 * Returns true when something was shown.
 */
export function notifyUser(cfg: AppConfig, kind: NotifyKind, title: string, body: string): boolean {
  const n = cfg.notifications
  if (!n) return false
  const ev = n.events
  const on = n.onThisComputer
  let enabled: boolean
  let when: NotifyWhen
  switch (kind) {
    case 'chat-finished':
      enabled = ev.finishedResponses
      when = on.taskComplete
      break
    case 'code-finished':
      enabled = ev.codeSessionUpdates
      when = on.taskComplete
      break
    case 'permission':
      enabled = ev.codePermissionRequests
      when = on.permissionRequests
      break
    default:
      enabled = ev.questions
      when = on.questions
  }
  if (!enabled || !allowed(when) || inQuietHours(cfg)) return false
  const sound = n.sound === false ? 'none' : n.soundChoice
  if (sound === 'chime') playChime()
  if (n.desktop !== false) {
    void api.notify(title, body, { silent: sound !== 'system', bounce: !!n.dockBounce })
  }
  return true
}