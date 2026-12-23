import { useState } from 'react'
import { KeyRound, X } from 'lucide-react'
import { Button, ConfirmDialog, EmptyState, IconButton, Section } from '../../common'
import { Gate, type PageCtx } from '../kit'
import type { RememberedPermission } from '../../../lib/types'
import { useT } from '../../../lib/i18n/useT'
import type { TFunction } from '../../../lib/i18n'

function kindLabel(kind: string, t: TFunction): string {
  return t({ bash: 'settings.alwaysAllow.kindBash', write: 'settings.alwaysAllow.kindWrite', edit: 'settings.alwaysAllow.kindEdit', 'read-outside': 'settings.alwaysAllow.kindReadOutside', network: 'settings.alwaysAllow.kindNetwork', mcp: 'settings.alwaysAllow.kindMcp', app: 'code.perm.kind.app', plan: 'settings.alwaysAllow.kindPlan', simulator: 'settings.alwaysAllow.kindSimulator', android: 'settings.alwaysAllow.kindAndroid', computer: 'settings.alwaysAllow.kindComputer' }[kind] ?? '') || kind
}
function describeRule(r: RememberedPermission, t: TFunction): { name: string; sub: string } {
  const keys = (r.keys || []).filter(Boolean)
  const name = keys.length ? keys.join('  ·  ') : t('settings.alwaysAllow.noDetailsSaved')
  return {
    name: name.length > 96 ? name.slice(0, 95) + '…' : name,
    sub: (kindLabel(r.kind, t) || r.kind) + (r.risky ? t('settings.alwaysAllow.neverAutoApplies') : ''),
  }
}

export function AlwaysAllowPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const list = ctx.config.code.rememberedPermissions || []
  const [confirmClear, setConfirmClear] = useState(false)
  const remove = (idx: number) => ctx.patch('code.rememberedPermissions', list.filter((_, i) => i !== idx))

  return (
    <>
      <Section title={t('settings.alwaysAllow.alwaysAllow')}>
        <p className="st-mgr-intro">{t('settings.alwaysAllow.rulesNimbusSavesWhenYou')}{' '}<strong>{t('settings.alwaysAllow.alwaysAllow')}</strong>{' '}{t('settings.alwaysAllow.onAPermissionPromptMatching')}{' '}<code>nimbus-config.json</code>{t('settings.alwaysAllow.riskyOperationsAreNeverRemembered')}{' '}</p>
        <Gate text={'always allow remembered permissions ' + list.map((r) => r.kind + ' ' + (r.keys || []).join(' ')).join(' ')}>
          {list.length === 0 ? (
            <EmptyState
              compact
              icon={<KeyRound size={22} />}
              title={t('settings.alwaysAllow.nothingRememberedYet')}
              description={t('settings.alwaysAllow.whenAPermissionPromptAsks')}
            />
          ) : (
            <ul className="st-mgr-list">
              {list.map((r, i) => {
                const d = describeRule(r, t)
                return (
                  <li key={i} className="st-mgr-item" data-testid="always-allow-row">
                    <KeyRound size={16} className="st-mgr-icon" />
                    <div className="st-mgr-text">
                      <div className="st-mgr-name" title={d.name}>{d.name}</div>
                      <div className="st-mgr-sub" title={d.sub}>{d.sub}</div>
                    </div>
                    <IconButton label={t('settings.alwaysAllow.removeRule', { name: d.name })} icon={<X size={15} />} danger onClick={() => remove(i)} />
                  </li>
                )
              })}
            </ul>
          )}
        </Gate>
        {list.length > 0 && (
          <div className="st-mgr-foot">
            <span className="st-faint">{list.length}{' '}{t('settings.alwaysAllow.savedRule')}{list.length === 1 ? '' : t('settings.alwaysAllow.pluralSuffix')}</span>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setConfirmClear(true)}>{t('settings.alwaysAllow.clearAll')}</Button>
          </div>
        )}
      </Section>
      <ConfirmDialog
        open={confirmClear}
        title={t('settings.alwaysAllow.clearAllAlwaysAllowRules')}
        description={t('settings.alwaysAllow.everySavedRuleIsRemoved')}
        confirmLabel={t('settings.alwaysAllow.clearAll2')}
        danger
        onConfirm={() => { ctx.patch('code.rememberedPermissions', []); setConfirmClear(false) }}
        onCancel={() => setConfirmClear(false)}
      />
    </>
  )
}
