// Full local backup/import + import of Claude Code CLI JSONL sessions.
import { app, BrowserWindow, dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { createHash } from 'crypto'
import type { AppConfig, Conversation, Project } from '../../shared/types'
import { getConfigSync, loadConversations, loadProjects, upsertConversation, upsertProject, saveConfig } from '../store'
import { artifactsDir, artifactsList } from './artifacts'
import { routineCreate, routineUpdate, routinesList } from './routines'
import type { RoutineInfo } from '../../shared/types'

export interface BackupArtifact {
  meta: { id: string; kind: string; title: string; createdAt: number; updatedAt: number; owner: string; pinned?: boolean; schemaVersion?: number }
  files: Record<string, string> // relative path -> base64
}
export interface BackupBundle {
  format: 'nimbus-backup'
  version: 1 | 2
  exportedAt: number
  config?: Partial<AppConfig>
  conversations: Conversation[]
  projects: Project[]
  routines?: RoutineInfo[]
  artifacts?: BackupArtifact[]
}

function strippedConfig(cfg: AppConfig): Partial<AppConfig> {
  const c = JSON.parse(JSON.stringify(cfg)) as AppConfig
  for (const p of Object.values(c.providers || {})) if (p) p.apiKey = ''
  if (c.capabilities?.googleConnectors) c.capabilities.googleConnectors.clientSecret = ''
  if (c.capabilities) {
    for (const s of c.capabilities.mcpServers || []) {
      if (s.env) for (const k of Object.keys(s.env)) if (/key|token|secret|password|auth/i.test(k)) s.env[k] = ''
      if (s.headers) for (const k of Object.keys(s.headers)) if (/auth|key|token|secret/i.test(k)) s.headers[k] = ''
    }
    c.capabilities.mcpToolPolicies = {}
  }
  c.privacy = { localConversations: true }
  return c
}

export async function exportBackup(win: BrowserWindow | null): Promise<{ saved: boolean; path?: string; error?: string }> {
  try {
    const opts: Electron.SaveDialogOptions = {
      title: 'Export Nimbus backup',
      defaultPath: path.join(app.getPath('downloads'), 'nimbus-backup-' + new Date().toISOString().slice(0, 10) + '.json'),
      filters: [{ name: 'Nimbus backup', extensions: ['json'] }]
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { saved: false }
    const convs = (await loadConversations()).filter((c) => !c.ephemeral)
    const projects = await loadProjects()
    const backupArtifacts: BackupArtifact[] = []
    let budget = 150 * 1024 * 1024
    for (const a of artifactsList()) {
      const files: Record<string, string> = {}
      const walk = (dir: string, rel: string): void => {
        let entries: fs.Dirent[] = []
        try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
        for (const e of entries) {
          if (files && Object.keys(files).length > 2000) return
          if (e.isSymbolicLink()) continue
          const abs = path.join(dir, e.name)
          const r = rel ? rel + '/' + e.name : e.name
          if (e.isDirectory()) { walk(abs, r); continue }
          if (!e.isFile()) continue
          const st = fs.statSync(abs)
          if (st.size > 25 * 1024 * 1024 || budget - st.size < 0) continue
          budget -= st.size
          files[r] = fs.readFileSync(abs).toString('base64')
        }
      }
      walk(a.dir, '')
      if (Object.keys(files).length) backupArtifacts.push({ meta: { id: a.id, kind: a.kind, title: a.title, createdAt: a.createdAt, updatedAt: a.updatedAt, owner: a.owner, pinned: a.pinned, schemaVersion: (a as { schemaVersion?: number }).schemaVersion }, files })
    }
    const bundle: BackupBundle = {
      format: 'nimbus-backup', version: 2, exportedAt: Date.now(),
      config: strippedConfig(getConfigSync()), conversations: convs, projects,
      routines: routinesList(), artifacts: backupArtifacts
    }
    fs.writeFileSync(r.filePath, JSON.stringify(bundle, null, 2), 'utf8')
    return { saved: true, path: r.filePath }
  } catch (e) { return { saved: false, error: e instanceof Error ? e.message : String(e) } }
}

export async function importBackup(win: BrowserWindow | null, mode: 'own' | 'sessions' | 'merge' = 'sessions'): Promise<{ imported: number; skipped: number; error?: string }> {
  try {
    const opts: Electron.OpenDialogOptions = { title: 'Import Nimbus backup', properties: ['openFile'], filters: [{ name: 'Nimbus backup', extensions: ['json'] }] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return { imported: 0, skipped: 0 }
    const bundle = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')) as BackupBundle
    if (bundle?.format !== 'nimbus-backup') return { imported: 0, skipped: 0, error: 'Not a Nimbus backup file.' }
    const existing = await loadConversations()
    const ids = new Set(existing.map((c) => c.id))
    let imported = 0, skipped = 0
    for (const c of bundle.conversations || []) {
      if (!c || !c.id || c.ephemeral) { skipped++; continue }
      if (mode === 'merge' || mode === 'sessions' || mode === 'own') {
        if (ids.has(c.id)) { skipped++; continue }
        await upsertConversation(c); ids.add(c.id); imported++
      }
    }
    if (mode === 'own' || mode === 'merge') {
      const have = await loadProjects()
      const pids = new Set(have.map((p) => p.id))
      for (const p of bundle.projects || []) if (p?.id && !pids.has(p.id)) { await upsertProject(p); pids.add(p.id) }
      if (mode === 'own' && bundle.config) {
        const cur = getConfigSync()
        const merged = { ...cur, ...bundle.config } as AppConfig
        // never import empty credentials over real ones
        for (const [id, p] of Object.entries(merged.providers || {})) {
          const old = cur.providers?.[id]
          if (old && (!p.apiKey || !p.baseURL)) merged.providers[id] = { ...p, apiKey: p.apiKey || old.apiKey, baseURL: p.baseURL || old.baseURL }
        }
        await saveConfig(merged)
      }
      // Import routines (by id when present, else create new) — safely ignored if the bundle is v1.
      if (Array.isArray(bundle.routines) && bundle.routines.length) {
        const haveRoutines = routinesList()
        for (const r of bundle.routines) {
          if (!r || typeof r.title !== 'string' || typeof r.instructions !== 'string' || !r.schedule) continue
          try {
            const existing = r.id ? haveRoutines.find((x) => x.id === r.id) : undefined
            if (existing) routineUpdate(existing.id, { ...r, id: existing.id, createdAt: existing.createdAt })
            else routineCreate({ title: r.title, instructions: r.instructions, schedule: r.schedule, enabled: r.enabled !== false, ...(r as any).recurring === false ? { recurring: false } as any : {} })
          } catch { /* skip invalid routine */ }
        }
      }
      // Import artifacts (files are base64). merge skips existing ids; own replaces their files.
      if (Array.isArray(bundle.artifacts) && bundle.artifacts.length) {
        const root = artifactsDir()
        const existingArtifacts = new Set(artifactsList().map((a) => a.id))
        for (const art of bundle.artifacts) {
          if (!art || !art.meta || !/^[A-Za-z0-9_.-]{1,80}$/.test(String(art.meta.id || ''))) continue
          const id = String(art.meta.id)
          if (mode === 'merge' && existingArtifacts.has(id)) continue
          const dir = path.join(root, id)
          if (!path.resolve(dir).startsWith(path.resolve(root) + path.sep)) continue
          try {
            fs.mkdirSync(dir, { recursive: true })
            for (const [rel, b64] of Object.entries(art.files || {})) {
              if (rel.includes('..') || rel.startsWith('/') || rel.includes('\\')) continue
              const target = path.resolve(dir, rel)
              if (!target.startsWith(path.resolve(dir) + path.sep)) continue
              fs.mkdirSync(path.dirname(target), { recursive: true })
              fs.writeFileSync(target, Buffer.from(String(b64 || ''), 'base64'))
            }
            if (!fs.existsSync(path.join(dir, 'artifact.json'))) {
              const now = Date.now()
              fs.writeFileSync(path.join(dir, 'artifact.json'), JSON.stringify({ id, kind: art.meta.kind || 'app', title: art.meta.title || 'Imported artifact', createdAt: art.meta.createdAt || now, updatedAt: art.meta.updatedAt || now, owner: art.meta.owner || 'you', pinned: !!art.meta.pinned }, null, 1))
            }
          } catch { /* skip unreadable artifact */ }
        }
      }
    }
    return { imported, skipped }
  } catch (e) { return { imported: 0, skipped: 0, error: e instanceof Error ? e.message : String(e) } }
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b: any) => b?.type === 'text' ? String(b.text || '') : b?.type === 'tool_use' ? '' : '').filter(Boolean).join('\n')
}

export async function importCliSessions(): Promise<{ imported: number; skipped: number }> {
  const root = path.join(os.homedir(), '.claude', 'projects')
  if (!fs.existsSync(root)) return { imported: 0, skipped: 0 }
  const existing = await loadConversations()
  const ids = new Set(existing.map((c) => c.id))
  let imported = 0, skipped = 0
  const files: string[] = []
  const walk = (d: string, depth: number): void => {
    if (depth > 4 || files.length > 250) return
    let es: fs.Dirent[] = []
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (files.length > 250) break
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (e.name.endsWith('.jsonl')) files.push(p)
    }
  }
  walk(root, 0)
  for (const file of files.sort().slice(0, 200)) {
    const id = 'cli-' + createHash('sha1').update(file).digest('hex').slice(0, 16)
    if (ids.has(id)) { skipped++; continue }
    let text = ''
    try { text = fs.readFileSync(file, 'utf8') } catch { skipped++; continue }
    const msgs: Conversation['messages'] = []
    let cwd = ''
    let title = ''
    let firstTs = 0, lastTs = 0
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let j: any; try { j = JSON.parse(line) } catch { continue }
      if (typeof j.cwd === 'string' && j.cwd) cwd = j.cwd
      const m = j.message
      if (!m || (j.type !== 'user' && j.type !== 'assistant')) continue
      const content = contentText(m.content).trim()
      if (!content) continue
      const ts = j.timestamp ? Date.parse(j.timestamp) || Date.now() : Date.now()
      if (!firstTs) firstTs = ts
      lastTs = ts
      msgs.push({ id: j.uuid || ('cli-' + msgs.length), role: j.type === 'assistant' ? 'assistant' : 'user', content, ts })
      if (!title && j.type === 'user') title = content.replace(/\s+/g, ' ').slice(0, 80)
    }
    if (!msgs.length) { skipped++; continue }
    const conv: Conversation = {
      id, title: title || 'Imported Claude Code session', providerId: '', model: '',
      messages: msgs.slice(-200), createdAt: firstTs || Date.now(), updatedAt: lastTs || Date.now(),
      mode: 'code', cwd: cwd || undefined
    }
    await upsertConversation(conv)
    ids.add(id); imported++
  }
  return { imported, skipped }
}
