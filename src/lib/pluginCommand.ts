import { api } from './api'
import { toast } from '../components/common'

/** "/plugin <args>" in either composer: without arguments it opens the Plugins settings. */
export function runPluginCommand(args: string, openSettings: (page: string) => void): boolean {
  const text = args.trim()
  if (!text) { openSettings('plugins'); return true }
  const title = '/plugin ' + text
  toast({ title, body: '…', kind: 'info', duration: 3000 })
  void api.pluginCommand(text)
    .then((r) => toast({ title, body: r.text, kind: r.ok ? 'success' : 'error', duration: 15000 }))
    .catch((e) => toast({ title, body: e instanceof Error ? e.message : String(e), kind: 'error', duration: 15000 }))
  return true
}
