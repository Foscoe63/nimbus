import { app } from 'electron'
import { promises as fs, readFileSync, unlinkSync } from 'fs'
import path from 'path'
import { DEFAULT_CONFIG, mergeConfig } from '../shared/defaults'
import type { AppConfig, Conversation, Project, ProviderConfig } from '../shared/types'

export type { AppConfig, Conversation, Project, ProviderConfig }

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
    cfgCache = mergeConfig(JSON.parse(await fs.readFile(cfgPath(), 'utf8')))
  } catch {
    cfgCache = mergeConfig({})
  }
  persist = cfgCache.privacy.localConversations !== false
  return cfgCache
}

// Synchronous read used before app 'ready' (hardware acceleration must be decided early).
export function readConfigSync(): AppConfig | null {
  try {
    return mergeConfig(JSON.parse(readFileSync(cfgPath(), 'utf8')))
  } catch {
    return null
  }
}

export async function saveConfig(next: AppConfig): Promise<AppConfig> {
  cfgCache = mergeConfig(next)
  persist = cfgCache.privacy.localConversations !== false
  await fs.writeFile(cfgPath(), JSON.stringify(cfgCache, null, 2), 'utf8')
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

export async function loadConversations(): Promise<Conversation[]> {
  if (!convosCache) convosCache = await readJsonList<Conversation>(convoPath())
  return convosCache
}
/** The in-memory conversation list (kept current by every upsert, even when history-saving is off and nothing reaches disk). */
export function getConversationsSync(): Conversation[] {
  return convosCache || []
}
export async function saveConversations(list: Conversation[]): Promise<void> {
  convosCache = list
  if (persist) await fs.writeFile(convoPath(), JSON.stringify(list, null, 2), 'utf8')
}
export async function upsertConversation(conv: Conversation): Promise<Conversation[]> {
  const list = await loadConversations()
  const idx = list.findIndex((c) => c.id === conv.id)
  if (idx >= 0) list[idx] = conv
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
  if (!projectsCache) projectsCache = await readJsonList<Project>(projectsPath())
  return projectsCache
}
async function saveProjects(list: Project[]): Promise<void> {
  projectsCache = list
  if (persist) await fs.writeFile(projectsPath(), JSON.stringify(list, null, 2), 'utf8')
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