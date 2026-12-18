import fs from 'fs'
import os from 'os'
import path from 'path'
export interface OutputStyleInfo { id: string; name: string; description: string; custom: boolean }
export function listOutputStyles(): OutputStyleInfo[] {
  const builtin: OutputStyleInfo[] = [
    { id: 'default', name: 'Default', description: 'Balanced replies', custom: false },
    { id: 'concise', name: 'Concise', description: 'Very short replies, no preamble', custom: false },
    { id: 'explanatory', name: 'Explanatory', description: 'Explain choices while working', custom: false },
    { id: 'learning', name: 'Learning', description: 'Teach as you go', custom: false }
  ]
  const dir = path.join(os.homedir(), '.nimbus', 'output-styles')
  let names: string[] = []
  try { names = fs.readdirSync(dir).filter((f) => /\.(md|txt)$/i.test(f)) } catch { /* none */ }
  for (const f of names.sort()) {
    const id = f.replace(/\.(md|txt)$/i, '')
    let desc = ''
    try { desc = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^#.*\n/, '').replace(/\s+/g, ' ').trim().slice(0, 100) } catch { /* ignore */ }
    builtin.push({ id, name: id.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), description: desc || 'Custom output style', custom: true })
  }
  return builtin
}
