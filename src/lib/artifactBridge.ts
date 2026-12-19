// Artifact bridge: pages persist state through Nimbus instead of localStorage
// (blocked in sandboxed previews). The host injects this shim into artifact
// previews; pages opened elsewhere (Browser pane webview) should include the
// same snippet themselves — it then falls back to localStorage transparently.
//
// Runtime surface (Phase 2):
//   window.ArtifactStore  - get/set/remove/keys (compatible)
//   window.NimbusArtifact - notify/openExternal (compatible)
//   window.NimbusArtifacts - db (collections, query builders, doc refs, onSnapshot, transactions, diff/restore),
//                            files (data/), projectFiles (read-only project/), assets (blob storage), messages,
//                            permissions (capability request/state), sample() AI, download, libs + loadLibrary
//   window.sample - alias for NimbusArtifacts.sample
import { useEffect, useRef, type RefObject } from 'react'
import { api } from './api'
import { ARTIFACT_BRIDGE_SHIM, ARTIFACT_BRIDGE_SHIM_JS, injectArtifactRuntime } from '../../shared/artifactBridgeShim'
import {
  artifactRuntimeAssetDelete,
  artifactRuntimeAssetList,
  artifactRuntimeAssetUpload,
  artifactRuntimeDbDiff,
  artifactRuntimeDbQuery,
  artifactRuntimeDbRestoreCheckpoint,
  artifactRuntimeDbSet,
  artifactRuntimeDbTx,
  artifactRuntimeDbUpdate,
  artifactRuntimePermissionList,
  artifactRuntimePermissionRequest,
  artifactRuntimePermissionState,
  artifactRuntimeProjectList,
  artifactRuntimeProjectRead,
  artifactRuntimeSampleRun
} from './artifactsRuntimeApi'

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

interface BridgeSub {
  subId: string
  kind: 'query' | 'doc'
  collection: string
  id?: string
  spec?: Record<string, unknown>
  last?: string
}

const MAX_SUBS = 32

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
  const subsRef = useRef(new Map<string, BridgeSub>())
  const winRef = useRef<Window | null>(null)
  const sampleAborts = useRef(new Map<string, AbortController>())
  useEffect(() => {
    if (!kvId) return undefined
    const subs = subsRef.current
    const sampleCtl = sampleAborts.current
    const handler = (e: MessageEvent): void => {
      const frame = iframeRef.current
      if (!frame || e.source !== frame.contentWindow) return
      const d = e.data as { __nimbusArtifact?: boolean; runtime?: boolean; type?: string; id?: number; op?: string; key?: string; value?: unknown; text?: string; selector?: string; requestId?: string; payload?: Record<string, any> } | null
      if (!d || d.__nimbusArtifact !== true) return
      const win = frame.contentWindow
      if (win && winRef.current !== win) {
        winRef.current = win
        subs.clear()
      }
      if (d.type === 'sample-cancel') {
        const ac = sampleCtl.get(String(d.requestId || ''))
        if (ac) ac.abort()
        return
      }
      if (d.type !== 'request') {
        try { eventRef.current?.(d) } catch { /* listener error */ }
        return
      }
      if (typeof d.id !== 'number') return
      const runtime = d.runtime === true
      const post = (msg: Record<string, unknown>): void => {
        try { frame.contentWindow?.postMessage({ __nimbusArtifact: true, ...msg }, '*') } catch { /* frame gone */ }
      }
      const reply = (value: unknown): void => { post({ runtime, type: 'response', id: d.id, value }) }
      const replyErr = (err: unknown): void => { post({ runtime, type: 'response', id: d.id, error: err instanceof Error ? err.message : String(err) }) }
      const p = d.payload || {}
      const refreshSub = async (sub: BridgeSub, force: boolean): Promise<void> => {
        try {
          let payload: Record<string, unknown>
          let data: unknown
          if (sub.kind === 'doc') {
            data = await api.artifactDbGet(kvId, sub.collection, String(sub.id || ''))
            payload = { value: data ?? null }
          } else {
            const res = await artifactRuntimeDbQuery(kvId, sub.spec || { collection: sub.collection })
            data = res.rows
            payload = { rows: res.rows }
          }
          const json = JSON.stringify(data)
          if (!force && json === sub.last) return
          sub.last = json
          post({ runtime: true, type: 'snapshot', subId: sub.subId, kind: sub.kind, ...payload })
        } catch (err) {
          post({ runtime: true, type: 'snapshot', subId: sub.subId, kind: sub.kind, error: err instanceof Error ? err.message : String(err) })
        }
      }
      const refreshAll = async (): Promise<void> => {
        if (!subs.size) return
        await Promise.all(Array.from(subs.values()).map((s) => refreshSub(s, false)))
      }
      const afterWrite = async (): Promise<void> => { try { await refreshAll() } catch { /* ignore */ } }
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
        const col = String(p.collection || '')
        if (d.op === 'sample.cancel') {
          const ac = sampleCtl.get(String(p.requestId || ''))
          if (ac) ac.abort()
          return reply(true)
        }
        // ---- subscriptions ----
        if (d.op === 'db.subscribe') {
          const subId = String(p.subId || '')
          if (!subId) return reply(false)
          if (!subs.has(subId) && subs.size >= MAX_SUBS) { replyErr(new Error('Subscription limit reached (max ' + MAX_SUBS + ' per artifact).')); return }
          const kind = p.kind === 'doc' ? 'doc' : 'query'
          const sub: BridgeSub = {
            subId,
            kind,
            collection: col,
            id: p.id ? String(p.id) : undefined,
            spec: kind === 'query' ? { ...(p.spec && typeof p.spec === 'object' ? p.spec as Record<string, unknown> : {}), collection: col } : undefined
          }
          subs.set(subId, sub)
          await refreshSub(sub, true)
          return reply(true)
        }
        if (d.op === 'db.unsubscribe') {
          subs.delete(String(p.subId || ''))
          return reply(true)
        }
        // ---- DB ----
        if (d.op === 'db.list') return reply(await api.artifactDbList(kvId, col))
        if (d.op === 'db.get') return reply(await api.artifactDbGet(kvId, col, String(p.id || '')))
        if (d.op === 'db.put') { const r = await api.artifactDbPut(kvId, col, String(p.id || ''), p.value); await afterWrite(); return reply(r) }
        if (d.op === 'db.add') { const r = await api.artifactDbAdd(kvId, col, p.value); await afterWrite(); return reply(r) }
        if (d.op === 'db.delete') { const r = await api.artifactDbDelete(kvId, col, String(p.id || '')); await afterWrite(); return reply(r) }
        if (d.op === 'db.clear') { const r = await api.artifactDbClear(kvId, col); await afterWrite(); return reply(r) }
        if (d.op === 'db.batch') { const r = await artifactRuntimeDbTx(kvId, Array.isArray(p.ops) ? p.ops : []); await afterWrite(); return reply(r) }
        if (d.op === 'db.tx') { const r = await artifactRuntimeDbTx(kvId, Array.isArray(p.ops) ? p.ops : []); await afterWrite(); return reply(r) }
        if (d.op === 'db.history') return reply(await api.artifactDbHistory(kvId, p.collection ? String(p.collection) : undefined, p.id ? String(p.id) : undefined))
        if (d.op === 'db.restore') { const r = await api.artifactDbRestore(kvId, String(p.historyId || '')); await afterWrite(); return reply(r) }
        if (d.op === 'db.query') {
          const spec = { ...(p.spec && typeof p.spec === 'object' ? p.spec as Record<string, unknown> : {}), collection: col }
          return reply(await artifactRuntimeDbQuery(kvId, spec))
        }
        if (d.op === 'db.update') { const r = await artifactRuntimeDbUpdate(kvId, col, String(p.id || ''), p.patch && typeof p.patch === 'object' ? p.patch as Record<string, unknown> : {}); await afterWrite(); return reply(r) }
        if (d.op === 'db.set') { const r = await artifactRuntimeDbSet(kvId, col, String(p.id || ''), p.value, { merge: Boolean(p.merge) }); await afterWrite(); return reply(r) }
        if (d.op === 'db.diff') return reply(await artifactRuntimeDbDiff(kvId, p.opts && typeof p.opts === 'object' ? p.opts as { from?: string; to?: string; collection?: string } : undefined))
        if (d.op === 'db.restoreCheckpoint') { const r = await artifactRuntimeDbRestoreCheckpoint(kvId, p.opts && typeof p.opts === 'object' ? p.opts as { historyId?: string; at?: number; collection?: string } : {}); await afterWrite(); return reply(r) }
        // ---- permissions ----
        if (d.op === 'permission') return reply(await artifactRuntimePermissionRequest(kvId, String(p.capability || '')))
        if (d.op === 'permission.state') return reply(await artifactRuntimePermissionState(kvId, String(p.capability || '')))
        if (d.op === 'permission.list') return reply(await artifactRuntimePermissionList(kvId))
        // ---- files ----
        if (d.op === 'files.list') return reply(await api.artifactFileList(kvId))
        if (d.op === 'files.read') return reply(await api.artifactFileRead(kvId, String(p.path || '')))
        if (d.op === 'files.write') return reply(await api.artifactFileWrite(kvId, String(p.path || ''), String(p.content ?? '')))
        if (d.op === 'files.delete') return reply(await api.artifactFileDelete(kvId, String(p.path || '')))
        if (d.op === 'project.list') return reply(await artifactRuntimeProjectList(kvId))
        if (d.op === 'project.read') return reply(await artifactRuntimeProjectRead(kvId, String(p.path || '')))
        // ---- blob assets ----
        if (d.op === 'assets.upload') {
          const meta = await artifactRuntimeAssetUpload(kvId, { name: p.name ? String(p.name) : 'asset', type: p.type ? String(p.type) : '', data: p.data })
          return reply(meta)
        }
        if (d.op === 'assets.list') return reply(await artifactRuntimeAssetList(kvId))
        if (d.op === 'assets.delete') return reply(await artifactRuntimeAssetDelete(kvId, String(p.id || '')))
        // ---- messages ----
        if (d.op === 'messages.add') {
          const msg = await api.artifactMessageAdd(kvId, String(p.text || ''), p.anchor ? String(p.anchor) : undefined)
          post({ type: 'artifact-message', message: msg })
          eventRef.current?.({ type: 'message', text: msg.text, id: msg.id, anchor: msg.anchor })
          return reply(msg)
        }
        if (d.op === 'messages.list') return reply(await api.artifactMessagesList(kvId, Boolean(p.unreadOnly)))
        if (d.op === 'messages.markRead') return reply(await api.artifactMessagesMarkRead(kvId, Array.isArray(p.ids) ? p.ids.map(String) : undefined))
        // ---- AI sample() ----
        if (d.op === 'sample') {
          const requestId = String(p.requestId || '')
          if (!requestId) throw new Error('sample requestId is required')
          if (sampleCtl.has(requestId)) throw new Error('Duplicate sample requestId')
          const ac = new AbortController()
          sampleCtl.set(requestId, ac)
          const onEvent = (ev: unknown): void => {
            post({ runtime: true, type: 'sample-event', requestId, event: ev })
          }
          try {
            const input: Record<string, unknown> = { ...p, requestId, artifactId: kvId }
            const res = await artifactRuntimeSampleRun(input, onEvent, ac.signal)
            return reply(res)
          } finally {
            sampleCtl.delete(requestId)
          }
        }
        if (d.op === 'info') {
          const list = await api.artifactsList()
          const hit = list.find((a) => a.id === kvId || 'chat-' + a.id === kvId) || list.find((a) => kvId.endsWith(a.id))
          return reply(hit ? { id: hit.id, title: hit.title, kind: hit.kind } : { id: kvId, title: kvId, kind: 'app' })
        }
        return reply(null)
      }
      void handle().catch((err) => replyErr(err))
    }
    window.addEventListener('message', handler)
    return () => {
      window.removeEventListener('message', handler)
      subs.clear()
      for (const ac of sampleCtl.values()) { try { ac.abort() } catch { /* ignore */ } }
      sampleCtl.clear()
    }
  }, [iframeRef, kvId])
}
