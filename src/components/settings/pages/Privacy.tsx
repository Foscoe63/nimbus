import { useState } from 'react'
import { Download, FolderOpen, ShieldCheck } from 'lucide-react'
import { Badge, Button, ConfirmDialog, Section, Toggle, toast } from '../../common'
import { api } from '../../../lib/api'
import { Notice, SRow, errMsg, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'

type Pending = null | 'conversations' | 'memory' | 'reset'

export function PrivacyPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const { config } = ctx
  const [pending, setPending] = useState<Pending>(null)
  const [busy, setBusy] = useState(false)
  const memCount = config.yourNimbus.memory.items.length

  const exportChats = async () => {
    try {
      const where = await api.exportData('conversations')
      if (where) toast({ title: t('settings.privacy.conversationsExported'), body: where, kind: 'success' })
    } catch (e) {
      toast({ title: t('settings.privacy.exportFailed'), body: errMsg(e), kind: 'error' })
    }
  }
  const exportMemory = async () => {
    try {
      const where = await api.exportData('memory')
      if (where) toast({ title: t('settings.privacy.memoryExported'), body: where, kind: 'success' })
    } catch (e) {
      toast({ title: t('settings.privacy.exportFailed'), body: errMsg(e), kind: 'error' })
    }
  }
  const confirm = async () => {
    const what = pending
    setBusy(true)
    try {
      if (what === 'conversations') {
        await api.clearConversations()
        toast({ title: t('settings.privacy.allConversationsDeleted'), kind: 'success' })
      } else if (what === 'memory') {
        ctx.patch('yourNimbus.memory.items', [])
        toast({ title: t('settings.privacy.memoryDeleted'), kind: 'success' })
      } else if (what === 'reset') {
        await api.resetAppData() // relaunches the app
      }
      setPending(null)
    } catch (e) {
      toast({ title: t('settings.privacy.thatDidntWork'), body: errMsg(e), kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const dlg: Record<Exclude<Pending, null>, { title: string; body: string; label: string }> = {
    conversations: { title: t('settings.privacy.deleteAllConversationsTitle'), body: t('settings.privacy.deleteAllConversationsBody'), label: t('settings.privacy.deleteAll') },
    memory: { title: t('settings.privacy.deleteMemoryTitle'), body: t(memCount === 1 ? 'settings.privacy.deleteMemoryBodyOne' : 'settings.privacy.deleteMemoryBodyMany', { count: memCount }), label: t('settings.privacy.deleteMemory') },
    reset: { title: t('settings.privacy.resetTitle'), body: t('settings.privacy.resetBody'), label: t('settings.privacy.resetAndRestart') }
  }

  return (
    <>
      <Section title={t('settings.privacy.privacy')}>
        <Notice icon={<ShieldCheck size={18} />}>{t('settings.privacy.nimbusKeepsEverythingOnThis')}{' '}</Notice>
      </Section>

      <Section title={t('settings.privacy.preferences')}>
        <SRow
          title={t('settings.privacy.saveChatHistoryOnThis')}
          kw="local conversations history"
          description={t('settings.privacy.turnOffToKeepChats')}
          control={<Toggle checked={config.privacy.localConversations} label={t('settings.privacy.saveChatHistoryOnThis')} onChange={(v) => ctx.patch('privacy.localConversations', v)} />}
        />
        <SRow
          title={t('settings.privacy.telemetry')}
          kw="analytics tracking usage data"
          description={t('settings.privacy.nimbusDoesntCollectOrSend')}
          control={<Badge variant="success" size="md">{t('settings.privacy.never')}</Badge>}
        />
      </Section>

      <Section title={t('settings.privacy.yourData')}>
        <SRow title={t('settings.privacy.exportConversations')} kw="download backup" control={<Button icon={<Download size={14} />} onClick={exportChats}>{t('settings.privacy.exportData')}</Button>} />
        <SRow title={t('settings.privacy.exportMemory')} kw="download markdown" control={<Button icon={<Download size={14} />} onClick={exportMemory} disabled={!memCount}>{t('settings.privacy.export')}</Button>} />
        <SRow title={t('settings.privacy.showDataFolder')} kw="finder reveal storage" description={t('settings.privacy.whereNimbusKeepsYourSettings')} control={<Button icon={<FolderOpen size={14} />} onClick={() => void api.revealDataFolder()}>{t('settings.privacy.show')}</Button>} />
        <SRow title={t('settings.privacy.deleteAllConversations')} kw="clear erase chats" description={t('settings.privacy.permanentlyDeleteEverySavedChat')} control={<Button variant="danger" onClick={() => setPending('conversations')}>{t('settings.privacy.delete')}</Button>} />
        <SRow title={t('settings.privacy.deleteMemory')} kw="clear erase remember" description={memCount ? t(memCount === 1 ? 'settings.privacy.savedItemsOne' : 'settings.privacy.savedItemsMany', { count: memCount }) : t('settings.privacy.nothingSaved')} control={<Button variant="danger" disabled={!memCount} onClick={() => setPending('memory')}>{t('settings.privacy.delete')}</Button>} />
        <SRow title={t('settings.privacy.resetAppData')} kw="factory reset wipe uninstall" description={t('settings.privacy.eraseSettingsConversationsAndKeys')} control={<Button variant="danger" onClick={() => setPending('reset')}>{t('settings.privacy.reset')}</Button>} />
      </Section>

      {pending && (
        <ConfirmDialog
          open
          danger
          title={dlg[pending].title}
          description={dlg[pending].body}
          confirmLabel={busy ? t('settings.privacy.working') : dlg[pending].label}
          onConfirm={() => { if (!busy) void confirm() }}
          onCancel={() => setPending(null)}
        />
      )}
    </>
  )
}
