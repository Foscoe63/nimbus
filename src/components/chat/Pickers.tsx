import { ChevronDown, Folder, FolderPlus, Plus } from 'lucide-react'
import { CollapsibleModelPicker, Menu, type MenuItem, type Placement } from '../common'
import type { AppConfig, Effort, PermissionMode, Project } from '../../lib/types'
import { PROVIDERS_INFO, providerEnabled } from '../../lib/providers'
import { capitalize, shortModel } from './util'

export const EFFORTS: Effort[] = ['low', 'medium', 'high']

export interface ModelPickerProps {
  config: AppConfig
  models: Record<string, string[]>
  providerId: string
  model: string
  effort: Effort
  loading?: boolean
  placement?: Placement
  onPick(providerId: string, model: string): void
  onEffort(e: Effort): void
  onLoadModels(): void
  onManageProviders(): void
}

/** `Model Effort` button; popover lists models grouped by (collapsible) provider, with Effort + load/manage actions. */
export function ModelPicker(p: ModelPickerProps) {
  const groups = PROVIDERS_INFO.filter((prov) => providerEnabled(p.config, prov.id) || prov.id === p.providerId).map((prov) => {
    const list = (p.models[prov.id] || []).slice()
    if (prov.id === p.providerId && p.model && !list.includes(p.model)) list.unshift(p.model)
    return { id: prov.id, label: prov.name, models: list.map((m) => shortModel(m)), raw: list }
  }).filter((g) => g.models.length || g.id === p.providerId)
  // CollapsibleModelPicker returns the (shortened) label it displays; map back on pick.
  const byShort = new Map<string, { providerId: string; model: string }>()
  for (const g of groups) g.raw.forEach((m, i) => byShort.set(g.id + '::' + g.models[i], { providerId: g.id, model: m }))
  return (
    <CollapsibleModelPicker
      placement={p.placement || 'bottom-end'}
      triggerClassName="cm-pill cm-model"
      triggerTitle="Model and effort"
      triggerContent={(
        <>
          <span className="cm-model-name">{shortModel(p.model) || 'Choose model'}</span>
          <span className="cm-model-effort">{capitalize(p.effort)}</span>
        </>
      )}
      groups={groups.map((g) => ({ id: g.id, label: g.label, models: g.models }))}
      selectedProviderId={p.providerId}
      selectedModel={shortModel(p.model)}
      effort={p.effort}
      onPick={(pid, short) => { const hit = byShort.get(pid + '::' + short); if (hit) p.onPick(hit.providerId, hit.model) }}
      onEffort={p.onEffort}
      onLoadModels={p.onLoadModels}
      loading={p.loading}
      onManageProviders={p.onManageProviders}
      minWidth={240}
      searchPlaceholder="Search models"
    />
  )
}

export function PermissionPicker({ value, onChange, placement = 'bottom-end' }: { value: PermissionMode; onChange(v: PermissionMode): void; placement?: Placement }) {
  return (
    <Menu
      title="Permission mode"
      placement={placement}
      width={288}
      items={[
        {
          id: 'manual',
          label: 'Manual',
          description: 'Nimbus asks before using new tools or opening new sites.',
          checked: value === 'manual',
          onSelect: () => onChange('manual')
        },
        {
          id: 'auto',
          label: 'Auto',
          description: 'Nimbus runs on its own and pauses to ask if anything looks unsafe.',
          checked: value === 'auto',
          onSelect: () => onChange('auto')
        }
      ]}
      trigger={(t) => (
        <button type="button" className="cm-pill cm-perm" {...t} title="Permission mode">
          {value === 'auto' ? 'Auto' : 'Manual'}
        </button>
      )}
    />
  )
}

export function ProjectPicker({
  projects,
  selectedId,
  onSelect,
  onNewProject,
  onAddFolder,
  placement = 'bottom-start'
}: {
  projects: Project[]
  selectedId: string | null
  onSelect(id: string | null): void
  onNewProject(): void
  onAddFolder(): void
  placement?: Placement
}) {
  const sel = projects.find((x) => x.id === selectedId)
  const items: MenuItem[] = projects.map((pr) => ({
    id: pr.id,
    label: pr.name,
    icon: <Folder size={16} />,
    checked: pr.id === selectedId,
    onSelect: () => onSelect(pr.id === selectedId ? null : pr.id)
  }))
  if (!projects.length) items.push({ id: 'empty', type: 'custom', render: () => <div className="nb-menu-empty">No projects yet.</div> })
  items.push({ id: 'sep', type: 'separator' })
  items.push({ id: 'new', label: 'New project', icon: <Plus size={16} />, alwaysShow: true, onSelect: onNewProject })
  items.push({ id: 'folder', label: 'Add folder', icon: <FolderPlus size={16} />, alwaysShow: true, onSelect: onAddFolder })
  return (
    <Menu
      placement={placement}
      searchable
      searchPlaceholder="Search projects"
      emptyText="No projects yet."
      minWidth={246}
      items={items}
      trigger={(t) => (
        <button type="button" className="cm-pill cm-project" {...t}>
          {sel ? <Folder size={14} /> : null}
          <span className="nb-truncate">{sel ? sel.name : 'Project or folder'}</span>
          <ChevronDown size={14} />
        </button>
      )}
    />
  )
}