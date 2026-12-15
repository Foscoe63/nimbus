import { useState } from 'react'
import { Download, FolderOpen, ShieldCheck } from 'lucide-react'
import { Badge, Button, ConfirmDialog, Section, Toggle, toast } from '../../common'
import { api } from '../../../lib/api'
import { Notice, SRow, errMsg, type PageCtx } from '../kit'

type Pending = null | 'conversations' | 'memory' | 'reset'

export function PrivacyPage({ ctx }: { ctx: PageCtx }) {
  const { config } = ctx
  const [pending, setPending] = useState<Pending>(null)
  const [busy, setBusy] = useState(false)
  const memCount = config.yourNimbus.memory.items.length

  const exportChats = async () => {
    try {
      const where = await api.exportData('conversations')
      if (where) toast({ title: 'Conversations exported', body: where, kind: 'success' })
    } catch (e) {
      toast({ title: 'Export failed', body: errMsg(e), kind: 'error' })
    }
  }
  const exportMemory = async () => {
    try {
      const where = await api.exportData('memory')
      if (where) toast({ title: 'Memory exported', body: where, kind: 'success' })
    } catch (e) {
      toast({ title: 'Export failed', body: errMsg(e), kind: 'error' })
    }
  }
  const confirm = async () => {
    const what = pending
    setBusy(true)
    try {
      if (what === 'conversations') {
        await api.clearConversations()
        toast({ title: 'All conversations deleted', kind: 'success' })
      } else if (what === 'memory') {
        ctx.patch('yourNimbus.memory.items', [])
        toast({ title: 'Memory deleted', kind: 'success' })
      } else if (what === 'reset') {
        await api.resetAppData() // relaunches the app
      }
      setPending(null)
    } catch (e) {
      toast({ title: 'That didn’t work', body: errMsg(e), kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const dlg: Record<Exclude<Pending, null>, { title: string; body: string; label: string }> = {
    conversations: { title: 'Delete all conversations?', body: 'Every saved chat and Code session on this Mac is permanently deleted. This can’t be undone.', label: 'Delete all' },
    memory: { title: 'Delete memory?', body: memCount + (memCount === 1 ? ' memory item' : ' memory items') + ' will be permanently removed. Your instructions stay.', label: 'Delete memory' },
    reset: { title: 'Reset app data?', body: 'This erases your settings, conversations, memory and API keys, then restarts Nimbus as if it were newly installed. This can’t be undone.', label: 'Reset and restart' }
  }

  return (
    <>
      <Section title="Privacy">
        <Notice icon={<ShieldCheck size={18} />}>
          Nimbus keeps everything on this Mac. The only thing that leaves is the text you send to the model provider you chose, and it goes straight there. No accounts, no analytics.
        </Notice>
      </Section>

      <Section title="Preferences">
        <SRow
          title="Save chat history on this Mac"
          kw="local conversations history"
          description="Turn off to keep chats in memory only. Saved history is erased when you quit Nimbus."
          control={<Toggle checked={config.privacy.localConversations} label="Save chat history on this Mac" onChange={(v) => ctx.patch('privacy.localConversations', v)} />}
        />
        <SRow
          title="Telemetry"
          kw="analytics tracking usage data"
          description="Nimbus doesn't collect or send usage data."
          control={<Badge variant="success" size="md">Never</Badge>}
        />
      </Section>

      <Section title="Your data">
        <SRow title="Export conversations" kw="download backup" control={<Button icon={<Download size={14} />} onClick={exportChats}>Export data</Button>} />
        <SRow title="Export memory" kw="download markdown" control={<Button icon={<Download size={14} />} onClick={exportMemory} disabled={!memCount}>Export</Button>} />
        <SRow title="Show data folder" kw="finder reveal storage" description="Where Nimbus keeps your settings and conversations." control={<Button icon={<FolderOpen size={14} />} onClick={() => void api.revealDataFolder()}>Show</Button>} />
        <SRow title="Delete all conversations" kw="clear erase chats" description="Permanently delete every saved chat and Code session." control={<Button variant="danger" onClick={() => setPending('conversations')}>Delete…</Button>} />
        <SRow title="Delete memory" kw="clear erase remember" description={memCount ? memCount + ' saved ' + (memCount === 1 ? 'item' : 'items') + '.' : 'Nothing saved.'} control={<Button variant="danger" disabled={!memCount} onClick={() => setPending('memory')}>Delete…</Button>} />
        <SRow title="Reset app data" kw="factory reset wipe uninstall" description="Erase settings, conversations and keys, then restart." control={<Button variant="danger" onClick={() => setPending('reset')}>Reset…</Button>} />
      </Section>

      {pending && (
        <ConfirmDialog
          open
          danger
          title={dlg[pending].title}
          description={dlg[pending].body}
          confirmLabel={busy ? 'Working…' : dlg[pending].label}
          onConfirm={() => { if (!busy) void confirm() }}
          onCancel={() => setPending(null)}
        />
      )}
    </>
  )
}
