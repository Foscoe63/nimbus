import { app, safeStorage } from 'electron'
import { promises as fs, readFileSync, unlinkSync } from 'fs'
import path from 'path'
import { DEFAULT_CONFIG, mergeConfig } from '../shared/defaults'
import type { AppConfig, Conversation, Project, ProviderConfig } from '../shared/types'

export type { AppConfig, Conversation, Project, ProviderConfig }

/** Atomic JSON write (temp + rename) so a crash mid-write can never corrupt the file. */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = file + '.tmp-' + process.pid
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await fs.rename(tmp, file)
}

async function backupFile(file: string): Promise<void> {
  try { await fs.copyFile(file, file + '.bak') } catch { /* no previous file yet */ }
}

// ---- secret encryption at rest (Electron safeStorage / macOS Keychain) ----
const ENC_PREFIX = 'enc:v1:'
export function encryptSecret(v: string): string {
  if (!v || v.startsWith(ENC_PREFIX)) return v
  try {
    if (!safeStorage.isEncryptionAvailable()) return v
    return ENC_PREFIX + safeStorage.encryptString(v).toString('base64')
  } catch { return v }
}
export function decryptSecret(v: string): string {
  if (!v || !v.startsWith(ENC_PREFIX)) return v
  try {
    if (!safeStorage.isEncryptionAvailable()) return ''
    return safeStorage.decryptString(Buffer.from(v.slice(ENC_PREFIX.length), 'base64'))
  } catch { return '' }
}
function encryptConfigPlain(cfg: AppConfig): AppConfig {
  const c = JSON.parse(JSON.stringify(cfg)) as AppConfig
  for (const p of Object.values(c.providers || {})) if (p && typeof p.apiKey === 'string') p.apiKey = encryptSecret(p.apiKey)
  if (c.capabilities) {
    const gc = c.capabilities.googleConnectors
    if (gc && typeof gc.clientSecret === 'string') gc.clientSecret = encryptSecret(gc.clientSecret)
    for (const s of c.capabilities.mcpServers || []) {
      if (s && s.env) for (const k of Object.keys(s.env)) s.env[k] = encryptSecret(String(s.env[k] ?? ''))
      if (s && s.headers) for (const k of Object.keys(s.headers)) s.headers[k] = encryptSecret(String(s.headers[k] ?? ''))
    }
  }
  return c
}
function decryptConfigPlain(cfg: AppConfig): AppConfig {
  for (const p of Object.values(cfg.providers || {})) if (p && typeof p.apiKey === 'string') p.apiKey = decryptSecret(p.apiKey)
  if (cfg.capabilities) {
    const gc = cfg.capabilities.googleConnectors
    if (gc && typeof gc.clientSecret === 'string') gc.clientSecret = decryptSecret(gc.clientSecret)
    for (const s of cfg.capabilities.mcpServers || []) {
      if (s && s.env) for (const k of Object.keys(s.env)) s.env[k] = decryptSecret(String(s.env[k] ?? ''))
      if (s && s.headers) for (const k of Object.keys(s.headers)) s.headers[k] = decryptSecret(String(s.headers[k] ?? ''))
    }
  }
  return cfg
}
function needsSecretMigration(cfg: AppConfig): boolean {
  const check = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && !v.startsWith(ENC_PREFIX)
  for (const p of Object.values(cfg.providers || {})) if (p && check(p.apiKey)) return true
  if (cfg.capabilities) {
    if (cfg.capabilities.googleConnectors && check(cfg.capabilities.googleConnectors.clientSecret)) return true
    for (const s of cfg.capabilities.mcpServers || []) {
      if (s?.env && Object.values(s.env).some(check)) return true
      if (s?.headers && Object.values(s.headers).some(check)) return true
    }
  }
  return false
}

let persist = true
let cfgCache: AppConfig | null = null
let convosCache: Conversation[] | null = null
let projectsCache: Project[] | null = null

/** Config always lives in userData (it holds the storage-folder setting itself). */
function cfgPath(): string {
  return path.join(app.getPath('userData'), 'nimbus-config.json')
}
/** Chats and projects live in the user-selected storage folder if set, else userData. */
export function dataDir(): string {
  const dir = cfgCache && cfgCache.desktop && cfgCache.desktop.storageFolder
  return dir ? dir : app.getPath('userData')
}
function convoPath(): string {
  return path.join(dataDir(), 'nimbus-conversations.json')
}
function projectsPath(): string {
  return path.join(dataDir(), 'nimbus-projects.json')
}

export async function loadConfig(): Promise<AppConfig> {
  if (cfgCache) return cfgCache
  try {
    cfgCache = decryptConfigPlain(mergeConfig(JSON.parse(await fs.readFile(cfgPath(), 'utf8'))))
  } catch {
    cfgCache = mergeConfig({})
  }
  if (needsSecretMigration(cfgCache)) { void writeJsonAtomic(cfgPath(), encryptConfigPlain(cfgCache)).catch(() => undefined) }
  persist = cfgCache.privacy.localConversations !== false
  return cfgCache
}

// Synchronous read used before app 'ready' (hardware acceleration must be decided early).
export function readConfigSync(): AppConfig | null {
  try {
    return decryptConfigPlain(mergeConfig(JSON.parse(readFileSync(cfgPath(), 'utf8'))))
  } catch {
    return null
  }
}

export async function saveConfig(next: AppConfig): Promise<AppConfig> {
  cfgCache = mergeConfig(next)
  persist = cfgCache.privacy.localConversations !== false
  await writeJsonAtomic(cfgPath(), encryptConfigPlain(cfgCache))
  return cfgCache
}

export function getConfigSync(): AppConfig {
  return cfgCache || mergeConfig({})
}

// When chat history saving is off, erase the on-disk history at quit.
export function wipeConversationsIfEphemeral(): void {
  if (persist) return
  for (const p of [convoPath(), projectsPath()]) {
    try {
      unlinkSync(p)
    } catch {
      /* nothing to wipe */
    }
  }
}

async function readJsonList<T>(p: string): Promise<T[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(p, 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

// When the storage folder changes (or points at a fresh folder), the primary file is absent/empty while the
// previous list still sits under userData. Carry it over instead of starting empty and orphaning the old data.
async function readListWithFallback<T>(primary: string, fallbackName: string): Promise<T[]> {
  const list = await readJsonList<T>(primary)
  if (list.length) return list
  const fallback = path.join(app.getPath('userData'), fallbackName)
  if (path.resolve(fallback) === path.resolve(primary)) return list
  const orphaned = await readJsonList<T>(fallback)
  if (!orphaned.length) return list
  try { await fs.mkdir(path.dirname(primary), { recursive: true }); await writeJsonAtomic(primary, orphaned) } catch { /* the fallback list stays usable in memory */ }
  return orphaned
}

export async function loadConversations(): Promise<Conversation[]> {
  if (!convosCache) convosCache = await readListWithFallback<Conversation>(convoPath(), 'nimbus-conversations.json')
  return convosCache
}
/** The in-memory conversation list (kept current by every upsert, even when history-saving is off and nothing reaches disk). */
export function getConversationsSync(): Conversation[] {
  return convosCache || []
}
export async function saveConversations(list: Conversation[]): Promise<void> {
  convosCache = list
  if (persist) { await fs.mkdir(path.dirname(convoPath()), { recursive: true }); await backupFile(convoPath()); await writeJsonAtomic(convoPath(), list.filter((c) => !c.ephemeral)) }
}
export async function upsertConversation(conv: Conversation): Promise<Conversation[]> {
  const list = await loadConversations()
  const idx = list.findIndex((c) => c.id === conv.id)
  if (idx >= 0) {
    // Safety net: an empty-messages write must never clobber a stored non-empty
    // conversation (observed 2026-12-15: a stale empty in-memory conv was
    // persisted over a full transcript). Keep the stored messages.
    const stored = list[idx]
    if ((!conv.messages || conv.messages.length === 0) && stored.messages && stored.messages.length > 0) {
      conv = { ...conv, messages: stored.messages }
    }
    list[idx] = conv
  }
  else list.push(conv)
  list.sort((a, b) => b.updatedAt - a.updatedAt)
  await saveConversations(list)
  return list
}
export async function deleteConversation(id: string): Promise<Conversation[]> {
  const next = (await loadConversations()).filter((c) => c.id !== id)
  await saveConversations(next)
  return next
}
export async function clearConversations(): Promise<Conversation[]> {
  await saveConversations([])
  return []
}

export async function loadProjects(): Promise<Project[]> {
  if (!projectsCache) projectsCache = await readListWithFallback<Project>(projectsPath(), 'nimbus-projects.json')
  return projectsCache
}
async function saveProjects(list: Project[]): Promise<void> {
  projectsCache = list
  if (persist) { await fs.mkdir(path.dirname(projectsPath()), { recursive: true }); await backupFile(projectsPath()); await writeJsonAtomic(projectsPath(), list) }
}
export async function upsertProject(p: Project): Promise<Project[]> {
  const list = await loadProjects()
  const idx = list.findIndex((x) => x.id === p.id)
  if (idx >= 0) list[idx] = p
  else list.push(p)
  await saveProjects(list)
  return list
}
export async function deleteProject(id: string): Promise<Project[]> {
  const next = (await loadProjects()).filter((p) => p.id !== id)
  await saveProjects(next)
  return next
}

export { DEFAULT_CONFIG }