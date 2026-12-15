import { useSyncExternalStore } from 'react'
import { api } from '../../lib/api'
import type { ModsUiInfo } from '../../lib/types'
import { toast } from '../common'

export interface ModAsk {
  id: string
  plugin: string
  question: string
  options: string[]
  header?: string
  multiSelect?: boolean
}

const EMPTY: ModsUiInfo = { working: false, band: false, messageHooks: false, panes: [], status: [], commands: [] }

let info: ModsUiInfo = EMPTY
let ask: ModAsk | null = null
let activePaneId: string | null = null
const listeners = new Set<() => void>()
let started = false

function emit(): void { for (const l of listeners) l() }
function subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn) } }

export function setActiveModPane(id: string | null): void {
  if (activePaneId === id) return
  activePaneId = id
  emit()
}
export function getActiveModPane(): string | null { return activePaneId }
export function getModAsk(): ModAsk | null { return ask }
function setModAsk(a: ModAsk | null): void { ask = a; emit() }

/** Wire renderer-side mod events (dirty/toast/log/ask/pane/prompt hand-back) exactly once. */
export function initModsStore(): void {
  if (started) return
  started = true
  api.modsInfo().then((i) => { if (i) { info = i; emit() } }).catch(() => undefined)
  api.onModsDirty((i) => { info = i; emit() })
  api.onModsToast((t) => { if (t?.text) toast({ title: t.plugin, body: t.text, kind: 'info', duration: t.timeoutMs || 4000 }) })
  api.onModsLog((t) => { if (t?.text) toast({ title: t.plugin, body: t.text, kind: 'info', duration: 6000 }) })
  api.onModsAsk((q) => setModAsk(q))
  api.onModsOpenPane((x) => setActiveModPane(x.id))
  api.onModsPrefill((p) => {
    if (!p?.text) return
    window.dispatchEvent(new CustomEvent('nimbus:mod-prefill', { detail: p }))
  })
  api.onModsSendPrompt((p) => {
    if (!p?.text) return
    window.dispatchEvent(new CustomEvent('nimbus:mod-send', { detail: p }))
  })
  api.onModsSuggest((p) => {
    if (!p?.text) return
    window.dispatchEvent(new CustomEvent('nimbus:mod-suggest', { detail: p }))
  })
  window.addEventListener('nimbus:prompt-box', (e) => {
    try { void api.modsPromptBox((e as CustomEvent).detail) } catch { /* ignore */ }
  })
}

export function useModsInfo(): ModsUiInfo {
  return useSyncExternalStore(subscribe, () => info)
}
export function useModAsk(): ModAsk | null {
  return useSyncExternalStore(subscribe, () => ask)
}
export function useActiveModPane(): string | null {
  return useSyncExternalStore(subscribe, () => activePaneId)
}

/** Run a mod's slash command; resolves with the text it returned (may be empty). */
export async function runModCommand(plugin: string, name: string, args: string): Promise<{ text: string }> {
  try { return await api.modsCommand(plugin, name, args) } catch (e) { return { text: `/${name} failed: ${e instanceof Error ? e.message : String(e)}` } }
}

export function answerModAsk(answer: string | null): void {
  if (!ask) return
  const id = ask.id
  setModAsk(null)
  api.modsAskAnswer(id, answer)
}