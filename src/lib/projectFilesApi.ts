// Renderer-side wrapper for the preload project-files API (kept additive; shared preload types are untouched).
// WIRING: electron/preload/projectFiles.ts must be spread into the preload api object (see WIRING report),
// and electron/main/ipcProjectFiles.ts registered in electron/main/ipc.ts.

function nimbus(): Record<string, any> | undefined {
  return typeof window !== 'undefined' ? ((window as any).nimbus as Record<string, any> | undefined) : undefined
}

export function hasProjectFilesApi(): boolean {
  const n = nimbus()
  return typeof n?.artifactProjectFilesRead === 'function' && typeof n?.artifactProjectFilesWrite === 'function'
}

export interface ProjectFileBundle {
  files: Record<string, string>
  error?: string
}

export async function projectFilesList(id: string): Promise<string[]> {
  try {
    const fn = nimbus()?.artifactProjectFilesList
    if (typeof fn !== 'function') return []
    const out = await fn(String(id || ''))
    return Array.isArray(out) ? out.map((x: unknown) => String(x)) : []
  } catch { return [] }
}

export async function projectFilesRead(id: string): Promise<ProjectFileBundle> {
  try {
    const fn = nimbus()?.artifactProjectFilesRead
    if (typeof fn !== 'function') return { files: {} }
    const out = await fn(String(id || ''))
    if (!out || typeof out !== 'object' || Array.isArray(out)) return { files: {} }
    const files: Record<string, string> = {}
    for (const [k, v] of Object.entries(out as Record<string, unknown>)) {
      if (typeof v === 'string') files[String(k)] = v
    }
    return { files }
  } catch (e) {
    return { files: {}, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function projectFilesWrite(id: string, files: Record<string, string>): Promise<{ ok: boolean; files: string[]; error?: string }> {
  try {
    const fn = nimbus()?.artifactProjectFilesWrite
    if (typeof fn !== 'function') return { ok: false, files: [], error: 'Project files API is unavailable.' }
    const out = await fn(String(id || ''), files)
    const written = out && Array.isArray(out.files) ? out.files.map((x: unknown) => String(x)) : Object.keys(files)
    return { ok: true, files: written }
  } catch (e) {
    return { ok: false, files: [], error: e instanceof Error ? e.message : String(e) }
  }
}

export interface PickedProjectFile { name: string; path: string; content: string }

export async function pickProjectBundleFile(): Promise<PickedProjectFile | null> {
  try {
    const fn = nimbus()?.artifactProjectFilesPick
    if (typeof fn !== 'function') return null
    const out = await fn()
    if (!out || typeof out !== 'object') return null
    const o = out as Record<string, unknown>
    if (typeof o.content !== 'string') return null
    return { name: String(o.name || 'project.json'), path: String(o.path || ''), content: o.content }
  } catch { return null }
}
