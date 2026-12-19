// Local renderer wrappers around the preload artifact-libs API. The shared
// src/types/preload.d.ts is intentionally left untouched (wiring stays additive).
export interface ArtifactLibsInfo {
  available: boolean
  root: string
  scheme: string
  version: number
  manifestSchema: number
  versions: Record<string, string>
  totalBytes: number
  assetCount: number
  fonts: string[]
  libs: Record<string, { name: string; global: string; path: string; url: string; version?: string; cssUrl?: string }>
  urls: Record<string, string>
}

export interface ArtifactStandaloneExport { id: string; title: string; html: string }

function nimbus(): Record<string, any> | undefined {
  return typeof window !== 'undefined' ? ((window as any).nimbus as Record<string, any> | undefined) : undefined
}

export function hasArtifactPreviewProtocol(): boolean {
  return typeof (nimbus()?.artifactPreviewRegister) === 'function'
}

export function hasArtifactStandaloneExport(): boolean {
  return typeof (nimbus()?.artifactExportStandalone) === 'function' || typeof (nimbus()?.artifactStandaloneHtml) === 'function'
}

export async function artifactLibsInfo(): Promise<ArtifactLibsInfo | null> {
  try {
    const fn = nimbus()?.artifactLibsInfo
    if (typeof fn !== 'function') return null
    return (await fn()) as ArtifactLibsInfo
  } catch { return null }
}

export async function artifactPreviewRegister(input: { html: string; baseDir?: string; title?: string }): Promise<string | null> {
  try {
    const fn = nimbus()?.artifactPreviewRegister
    if (typeof fn !== 'function') return null
    const url = await fn(input)
    return typeof url === 'string' && url ? url : null
  } catch { return null }
}

export async function artifactExportStandalone(id: string): Promise<ArtifactStandaloneExport | null> {
  try {
    const fn = nimbus()?.artifactExportStandalone
    if (typeof fn !== 'function') return null
    return (await fn(id)) as ArtifactStandaloneExport
  } catch { return null }
}

export async function artifactStandaloneFromHtml(html: string): Promise<string | null> {
  try {
    const fn = nimbus()?.artifactStandaloneHtml
    if (typeof fn !== 'function') return null
    const out = await fn(html)
    return typeof out === 'string' && out ? out : null
  } catch { return null }
}
