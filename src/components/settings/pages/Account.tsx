import { Download } from 'lucide-react'
import { Avatar, Badge, Button, Section, toast } from '../../common'
import { api } from '../../../lib/api'
import { PROVIDERS_INFO } from '../../../lib/providers'
import { DText, Dot, Link, SRow, errMsg, type PageCtx } from '../kit'

export function providerReady(id: string, ctx: PageCtx): { ok: boolean; note: string } {
  const p = ctx.config.providers[id]
  const info = PROVIDERS_INFO.find((x) => x.id === id)
  if (!p || !info) return { ok: false, note: 'Not set up' }
  if (info.requiresKey && !p.apiKey) return { ok: false, note: 'Needs an API key' }
  if (info.type === 'openai' && !p.baseURL) return { ok: false, note: 'Needs a base URL' }
  return { ok: true, note: p.model ? 'Model: ' + p.model : 'No model picked yet' }
}

export function AccountPage({ ctx }: { ctx: PageCtx }) {
  const { config } = ctx
  const broadcast = config.desktop.broadcastMode
  const exportChats = async () => {
    try {
      const where = await api.exportData('conversations')
      if (where) toast({ title: 'Conversations exported', body: where, kind: 'success' })
    } catch (e) {
      toast({ title: 'Export failed', body: errMsg(e), kind: 'error' })
    }
  }
  return (
    <>
      <Section title="Profile">
        <SRow
          title="Name"
          description="Used in your greeting and shared with the model so it knows what to call you."
          control={
            <DText
              className={'st-w-260' + (broadcast ? ' st-masked' : '')}
              value={config.profile.name}
              placeholder="Your name"
              aria-label="Name"
              onCommit={(v) => ctx.patch('profile.name', v.trim())}
            />
          }
        />
        <SRow
          title="Sign-in"
          kw="account login"
          description="Nimbus runs on this Mac. There is no Nimbus account, and nothing is synced to a server."
          control={<Badge>Local</Badge>}
        />
      </Section>

      <Section title="Where you're connected" description="Model providers Nimbus can talk to. Keys stay on this Mac.">
        {PROVIDERS_INFO.map((p) => {
          const st = providerReady(p.id, ctx)
          const isDefault = config.defaults.providerId === p.id
          return (
            <SRow
              key={p.id}
              title={p.name}
              kw="provider connected connection"
              icon={<Avatar name={p.name} size={30} />}
              badge={isDefault ? <Badge variant="accent">Default</Badge> : undefined}
              description={
                <span className="st-inline">
                  <Dot tone={st.ok ? 'ok' : 'warn'} />
                  {st.ok ? 'Configured' : st.note}
                  {st.ok && <span className="st-faint"> · {broadcast ? '••••••' : st.note}</span>}
                </span>
              }
              control={<Button size="sm" onClick={() => ctx.goto('providers')}>{st.ok ? 'Manage' : 'Set up'}</Button>}
            />
          )
        })}
      </Section>

      <Section title="Your data">
        <SRow
          title="Export conversations"
          kw="download backup json"
          description="Save every conversation as a file you can keep."
          control={<Button icon={<Download size={14} />} onClick={exportChats}>Export</Button>}
        />
        <SRow
          title="Delete conversations, delete memory, or reset Nimbus"
          kw="erase clear reset wipe"
          description={<>These live in <Link onClick={() => ctx.goto('privacy')}>Privacy</Link>, where each one asks you to confirm first.</>}
          control={<Button onClick={() => ctx.goto('privacy')}>Open Privacy</Button>}
        />
      </Section>
    </>
  )
}

