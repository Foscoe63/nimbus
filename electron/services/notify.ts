// Desktop notifications honoring quiet hours + sound choice; break reminders.
import { app, BrowserWindow, Notification } from 'electron'
import type { AppConfig } from '../../shared/types'
import { getConfigSync } from '../store'
import { showMainWindow } from './windows'

/** True when `now` falls inside the configured quiet hours (days[0] = Sunday; the window may wrap midnight). */
export function inQuietHours(cfg: AppConfig, now: Date = new Date()): boolean {
  const q = cfg.wellbeing.quietHours
  if (!q || !Array.isArray(q.days) || !q.days.some(Boolean)) return false
  const toMin = (s: string): number => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(s || '')
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0
  }
  const from = toMin(q.from)
  const to = toMin(q.to)
  if (from === to) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  const day = now.getDay()
  if (from < to) return Boolean(q.days[day]) && cur >= from && cur < to
  // wraps midnight: evening part belongs to today's entry, morning part to yesterday's
  if (cur >= from) return Boolean(q.days[day])
  if (cur < to) return Boolean(q.days[(day + 6) % 7])
  return false
}

export function notify(title: string, body: string, opts?: { silent?: boolean; bounce?: boolean }): void {
  const cfg = getConfigSync()
  if (inQuietHours(cfg)) return
  if (cfg.notifications.desktop === false) return
  if (!Notification.isSupported()) return
  const choice = cfg.notifications.soundChoice
  const silent = Boolean(opts?.silent) || choice === 'none'
  try {
    const n = new Notification({ title, body, silent, ...(choice === 'chime' && !silent ? { sound: 'Glass' } : {}) })
    n.on('click', () => showMainWindow())
    n.show()
  } catch { /* notifications unavailable */ }
  if (opts?.bounce && cfg.notifications.dockBounce && app.dock && !BrowserWindow.getFocusedWindow()) {
    try { app.dock.bounce('informational') } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------- break reminders
let timer: NodeJS.Timeout | null = null
let timerKey = ''
export function syncBreakReminders(cfg: AppConfig): void {
  const b = cfg.wellbeing.breakReminders
  const key = b.enabled ? 'on:' + b.everyMinutes : 'off'
  if (key === timerKey) return // unchanged settings must not restart the countdown
  timerKey = key
  if (timer) clearInterval(timer)
  timer = null
  if (!b.enabled || !b.everyMinutes || b.everyMinutes < 1) return
  const minutes = b.everyMinutes
  timer = setInterval(() => {
    notify('Time for a break', "You've been at it for " + minutes + ' minutes. Stand up, stretch and rest your eyes.')
  }, minutes * 60_000)
  timer.unref()
}
