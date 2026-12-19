// Artifact runtime IPC (Phase 2): realtime/query DB helpers, blob assets, project files,
// capability permissions and in-artifact AI sample() streaming with a per-session LRU cache.
// WIRING (electron/main/ipc.ts): import { registerArtifactRuntimeIpc } and call it from registerIpc().
// WIRING (electron/main/main.ts): import { isArtifactPreviewUrl, artifactPreviewPermissionAllowedAny } for the permission handlers.
import { ipcMain, type IpcMain, type WebContents } from 'electron'
import { getConfigSync } from '../store'
import { getProvider, listModels } from '../providers/registry'
import { isAnthropic, providerBase } from '../agent/oneshot'
import { streamAnthropicTurn, streamOpenAITurn } from '../agent/llm'
import type { Attachment } from '../../shared/types'
import type { LoopMessage, TurnResult } from '../agent/types'
import {
  capabilitiesForDevicePermission, normalizeSampleInput, sampleCacheKey, type NormalizedSampleRequest, type QuerySpec
} from '../../shared/artifactQuery'
import {
  artifactAssetDelete, artifactAssetList, artifactAssetUpload, artifactDbDiff, artifactDbQuery, artifactDbRestoreCheckpoint, artifactDbSet,
  artifactDbTransaction, artifactDbUpdate, artifactGet, artifactPermission, artifactPermissionList, artifactPermissionState,
  artifactProjectFileList, artifactProjectFileRead, hasArtifactCapabilityGrant
} from '../services/artifacts'
import { getArtifactPreview } from '../services/artifactLibs'

interface ProvCfg { baseURL?: string; apiKey?: string; model?: string; enabled?: boolean }
interface RuntimeConfig {
  defaultProviderId?: string
  defaults?: { providerId?: string; model?: string; effort?: 'low' | 'medium' | 'high' }
  providers?: Record<string, ProvCfg>
}
function runtimeConfig(): RuntimeConfig {
  return getConfigSync() as unknown as RuntimeConfig
}

// --- sample(): provider/model resolution + cache + streaming ---
interface SampleTarget { providerId: string; model: string; baseURL: string; apiKey?: string }

const MODEL_RANK: Array<[string, string]> = [
  ['opus', 'claude-opus'],
  ['sonnet', 'claude-sonnet'],
  ['gpt-5', 'gpt-5'],
  ['gemini-pro', 'gemini-pro'],
  ['gemini', 'gemini'],
  ['qwen3-coder-next', 'qwen3-coder'],
  ['llama-4-maverick', 'maverick'],
  ['llama', 'llama'],
  ['qwen', 'qwen'],
  ['mistral', 'mistral']
]
export function pickBestModelName(models: string[]): string | undefined {
  if (!models || !models.length) return undefined
  const scored = models.map((m) => {
    const lower = m.toLowerCase()
    let rank = MODEL_RANK.findIndex(([, pat]) => lower.includes(pat))
    if (rank < 0) rank = MODEL_RANK.length
    return { m, rank }
  })
  scored.sort((a, b) => a.rank - b.rank)
  return scored[0].m
}

const resolvedModelCache = new Map<string, { model: string; at: number }>()
async function listModelsWithTimeout(providerId: string, pcfg: ProvCfg): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), 3000) })
    const models = await Promise.race([
      listModels(providerId, { baseURL: pcfg.baseURL || undefined, apiKey: pcfg.apiKey || undefined, enabled: true }),
      timeout
    ])
    return Array.isArray(models) ? models : []
  } catch { return [] } finally { if (timer) clearTimeout(timer) }
}
async function resolveModelFromList(providerId: string): Promise<string> {
  const cached = resolvedModelCache.get(providerId)
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.model
  const p = runtimeConfig().providers?.[providerId] || {}
  const models = await listModelsWithTimeout(providerId, p)
  const best = pickBestModelName(models) || ''
  if (best) resolvedModelCache.set(providerId, { model: best, at: Date.now() })
  return best
}

async function resolveSampleTarget(cfg: RuntimeConfig, req: NormalizedSampleRequest): Promise<SampleTarget> {
  const providers = cfg.providers || {}
  const defaultId = String(cfg.defaults?.providerId || cfg.defaultProviderId || '')
  const order: string[] = []
  if (defaultId) order.push(defaultId)
  for (const id of Object.keys(providers)) if (!order.includes(id)) order.push(id)
  const isEnabled = (id: string): boolean => {
    const def = getProvider(id)
    const p = providers[id]
    return Boolean(def && p && p.enabled !== false)
  }
  const buildTarget = (providerId: string, model: string): SampleTarget => {
    const p = providers[providerId] || {}
    const def = getProvider(providerId)
    if (def?.requiresKey && !p.apiKey) throw new Error('Provider "' + providerId + '" needs an API key. Open Settings → Providers to configure it.')
    return { providerId, model, baseURL: providerBase(providerId, p.baseURL || undefined), apiKey: p.apiKey || undefined }
  }
  // 1) explicit opts.model, or the default/provider configured model
  for (const id of order) {
    if (!isEnabled(id)) continue
    const p = providers[id] || {}
    const configured = req.model || (id === defaultId && cfg.defaults?.model ? cfg.defaults.model : '') || p.model || ''
    if (configured) return buildTarget(id, configured)
  }
  // 2) ask the default provider which models it has, pick the best
  if (defaultId && isEnabled(defaultId)) {
    const best = await resolveModelFromList(defaultId)
    if (best) return buildTarget(defaultId, best)
  }
  // 3) try other enabled providers that look configured (API key or local server)
  for (const id of order) {
    if (id === defaultId || !isEnabled(id)) continue
    const p = providers[id] || {}
    const def = getProvider(id)
    const local = Boolean(def && !def.requiresKey && /^https?:\/\/(localhost|127\.0\.0\.1)/.test(p.baseURL || def.defaultBaseURL))
    if (!p.apiKey && !local) continue
    const best = await resolveModelFromList(id)
    if (best) return buildTarget(id, best)
  }
  throw new Error('No AI provider/model is configured for NimbusArtifacts.sample(). Open Settings → Providers, choose a default model, and try again.')
}

function buildSamplePrompt(req: NormalizedSampleRequest): { system: string; messages: LoopMessage[] } {
  const sysParts = ['You are a helpful AI assistant embedded inside a Nimbus artifact. Answer the request directly and concisely.']
  const messages: LoopMessage[] = []
  let lastUserIndex = -1
  for (const t of req.turns) {
    if (t.role === 'system') { sysParts.push(t.content); continue }
    messages.push({ role: t.role, content: t.content })
    if (t.role === 'user') lastUserIndex = messages.length - 1
  }
  if (!messages.some((m) => m.role === 'user')) throw new Error('sample() needs at least one user turn.')
  if (req.images.length && lastUserIndex >= 0) {
    const attachments: Attachment[] = req.images.map((data, i) => {
      const m = /^data:([^;,]+)/.exec(data)
      return { name: 'image-' + (i + 1), kind: 'image', mime: m ? m[1] : 'image/png', data }
    })
    messages[lastUserIndex] = { ...messages[lastUserIndex], attachments }
  }
  return { system: sysParts.join('\n\n'), messages }
}

interface SampleCacheEntry { text: string; at: number }
const sampleCache = new Map<string, SampleCacheEntry>()
const SAMPLE_CACHE_MAX = 64
const SAMPLE_CACHE_TTL = 10 * 60 * 1000
function sampleCacheGet(key: string): string | null {
  const hit = sampleCache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > SAMPLE_CACHE_TTL) { sampleCache.delete(key); return null }
  sampleCache.delete(key)
  sampleCache.set(key, hit)
  return hit.text
}
function sampleCacheSet(key: string, text: string): void {
  if (sampleCache.has(key)) sampleCache.delete(key)
  while (sampleCache.size >= SAMPLE_CACHE_MAX) {
    const first = sampleCache.keys().next().value as string | undefined
    if (first === undefined) break
    sampleCache.delete(first)
  }
  sampleCache.set(key, { text, at: Date.now() })
}
export function clearArtifactSampleCache(): void { sampleCache.clear() }

const sampleAborts = new Map<string, AbortController>()

interface SampleResult { text: string; model: string; providerId: string; cached: boolean; effort: string; usage?: unknown }

async function runSample(sender: WebContents, raw: Record<string, unknown>): Promise<SampleResult> {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid sample request.')
  const requestId = String(raw.requestId || '').trim()
  if (!requestId || requestId.length > 120) throw new Error('sample requestId is required.')
  const artifactId = String(raw.artifactId || '')
  if (!artifactId) throw new Error('artifactId is required.')
  const info = artifactGet(artifactId)
  if (!info) throw new Error('Artifact not found: ' + artifactId)
  const req = normalizeSampleInput(raw)
  if (sampleAborts.has(requestId)) throw new Error('Duplicate sample request id.')
  const ac = new AbortController()
  sampleAborts.set(requestId, ac)
  const emit = (event: Record<string, unknown>): void => {
    if (sender.isDestroyed()) return
    try { sender.send('artifact-runtime:sample-event', { requestId, ...event }) } catch { /* sender gone */ }
  }
  try {
    const cfg = runtimeConfig()
    const target = await resolveSampleTarget(cfg, req)
    const tier = req.modelTier
    const effort: 'low' | 'medium' | 'high' = req.effort
      || (tier === 'high' || tier === 'complex' ? 'high' : tier === 'medium' ? 'medium' : tier === 'low' || tier === 'quick' ? 'low' : (cfg.defaults?.effort || 'low'))
    const key = sampleCacheKey(artifactId, req, target.model, effort)
    if (req.cache) {
      const hit = sampleCacheGet(key)
      if (hit !== null) {
        emit({ type: 'delta', content: hit })
        emit({ type: 'done', cached: true })
        return { text: hit, model: target.model, providerId: target.providerId, cached: true, effort }
      }
    }
    const built = buildSamplePrompt(req)
    const params = {
      baseURL: target.baseURL,
      apiKey: target.apiKey,
      model: target.model,
      system: built.system,
      messages: built.messages,
      tools: [] as Array<{ name: string; description: string; schema: Record<string, unknown> }>,
      effort,
      signal: ac.signal,
      sessionId: 'artifact:' + artifactId
    }
    const handlers = {
      onText: (s: string): void => emit({ type: 'delta', content: s }),
      onThinking: (): void => undefined,
      onToolStart: (): void => undefined,
      onRetry: (message: string): void => emit({ type: 'status', message })
    }
    let result: TurnResult
    if (isAnthropic(target.providerId)) result = await streamAnthropicTurn(params, handlers)
    else result = await streamOpenAITurn(params, handlers)
    if (ac.signal.aborted) throw new Error('Sample request cancelled.')
    const text = String(result.text || '')
    if (req.cache && text) sampleCacheSet(key, text)
    emit({ type: 'done', cached: false })
    return { text, model: target.model, providerId: target.providerId, cached: false, effort, usage: result.usage }
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err))
    if (!ac.signal.aborted) emit({ type: 'error', error: e.message })
    throw e
  } finally {
    sampleAborts.delete(requestId)
  }
}

// --- preview-origin permission helpers for electron/main/main.ts ---
function parsePreviewToken(url: string): string | null {
  const s = String(url || '')
  if (!s) return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'nimbus-artifact:' || u.hostname !== 'preview') return null
    const token = (u.pathname || '').split('/').filter(Boolean)[0] || ''
    return /^[a-f0-9]{16,64}$/.test(token) ? token : null
  } catch { return null }
}
export function isArtifactPreviewUrl(url: string | null | undefined): boolean {
  if (!url) return false
  try {
    const u = new URL(String(url))
    return u.protocol === 'nimbus-artifact:' && u.hostname === 'preview'
  } catch { return false }
}
export function artifactPreviewOriginForUrl(url: string): { token: string; artifactId: string } | null {
  const token = parsePreviewToken(url)
  if (!token) return null
  const doc = getArtifactPreview(token)
  if (!doc || !doc.artifactId) return null
  return { token, artifactId: doc.artifactId }
}
/** True when the requesting preview origin belongs to an artifact that was already granted the required capability(s). */
export function artifactPreviewPermissionAllowed(url: string, permission: string, details?: { mediaTypes?: string[] } | null): boolean {
  const hit = artifactPreviewOriginForUrl(url)
  if (!hit) return false
  const caps = capabilitiesForDevicePermission(permission, details)
  if (!caps || !caps.length) return false
  for (const cap of caps) if (!hasArtifactCapabilityGrant(hit.artifactId, cap)) return false
  return true
}
export function artifactPreviewPermissionAllowedAny(urls: Array<string | null | undefined>, permission: string, details?: { mediaTypes?: string[] } | null): boolean {
  for (const u of urls) {
    if (!u) continue
    if (artifactPreviewPermissionAllowed(String(u), permission, details)) return true
  }
  return false
}

const RUNTIME_CHANNELS = [
  'artifact-runtime:db-query', 'artifact-runtime:db-update', 'artifact-runtime:db-set', 'artifact-runtime:db-tx',
  'artifact-runtime:db-diff', 'artifact-runtime:db-restore-checkpoint',
  'artifact-runtime:asset-upload', 'artifact-runtime:asset-list', 'artifact-runtime:asset-delete',
  'artifact-runtime:project-list', 'artifact-runtime:project-read',
  'artifact-runtime:permission', 'artifact-runtime:permission-state', 'artifact-runtime:permission-list',
  'artifact-runtime:sample'
]

let cancelBound = false
export function registerArtifactRuntimeIpc(ipc: IpcMain = ipcMain): void {
  for (const ch of RUNTIME_CHANNELS) {
    try { ipc.removeHandler(ch) } catch { /* none */ }
  }
  const h = ipc.handle.bind(ipc)
  h('artifact-runtime:db-query', (_e, id: string, spec: QuerySpec) => artifactDbQuery(String(id || ''), spec && typeof spec === 'object' ? spec : {}))
  h('artifact-runtime:db-update', (_e, id: string, collection: string, recordId: string, patch: unknown) => artifactDbUpdate(String(id || ''), String(collection || ''), String(recordId || ''), patch))
  h('artifact-runtime:db-set', (_e, id: string, collection: string, recordId: string, value: unknown, opts?: { merge?: boolean }) => artifactDbSet(String(id || ''), String(collection || ''), String(recordId || ''), value, opts && typeof opts === 'object' ? opts : undefined))
  h('artifact-runtime:db-tx', (_e, id: string, ops: unknown) => artifactDbTransaction(String(id || ''), Array.isArray(ops) ? ops : []))
  h('artifact-runtime:db-diff', (_e, id: string, opts?: { from?: string; to?: string; collection?: string }) => artifactDbDiff(String(id || ''), opts && typeof opts === 'object' ? opts : undefined))
  h('artifact-runtime:db-restore-checkpoint', (_e, id: string, opts?: { historyId?: string; at?: number; collection?: string }) => artifactDbRestoreCheckpoint(String(id || ''), opts && typeof opts === 'object' ? opts : {}))
  h('artifact-runtime:asset-upload', (_e, id: string, input: { name?: string; type?: string; data?: unknown }) => artifactAssetUpload(String(id || ''), input && typeof input === 'object' ? input : {}))
  h('artifact-runtime:asset-list', (_e, id: string) => artifactAssetList(String(id || '')))
  h('artifact-runtime:asset-delete', (_e, id: string, assetRef: string) => artifactAssetDelete(String(id || ''), String(assetRef || '')))
  h('artifact-runtime:project-list', (_e, id: string) => artifactProjectFileList(String(id || '')))
  h('artifact-runtime:project-read', (_e, id: string, rel: string) => artifactProjectFileRead(String(id || ''), String(rel || '')))
  h('artifact-runtime:permission', (_e, id: string, capability: string) => artifactPermission(String(id || ''), String(capability || '')))
  h('artifact-runtime:permission-state', (_e, id: string, capability: string) => artifactPermissionState(String(id || ''), String(capability || '')))
  h('artifact-runtime:permission-list', (_e, id: string) => artifactPermissionList(String(id || '')))
  h('artifact-runtime:sample', (e, input: Record<string, unknown>) => runSample(e.sender, input && typeof input === 'object' ? input : {}))
  if (!cancelBound) {
    cancelBound = true
    ipc.on('artifact-runtime:sample-cancel', (_e, requestId: string) => {
      const ac = sampleAborts.get(String(requestId || ''))
      if (ac) ac.abort()
    })
  }
}
