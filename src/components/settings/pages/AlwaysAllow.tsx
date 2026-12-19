import { useState } from 'react'
import { KeyRound, X } from 'lucide-react'
import { Button, ConfirmDialog, EmptyState, IconButton, Section } from '../../common'
import { Gate, type PageCtx } from '../kit'
import type { RememberedPermission } from '../../../lib/types'

const KIND_LABEL: Record<string, string> = {
  bash: 'Shell command',
  write: 'Write files',
  edit: 'Edit files',
  'read-outside': 'Read outside the folder',
  network: 'Network host',
  mcp: 'MCP tool',
  plan: 'Plan mode',
  simulator: 'Simulator',
  android: 'Android emulator',
  computer: 'Computer control',
}

function describeRule(r: RememberedPermission): { name: string; sub: string } {
  const keys = (r.keys || []).filter(Boolean)
  const name = keys.length ? keys.join('  ·  ') : '(no details saved)'
  return {
    name: name.length > 96 ? name.slice(0, 95) + '…' : name,
    sub: (KIND_LABEL[r.kind] || r.kind) + (r.risky ? ' — never auto-applies' : ''),
  }
}

export function AlwaysAllowPage({ ctx }: { ctx: PageCtx }) {
  const list = ctx.config.code.rememberedPermissions || []
  const [confirmClear, setConfirmClear] = useState(false)
  const remove = (idx: number) => ctx.patch('code.rememberedPermissions', list.filter((_, i) => i !== idx))

  return (
    <>
      <Section title="Always allow">
        <p className="st-mgr-intro">
          Rules Nimbus saves when you choose <strong>Always allow</strong> on a permission prompt. Matching actions run
          without asking, in every future session, until you remove the rule here. Removing a rule takes effect from your
          next prompt. Rules are saved in <code>nimbus-config.json</code>; risky operations are never remembered.
        </p>
        <Gate text={'always allow remembered permissions ' + list.map((r) => r.kind + ' ' + (r.keys || []).join(' ')).join(' ')}>
          {list.length === 0 ? (
            <EmptyState
              compact
              icon={<KeyRound size={22} />}
              title="Nothing remembered yet"
              description="When a permission prompt asks and you choose Always allow, the rule will be listed here."
            />
          ) : (
            <ul className="st-mgr-list">
              {list.map((r, i) => {
                const d = describeRule(r)
                return (
                  <li key={i} className="st-mgr-item" data-testid="always-allow-row">
                    <KeyRound size={16} className="st-mgr-icon" />
                    <div className="st-mgr-text">
                      <div className="st-mgr-name" title={d.name}>{d.name}</div>
                      <div className="st-mgr-sub" title={d.sub}>{d.sub}</div>
                    </div>
                    <IconButton label={'Remove rule: ' + d.name} icon={<X size={15} />} danger onClick={() => remove(i)} />
                  </li>
                )
              })}
            </ul>
          )}
        </Gate>
        {list.length > 0 && (
          <div className="st-mgr-foot">
            <span className="st-faint">{list.length} saved rule{list.length === 1 ? '' : 's'}</span>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setConfirmClear(true)}>Clear all…</Button>
          </div>
        )}
      </Section>
      <ConfirmDialog
        open={confirmClear}
        title="Clear all Always Allow rules?"
        description="Every saved rule is removed. Nimbus will ask again before matching actions in future sessions."
        confirmLabel="Clear all"
        danger
        onConfirm={() => { ctx.patch('code.rememberedPermissions', []); setConfirmClear(false) }}
        onCancel={() => setConfirmClear(false)}
      />
    </>
  )
}
