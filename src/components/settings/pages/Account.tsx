import { Download } from 'lucide-react'
import { Avatar, Badge, Button, Section, toast } from '../../common'
import { api } from '../../../lib/api'
import { PROVIDERS_INFO } from '../../../lib/providers'
import { DText, Dot, Link, SRow, errMsg, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'
import type { TFunction } from '../../../lib/i18n'

export function providerReady(id: string, ctx: PageCtx, t: TFunction): { ok: boolean; note: string } {
  const p = ctx.config.providers[id]
  const info = PROVIDERS_INFO.find((x) => x.id === id)
  if (!p || !info) return { ok: false, note: t('settings.account.notSetUp') }
  if (info.requiresKey && !p.apiKey) return { ok: false, note: t('settings.account.needsApiKey') }
  if (info.type === 'openai' && !p.baseURL) return { ok: false, note: t('settings.account.needsBaseUrl') }
  return { ok: true, note: p.model ? t('settings.account.modelValue', { model: p.model }) : t('settings.account.noModelPickedYet') }
}

export function AccountPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const { config } = ctx
  const broadcast = config.desktop.broadcastMode
  const exportChats = async () => {
    try {
      const where = await api.exportData('conversations')
      if (where) toast({ title: t('settings.account.conversationsExported'), body: where, kind: 'success' })
    } catch (e) {
      toast({ title: t('settings.account.exportFailed'), body: errMsg(e), kind: 'error' })
    }
  }
  return (
    <>
      <Section title={t('settings.account.profile')}>
        <SRow
          title={t('settings.account.name')}
          description={t('settings.account.usedInYourGreetingAnd')}
          control={
            <DText
              className={'st-w-260' + (broadcast ? ' st-masked' : '')}
              value={config.profile.name}
              placeholder={t('settings.account.yourName')}
              aria-label={t('settings.account.name')}
              onCommit={(v) => ctx.patch('profile.name', v.trim())}
            />
          }
        />
        <SRow
          title={t('settings.account.signIn')}
          kw="account login"
          description={t('settings.account.nimbusRunsOnThisMac')}
          control={<Badge>{t('settings.account.local')}</Badge>}
        />
      </Section>

      <Section title={t('settings.account.whereYoureConnected')} description={t('settings.account.modelProvidersNimbusCanTalk')}>
        {PROVIDERS_INFO.map((p) => {
          const st = providerReady(p.id, ctx, t)
          const isDefault = config.defaults.providerId === p.id
          return (
            <SRow
              key={p.id}
              title={p.name}
              kw="provider connected connection"
              icon={<Avatar name={p.name} size={30} />}
              badge={isDefault ? <Badge variant="accent">{t('settings.account.default')}</Badge> : undefined}
              description={
                <span className="st-inline">
                  <Dot tone={st.ok ? 'ok' : 'warn'} />
                  {st.ok ? t('settings.account.configured') : st.note}
                  {st.ok && <span className="st-faint"> · {broadcast ? '••••••' : st.note}</span>}
                </span>
              }
              control={<Button size="sm" onClick={() => ctx.goto('providers')}>{st.ok ? t('settings.account.manage') : t('settings.account.setUp')}</Button>}
            />
          )
        })}
      </Section>

      <Section title={t('settings.account.yourData')}>
        <SRow
          title={t('settings.account.exportConversations')}
          kw="download backup json"
          description={t('settings.account.saveEveryConversationAsA')}
          control={<Button icon={<Download size={14} />} onClick={exportChats}>{t('settings.account.export')}</Button>}
        />
        <SRow
          title={t('settings.account.deleteConversationsDeleteMemoryOr')}
          kw="erase clear reset wipe"
          description={<>{t('settings.account.theseLiveIn')}{' '}<Link onClick={() => ctx.goto('privacy')}>{t('settings.account.privacy')}</Link>{t('settings.account.whereEachOneAsksYou')}</>}
          control={<Button onClick={() => ctx.goto('privacy')}>{t('settings.account.openPrivacy')}</Button>}
        />
      </Section>
    </>
  )
}

