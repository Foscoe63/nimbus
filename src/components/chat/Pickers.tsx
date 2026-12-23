import { useContext } from 'react'
import { ChevronDown, Folder, FolderPlus, Plus } from 'lucide-react'
import { CollapsibleModelPicker, Menu, type MenuItem, type Placement } from '../common'
import type { AppConfig, Effort, PermissionMode, Project } from '../../lib/types'
import { PROVIDERS_INFO, providerEnabled, providerNoteKey } from '../../lib/providers'
import { ProviderActionsContext } from '../../lib/providerActions'
import { capitalize, shortModel } from './util'
import { useT } from '../../lib/i18n/useT'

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
  const t = useT()
  const actions = useContext(ProviderActionsContext)
  const isListed = (id: string): boolean => providerEnabled(p.config, id) || id === p.providerId
  const groups = PROVIDERS_INFO.filter((prov) => isListed(prov.id)).map((prov) => {
    const list = (p.models[prov.id] || []).slice()
    if (prov.id === p.providerId && p.model && !list.includes(p.model)) list.unshift(p.model)
    const noteKey = providerNoteKey(p.config, prov.id, (p.models[prov.id] || []).length)
    return { id: prov.id, label: prov.name, models: list.map((m) => shortModel(m)), raw: list, note: noteKey && t(noteKey) }
  })
  // CollapsibleModelPicker returns the (shortened) label it displays; map back on pick.
  const byShort = new Map<string, { providerId: string; model: string }>()
  for (const g of groups) g.raw.forEach((m, i) => byShort.set(g.id + '::' + g.models[i], { providerId: g.id, model: m }))
  return (
    <CollapsibleModelPicker
      placement={p.placement || 'bottom-end'}
      triggerClassName="cm-pill cm-model"
      triggerTitle={t('chat.picker.modelAndEffort')}
      triggerContent={(
        <>
          <span className="cm-model-name">{shortModel(p.model) || t('chat.picker.chooseModel')}</span>
          <span className="cm-model-effort">{capitalize(p.effort)}</span>
        </>
      )}
      groups={groups.map((g) => ({ id: g.id, label: g.label, models: g.models, note: g.note }))}
      offProviders={PROVIDERS_INFO.filter((prov) => !isListed(prov.id)).map((prov) => ({ id: prov.id, label: prov.name }))}
      onEnableProvider={actions?.enable}
      selectedProviderId={p.providerId}
      selectedModel={shortModel(p.model)}
      effort={p.effort}
      onPick={(pid, short) => { const hit = byShort.get(pid + '::' + short); if (hit) p.onPick(hit.providerId, hit.model) }}
      onEffort={p.onEffort}
      onLoadModels={p.onLoadModels}
      loading={p.loading}
      onManageProviders={p.onManageProviders}
      minWidth={240}
      searchPlaceholder={t('chat.picker.searchModels')}
    />
  )
}

export function PermissionPicker({ value, allowBypass, onChange, placement = 'bottom-end' }: { value: PermissionMode; allowBypass?: boolean; onChange(v: PermissionMode): void; placement?: Placement }) {
  const tr = useT()
  return (
    <Menu
      title={tr('chat.picker.permissionMode')}
      placement={placement}
      width={288}
      items={[
        {
          id: 'manual',
          label: tr('chat.picker.manual'),
          description: tr('chat.picker.manualDesc'),
          checked: value === 'manual',
          onSelect: () => onChange('manual')
        },
        {
          id: 'auto',
          label: tr('chat.picker.auto'),
          description: tr('chat.picker.autoDesc'),
          checked: value === 'auto',
          onSelect: () => onChange('auto')
        },
        ...(allowBypass ? [{
          id: 'bypassPermissions',
          label: tr('code.perm.bypassPermissions.label'),
          description: tr('code.perm.bypassPermissions.desc'),
          checked: value === 'bypassPermissions',
          onSelect: () => onChange('bypassPermissions')
        }] : [])
      ]}
      trigger={(tp) => (
        <button type="button" className="cm-pill cm-perm" {...tp} title={tr('chat.picker.permissionMode')}>
          {value === 'bypassPermissions' && allowBypass ? tr('code.perm.bypassPermissions.label') : value === 'auto' ? tr('chat.picker.auto') : tr('chat.picker.manual')}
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
  const tr = useT()
  const sel = projects.find((x) => x.id === selectedId)
  const items: MenuItem[] = projects.map((pr) => ({
    id: pr.id,
    label: pr.name,
    icon: <Folder size={16} />,
    checked: pr.id === selectedId,
    onSelect: () => onSelect(pr.id === selectedId ? null : pr.id)
  }))
  if (!projects.length) items.push({ id: 'empty', type: 'custom', render: () => <div className="nb-menu-empty">{tr('chat.picker.noProjects')}</div> })
  items.push({ id: 'sep', type: 'separator' })
  items.push({ id: 'new', label: tr('chat.picker.newProject'), icon: <Plus size={16} />, alwaysShow: true, onSelect: onNewProject })
  items.push({ id: 'folder', label: tr('chat.picker.addFolder'), icon: <FolderPlus size={16} />, alwaysShow: true, onSelect: onAddFolder })
  return (
    <Menu
      placement={placement}
      searchable
      searchPlaceholder={tr('chat.picker.searchProjects')}
      emptyText={tr('chat.picker.noProjects')}
      minWidth={246}
      items={items}
      trigger={(t) => (
        <button type="button" className="cm-pill cm-project" {...t}>
          {sel ? <Folder size={14} /> : null}
          <span className="nb-truncate">{sel ? sel.name : tr('chat.picker.projectOrFolder')}</span>
          <ChevronDown size={14} />
        </button>
      )}
    />
  )
}