import { AppWindow, BarChart3, Code2, FileText, Globe, Palette, Presentation, Shapes, Table, TerminalSquare, type LucideIcon } from 'lucide-react'
import type { MenuItem } from '../common'
import type { ArtifactKind, ArtifactTemplateInfo } from '../../lib/types'

export interface ArtifactKindMeta {
  label: string
  icon: LucideIcon
  /** Card gradient (creation cards). */
  gradient: string
  /** Small icon tint (sidebar rows, list tiles). */
  tint: string
  beta?: boolean
}

export const ARTIFACT_KIND_META: Record<ArtifactKind, ArtifactKindMeta> = {
  slides: { label: 'Slides', icon: Presentation, gradient: 'linear-gradient(140deg, #e8835a, #d94f2b)', tint: '#e0704f' },
  design: { label: 'Design', icon: Palette, gradient: 'linear-gradient(140deg, #a78bfa, #7c3aed)', tint: '#a78bfa' },
  'design-code': { label: 'Design in codebase', icon: Code2, gradient: 'linear-gradient(140deg, #475569, #1e293b)', tint: '#94a3b8' },
  'design-system': { label: 'Design System', icon: Palette, gradient: 'linear-gradient(140deg, #c084fc, #8b5cf6)', tint: '#c084fc' },
  whiteboard: { label: 'Whiteboard', icon: Shapes, gradient: 'linear-gradient(140deg, #f472b6, #d946ef)', tint: '#f472b6', beta: true },
  app: { label: 'App', icon: AppWindow, gradient: 'linear-gradient(140deg, #38bdf8, #2563eb)', tint: '#38bdf8' },
  website: { label: 'Website', icon: Globe, gradient: 'linear-gradient(140deg, #34d399, #0d9488)', tint: '#34d399' },
  doc: { label: 'Doc', icon: FileText, gradient: 'linear-gradient(140deg, #fbbf24, #f59e0b)', tint: '#fbbf24' },
  sheet: { label: 'Sheet', icon: Table, gradient: 'linear-gradient(140deg, #4ade80, #16a34a)', tint: '#4ade80', beta: true },
  data: { label: 'Data', icon: BarChart3, gradient: 'linear-gradient(140deg, #818cf8, #4f46e5)', tint: '#818cf8' },
  tool: { label: 'Tool', icon: TerminalSquare, gradient: 'linear-gradient(140deg, #64748b, #334155)', tint: '#94a3b8' }
}

/** Cards shown under "Make something new", in order. */
export const ARTIFACT_CREATE_ORDER: ArtifactKind[] = [
  'slides', 'design', 'design-code', 'design-system', 'whiteboard',
  'app', 'website', 'tool', 'doc', 'sheet', 'data'
]

/** Custom (user-saved) templates for a kind — built-ins are not offered as a choice. */
export function customTemplatesForKind(kind: ArtifactKind, templates: ArtifactTemplateInfo[]): ArtifactTemplateInfo[] {
  return templates.filter((t) => t.kind === kind && !t.builtin)
}

/** Menu items to create from a template: the default plus any custom templates for the kind. */
export function templatePickerItems(
  kind: ArtifactKind,
  templates: ArtifactTemplateInfo[],
  onPick: (kind: ArtifactKind, templateId?: string) => void
): MenuItem[] {
  const meta = ARTIFACT_KIND_META[kind]
  return [
    { id: 'tpl-default-' + kind, label: meta.label + ' (default template)', onSelect: () => onPick(kind) },
    ...customTemplatesForKind(kind, templates).map((t) => ({
      id: 'tpl-' + t.id,
      label: t.name,
      onSelect: () => onPick(kind, t.id)
    }))
  ]
}

/** A Create-menu entry for an artifact kind; opens a template submenu when custom templates exist. */
export function artifactCreateMenuItem(
  kind: ArtifactKind,
  templates: ArtifactTemplateInfo[],
  onPick: (kind: ArtifactKind, templateId?: string) => void
): MenuItem {
  const meta = ARTIFACT_KIND_META[kind]
  const Icon = meta.icon
  const base = { id: 'create-' + kind, label: meta.label, icon: <Icon size={16} />, badge: meta.beta ? <span className="nb-badge nb-badge-sm">Beta</span> : undefined }
  if (customTemplatesForKind(kind, templates).length) {
    return { ...base, submenu: templatePickerItems(kind, templates, onPick) }
  }
  return { ...base, onSelect: () => onPick(kind) }
}