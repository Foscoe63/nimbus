// Re-read only changed directories/files. Never cache eligibility.
import fs from 'fs'

export function byRevision<T>(read: (file: string) => T): (file: string) => T {
  const cache = new Map<string, { revision: string; value: T }>()
  return (file) => {
    const st = fs.statSync(file, { bigint: true })
    const revision = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':')
    const hit = cache.get(file)
    if (hit?.revision === revision) return hit.value
    const value = read(file)
    if (cache.size >= 4096) cache.delete(cache.keys().next().value!)
    cache.set(file, { revision, value })
    return value
  }
}

export const directoryEntries = byRevision((dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
