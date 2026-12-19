// Artifact bridge: pages persist state through Nimbus instead of localStorage
// (blocked in sandboxed previews). The host injects this shim into artifact
// previews; pages opened elsewhere (Browser pane webview) should include the
// same snippet themselves — it then falls back to localStorage transparently.
//
// Runtime surface:
//   window.ArtifactStore  - get/set/remove/keys (compatible)
//   window.NimbusArtifact - notify/openExternal (compatible)
//   window.NimbusArtifacts - db (collections + history), files (data/ folder), messages, permission, download,
//                            libs info + loadLibrary('chart'|'gridjs'|'mermaid')
//   window.Chart / window.Grid / window.mermaid + fonts (Inter, JetBrains Mono, Source Serif 4)
//   are bundled offline and injected automatically before artifact scripts run.
import { useEffect, useRef, type RefObject } from 'react'
import { api } from './api'
import { ARTIFACT_BRIDGE_SHIM, ARTIFACT_BRIDGE_SHIM_JS, injectArtifactRuntime } from '../../shared/artifactBridgeShim'

export { ARTIFACT_BRIDGE_SHIM, ARTIFACT_BRIDGE_SHIM_JS }

/** Prepend the shim + offline libraries/fonts without breaking the doctype. */
export function injectArtifactBridge(html: string): string {
  return injectArtifactRuntime(html)
}

/** Folder id for KV/runtime storage from an artifact entry path (…/<folder>/index.html). */
export function kvIdForEntry(entryPath: string | undefined): string | undefined {
  if (!entryPath) return undefined
  const parts = entryPath.split('/').filter(Boolean)
  return parts.length >= 2 ? parts[parts.length - 2] : undefined
}

/**
 * Answer bridge requests from ONE artifact iframe. The artifact id comes from
 * host state (never from the page), and only messages whose source is exactly
 * that iframe's window are honored.
 */
export function useArtifactBridge(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  kvId: string | undefined,
  onEvent?: (d: { type?: string; text?: string; selector?: string; [k: string]: unknown }) => void
): void {
  const eventRef = useRef(onEvent)
  eventRef.current = onEvent
  useEffect(() => {
    if (!kvId) return undefined
    const handler = (e: MessageEvent): void => {
      const frame = iframeRef.current
      if (!frame || e.source !== frame.contentWindow) return
      const d = e.data as { __nimbusArtifact?: boolean; runtime?: boolean; type?: string; id?: number; op?: string; key?: string; value?: unknown; text?: string; selector?: string; payload?: Record<string, any> } | null
      if (!d || d.__nimbusArtifact !== true) return
      if (d.type !== 'request') {
        try { eventRef.current?.(d) } catch { /* listener error */ }
        return
      }
      if (typeof d.id !== 'number') return
      const runtime = d.runtime === true
      const reply = (value: unknown): void => {
        try { frame.contentWindow?.postMessage({ __nimbusArtifact: true, runtime, type: 'response', id: d.id, value }, '*') } catch { /* frame gone */ }
      }
      const replyErr = (err: unknown): void => {
        try { frame.contentWindow?.postMessage({ __nimbusArtifact: true, runtime, type: 'response', id: d.id, error: err instanceof Error ? err.message : String(err) }, '*') } catch { /* frame gone */ }
      }
      const handle = async (): Promise<void> => {
        if (!runtime) {
          const key = String(d.key || '')
          if (d.op === 'get') return reply(await api.artifactKvGet(kvId, key))
          if (d.op === 'set') { await api.artifactKvSet(kvId, key, d.value); return reply(true) }
          if (d.op === 'delete') return reply(await api.artifactKvDelete(kvId, key))
          if (d.op === 'keys') return reply(await api.artifactKvKeys(kvId))
          if (d.op === 'notify') {
            const v = d.value as { title?: string; body?: string } | null
            if (await api.artifactPermission(kvId, 'notify')) await api.notify(String(v?.title || 'Nimbus'), String(v?.body || '')).catch(() => undefined)
            return reply(true)
          }
          if (d.op === 'open') {
            const v = d.value as { url?: string } | null
            const u = String(v?.url || '')
            if (/^(https?:|mailto:)/i.test(u)) await api.openExternal(u).catch(() => undefined)
            return reply(true)
          }
          return reply(null)
        }
        const p = d.payload || {}
        const numId = Number(d.id)
        if (d.op === 'db.list') return reply(await api.artifactDbList(kvId, String(p.collection || '')))
        if (d.op === 'db.get') return reply(await api.artifactDbGet(kvId, String(p.collection || ''), String(p.id || '')))
        if (d.op === 'db.put') return reply(await api.artifactDbPut(kvId, String(p.collection || ''), String(p.id || ''), p.value))
        if (d.op === 'db.add') return reply(await api.artifactDbAdd(kvId, String(p.collection || ''), p.value))
        if (d.op === 'db.delete') return reply(await api.artifactDbDelete(kvId, String(p.collection || ''), String(p.id || '')))
        if (d.op === 'db.clear') return reply(await api.artifactDbClear(kvId, String(p.collection || '')))
        if (d.op === 'db.batch') return reply(await api.artifactDbBatch(kvId, Array.isArray(p.ops) ? p.ops : []))
        if (d.op === 'db.history') return reply(await api.artifactDbHistory(kvId, p.collection ? String(p.collection) : undefined, p.id ? String(p.id) : undefined))
        if (d.op === 'db.restore') return reply(await api.artifactDbRestore(kvId, String(p.historyId || '')))
        if (d.op === 'permission') return reply(await api.artifactPermission(kvId, String(p.capability || '') as 'files.read' | 'files.write' | 'notify' | 'clipboard'))
        if (d.op === 'files.list') return reply(await api.artifactFileList(kvId))
        if (d.op === 'files.read') return reply(await api.artifactFileRead(kvId, String(p.path || '')))
        if (d.op === 'files.write') return reply(await api.artifactFileWrite(kvId, String(p.path || ''), String(p.content ?? '')))
        if (d.op === 'files.delete') return reply(await api.artifactFileDelete(kvId, String(p.path || '')))
        if (d.op === 'messages.add') {
          const msg = await api.artifactMessageAdd(kvId, String(p.text || ''), p.anchor ? String(p.anchor) : undefined)
          try { frame.contentWindow?.postMessage({ __nimbusArtifact: true, type: 'artifact-message', message: msg }, '*') } catch { /* ignore */ }
          eventRef.current?.({ type: 'message', text: msg.text, id: msg.id, anchor: msg.anchor })
          return reply(msg)
        }
        if (d.op === 'messages.list') return reply(await api.artifactMessagesList(kvId, Boolean(p.unreadOnly)))
        if (d.op === 'messages.markRead') return reply(await api.artifactMessagesMarkRead(kvId, Array.isArray(p.ids) ? p.ids.map(String) : undefined))
        if (d.op === 'info') {
          const list = await api.artifactsList()
          const hit = list.find((a) => a.id === kvId || 'chat-' + a.id === kvId) || list.find((a) => kvId.endsWith(a.id))
          return reply(hit ? { id: hit.id, title: hit.title, kind: hit.kind } : { id: kvId, title: kvId, kind: 'app' })
        }
        void numId
        return reply(null)
      }
      void handle().catch((err) => replyErr(err))
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [iframeRef, kvId])
}
