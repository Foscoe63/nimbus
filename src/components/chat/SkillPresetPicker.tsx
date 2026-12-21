import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, Sparkles } from 'lucide-react'
import { Menu, toast, type MenuItem } from '../common'
import { api } from '../../lib/api'
import type { SkillInfo } from '../../lib/types'
import { allSkillPresets, disabledForPreset, detectSkillProfile, type CustomSkillPreset } from '../../lib/skillProfiles'
import { useT } from '../../lib/i18n/useT'

/** Composer-footer skill preset picker (Chat + Code): applies a preset to the global skills list. */
export function SkillPresetPicker() {
  const t = useT()
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [customs, setCustoms] = useState<CustomSkillPreset[]>([])

  const load = useCallback(async (): Promise<void> => {
    const [list, cfg] = await Promise.all([
      api.skillsList().catch(() => [] as SkillInfo[]),
      api.getConfig().catch(() => null)
    ])
    setSkills(list)
    setCustoms(cfg?.desktop?.skillPresets || [])
  }, [])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const h = (): void => { void load() }
    window.addEventListener('focus', h)
    return () => window.removeEventListener('focus', h)
  }, [load])

  const presets = allSkillPresets(customs)
  const active = detectSkillProfile(skills, customs)
  const activeDef = presets.find((p) => p.key === active)
  const userSkills = skills.filter((s) => s.source === 'user')
  const allEnabled = userSkills.length > 0 && userSkills.every((s) => s.enabled)

  const apply = async (def: (typeof presets)[number] | null): Promise<void> => {
    try {
      const cfg = await api.getConfig()
      const disabled = disabledForPreset(skills, cfg.capabilities.disabledSkills, def?.skills ?? null)
      await api.saveConfig({
        ...cfg,
        capabilities: { ...cfg.capabilities, disabledSkills: disabled },
        desktop: { ...cfg.desktop, skillProfile: def ? def.key : 'custom' }
      })
      setSkills((s) => s.map((x) => ({ ...x, enabled: x.source !== 'user' ? x.enabled : !disabled.includes(x.name) && !disabled.includes(x.id) })))
      const keep = userSkills.filter((x) => !disabled.includes(x.name) && !disabled.includes(x.id)).length
      toast({
        title: def ? t('chat.skillPreset.appliedTitle', { preset: def.label }) : t('chat.skillPreset.allEnabled'),
        body: t('chat.skillPreset.appliedBody', { enabled: keep, total: userSkills.length }),
        kind: 'success',
        duration: 5000
      })
    } catch { /* surfaced by toast-less failure; picker just refreshes */ }
    void load()
  }

  const items: MenuItem[] = [
    ...presets.map((def) => ({
      id: 'preset:' + def.key,
      label: def.label,
      checked: active === def.key,
      onSelect: () => void apply(def)
    })),
    { id: 'sep', type: 'separator' },
    { id: 'all', label: t('chat.skillPreset.allSkills'), checked: allEnabled, onSelect: () => void apply(null) }
  ]

  return (
    <Menu
      placement="top-end"
      minWidth={240}
      items={items}
      onOpenChange={(open) => { if (open) void load() }}
      trigger={(tp) => (
        <button type="button" className="cm-pill cm-skillpreset" title={t('chat.skillPreset.title')} aria-label={t('chat.skillPreset.title')} {...tp}>
          <Sparkles size={13} />
          <span>{activeDef ? activeDef.label : t('chat.skillPreset.custom')}</span>
          <ChevronDown size={12} />
        </button>
      )}
    />
  )
}