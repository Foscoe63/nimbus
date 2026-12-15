// Artifacts service: CRUD over <userData>/artifacts using the pure helpers in agent/artifacts.ts.
import { app } from 'electron'
import type { ArtifactInfo, ArtifactKind } from '../../shared/types'
import { createArtifact, deleteArtifact, listArtifacts, listTemplates, readTemplateHtml, templateCreateFromArtifact as createTemplateFromArtifact, templateDelete as deleteTemplate, updateArtifactMeta } from '../agent/artifacts'
import { getConfigSync } from '../store'

export function artifactsDir(): string {
  return app.getPath('userData') + '/artifacts'
}

function isDark(): boolean {
  const theme = getConfigSync().theme
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return true // system: seed dark to match the sampled reference look; templates are theme-aware by design tokens
}

export function artifactsList(): ArtifactInfo[] {
  return listArtifacts(artifactsDir())
}

export function artifactCreate(kind: ArtifactKind, title?: string, templateId?: string): ArtifactInfo {
  const templateHtml = templateId ? (readTemplateHtml(app.getPath('userData'), templateId) || undefined) : undefined
  return createArtifact(artifactsDir(), kind, { title, dark: isDark(), templateHtml })
}

export function templatesList() {
  return listTemplates(app.getPath('userData'))
}

export function templateCreateFromArtifact(artifactId: string, name: string) {
  return createTemplateFromArtifact(app.getPath('userData'), artifactId, name)
}

export function templateDelete(id: string) {
  return deleteTemplate(app.getPath('userData'), id)
}

export function artifactRename(id: string, title: string): ArtifactInfo[] {
  if (!String(title || '').trim()) throw new Error('A title is required')
  return updateArtifactMeta(artifactsDir(), id, { title: String(title).trim() })
}

export function artifactDelete(id: string): ArtifactInfo[] {
  return deleteArtifact(artifactsDir(), id)
}

export function artifactSetPinned(id: string, pinned: boolean): ArtifactInfo[] {
  return updateArtifactMeta(artifactsDir(), id, { pinned: Boolean(pinned) })
}
