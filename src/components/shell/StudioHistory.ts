// Undo/redo history and editor keyboard shortcuts shared by the Slides and Design editors.
import { useEffect, useRef, useState } from 'react'

/** True when the event target is a text-entry field, so native typing shortcuts should win. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.tagName !== 'string') return false
  const tag = el.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true
}

export interface DocHistoryControls<T> {
  /** Apply a change. Pass a stable coalesceKey (per field / per drag gesture) to merge rapid edits into one undo step. */
  commit(next: T, coalesceKey?: string): void
  undo(): void
  redo(): void
  canUndo: boolean
  canRedo: boolean
}

const HISTORY_LIMIT = 100
const COALESCE_MS = 900

/** Keeps a bounded undo/redo stack next to a parent-controlled document. */
export function useDocHistory<T>(doc: T, onChange: (next: T) => void): DocHistoryControls<T> {
  const docRef = useRef(doc)
  docRef.current = doc
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  const pastRef = useRef<T[]>([])
  const futureRef = useRef<T[]>([])
  const emittedRef = useRef<T | null>(null)
  const seenRef = useRef<T>(doc)
  const lastRef = useRef<{ key: string; at: number } | null>(null)
  const [, bump] = useState(0)

  // A document we did not emit ourselves came from outside (reload, new artifact): start fresh.
  useEffect(() => {
    if (doc === seenRef.current) return
    seenRef.current = doc
    if (doc !== emittedRef.current) {
      pastRef.current = []
      futureRef.current = []
      lastRef.current = null
      bump((n) => n + 1)
    }
  }, [doc])

  const commit = (next: T, coalesceKey?: string): void => {
    if (next === docRef.current) return
    const now = Date.now()
    const last = lastRef.current
    const merge = !!coalesceKey && !!last && last.key === coalesceKey && now - last.at < COALESCE_MS
    if (!merge) pastRef.current = [...pastRef.current.slice(-(HISTORY_LIMIT - 1)), docRef.current]
    futureRef.current = []
    lastRef.current = coalesceKey ? { key: coalesceKey, at: now } : null
    emittedRef.current = next
    changeRef.current(next)
    bump((n) => n + 1)
  }

  const undo = (): void => {
    const prev = pastRef.current.pop()
    if (prev === undefined) return
    futureRef.current = [...futureRef.current, docRef.current]
    lastRef.current = null
    emittedRef.current = prev
    changeRef.current(prev)
    bump((n) => n + 1)
  }

  const redo = (): void => {
    const next = futureRef.current.pop()
    if (next === undefined) return
    pastRef.current = [...pastRef.current, docRef.current]
    lastRef.current = null
    emittedRef.current = next
    changeRef.current(next)
    bump((n) => n + 1)
  }

  return { commit, undo, redo, canUndo: pastRef.current.length > 0, canRedo: futureRef.current.length > 0 }
}

export interface StudioKeyHandlers {
  undo(): void
  redo(): void
  duplicate?(): void
  remove?(): void
  escape?(): void
}

/** Window-level shortcuts for the active studio editor: Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, Cmd/Ctrl+D, Delete/Backspace. */
export function useStudioKeys(handlers: StudioKeyHandlers): void {
  const ref = useRef(handlers)
  ref.current = handlers
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (isTypingTarget(e.target)) return
      const target = e.target as HTMLElement | null
      if (target && typeof target.closest === 'function' && target.closest('.av-comments, .nb-modal-backdrop, .nb-menu, .nb-popover')) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
      if (mod && !e.altKey && key === 'z') {
        e.preventDefault()
        if (e.shiftKey) ref.current.redo()
        else ref.current.undo()
        return
      }
      if (mod && !e.altKey && key === 'y') {
        e.preventDefault()
        ref.current.redo()
        return
      }
      if (mod && !e.altKey && key === 'd') {
        if (ref.current.duplicate) {
          e.preventDefault()
          ref.current.duplicate()
        }
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (ref.current.remove) {
          e.preventDefault()
          ref.current.remove()
        }
        return
      }
      if (e.key === 'Escape') ref.current.escape?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
