import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge, Button, Section, Select, Spinner, Toggle } from '../../common'
import { api } from '../../../lib/api'
import type { McpServerState } from '../../../lib/types'
import { Dot, Link, Notice, SRow, errMsg, type PageCtx } from '../kit'
import { AllowedSitesModal, siteSummary } from '../managers'

export const COOKIE_OPTIONS = [
  { value: 'quit' as const, label: 'Until quit' },
  { value: 'forever' as const, label: 'Forever' },
  { value: 'per-session' as const, label: 'Per session' }
]

type Perm = 'granted' | 'denied' | 'unknown'
interface Perms { accessibility: Perm; screenRecording: Perm }

function permBadge(v: Perm | undefined) {
  if (v === 'granted') return <Badge variant="success" size="md">Granted</Badge>
  if (v === 'denied') return <Badge variant="danger" size="md">Denied</Badge>
  return <Badge size="md">Unknown</Badge>
}

export function CapabilitiesPage({ ctx }: { ctx: PageCtx }) {
  const c = ctx.config.capabilities
  const [sites, setSites] = useState(false)
  const [mcp, setMcp] = useState<McpServerState[] | null>(null)
  const [perms, setPerms] = useState<Perms | null>(null)
  const [permsBusy, setPermsBusy] = useState(false)
  const [permsErr, setPermsErr] = useState('')

  useEffect(() => {
    let live = true
    api.mcpList().then((l) => live && setMcp(l)).catch(() => live && setMcp(null))
    return () => { live = false }
  }, [])

  const loadPerms = useCallback(async () => {
    setPermsBusy(true)
    try {
      const p = await api.osPermissions()
      setPerms(p)
      setPermsErr('')
    } catch (e) {
      setPermsErr(errMsg(e))
      setPerms((prev) => prev ?? { accessibility: 'unknown', screenRecording: 'unknown' })
    } finally {
      setPermsBusy(false)
    }
  }, [])
  useEffect(() => { void loadPerms() }, [loadPerms])

  const total = c.mcpServers.length
  const enabled = c.mcpServers.filter((s) => s.enabled).length
  const ready = mcp ? mcp.filter((s) => s.status === 'ready').length : 0
  const tools = mcp ? mcp.filter((s) => s.status === 'ready').reduce((n, s) => n + s.tools.length, 0) : 0
  const t = (k: string) => (v: boolean) => ctx.patch('capabilities.' + k, v)
  const deniedHint = ' Grant it in System Settings › Privacy & Security.'

  return (
    <>
      <Section title="Capabilities">
        <SRow
          title="Artifacts"
          description="Show a Preview button on HTML and SVG code blocks, so you can see the result right in the chat."
          control={<Toggle checked={c.artifacts} label="Artifacts" onChange={t('artifacts')} />}
        />
      </Section>

      <Section title="Tools Nimbus can use" description="These decide what the Code agent is allowed to do. Each action can still ask your permission first.">
        <SRow
          title="Files"
          kw="read write edit glob grep"
          description="Read, search, create and edit files on this Mac."
          control={<Toggle checked={c.fileTools} label="Files" onChange={t('fileTools')} />}
        />
        <SRow
          title="Shell"
          kw="terminal bash command"
          description="Run commands in a terminal, like git, npm or a build."
          control={<Toggle checked={c.shellTool} label="Shell" onChange={t('shellTool')} />}
        />
        <SRow
          title="Browser and web"
          kw="fetch search internet websites"
          description="Fetch web pages and search the web."
          control={<Toggle checked={c.browserTools} label="Browser and web" onChange={t('browserTools')} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title="Auto-open files Nimbus writes"
          kw="html images pdf"
          description="HTML, images, PDFs and videos Nimbus writes open in the built-in browser."
          control={<Toggle checked={c.autoOpenFiles} disabled={!c.browserTools} label="Auto-open files" onChange={t('autoOpenFiles')} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title="Keep cookies"
          description="Browser tabs keep cookies and logins across restarts in one saved browser. Per session gives each Code session its own copy."
          control={<Select width={180} value={c.keepCookies} disabled={!c.browserTools} aria-label="Keep cookies" options={COOKIE_OPTIONS} onChange={(v) => ctx.patch('capabilities.keepCookies', v)} />}
        />
        <SRow
          indent={1}
          disabled={!c.browserTools}
          title="Allowed websites"
          description={siteSummary(c.allowedSites)}
          control={<Button disabled={!c.browserTools} onClick={() => setSites(true)}>Manage</Button>}
        />
      </Section>

      <Section title="Computer use">
        <SRow
          title="Computer use"
          kw="accessibility screen recording control apps desktop"
          description="Let Nimbus see and operate apps on this Mac, in the background or with full control of your screen. This is powerful: enabled sessions work like someone at your keyboard, so only turn it on when you trust the task."
          control={<Toggle checked={c.computerUse} label="Computer use" onChange={t('computerUse')} />}
        >
          {c.computerUse && (
            <Notice tone="warn">
              Computer use is on. Nimbus needs macOS Accessibility and Screen Recording permission below, and can change files or send messages in the apps it touches.
            </Notice>
          )}
        </SRow>
      </Section>

      <Section
        title="Permissions"
        description="macOS access Nimbus needs for computer use."
        action={<Button size="sm" icon={permsBusy ? <Spinner size={13} /> : <RefreshCw size={13} />} onClick={() => void loadPerms()}>Refresh</Button>}
      >
        {permsErr && <Notice tone="warn">Couldn’t check permissions: {permsErr}</Notice>}
        <SRow
          title="Accessibility"
          kw="macos permission accessibility control apps"
          description={perms?.accessibility === 'denied' ? 'Lets Nimbus control apps and the keyboard.' + deniedHint : 'Lets Nimbus control apps and the keyboard.'}
          control={perms ? permBadge(perms.accessibility) : <Badge size="md">Checking…</Badge>}
        />
        <SRow
          title="Screen recording"
          kw="macos permission screen recording see screen"
          description={perms?.screenRecording === 'denied' ? 'Lets Nimbus see what is on your screen.' + deniedHint : 'Lets Nimbus see what is on your screen.'}
          control={perms ? permBadge(perms.screenRecording) : <Badge size="md">Checking…</Badge>}
        />
      </Section>

      <Section title="Connectors">
        <SRow
          title="MCP servers"
          kw="connectors plugins tools"
          description={
            <span className="st-inline">
              {total === 0 ? (
                'No MCP servers yet. Connectors give Nimbus extra tools, like a database or a search service.'
              ) : (
                <>
                  <Dot tone={ready > 0 ? 'ok' : 'idle'} />
                  {enabled} of {total} enabled{mcp ? ' · ' + ready + ' running · ' + tools + ' tools available' : ''}.
                </>
              )}{' '}
              <Link onClick={() => ctx.goto('plugins')}>Manage in Plugins</Link>
            </span>
          }
          control={<Button onClick={() => ctx.goto('plugins')}>Open Plugins</Button>}
        />
      </Section>
      <AllowedSitesModal open={sites} onClose={() => setSites(false)} ctx={ctx} />
    </>
  )
}
