// Workflow resume journal: completed agent() results keyed by sha1(label|prompt|agentType|model).
import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'

export interface JournalEntry {
  key: string
  label: string
  prompt: string
  result: string
  at: number
}

export type WorkflowJournal = Record<string, JournalEntry>

export function journalKey(label: string, prompt: string, agentType?: string, model?: string): string {
  return createHash('sha1').update([label || '', prompt || '', agentType || '', model || ''].join('|')).digest('hex')
}

export function journalPath(dir: string, runId: string): string {
  return path.join(dir, runId.replace(/[^A-Za-z0-9_-]+/g, '-') + '.json')
}

export function loadJournal(dir: string, runId: string): WorkflowJournal {
  try {
    const v = JSON.parse(fs.readFileSync(journalPath(dir, runId), 'utf8'))
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}

export function saveJournal(dir: string, runId: string, journal: WorkflowJournal): void {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const file = journalPath(dir, runId)
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(journal, null, 1))
    fs.renameSync(tmp, file)
  } catch { /* journal is best-effort */ }
}
