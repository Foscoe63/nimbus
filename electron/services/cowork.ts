// Cowork workspace service: prepare on sandboxed runs, apply back via IPC. Registry persisted in userData.
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { Conversation } from '../../shared/types'
import { loadConversations, upsertConversation } from '../store'
import { applyCowork, prepareCowork, type CoworkWorkspace } from '../agent/cowork'
import { log } from './log'

interface RegistryEntry { origCwd: string; work: string; home: string; root: string }

function registryPath(): string {
  return path.join(app.getPath('userData'), 'cowork-registry.json')
}
function loadRegistry(): Record<string, RegistryEntry> {
  try {
    const v = JSON.parse(fs.readFileSync(registryPath(), 'utf8'))
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}
function saveRegistry(reg: Record<string, RegistryEntry>): void {
  try { fs.writeFileSync(registryPath(), JSON.stringify(reg, null, 1)) } catch { /* ignore */ }
}

/** Prepare a cowork workspace for a run; returns the effective cwd + cowork root + home. */
export async function prepareForRun(sessionId: string, cwd: string): Promise<{ cwd: string; coworkDir: string; home: string } | { error: string }> {
  const prepared = await prepareCowork({ cwd, sessionId, userDataDir: app.getPath('userData') })
  if ('error' in prepared) return prepared
  const ws: CoworkWorkspace = prepared.workspace
  const reg = loadRegistry()
  reg[sessionId] = { origCwd: ws.origCwd, work: ws.work, home: ws.home, root: ws.root }
  saveRegistry(reg)
  return { cwd: ws.work, coworkDir: ws.root, home: ws.home }
}

export async function coworkApply(sessionId: string): Promise<{ applied: string[]; skipped: string[]; error?: string }> {
  const convos = await loadConversations()
  const conv = convos.find((c: Conversation) => c.id === sessionId)
  const reg = loadRegistry()[sessionId]
  const work = reg?.work || (conv?.coworkDir ? path.join(conv.coworkDir, 'work') : '')
  const origCwd = reg?.origCwd || conv?.cwd || ''
  if (!work || !origCwd) return { applied: [], skipped: [], error: 'No Cowork workspace recorded for this session. Start a sandboxed run first.' }
  const res = await applyCowork({ work, origCwd })
  if (!res.error && conv) {
    try { await upsertConversation({ ...conv, coworkApplied: true, updatedAt: Date.now() }) } catch (e) { log.warn('coworkApply mark failed', e) }
  }
  return res
}
