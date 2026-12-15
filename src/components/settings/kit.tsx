import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Row, TextArea, TextField, type RowProps, type TextAreaProps, type TextFieldProps } from '../common'
import type { AppConfig } from '../../lib/types'

/** Everything a settings page needs. Pages never talk to the shell directly. */
export interface PageCtx {
  config: AppConfig
  /** Immutable dot-path write, e.g. patch('code.branchPrefix', 'nimbus'). */
  patch(path: string, value: unknown): void
  /** Apply several edits at once (always based on the latest config). */
  update(fn: (c: AppConfig) => AppConfig): void
  /** Jump to another page id ('providers', 'desktop/shortcuts', 'plugins/agents' …). */
  goto(page: string): void
  /** Optional sub-route after the slash of the current page id. */
  sub: string
  close(): void
}

export function setIn<T>(obj: T, path: string[], value: unknown): T {
  if (!path.length) return value as T
  const [k, ...rest] = path
  const base: any = obj ?? {}
  const copy: any = Array.isArray(base) ? base.slice() : { ...base }
  copy[k] = setIn(base[k], rest, value)
  return copy
}

/* ------------------------------ rail search ------------------------------ */

export const SearchCtx = createContext('')

export function matches(query: string, hay: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const h = hay.toLowerCase()
  return q.split(/\s+/).every((t) => h.includes(t))
}

function textOf(n: ReactNode): string {
  if (n == null || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  return ''
}

/** A Row that hides itself when the rail search does not match its text. */
export function SRow({ title, kw, description, ...rest }: Omit<RowProps, 'title'> & { title: string; kw?: string }) {
  const q = useContext(SearchCtx)
  if (q && !matches(q, title + ' ' + (kw ?? '') + ' ' + textOf(description))) return null
  return <Row title={title} description={description} {...rest} />
}

/** Hides arbitrary content when the rail search is active and does not match `text`. */
export function Gate({ text, children }: { text: string; children: ReactNode }) {
  const q = useContext(SearchCtx)
  if (q && !matches(q, text)) return null
  return <>{children}</>
}

/* ------------------------------- inputs ---------------------------------- */

type DTextProps = Omit<TextFieldProps, 'value' | 'onChange' | 'onValueChange'> & {
  value: string
  onCommit(v: string): void
  delay?: number
}

/** Text field that keeps local state and writes through ~300ms after you stop typing (and on blur / unmount). */
export function DText({ value, onCommit, delay = 300, onBlur, ...rest }: DTextProps) {
  const [v, setV] = useState(value)
  const dirty = useRef(false)
  const latest = useRef(value)
  const timer = useRef<number | undefined>(undefined)
  const commit = useRef(onCommit)
  commit.current = onCommit
  useEffect(() => {
    if (!dirty.current) { setV(value); latest.current = value }
  }, [value])
  const flush = () => {
    if (timer.current !== undefined) { window.clearTimeout(timer.current); timer.current = undefined }
    if (dirty.current) { dirty.current = false; commit.current(latest.current) }
  }
  useEffect(() => () => flush(), []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <TextField
      {...rest}
      value={v}
      onValueChange={(s) => {
        setV(s)
        latest.current = s
        dirty.current = true
        if (timer.current !== undefined) window.clearTimeout(timer.current)
        timer.current = window.setTimeout(flush, delay)
      }}
      onBlur={(e) => { flush(); onBlur?.(e) }}
    />
  )
}

type DAreaProps = Omit<TextAreaProps, 'value' | 'onChange' | 'onValueChange'> & { value: string; onCommit(v: string): void; delay?: number }

export function DArea({ value, onCommit, delay = 300, onBlur, ...rest }: DAreaProps) {
  const [v, setV] = useState(value)
  const dirty = useRef(false)
  const latest = useRef(value)
  const timer = useRef<number | undefined>(undefined)
  const commit = useRef(onCommit)
  commit.current = onCommit
  useEffect(() => {
    if (!dirty.current) { setV(value); latest.current = value }
  }, [value])
  const flush = () => {
    if (timer.current !== undefined) { window.clearTimeout(timer.current); timer.current = undefined }
    if (dirty.current) { dirty.current = false; commit.current(latest.current) }
  }
  useEffect(() => () => flush(), []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <TextArea
      {...rest}
      value={v}
      onValueChange={(s) => {
        setV(s)
        latest.current = s
        dirty.current = true
        if (timer.current !== undefined) window.clearTimeout(timer.current)
        timer.current = window.setTimeout(flush, delay)
      }}
      onBlur={(e) => { flush(); onBlur?.(e) }}
    />
  )
}

/** Whole-number field, clamped to [min,max], committed on blur / Enter / pause. */
export function NumberField({ value, min, max, onCommit, width = 96, suffix }: { value: number; min: number; max: number; onCommit(n: number): void; width?: number; suffix?: string }) {
  const [txt, setTxt] = useState(String(value))
  const focused = useRef(false)
  useEffect(() => { if (!focused.current) setTxt(String(value)) }, [value])
  const commitText = (t: string) => {
    const n = parseInt(t, 10)
    if (!Number.isFinite(n)) { setTxt(String(value)); return }
    const c = Math.max(min, Math.min(max, n))
    setTxt(String(c))
    if (c !== value) onCommit(c)
  }
  return (
    <div style={{ width }}>
      <TextField
        type="number"
        min={min}
        max={max}
        value={txt}
        trailing={suffix}
        className="st-num"
        onFocus={() => { focused.current = true }}
        onBlur={() => { focused.current = false; commitText(txt) }}
        onKeyDown={(e) => { if (e.key === 'Enter') commitText(txt) }}
        onValueChange={setTxt}
      />
    </div>
  )
}

/* ------------------------------ small atoms ------------------------------ */

export function Link({ children, onClick, title }: { children: ReactNode; onClick(): void; title?: string }) {
  return <button type="button" className="st-link" onClick={onClick} title={title}>{children}</button>
}

export function Notice({ icon, children, actions, tone = 'neutral' }: { icon?: ReactNode; children: ReactNode; actions?: ReactNode; tone?: 'neutral' | 'warn' | 'danger' }) {
  return (
    <div className={'st-notice is-' + tone} role={tone === 'neutral' ? 'note' : 'alert'}>
      {icon != null && <span className="st-notice-icon">{icon}</span>}
      <div className="st-notice-body">
        <div>{children}</div>
        {actions != null && <div className="st-notice-actions">{actions}</div>}
      </div>
    </div>
  )
}

export function Mono({ children }: { children: ReactNode }) {
  return <code className="st-mono">{children}</code>
}

/** Modal-free inline status dot. */
export function Dot({ tone }: { tone: 'ok' | 'warn' | 'error' | 'idle' }) {
  return <span className={'st-dot is-' + tone} aria-hidden />
}

export function errMsg(e: unknown): string {
  return String((e as any)?.message ?? e ?? 'Unknown error')
}

export function basename(p: string): string {
  const s = p.replace(/[\\/]+$/, '')
  return s.split(/[\\/]/).pop() || s
}

/** Remembers the hardware-acceleration value the app was running with, so Settings can offer "Restart now". */
export const session: { hw: boolean | null } = { hw: null }
