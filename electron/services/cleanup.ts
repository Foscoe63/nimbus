import { app } from 'electron'
import fs from 'fs'
import path from 'path'
export interface CleanupPreview { bytes: number; entries: Array<{ path: string; label: string; bytes: number; ageDays?: number }> }
function sizeOf(p: string, depth = 0): number {
  try {
    const st = fs.statSync(p)
    if (!st.isDirectory()) return st.size
    if (depth > 4) return 0
    let total = 0
    for (const e of fs.readdirSync(p)) total += sizeOf(path.join(p, e), depth + 1)
    return total
  } catch { return 0 }
}
export function previewCleanup(): CleanupPreview {
  const ud = app.getPath('userData'); const now = Date.now(); const entries: CleanupPreview['entries'] = []
  for (const name of ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'ShaderCache', 'logs']) {
    const p = path.join(ud, name)
    if (fs.existsSync(p)) { const bytes = sizeOf(p); if (bytes) entries.push({ path: p, label: name, bytes }) }
  }
  const tools = path.join(ud, 'tool-outputs')
  if (fs.existsSync(tools)) {
    let bytes = 0
    for (const run of fs.readdirSync(tools)) {
      const dir = path.join(tools, run)
      try {
        const st = fs.statSync(dir)
        const age = (now - st.mtimeMs) / 86400000
        if (age >= 7) bytes += sizeOf(dir)
      } catch { /* skip */ }
    }
    if (bytes) entries.push({ path: tools, label: 'Old tool output spill files (7+ days)', bytes, ageDays: 7 })
  }
  return { bytes: entries.reduce((n, e) => n + e.bytes, 0), entries }
}
export function runCleanup(): CleanupPreview {
  const preview = previewCleanup()
  for (const e of preview.entries) {
    try {
      if (e.ageDays) {
        const now = Date.now()
        for (const run of fs.readdirSync(e.path)) {
          const dir = path.join(e.path, run)
          try { if ((now - fs.statSync(dir).mtimeMs) / 86400000 >= e.ageDays) fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
      } else fs.rmSync(e.path, { recursive: true, force: true })
    } catch { /* ignore */ }
  }
  return preview
}
