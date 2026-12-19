import { useState } from 'react'
import { BellRing } from 'lucide-react'
import { Button, Section, Select, Toggle, toast } from '../../common'
import { api } from '../../../lib/api'
import { playChime } from '../../../lib/chime'
import type { AppConfig, NotifyWhen, SoundChoice } from '../../../lib/types'
import { Notice, SRow, errMsg, type PageCtx } from '../kit'
import { useT } from '../../../lib/i18n/useT'

const WHEN_VALUES: NotifyWhen[] = ['off', 'unfocused', 'always']
const WHEN_KEYS: Record<NotifyWhen, string> = { off: 'settings.notifications.whenOff', unfocused: 'settings.notifications.whenUnfocused', always: 'settings.notifications.whenAlways' }

const MAC_PREF = 'x-apple.systempreferences:com.apple.preference.notifications'

export function NotificationsPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const WHEN = WHEN_VALUES.map((value) => ({ value, label: t(WHEN_KEYS[value]) }))
  const n = ctx.config.notifications
  const [hint, setHint] = useState(false)
  const [testing, setTesting] = useState(false)

  const openMacSettings = async () => {
    try { await api.openExternal(MAC_PREF) } catch { /* only web links are allowed from here */ }
    setHint(true) // always show the manual path too, in case macOS didn't open
  }
  const sendTest = async () => {
    setTesting(true)
    try {
      await api.notify('Nimbus', t('settings.notifications.testNotificationBody'), { silent: n.soundChoice === 'none', bounce: n.dockBounce })
      toast({ title: t('settings.notifications.testSent'), body: t('settings.notifications.testSentBody') })
    } catch (e) {
      toast({ title: t('settings.notifications.couldNotSend'), body: errMsg(e), kind: 'error' })
    } finally {
      setTesting(false)
    }
  }
  const ev = (k: keyof AppConfig['notifications']['events']) => (v: boolean) => ctx.patch('notifications.events.' + k, v)
  const when = (k: keyof AppConfig['notifications']['onThisComputer']) => (v: NotifyWhen) => ctx.patch('notifications.onThisComputer.' + k, v)
  const setSound = (v: SoundChoice) => {
    ctx.update((c) => ({ ...c, notifications: { ...c.notifications, soundChoice: v, sound: v !== 'none' } }))
    if (v === 'chime') playChime()
  }
  const denied = typeof Notification !== 'undefined' && Notification.permission === 'denied'

  return (
    <>
      <Section title={t('settings.notifications.pushNotifications')}>
        <Notice
          tone={denied ? 'warn' : 'neutral'}
          icon={<BellRing size={18} />}
          actions={
            <>
              <Button size="sm" onClick={openMacSettings}>{t('settings.notifications.openSystemSettings')}</Button>
              <Button size="sm" loading={testing} onClick={sendTest}>{t('settings.notifications.sendATestNotification')}</Button>
            </>
          }
        >
          {denied ? t('settings.notifications.deniedNotice') : t('settings.notifications.alertsNotice')}
          {hint && <div className="st-faint st-mt">{t('settings.notifications.openSystemSettingsNotificationsNimbus')}</div>}
        </Notice>
        <SRow title={t('settings.notifications.desktopNotifications')} kw="master switch alerts" description={t('settings.notifications.turnThisOffToSilence')} control={<Toggle checked={n.desktop} label={t('settings.notifications.desktopNotifications')} onChange={(v) => ctx.patch('notifications.desktop', v)} />} />
        <SRow disabled={!n.desktop} title={t('settings.notifications.finishedResponses')} description={t('settings.notifications.whenAResponseFinishesWhile')} control={<Toggle checked={n.events.finishedResponses} label={t('settings.notifications.finishedResponses')} onChange={ev('finishedResponses')} />} />
        <SRow disabled={!n.desktop} title={t('settings.notifications.questionsAndPermissionRequests')} description={t('settings.notifications.getNotifiedWhenNimbusNeeds')} control={<Toggle checked={n.events.questions} label={t('settings.notifications.questionsAndPermissionRequests')} onChange={ev('questions')} />} />
        <SRow disabled={!n.desktop} title={t('settings.notifications.scheduledTasks')} description={t('settings.notifications.whenScheduledTasksFinishCant')} control={<Toggle checked={n.events.scheduledTasks} label={t('settings.notifications.scheduledTasks')} onChange={ev('scheduledTasks')} />} />
        <SRow disabled={!n.desktop} title={t('settings.notifications.codeSessionUpdates')} description={t('settings.notifications.whenNimbusHasAnImportant')} control={<Toggle checked={n.events.codeSessionUpdates} label={t('settings.notifications.codeSessionUpdates')} onChange={ev('codeSessionUpdates')} />} />
        <SRow disabled={!n.desktop} title={t('settings.notifications.codePermissionRequests')} description={t('settings.notifications.whenNimbusNeedsYourApproval')} control={<Toggle checked={n.events.codePermissionRequests} label={t('settings.notifications.codePermissionRequests')} onChange={ev('codePermissionRequests')} />} />
        <SRow disabled={!n.desktop} title={t('settings.notifications.projects')} description={t('settings.notifications.whenTheresActivityInYour')} control={<Toggle checked={n.events.projects} label={t('settings.notifications.projects')} onChange={ev('projects')} />} />
      </Section>

      <Section title={t('settings.notifications.onThisComputer')}>
        <SRow title={t('settings.notifications.permissionRequests')} description={t('settings.notifications.nimbusNeedsYourApprovalTo')} control={<Select width={190} value={n.onThisComputer.permissionRequests} options={WHEN} aria-label={t('settings.notifications.permissionRequests')} onChange={when('permissionRequests')} />} />
        <SRow title={t('settings.notifications.questions')} description={t('settings.notifications.nimbusIsAskingYouTo')} control={<Select width={190} value={n.onThisComputer.questions} options={WHEN} aria-label={t('settings.notifications.questions')} onChange={when('questions')} />} />
        <SRow title={t('settings.notifications.taskComplete')} description={t('settings.notifications.whenNimbusFinishesOrIs')} control={<Select width={190} value={n.onThisComputer.taskComplete} options={WHEN} aria-label={t('settings.notifications.taskComplete')} onChange={when('taskComplete')} />} />
        <SRow
          title={t('settings.notifications.notificationSound')}
          description={t('settings.notifications.playsWhenANotificationAppears')}
          control={
            <Select<SoundChoice> width={190} value={n.soundChoice} aria-label={t('settings.notifications.notificationSound')} onChange={setSound}
              options={[{ value: 'system', label: t('settings.notifications.soundSystem') }, { value: 'chime', label: t('settings.notifications.soundChime') }, { value: 'none', label: t('settings.notifications.soundNone') }]} />
          }
        />
        <SRow title={t('settings.notifications.drawAttentionOnNotifications')} kw="dock bounce" description={t('settings.notifications.bounceTheDockIconWhen')} control={<Toggle checked={n.dockBounce} label={t('settings.notifications.drawAttentionOnNotifications')} onChange={(v) => ctx.patch('notifications.dockBounce', v)} />} />
      </Section>
    </>
  )
}
