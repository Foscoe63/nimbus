import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { useT } from '../../lib/i18n/useT'

export type ToastKind = 'info' | 'success' | 'warning' | 'error'
export interface ToastOptions {
  title: string
  body?: ReactNode
  kind?: ToastKind
  /** ms until auto-dismiss; 0 = stay until closed. Default 5000 (ignored → stays if setToastPersist(true)). */
  duration?: number
  action?: { label: string; onClick: () => void }
}
interface ToastItem extends ToastOptions { id: number; kind: ToastKind }
interface State { toasts: ToastItem[]; persist: boolean }

let state: State = { toasts: [], persist: false }
let nextId = 1
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach((l) => l())
const set = (s: State): void => { state = s; emit() }

/** Show a toast from anywhere (needs <ToastHost /> mounted once). Returns its id. */
export function toast(opts: ToastOptions): number {
  const id = nextId++
  set({ ...state, toasts: [...state.toasts.slice(-3), { ...opts, id, kind: opts.kind ?? 'info' }] })
  return id
}
export function dismissToast(id: number): void { set({ ...state, toasts: state.toasts.filter((t) => t.id !== id) }) }
export function clearToasts(): void { set({ ...state, toasts: [] }) }
/** true → toasts stay until closed; false → auto-dismiss after ~5s (Settings › Appearance › Popups). */
export function setToastPersist(persist: boolean): void { if (persist !== state.persist) set({ ...state, persist }) }

const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l) } }
const snapshot = (): State => state

const ICON: Record<ToastKind, ReactNode> = {
  info: <Info size={16} />,
  success: <CheckCircle2 size={16} />,
  warning: <AlertTriangle size={16} />,
  error: <XCircle size={16} />
}

function ToastCard({ t: item, persist }: { t: ToastItem; persist: boolean }) {
  const t = useT()
  useEffect(() => {
    const ms = item.duration ?? 5000
    if (persist || ms <= 0) return
    const timer = setTimeout(() => dismissToast(item.id), ms)
    return () => clearTimeout(timer)
  }, [item.id, item.duration, persist])
  return (
    <div className={'nb-toast nb-toast-' + item.kind} role={item.kind === 'error' ? 'alert' : 'status'}>
      <span className="nb-toast-icon">{ICON[item.kind]}</span>
      <div className="nb-toast-text">
        <div className="nb-toast-title">{item.title}</div>
        {item.body != null && <div className="nb-toast-body">{item.body}</div>}
        {item.action && (
          <button type="button" className="nb-toast-action" onClick={() => { item.action?.onClick(); dismissToast(item.id) }}>{item.action.label}</button>
        )}
      </div>
      <button type="button" className="nb-toast-close" aria-label={t('common.dismiss')} onClick={() => dismissToast(item.id)}><X size={14} /></button>
    </div>
  )
}

/** Mount once near the app root. */
export function ToastHost() {
  const s = useSyncExternalStore(subscribe, snapshot, snapshot)
  if (!s.toasts.length) return null
  return createPortal(
    <div className="nb-toast-host" aria-live="polite">
      {s.toasts.map((t) => <ToastCard key={t.id} t={t} persist={s.persist} />)}
    </div>,
    document.body
  )
}
