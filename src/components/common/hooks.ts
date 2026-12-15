import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { matchesAccelerator } from './format'

type MaybeEl = HTMLElement | null | undefined

/** Call `handler` on mousedown/touchstart outside every given element (refs or elements). */
export function useClickOutside(
  targets: RefObject<MaybeEl> | Array<RefObject<MaybeEl>>,
  handler: (e: MouseEvent | TouchEvent) => void,
  enabled: boolean = true
): void {
  const h = useRef(handler)
  h.current = handler
  const list = useRef(targets)
  list.current = targets
  useEffect(() => {
    if (!enabled) return
    const on = (e: MouseEvent | TouchEvent): void => {
      const arr = Array.isArray(list.current) ? list.current : [list.current]
      const t = e.target as Node | null
      if (!t) return
      for (const r of arr) if (r.current && r.current.contains(t)) return
      h.current(e)
    }
    document.addEventListener('mousedown', on, true)
    document.addEventListener('touchstart', on, true)
    return () => {
      document.removeEventListener('mousedown', on, true)
      document.removeEventListener('touchstart', on, true)
    }
  }, [enabled])
}

function isEditable(el: EventTarget | null): boolean {
  const n = el as HTMLElement | null
  if (!n || !n.tagName) return false
  return n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || n.isContentEditable
}

export interface HotkeyOptions {
  enabled?: boolean
  /** Fire even when focus is in an input/textarea (default: true if the combo has Cmd/Ctrl/Alt, else false). */
  allowInInput?: boolean
  preventDefault?: boolean
}

/**
 * In-renderer hotkey. `accelerator` is Electron syntax ('CommandOrControl+K', 'Escape', 'Shift+/').
 * An empty accelerator disables it. Prefer menu actions for app-wide shortcuts; use this for local ones.
 */
export function useHotkey(accelerator: string, handler: (e: KeyboardEvent) => void, opts: HotkeyOptions = {}): void {
  const h = useRef(handler)
  h.current = handler
  const { enabled = true, preventDefault = true } = opts
  const hasMod = /(commandorcontrol|cmdorctrl|command|cmd|control|ctrl|alt|option|super|meta)\+/i.test(accelerator)
  const allowInInput = opts.allowInInput ?? hasMod
  useEffect(() => {
    if (!enabled || !accelerator) return
    const on = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return
      if (!allowInInput && isEditable(e.target)) return
      if (!matchesAccelerator(e, accelerator)) return
      if (preventDefault) e.preventDefault()
      h.current(e)
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [accelerator, enabled, allowInInput, preventDefault])
}

// ---------- Escape layers: only the top-most open layer (submenu > menu > modal) handles Esc ----------

const escStack: Array<{ id: number; fn: () => void }> = []
let escId = 0
let escBound = false

function onEscKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.isComposing) return
  const top = escStack[escStack.length - 1]
  if (!top) return
  e.preventDefault()
  e.stopPropagation()
  top.fn()
}

/** While `active`, Esc calls `onEscape`; nested layers close one at a time (last opened first). */
export function useEscape(active: boolean, onEscape: () => void): void {
  const fn = useRef(onEscape)
  fn.current = onEscape
  useEffect(() => {
    if (!active) return
    const entry = { id: ++escId, fn: () => fn.current() }
    escStack.push(entry)
    if (!escBound) {
      window.addEventListener('keydown', onEscKey, true)
      escBound = true
    }
    return () => {
      const i = escStack.findIndex((x) => x.id === entry.id)
      if (i >= 0) escStack.splice(i, 1)
      if (!escStack.length && escBound) {
        window.removeEventListener('keydown', onEscKey, true)
        escBound = false
      }
    }
  }, [active])
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

/** Trap Tab inside `ref` while active; focuses [data-autofocus] / first focusable on open; restores focus on close. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return
    const root = ref.current
    if (!root) return
    const prev = document.activeElement as HTMLElement | null
    const items = (): HTMLElement[] =>
      Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement)
    const first = root.querySelector<HTMLElement>('[data-autofocus]') || items()[0] || root
    first.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return
      const els = items()
      if (!els.length) { e.preventDefault(); root.focus(); return }
      const a = document.activeElement as HTMLElement | null
      const firstEl = els[0]
      const lastEl = els[els.length - 1]
      if (e.shiftKey && (a === firstEl || !root.contains(a))) { e.preventDefault(); lastEl.focus() }
      else if (!e.shiftKey && (a === lastEl || !root.contains(a))) { e.preventDefault(); firstEl.focus() }
    }
    root.addEventListener('keydown', onKey)
    return () => {
      root.removeEventListener('keydown', onKey)
      if (prev && document.contains(prev)) prev.focus({ preventScroll: true })
    }
  }, [ref, active])
}

/** Controlled/uncontrolled boolean-ish state helper. */
export function useControllable<T>(value: T | undefined, defaultValue: T, onChange?: (v: T) => void): [T, (v: T) => void] {
  const [inner, setInner] = useState<T>(defaultValue)
  const controlled = value !== undefined
  const cur = controlled ? (value as T) : inner
  const set = (v: T): void => {
    if (!controlled) setInner(v)
    onChange?.(v)
  }
  return [cur, set]
}

/** Debounced copy of a value. */
export function useDebouncedValue<T>(value: T, ms = 200): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}
