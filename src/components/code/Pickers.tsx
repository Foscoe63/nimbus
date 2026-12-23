import { ProviderActionsContext } from '../../lib/providerActions'
import { useContext, useMemo } from 'react'
import { Ban, ChevronDown, Hand, PencilLine, TriangleAlert, Zap } from 'lucide-react'
import { CollapsibleModelPicker, Menu, type MenuItem } from '../common'
import type { AppConfig, Effort, PermissionMode } from '../../lib/types'
import { providerInfo, providerEnabled, providerNoteKey, PROVIDERS_INFO } from '../../lib/providers'
import { clip } from './util'
import { getT } from '../../lib/i18n'
import { useT } from '../../lib/i18n/useT'

export const EFFORT_LABEL: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High' }
export const PERMISSION_INFO: Record<PermissionMode, { label: string; description: string }> = {
  manual: { label: 'Manual', description: 'Asks before editing files or running commands' },
  auto: { label: 'Auto', description: 'Works on its own inside trusted folders; asks for risky actions' },
  acceptEdits: { label: 'Accept edits', description: 'Edits files right away; still asks before running commands' },
  dontAsk: { label: 'Don’t ask', description: 'Never asks — anything that would need approval is refused' },
  bypassPermissions: { label: 'Bypass permissions', description: 'Runs everything without asking, only for this session' }
}

export function shortModel(id: string): string {
  if (!id) return getT()('code.picker.chooseModel')
  const base = id.split('/').pop() || id
  return clip(base, 26)
}

export interface ModelPickerProps {
  config: AppConfig
  models: Record<string, string[]>
  providerId: string
  model: string
  effort: Effort
  onChange(providerId: string, model: string): void
  onEffort(e: Effort): void
  onRequestModels(providerId: string): void
  open?: boolean
  onOpenChange?(o: boolean): void
  disabled?: boolean
}

export function ModelPicker(p: ModelPickerProps) {
  const t = useT()
  const actions = useContext(ProviderActionsContext)
  const groups = useMemo(() => {
    const ids = Object.keys(p.config.providers)
    const order = [p.providerId, ...ids.filter((i) => i !== p.providerId)]
    const out: { id: string; label: string; models: string[]; note?: string }[] = []
    for (const pid of order) {
      if (!providerEnabled(p.config, pid) && pid !== p.providerId) continue
      const list = (p.models[pid] || []).slice()
      if (pid === p.providerId && p.model && !list.includes(p.model)) list.unshift(p.model)
      const noteKey = providerNoteKey(p.config, pid, (p.models[pid] || []).length)
      out.push({ id: pid, label: providerInfo(pid)?.name || pid, models: list, note: noteKey && t(noteKey) })
    }
    return out
  }, [p.config, p.models, p.providerId, p.model, t])
  return (
    <CollapsibleModelPicker
      placement="top-end"
      triggerClassName="cd-pill"
      triggerTitle={t('code.picker.modelAndEffort')}
      triggerContent={(
        <>
          <span className="cd-pill-main">{shortModel(p.model)}</span>
          <span className="cd-pill-sub">{t('code.effort.' + p.effort)}</span>
        </>
      )}
      groups={groups}
      offProviders={PROVIDERS_INFO.filter((prov) => !providerEnabled(p.config, prov.id) && prov.id !== p.providerId).map((prov) => ({ id: prov.id, label: prov.name }))}
      onEnableProvider={actions?.enable}
      onManageProviders={actions?.manage}
      selectedProviderId={p.providerId}
      selectedModel={p.model}
      effort={p.effort}
      effortLabel={(e) => t('code.effort.' + e)}
      onPick={(pid, m) => p.onChange(pid, m)}
      onEffort={p.onEffort}
      open={p.open}
      onOpenChange={p.onOpenChange}
      disabled={p.disabled}
      minWidth={260}
      searchPlaceholder={t('code.picker.searchModels')}
      onFirstOpen={() => Object.keys(p.config.providers).filter((pid) => providerEnabled(p.config, pid)).forEach((pid) => { if (!(p.models[pid] || []).length) p.onRequestModels(pid) })}
    />
  )
}

export function PermissionPicker({ value: chosen, allowBypass, onChange, open, onOpenChange }: { value: PermissionMode; allowBypass: boolean; onChange(v: PermissionMode): void; open?: boolean; onOpenChange?(o: boolean): void }) {
  const tr = useT()
  // Without the setting, a session left in bypass mode runs as manual.
  const value = chosen === 'bypassPermissions' && !allowBypass ? 'manual' : chosen
  const labelOf = (m: PermissionMode): string => tr('code.perm.' + m + '.label')
  const items: MenuItem[] = [
    { id: 'h', type: 'header', label: tr('code.picker.permissionMode') },
    ...(['manual', 'auto', 'acceptEdits', 'dontAsk', ...(allowBypass ? ['bypassPermissions'] : [])] as PermissionMode[]).map((m) => ({
      id: m, label: labelOf(m), description: tr('code.perm.' + m + '.desc'), checked: value === m, onSelect: () => onChange(m),
      icon: m === 'manual' ? <Hand size={15} /> : m === 'auto' ? <Zap size={15} /> : m === 'acceptEdits' ? <PencilLine size={15} /> : m === 'dontAsk' ? <Ban size={15} /> : <TriangleAlert size={15} />
    }))
  ]
  return (
    <Menu
      open={open}
      onOpenChange={onOpenChange}
      placement="top-end"
      minWidth={300}
      items={items}
      trigger={(tp) => (
        <button type="button" className="cd-pill" {...tp} title={tr('code.picker.permissionMode')}>
          <span className="cd-pill-main">{labelOf(value ?? 'manual')}</span>
          <ChevronDown size={12} className="cd-pill-chev" />
        </button>
      )}
    />
  )
}
