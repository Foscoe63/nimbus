// Explicit workflow resume journal. Never restore receipts or incomplete executions.
import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'

export interface JournalEntry {
  key: string
  label: string
  prompt: string
  result: string
  at: number
  reason: 'stop'
}

export type WorkflowJournal = Record<string, JournalEntry>

export function journalKey(inputs: unknown): string {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex')
}

// Conservative local revision. Do not follow links or reuse a partial inventory;
// large, remote or inaccessible workspaces simply run the agent again.
export async function workspaceRevision(cwd: string): Promise<string | undefined> {
  if (!path.isAbsolute(cwd)) return
  const hash = createHash('sha256')
  const pending = [cwd]
  let remaining = 2048
  try {
    while (pending.length) {
      const file = pending.pop()!
      const stat = await fs.promises.lstat(file, { bigint: true })
      if (!stat.isFile() && !stat.isDirectory()) return
      hash.update(JSON.stringify([file, String(stat.ino), String(stat.size), String(stat.ctimeNs), String(stat.mtimeNs)]))
      if (stat.isDirectory()) {
        const entries: string[] = []
        for await (const entry of await fs.promises.opendir(file)) {
          if (--remaining < 0) return
          entries.push(path.join(file, entry.name))
        }
        pending.push(...entries.sort())
      }
    }
    return hash.digest('hex')
  } catch { return }
}

export function journalPath(dir: string, runId: string): string {
  return path.join(dir, journalKey(runId) + '.json')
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
