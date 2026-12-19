// Path-independent per-session conversation storage (no electron imports, unit-testable).
// Layout inside a data directory:
//   conversations/<safeId>.json      one Conversation per file (atomic writes)
//   conversations-index.json         lightweight metadata + legacy-migration marker
// Legacy monolithic file (default dir/nimbus-conversations.json) is imported once and left untouched (+ .bak).
import { promises as fs, readFileSync, readdirSync, rmSync, unlinkSync } from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import type { Conversation } from '../../shared/types'

export interface ConvIndexEntry {
  id: string
  title: string
  updatedAt: number
  createdAt?: number
  messageCount?: number
  file: string
}

export interface ConvIndex {
  version: 1
  migrated: boolean
  updatedAt: number
  conversations: ConvIndexEntry[]
}

export interface ConvFilesOptions {
  dir: string
  /** Legacy file in another directory (e.g. old userData when a custom storage folder is active). */
  fallbackLegacyPath?: string
}

export interface ConvWriteOpts {
  write?: boolean
}

let tmpSeq = 0
async function writeJsonAtomic(file: string, value: unknown, pretty = false): Promise<void> {
  const tmp = file + '.tmp-' + process.pid + '-' + (++tmpSeq)
  try {
    await fs.writeFile(tmp, pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value), 'utf8')
    await fs.rename(tmp, file)
  } catch (e) {
    try { await fs.unlink(tmp) } catch { /* ignore */ }
    throw e
  }
}

async function backupFile(file: string): Promise<void> {
  try { await fs.copyFile(file, file + '.bak') } catch { /* no previous file yet */ }
}

/** Deterministic, filesystem-safe file stem for a conversation id (collision-resistant via hash for odd ids). */
export function safeConvId(id: string): string {
  const s = String(id || '')
  if (/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}$/.test(s) && s !== '.' && s !== '..') return s
  const base = s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 40) || 'conv'
  const hash = createHash('sha1').update(s).digest('hex').slice(0, 12)
  return base + '-' + hash
}

export function sortConversations(list: Conversation[]): Conversation[] {
  return [...list].sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0))
}

function normalizeConversation(raw: unknown): Conversation | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  const conv = r as unknown as Conversation
  if (!Array.isArray(conv.messages)) conv.messages = []
  if (typeof conv.title !== 'string') conv.title = ''
  if (typeof conv.updatedAt !== 'number') conv.updatedAt = Number(conv.updatedAt) || 0
  if (typeof conv.createdAt !== 'number') conv.createdAt = Number(conv.createdAt) || conv.updatedAt
  return conv
}

function parseConversation(text: string): Conversation | null {
  try { return normalizeConversation(JSON.parse(text)) } catch { return null }
}

/** Sync fallback read (used by synchronous callers such as mods): per-session file, index entry, then legacy file. */
export function readConversationSyncFromDisk(dir: string, id: string): Conversation | null {
  const convDir = path.join(dir, 'conversations')
  let direct: Conversation | null = null
  try { direct = parseConversation(readFileSync(path.join(convDir, safeConvId(id) + '.json'), 'utf8')) } catch { /* not on disk */ }
  if (direct) return direct
  try {
    const idx = JSON.parse(readFileSync(path.join(dir, 'conversations-index.json'), 'utf8')) as Partial<ConvIndex>
    const entry = Array.isArray(idx?.conversations) ? idx.conversations.find((e) => e && e.id === id) : undefined
    if (entry && typeof entry.file === 'string' && path.basename(entry.file) === entry.file) {
      const c = parseConversation(readFileSync(path.join(convDir, entry.file), 'utf8'))
      if (c) return c
    }
  } catch { /* ignore */ }
  try {
    const legacy = JSON.parse(readFileSync(path.join(dir, 'nimbus-conversations.json'), 'utf8'))
    if (Array.isArray(legacy)) {
      const c = normalizeConversation(legacy.find((x) => x && x.id === id))
      if (c) return c
    }
  } catch { /* ignore */ }
  return null
}

/** Synchronously delete all conversation storage (session files, index, legacy file) for ephemeral mode / reset. */
export function wipeConversationFilesSync(dir: string): void {
  try { rmSync(path.join(dir, 'conversations'), { recursive: true, force: true }) } catch { /* ignore */ }
  for (const name of ['conversations-index.json', 'nimbus-conversations.json', 'nimbus-conversations.json.bak']) {
    try { unlinkSync(path.join(dir, name)) } catch { /* ignore */ }
  }
}

export function countConversationFilesSync(dir: string): number {
  let n = 0
  try {
    for (const e of readdirSync(path.join(dir, 'conversations'), { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.json')) n++
    }
  } catch { /* none */ }
  return n
}

export class ConversationFiles {
  private dir: string
  private convDir: string
  private indexPath: string
  private legacyPath: string
  private fallbackLegacyPath?: string
  private cache: Conversation[] | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private migrated: boolean | null = null

  constructor(opts: ConvFilesOptions) {
    this.dir = opts.dir
    this.convDir = path.join(opts.dir, 'conversations')
    this.indexPath = path.join(opts.dir, 'conversations-index.json')
    this.legacyPath = path.join(opts.dir, 'nimbus-conversations.json')
    this.fallbackLegacyPath = opts.fallbackLegacyPath
  }

  /** In-memory list without touching disk (null before the first load). */
  peek(): Conversation[] | null { return this.cache }
  /** Seed the in-memory cache (used when the storage folder changes mid-run, preserving old behaviour). */
  seed(list: Conversation[] | null): void { if (list) this.cache = list }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  load(opts?: ConvWriteOpts): Promise<Conversation[]> {
    return this.enqueue(() => this.loadUnlocked(opts))
  }

  saveAll(list: Conversation[], opts?: ConvWriteOpts): Promise<void> {
    return this.enqueue(async () => {
      // Snapshot synchronously so getConversationsSync sees the new list right after saveConversations updates cache.
      this.cache = Array.isArray(list) ? list : []
      const write = opts?.write ?? true
      if (!write) return
      await this.saveAllUnlocked(this.cache)
    })
  }

  upsert(conv: Conversation, opts?: ConvWriteOpts): Promise<Conversation[]> {
    return this.enqueue(async () => {
      const write = opts?.write ?? true
      const list = await this.loadUnlocked({ write })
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
      } else {
        list.push(conv)
      }
      const sorted = sortConversations(list)
      this.cache = sorted
      if (write) {
        if (conv.ephemeral) {
          try { await fs.unlink(this.sessionFile(conv.id)) } catch { /* not on disk */ }
        } else {
          await this.writeSession(conv)
        }
        await this.writeIndex(sorted)
      }
      return sorted
    })
  }

  remove(id: string, opts?: ConvWriteOpts): Promise<Conversation[]> {
    return this.enqueue(async () => {
      const write = opts?.write ?? true
      const list = await this.loadUnlocked({ write })
      const next = list.filter((c) => c.id !== id)
      this.cache = next
      if (write) {
        try { await fs.unlink(this.sessionFile(id)) } catch { /* already gone */ }
        await this.writeIndex(next)
      }
      return next
    })
  }

  clear(opts?: ConvWriteOpts): Promise<Conversation[]> {
    return this.enqueue(async () => {
      const write = opts?.write ?? true
      this.cache = []
      if (write) {
        for (const name of await this.listSessionFileNames()) {
          try { await fs.unlink(path.join(this.convDir, name)) } catch { /* ignore */ }
        }
        await this.writeIndex([])
      }
      return []
    })
  }

  // ---------------------------------------------------------------- internals (already inside the queue)

  private sessionFile(id: string): string {
    return path.join(this.convDir, safeConvId(id) + '.json')
  }

  private async writeSession(conv: Conversation): Promise<void> {
    await fs.mkdir(this.convDir, { recursive: true })
    await writeJsonAtomic(this.sessionFile(conv.id), conv, false)
  }

  private async listSessionFileNames(): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.convDir, { withFileTypes: true })
      return entries.filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.')).map((e) => e.name)
    } catch { return [] }
  }

  private async readIndex(): Promise<ConvIndex | null> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.indexPath, 'utf8')) as Partial<ConvIndex>
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.conversations)) return null
      return {
        version: 1,
        migrated: Boolean(parsed.migrated),
        updatedAt: Number(parsed.updatedAt) || 0,
        conversations: parsed.conversations.filter((e): e is ConvIndexEntry => Boolean(e && typeof e.id === 'string'))
      }
    } catch { return null }
  }

  private async readSessionFile(file: string): Promise<Conversation | null> {
    try { return parseConversation(await fs.readFile(file, 'utf8')) } catch { return null }
  }

  private async readLegacyFile(file: string): Promise<{ ok: boolean; list: Conversation[] }> {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!Array.isArray(parsed)) return { ok: false, list: [] }
      const list: Conversation[] = []
      for (const raw of parsed) { const c = normalizeConversation(raw); if (c) list.push(c) }
      return { ok: true, list }
    } catch { return { ok: false, list: [] } }
  }

  private async legacySource(): Promise<string | null> {
    const has = async (p: string): Promise<boolean> => { try { await fs.access(p); return true } catch { return false } }
    if (await has(this.legacyPath)) return this.legacyPath
    if (this.fallbackLegacyPath && path.resolve(this.fallbackLegacyPath) !== path.resolve(this.legacyPath) && await has(this.fallbackLegacyPath)) return this.fallbackLegacyPath
    return null
  }

  private entryFile(e: ConvIndexEntry): string {
    if (typeof e.file === 'string' && e.file && path.basename(e.file) === e.file && !e.file.startsWith('.')) return path.join(this.convDir, e.file)
    return this.sessionFile(e.id)
  }

  private indexFromList(list: Conversation[], migrated: boolean): ConvIndex {
    const entries: ConvIndexEntry[] = []
    for (const c of sortConversations(list)) {
      if (!c || typeof c.id !== 'string' || c.ephemeral) continue
      entries.push({
        id: c.id,
        title: c.title || '',
        updatedAt: Number(c.updatedAt) || 0,
        createdAt: typeof c.createdAt === 'number' ? c.createdAt : undefined,
        messageCount: Array.isArray(c.messages) ? c.messages.length : 0,
        file: safeConvId(c.id) + '.json'
      })
    }
    return { version: 1, migrated, updatedAt: Date.now(), conversations: entries }
  }

  private async writeIndex(list: Conversation[]): Promise<void> {
    let migrated = this.migrated
    if (migrated === null) {
      const prev = await this.readIndex()
      migrated = prev ? prev.migrated : false
    }
    this.migrated = migrated
    await fs.mkdir(this.dir, { recursive: true })
    await writeJsonAtomic(this.indexPath, this.indexFromList(list, migrated), true)
  }

  private async saveAllUnlocked(list: Conversation[]): Promise<void> {
    await fs.mkdir(this.convDir, { recursive: true })
    const nonEphemeral = list.filter((c) => c && typeof c.id === 'string' && c.id && !c.ephemeral)
    const keep = new Set(nonEphemeral.map((c) => safeConvId(c.id) + '.json'))
    for (const name of await this.listSessionFileNames()) {
      if (!keep.has(name)) { try { await fs.unlink(path.join(this.convDir, name)) } catch { /* ignore */ } }
    }
    for (const c of nonEphemeral) await this.writeSession(c)
    await this.writeIndex(list)
  }

  private async loadUnlocked(opts?: ConvWriteOpts): Promise<Conversation[]> {
    if (this.cache) return this.cache
    const write = opts?.write ?? true
    const sessions = new Map<string, Conversation>()
    const memoryOnly: Conversation[] = []
    const index = await this.readIndex()
    let needIndexWrite = false

    if (index) {
      this.migrated = index.migrated
      const referenced = new Set<string>()
      for (const e of index.conversations) {
        const file = this.entryFile(e)
        referenced.add(path.basename(file))
        const conv = await this.readSessionFile(file)
        if (conv) sessions.set(conv.id, conv)
        else needIndexWrite = true // missing or corrupt session: drop it from the index
      }
      // Recover orphan session files left by a crash or a stale index.
      for (const name of await this.listSessionFileNames()) {
        if (referenced.has(name)) continue
        const conv = await this.readSessionFile(path.join(this.convDir, name))
        if (conv && !sessions.has(conv.id)) { sessions.set(conv.id, conv); needIndexWrite = true }
      }
    } else {
      // Missing or corrupt index: rebuild from per-session files if any exist.
      const names = await this.listSessionFileNames()
      for (const name of names) {
        const conv = await this.readSessionFile(path.join(this.convDir, name))
        if (conv && !sessions.has(conv.id)) sessions.set(conv.id, conv)
      }
      if (names.length) { needIndexWrite = true; this.migrated = true }
    }

    // One-time import of the legacy monolithic file when no per-session data has been migrated yet.
    if (sessions.size === 0 && !(index && index.migrated)) {
      const legacyPath = await this.legacySource()
      if (legacyPath) {
        if (write) await backupFile(legacyPath)
        const legacy = await this.readLegacyFile(legacyPath)
        for (const c of legacy.list) {
          if (c.ephemeral) { memoryOnly.push(c); continue }
          sessions.set(c.id, c)
          if (write) await this.writeSession(c)
        }
        this.migrated = true
        needIndexWrite = true
      }
    }

    if (index && !index.migrated && sessions.size > 0) { this.migrated = true; needIndexWrite = true }

    const result = sortConversations([...sessions.values(), ...memoryOnly])
    this.cache = result
    if (needIndexWrite && write && (sessions.size > 0 || this.migrated || index)) {
      await fs.mkdir(this.dir, { recursive: true })
      await writeJsonAtomic(this.indexPath, this.indexFromList(result, this.migrated === true), true)
    }
    return result
  }
}
