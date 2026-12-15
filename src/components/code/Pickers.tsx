import { useMemo } from 'react'
import { Ban, ChevronDown, Hand, PencilLine, Zap } from 'lucide-react'
import { CollapsibleModelPicker, Menu, type MenuItem } from '../common'
import type { AppConfig, Effort, PermissionMode } from '../../lib/types'
import { providerInfo, providerEnabled } from '../../lib/providers'
import { clip } from './util'

export const EFFORT_LABEL: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High' }
export const PERMISSION_INFO: Record<PermissionMode, { label: string; description: string }> = {
  manual: { label: 'Manual', description: 'Asks before editing files or running commands' },
  auto: { label: 'Auto', description: 'Works on its own inside trusted folders; asks for risky actions' },
  acceptEdits: { label: 'Accept edits', description: 'Edits files right away; still asks before running commands' },
  dontAsk: { label: 'Don’t ask', description: 'Never asks — anything that would need approval is refused' }
}

export function shortModel(id: string): string {
  if (!id) return 'Choose model'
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
  const groups = useMemo(() => {
    const ids = Object.keys(p.config.providers)
    const order = [p.providerId, ...ids.filter((i) => i !== p.providerId)]
    const out: { id: string; label: string; models: string[] }[] = []
    for (const pid of order) {
      if (!providerEnabled(p.config, pid) && pid !== p.providerId) continue
      const list = (p.models[pid] || []).slice()
      if (pid === p.providerId && p.model && !list.includes(p.model)) list.unshift(p.model)
      const hasKey = !!p.config.providers[pid]?.apiKey || !providerInfo(pid)?.requiresKey
      if (!list.length && pid !== p.providerId) {
        if (!hasKey || !p.config.providers[pid]?.baseURL) continue
      }
      out.push({ id: pid, label: providerInfo(pid)?.name || pid, models: list })
    }
    return out
  }, [p.config.providers, p.models, p.providerId, p.model])
  return (
    <CollapsibleModelPicker
      placement="top-end"
      triggerClassName="cd-pill"
      triggerTitle="Model and effort"
      triggerContent={(
        <>
          <span className="cd-pill-main">{shortModel(p.model)}</span>
          <span className="cd-pill-sub">{EFFORT_LABEL[p.effort]}</span>
        </>
      )}
      groups={groups}
      selectedProviderId={p.providerId}
      selectedModel={p.model}
      effort={p.effort}
      effortLabel={(e) => EFFORT_LABEL[e]}
      onPick={(pid, m) => p.onChange(pid, m)}
      onEffort={p.onEffort}
      open={p.open}
      onOpenChange={p.onOpenChange}
      disabled={p.disabled}
      minWidth={260}
      searchPlaceholder="Search models"
      onFirstOpen={() => Object.keys(p.config.providers).filter((pid) => providerEnabled(p.config, pid)).forEach((pid) => { if (!(p.models[pid] || []).length) p.onRequestModels(pid) })}
    />
  )
}

export function PermissionPicker({ value, onChange, open, onOpenChange }: { value: PermissionMode; onChange(v: PermissionMode): void; open?: boolean; onOpenChange?(o: boolean): void }) {
  const items: MenuItem[] = [
    { id: 'h', type: 'header', label: 'Permission mode' },
    ...(['manual', 'auto', 'acceptEdits', 'dontAsk'] as PermissionMode[]).map((m) => ({
      id: m, label: PERMISSION_INFO[m].label, description: PERMISSION_INFO[m].description, checked: value === m, onSelect: () => onChange(m),
      icon: m === 'manual' ? <Hand size={15} /> : m === 'auto' ? <Zap size={15} /> : m === 'acceptEdits' ? <PencilLine size={15} /> : <Ban size={15} />
    }))
  ]
  return (
    <Menu
      open={open}
      onOpenChange={onOpenChange}
      placement="top-end"
      minWidth={300}
      items={items}
      trigger={(t) => (
        <button type="button" className="cd-pill" {...t} title="Permission mode">
          <span className="cd-pill-main">{(PERMISSION_INFO[value] ?? PERMISSION_INFO.manual).label}</span>
          <ChevronDown size={12} className="cd-pill-chev" />
        </button>
      )}
    />
  )
}
