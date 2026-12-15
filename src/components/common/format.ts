// Accelerator + value formatting helpers (no React).

export const isMac: boolean =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '')

const MOD_ORDER = ['Control', 'Alt', 'Shift', 'Command'] as const
type Mod = (typeof MOD_ORDER)[number]

function normMod(tok: string): Mod | null {
  switch (tok.toLowerCase()) {
    case 'commandorcontrol':
    case 'cmdorctrl':
      return isMac ? 'Command' : 'Control'
    case 'command':
    case 'cmd':
    case 'meta':
    case 'super':
      return 'Command'
    case 'control':
    case 'ctrl':
      return 'Control'
    case 'alt':
    case 'option':
    case 'altgr':
      return 'Alt'
    case 'shift':
      return 'Shift'
    default:
      return null
  }
}

const MAC_MOD: Record<Mod, string> = { Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘' }
const WIN_MOD: Record<Mod, string> = { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Command: isMac ? '⌘' : 'Win' }

const KEY_GLYPH: Record<string, string> = {
  escape: 'Esc', esc: 'Esc', enter: '↵', return: '↵', tab: '⇥', backspace: '⌫', delete: '⌦', del: '⌦',
  up: '↑', down: '↓', left: '←', right: '→', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
  space: 'Space', plus: '+', home: 'Home', end: 'End', pageup: 'PgUp', pagedown: 'PgDn'
}

/** Split an Electron accelerator into display parts: 'CommandOrControl+Shift+K' → ['⇧','⌘','K']. */
export function formatAcceleratorParts(accel: string): string[] {
  if (!accel) return []
  // 'Ctrl++' style is not used; we use 'Plus'. Split on '+' but keep a trailing literal '+' if present.
  const toks = accel.endsWith('++') ? [...accel.slice(0, -2).split('+'), '+'] : accel.split('+')
  const mods = new Set<Mod>()
  let key = ''
  for (const t of toks) {
    if (!t) continue
    const m = normMod(t)
    if (m) mods.add(m)
    else key = t
  }
  const out: string[] = []
  for (const m of MOD_ORDER) if (mods.has(m)) out.push(isMac ? MAC_MOD[m] : WIN_MOD[m])
  if (key) out.push(KEY_GLYPH[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key))
  return out
}

/** 'CommandOrControl+Shift+K' → '⇧⌘K' on macOS, 'Ctrl+Shift+K' elsewhere. '' → ''. */
export function formatAccelerator(accel: string): string {
  const parts = formatAcceleratorParts(accel)
  return isMac ? parts.join('') : parts.join('+')
}

const CODE_KEYS: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Space: 'Space'
}
const NAMED_KEYS: Record<string, string> = {
  Escape: 'Escape', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ' ': 'Space',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown'
}

/** Main key of a keyboard event in Electron accelerator spelling, or null for a bare modifier. */
export function keyFromEvent(e: Pick<KeyboardEvent, 'key' | 'code'>): string | null {
  if (['Meta', 'Control', 'Alt', 'Shift', 'AltGraph', 'CapsLock', 'Dead', 'Process'].includes(e.key)) return null
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3)
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5)
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)) return e.key
  if (NAMED_KEYS[e.key]) return NAMED_KEYS[e.key]
  if (CODE_KEYS[e.code]) return CODE_KEYS[e.code]
  if (e.key.length === 1) return e.key === '+' ? 'Plus' : e.key.toUpperCase()
  return e.key || null
}

/**
 * Build an Electron accelerator string from a keydown event ('CommandOrControl+Shift+K').
 * Returns null while only modifiers are held. Use for "record new shortcut" UIs.
 */
export function parseAcceleratorFromEvent(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): string | null {
  const key = keyFromEvent(e)
  if (!key) return null
  const parts: string[] = []
  if (isMac) {
    if (e.metaKey) parts.push('CommandOrControl')
    if (e.ctrlKey) parts.push('Control')
  } else {
    if (e.ctrlKey) parts.push('CommandOrControl')
    if (e.metaKey) parts.push('Super')
  }
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(key)
  return parts.join('+')
}

/** True when a keydown event matches an Electron accelerator string. */
export function matchesAccelerator(e: KeyboardEvent, accel: string): boolean {
  if (!accel) return false
  const got = parseAcceleratorFromEvent(e)
  if (!got) return false
  return canonical(got) === canonical(accel)
}

function canonical(accel: string): string {
  const toks = accel.endsWith('++') ? [...accel.slice(0, -2).split('+'), 'Plus'] : accel.split('+')
  const mods = new Set<Mod>()
  let key = ''
  for (const t of toks) {
    if (!t) continue
    const m = normMod(t)
    if (m) mods.add(m)
    else key = t.length === 1 ? t.toUpperCase() : t
  }
  return [...MOD_ORDER.filter((m) => mods.has(m)), key.toLowerCase()].join('+')
}

// ---------- values ----------

export function formatBytes(n: number): string {
  if (!isFinite(n) || n < 0) return '—'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++ }
  return (v >= 100 || i === 0 ? Math.round(v).toString() : v.toFixed(1)) + ' ' + u[i]
}

/** 1234 → '1.2K', 2_500_000 → '2.5M'. */
export function formatCompactNumber(n: number): string {
  if (!isFinite(n)) return '—'
  const a = Math.abs(n)
  if (a < 1000) return String(Math.round(n))
  if (a < 1e6) return (n / 1e3).toFixed(a < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'K'
  if (a < 1e9) return (n / 1e6).toFixed(a < 1e7 ? 1 : 0).replace(/\.0$/, '') + 'M'
  return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B'
}

/** 0.42 → '42%'. */
export function formatPercent(v: number, digits = 0): string {
  return (v * 100).toFixed(digits) + '%'
}

/** Timestamp (ms) → 'Just now' / '5m ago' / '3h ago' / 'Yesterday' / '4d ago' / 'Mar 3'. */
export function formatRelativeTime(ts: number, now: number = Date.now()): string {
  const d = Math.max(0, now - ts)
  const m = Math.floor(d / 60000)
  if (m < 1) return 'Just now'
  if (m < 60) return m + 'm ago'
  const h = Math.floor(m / 60)
  if (h < 24) return h + 'h ago'
  const days = Math.floor(h / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return days + 'd ago'
  const date = new Date(ts)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

/** 'Good morning' / 'Good afternoon' / 'Good evening' for a Date. */
export function greetingFor(date: Date = new Date()): string {
  const h = date.getHours()
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}
