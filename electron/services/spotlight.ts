// Spotlight indexing + Handoff donation (CoreSpotlight / NSUserActivity) through a tiny compiled Swift helper.
// Chats are indexed as CSSearchableItems in the "app.nimbus.chat" domain; opening a result uses nimbus://chat/open?id=… .
// Handoff activity is donated for the most recently updated chat (incoming Handoff would need a native AppKit
// delegate, which Electron does not expose — donation is what other Apple devices see).
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { execFile, execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { childEnv } from '../agent/env'
import { getConfigSync, getConversationsSync } from '../store'
import { log } from './log'

export const SPOTLIGHT_SWIFT = "import Foundation\nimport CoreSpotlight\nimport UniformTypeIdentifiers\nimport AppKit\n\nlet args = CommandLine.arguments\nlet cmd = args.count > 1 ? args[1] : \"\"\n\nif cmd == \"sync\" {\n    guard args.count > 2, let data = try? Data(contentsOf: URL(fileURLWithPath: args[2])),\n          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {\n        fputs(\"bad sync payload\\n\", stderr); exit(2)\n    }\n    let idx = CSSearchableIndex.default()\n    let group = DispatchGroup()\n    var failed = false\n    if (obj[\"clear\"] as? Bool) == true {\n        group.enter()\n        idx.deleteSearchableItems(withDomainIdentifiers: [\"app.nimbus.chat\"]) { err in\n            if let e = err { fputs(\"clear: \\(e.localizedDescription)\\n\", stderr); failed = true }\n            group.leave()\n        }\n    }\n    if let remove = obj[\"remove\"] as? [String], !remove.isEmpty {\n        group.enter()\n        idx.deleteSearchableItems(withIdentifiers: remove) { err in\n            if let e = err { fputs(\"remove: \\(e.localizedDescription)\\n\", stderr); failed = true }\n            group.leave()\n        }\n    }\n    var items: [CSSearchableItem] = []\n    for it in (obj[\"items\"] as? [[String: Any]]) ?? [] {\n        let a = CSSearchableItemAttributeSet(contentType: .text)\n        a.title = it[\"title\"] as? String ?? \"Chat\"\n        a.contentDescription = String(((it[\"text\"] as? String) ?? \"\").prefix(800))\n        a.keywords = [\"Nimbus\", \"chat\"]\n        if let u = it[\"url\"] as? String { a.contentURL = URL(string: u) }\n        items.append(CSSearchableItem(uniqueIdentifier: it[\"id\"] as? String ?? UUID().uuidString, domainIdentifier: \"app.nimbus.chat\", attributeSet: a))\n    }\n    if !items.isEmpty {\n        group.enter()\n        idx.indexSearchableItems(items) { err in\n            if let e = err { fputs(\"index: \\(e.localizedDescription)\\n\", stderr); failed = true }\n            group.leave()\n        }\n    }\n    _ = group.wait(timeout: .now() + 12)\n    if failed { exit(3) }\n    print(\"OK \\(items.count)\")\n    exit(0)\n}\n\nif cmd == \"donate\" && args.count > 3 {\n    let app = NSApplication.shared\n    app.setActivationPolicy(.prohibited)\n    let a = NSUserActivity(activityType: \"app.nimbus.chat.session\")\n    a.title = args[3]\n    a.userInfo = [\"url\": args[2], \"title\": args[3]]\n    a.isEligibleForHandoff = true\n    a.becomeCurrent()\n    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exit(0) }\n    app.run()\n}\n\nfputs(\"usage: nimbus-spotlight sync <payload.json> | donate <url> <title>\\n\", stderr)\nexit(2)\n"

export interface SpotlightStatus {
  enabled: boolean
  indexed: number
  lastSync: number
  error?: string
}

let status: SpotlightStatus = { enabled: false, indexed: 0, lastSync: 0 }
let timer: ReturnType<typeof setTimeout> | null = null
let syncing = false

function helpersDir(): string {
  return path.join(app.getPath('userData'), 'helpers')
}

function stateFile(): string {
  return path.join(helpersDir(), 'spotlight-state.json')
}

function helperBin(): string {
  return path.join(helpersDir(), 'nimbus-spotlight')
}

function ensureHelper(): string {
  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const bundled = resPath ? path.join(resPath, 'helpers', 'nimbus-spotlight') : ''
  if (bundled && fs.existsSync(bundled)) return bundled
  const dir = helpersDir()
  fs.mkdirSync(dir, { recursive: true })
  const bin = helperBin()
  const src = path.join(dir, 'nimbus-spotlight.swift')
  const hashFile = path.join(dir, 'nimbus-spotlight.hash')
  const hash = createHash('sha256').update(SPOTLIGHT_SWIFT).digest('hex').slice(0, 16)
  let cached = ''
  try { cached = fs.readFileSync(hashFile, 'utf8').trim() } catch { /* none */ }
  if (cached !== hash || !fs.existsSync(bin)) {
    fs.writeFileSync(src, SPOTLIGHT_SWIFT, 'utf8')
    execFileSync('swiftc', ['-O', '-o', bin, src], { env: childEnv(), timeout: 300000, stdio: 'pipe' })
    try { fs.writeFileSync(hashFile, hash) } catch { /* ignore */ }
    try { fs.chmodSync(bin, 0o755) } catch { /* ignore */ }
  }
  return bin
}

function readPrevIds(): string[] {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as { ids?: unknown }
    return Array.isArray(s.ids) ? s.ids.map(String) : []
  } catch { return [] }
}

function writePrevIds(ids: string[]): void {
  try { fs.writeFileSync(stateFile(), JSON.stringify({ ids }), 'utf8') } catch { /* ignore */ }
}

export function getSpotlightStatus(): SpotlightStatus {
  return { ...status }
}

export function spotlightStatus(): SpotlightStatus {
  return getSpotlightStatus()
}

function messageText(conv: { messages?: { role: string; content: string }[] }): string {
  try {
    return (conv.messages || []).filter((m) => m && typeof m.content === 'string' && m.content.trim()).map((m) => m.content.trim()).join('\n').slice(0, 1400)
  } catch { return '' }
}

/** Push the current conversation list to Spotlight. Safe to call often; debounced via scheduleSpotlightSync(). */
export async function syncSpotlight(): Promise<SpotlightStatus> {
  if (syncing) return getSpotlightStatus()
  syncing = true
  try {
    const enabled = Boolean(getConfigSync().desktop.spotlightIndexing)
    const prev = readPrevIds()
    if (!enabled) {
      if (prev.length) {
        try {
          const helper = ensureHelper()
          const payload = path.join(helpersDir(), 'spotlight-payload.json')
          fs.writeFileSync(payload, JSON.stringify({ clear: true, remove: [], items: [] }), 'utf8')
          execFileSync(helper, ['sync', payload], { env: childEnv(), timeout: 15000, stdio: 'pipe' })
          writePrevIds([])
        } catch (e) { log.warn('spotlight clear failed', e instanceof Error ? e.message : e) }
      }
      status = { enabled: false, indexed: 0, lastSync: Date.now() }
      return getSpotlightStatus()
    }
    const convs = getConversationsSync().filter((c) => !c.ephemeral && Array.isArray(c.messages) && c.messages.length > 0)
    const items = convs.map((c) => ({
      id: 'chat-' + c.id,
      title: c.title || 'Untitled chat',
      text: messageText(c as { messages?: { role: string; content: string }[] }),
      url: 'nimbus://chat/open?id=' + encodeURIComponent(c.id)
    }))
    const ids = items.map((i) => i.id)
    const remove = prev.filter((id) => !ids.includes(id))
    let err: string | undefined
    try {
      const helper = ensureHelper()
      const payload = path.join(helpersDir(), 'spotlight-payload.json')
      fs.writeFileSync(payload, JSON.stringify({ clear: false, remove, items }), 'utf8')
      execFileSync(helper, ['sync', payload], { env: childEnv(), timeout: 15000, stdio: 'pipe' })
      writePrevIds(ids)
    } catch (e) {
      err = e instanceof Error ? e.message : String(e)
      log.warn('spotlight sync failed', err)
    }
    // Donate the latest chat as the current Handoff activity (best effort, never blocks the sync).
    const latest = convs.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
    if (latest) {
      try {
        execFile(helperBin(), ['donate', 'nimbus://chat/open?id=' + encodeURIComponent(latest.id), latest.title || 'Chat'], { env: childEnv(), timeout: 3000 }, () => { /* ignore */ })
      } catch { /* ignore */ }
    }
    status = { enabled: true, indexed: err ? 0 : ids.length, lastSync: Date.now(), error: err }
    return getSpotlightStatus()
  } finally {
    syncing = false
  }
}

/** Debounced sync: called after conversation writes and config changes. */
export function scheduleSpotlightSync(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => { timer = null; void syncSpotlight().catch((e) => log.warn('spotlight sync error', e)) }, 2000)
}

export async function syncSpotlightNow(): Promise<SpotlightStatus> {
  if (timer) { clearTimeout(timer); timer = null }
  return await syncSpotlight()
}
