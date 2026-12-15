import { useState } from 'react'
import { BellRing } from 'lucide-react'
import { Button, Section, Select, Toggle, toast } from '../../common'
import { api } from '../../../lib/api'
import { playChime } from '../../../lib/chime'
import type { AppConfig, NotifyWhen, SoundChoice } from '../../../lib/types'
import { Notice, SRow, errMsg, type PageCtx } from '../kit'

const WHEN: { value: NotifyWhen; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'unfocused', label: 'When unfocused' },
  { value: 'always', label: 'Always' }
]

const MAC_PREF = 'x-apple.systempreferences:com.apple.preference.notifications'

export function NotificationsPage({ ctx }: { ctx: PageCtx }) {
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
      await api.notify('Nimbus', 'This is a test notification.', { silent: n.soundChoice === 'none', bounce: n.dockBounce })
      toast({ title: 'Test notification sent', body: 'If you don’t see it, check macOS notification settings.' })
    } catch (e) {
      toast({ title: 'Couldn’t send a notification', body: errMsg(e), kind: 'error' })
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
      <Section title="Push notifications">
        <Notice
          tone={denied ? 'warn' : 'neutral'}
          icon={<BellRing size={18} />}
          actions={
            <>
              <Button size="sm" onClick={openMacSettings}>Open System Settings</Button>
              <Button size="sm" loading={testing} onClick={sendTest}>Send a test notification</Button>
            </>
          }
        >
          {denied ? 'macOS notifications are turned off for Nimbus. Turn them on in System Settings to get alerts when Nimbus finishes a task.' : 'Alerts come through macOS. If you don’t see any, check that notifications are allowed for Nimbus in System Settings.'}
          {hint && <div className="st-faint st-mt">Open System Settings › Notifications › Nimbus.</div>}
        </Notice>
        <SRow title="Desktop notifications" kw="master switch alerts" description="Turn this off to silence every alert below." control={<Toggle checked={n.desktop} label="Desktop notifications" onChange={(v) => ctx.patch('notifications.desktop', v)} />} />
        <SRow disabled={!n.desktop} title="Finished responses" description="When a response finishes while you're away." control={<Toggle checked={n.events.finishedResponses} label="Finished responses" onChange={ev('finishedResponses')} />} />
        <SRow disabled={!n.desktop} title="Questions and permission requests" description="Get notified when Nimbus needs your answer or approval in a chat." control={<Toggle checked={n.events.questions} label="Questions and permission requests" onChange={ev('questions')} />} />
        <SRow disabled={!n.desktop} title="Scheduled tasks" description="When scheduled tasks finish, can't run, or need your input." control={<Toggle checked={n.events.scheduledTasks} label="Scheduled tasks" onChange={ev('scheduledTasks')} />} />
        <SRow disabled={!n.desktop} title="Code session updates" description="When Nimbus has an important update in a Code session." control={<Toggle checked={n.events.codeSessionUpdates} label="Code session updates" onChange={ev('codeSessionUpdates')} />} />
        <SRow disabled={!n.desktop} title="Code permission requests" description="When Nimbus needs your approval to run a command in a Code session." control={<Toggle checked={n.events.codePermissionRequests} label="Code permission requests" onChange={ev('codePermissionRequests')} />} />
        <SRow disabled={!n.desktop} title="Projects" description="When there's activity in your projects." control={<Toggle checked={n.events.projects} label="Projects" onChange={ev('projects')} />} />
      </Section>

      <Section title="On this computer">
        <SRow title="Permission requests" description="Nimbus needs your approval to use a tool." control={<Select width={190} value={n.onThisComputer.permissionRequests} options={WHEN} aria-label="Permission requests" onChange={when('permissionRequests')} />} />
        <SRow title="Questions" description="Nimbus is asking you to choose between options." control={<Select width={190} value={n.onThisComputer.questions} options={WHEN} aria-label="Questions" onChange={when('questions')} />} />
        <SRow title="Task complete" description="When Nimbus finishes or is waiting for your input." control={<Select width={190} value={n.onThisComputer.taskComplete} options={WHEN} aria-label="Task complete" onChange={when('taskComplete')} />} />
        <SRow
          title="Notification sound"
          description="Plays when a notification appears."
          control={
            <Select<SoundChoice> width={190} value={n.soundChoice} aria-label="Notification sound" onChange={setSound}
              options={[{ value: 'system', label: 'System sound' }, { value: 'chime', label: 'Chime' }, { value: 'none', label: 'None' }]} />
          }
        />
        <SRow title="Draw attention on notifications" kw="dock bounce" description="Bounce the Dock icon when a notification appears." control={<Toggle checked={n.dockBounce} label="Draw attention on notifications" onChange={(v) => ctx.patch('notifications.dockBounce', v)} />} />
      </Section>
    </>
  )
}
