import { api } from './api'
import { toast } from '../components/common'

let toCheck: string | null = null
const CHECK_EVENT = 'nimbus:plugin-check'
/** The plugin named in "/plugin check" or "/plugin migrate", once. */
export function takePluginCheck(): string | null { const t = toCheck; toCheck = null; return t }
export function onPluginCheck(fn: () => void): () => void {
  window.addEventListener(CHECK_EVENT, fn)
  return () => window.removeEventListener(CHECK_EVENT, fn)
}

/** "/plugin <args>" in either composer: without arguments it opens the Plugins settings. */
export function runPluginCommand(args: string, openSettings: (page: string) => void): boolean {
  const text = args.trim()
  if (!text) { openSettings('plugins'); return true }
  // both open the report, where the user decides what happens next
  const review = /^(?:check|migrate)\b\s*(.*)$/i.exec(text)
  if (review) {
    toCheck = review[1].trim().replace(/^(["'])(.*)\1$/, '$2')
    openSettings('plugins')
    window.dispatchEvent(new Event(CHECK_EVENT))
    return true
  }
  const title = '/plugin ' + text
  toast({ title, body: '…', kind: 'info', duration: 3000 })
  void api.pluginCommand(text)
    .then((r) => toast({ title, body: r.text, kind: r.ok ? 'success' : 'error', duration: 15000 }))
    .catch((e) => toast({ title, body: e instanceof Error ? e.message : String(e), kind: 'error', duration: 15000 }))
  return true
}
