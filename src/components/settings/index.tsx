import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight, Bell, CodeXml, ConciergeBell, Gauge, HeartPulse, KeyRound, Layers, Monitor, Palette, Plug, Briefcase, Server, ShieldCheck, User
} from 'lucide-react'
import { Modal, SearchInput, useEscape } from '../common'
import type { AppConfig } from '../../lib/types'
import '../../styles/settings.css'
import { SearchCtx, matches, session, setIn, type PageCtx } from './kit'
import { AccountPage } from './pages/Account'
import { ProvidersPage } from './pages/Providers'
import { UsagePage } from './pages/Usage'
import { AppearancePage } from './pages/Appearance'
import { YourNimbusPage } from './pages/YourNimbus'
import { CapabilitiesPage } from './pages/Capabilities'
import { NotificationsPage } from './pages/Notifications'
import { PrivacyPage } from './pages/Privacy'
import { WellbeingPage } from './pages/Wellbeing'
import { PluginsPage } from './pages/Plugins'
import { ModsPage } from './pages/Mods'
import { CodePage } from './pages/Code'
import { AlwaysAllowPage } from './pages/AlwaysAllow'
import { DesktopPage } from './pages/Desktop'
import { ShortcutsPage } from './pages/Shortcuts'
import { makeT, resolveLocale } from '../../lib/i18n'

export interface SettingsModalProps {
  open: boolean
  onClose(): void
  config: AppConfig
  onConfigChange(next: AppConfig): void
  /**
   * 'account' | 'providers' | 'usage' | 'appearance' | 'your-nimbus' | 'capabilities' | 'notifications' | 'privacy'
   * | 'wellbeing' | 'mods' | 'plugins' (| 'plugins/connectors' | 'plugins/skills' | 'plugins/agents') | 'code' | 'desktop' | 'desktop/shortcuts'
   */
  initialPage?: string
}

interface PageDef {
  id: string
  label: string
  icon: ReactNode
  group: number
  /** Row titles / keywords on the page; lets the rail search find pages by what is inside them. */
  index: string
}

const PAGES: PageDef[] = [
  { id: 'account', label: 'Account', icon: <User size={16} />, group: 0, index: 'name profile sign-in connected providers export conversations data' },
  { id: 'providers', label: 'Providers', icon: <Server size={16} />, group: 0, index: 'default provider model effort permission mode base url api key load models test connection lm studio ollama custom anthropic openai local mlx apple silicon hugging face download' },
  { id: 'usage', label: 'Usage', icon: <Gauge size={16} />, group: 0, index: 'tokens today week 30 days by model largest conversations chart' },
  { id: 'appearance', label: 'Appearance', icon: <Palette size={16} />, group: 1, index: 'theme gold noir color theme dark light interface font response font text size transcript width zoom motion contrast popups dynamic conversations scroll single-key shortcuts code theme code font size preview' },
  { id: 'your-nimbus', label: 'Your Nimbus', icon: <ConciergeBell size={16} />, group: 1, index: 'instructions system prompt memory use memory search chats generate sensitive import export memory items' },
  { id: 'capabilities', label: 'Capabilities', icon: <Briefcase size={16} />, group: 1, index: 'artifacts tools files shell browser web auto-open files keep cookies allowed websites mcp connectors computer use accessibility screen recording permissions granted denied macos' },
  { id: 'notifications', label: 'Notifications', icon: <Bell size={16} />, group: 1, index: 'finished responses questions permission requests scheduled tasks code session updates projects sound dock bounce draw attention test notification macos system settings' },
  { id: 'privacy', label: 'Privacy', icon: <ShieldCheck size={16} />, group: 1, index: 'save chat history telemetry export data delete conversations delete memory reset app data erase' },
  { id: 'wellbeing', label: 'Wellbeing', icon: <HeartPulse size={16} />, group: 1, index: 'break reminders quiet hours days time focus' },
  { id: 'mods', label: 'Mods', icon: <Layers size={16} />, group: 2, index: 'mods panels status bar above prompt command switchboard new mod install zip export publish port claude code mods folder delete reload hooks' },
  { id: 'plugins', label: 'Plugins', icon: <Plug size={16} />, group: 2, index: 'mcp servers connectors skills agents subagents add server enable disable restart remove skills folder local plugins manifest plugins folder' },
  { id: 'code', label: 'Code', icon: <CodeXml size={16} />, group: 2, index: 'personal instructions auto memory project memory agents.md claude.md auto-best model strongest auto-approve classifier output style settings file config branch prefix label sessions transcript view dynamic workflows prompt suggestions summary next steps unrelated task max agent steps pull requests import claude merge migrate claude desktop code configs draft tools ios simulator iphone simctl bypass permissions archive inactive worktree trusted folders sandbox strict seatbelt network dangerouslyDisableSandbox ssh hosts remote environments buddy webhook desk notifier hooks lifecycle PreToolUse PostToolUse command matcher sleep keep awake battery' },
  { id: 'always-allow', label: 'Always Allow', icon: <KeyRound size={16} />, group: 2, index: 'always allow remembered permissions rules bash prefixes file access network host approvals allowlist delete remove' },
  { id: 'desktop', label: 'Desktop app', icon: <Monitor size={16} />, group: 3, index: 'version release channel run on startup login quick access shortcut keyboard shortcuts menu bar downloads enter sends message storage storage folder trusted folders broadcast mode links built-in browser hardware acceleration restart' }
]

const ALIASES: Record<string, string> = {
  'your-claude': 'your-nimbus', yournimbus: 'your-nimbus', memory: 'your-nimbus',
  mcp: 'plugins', plugin: 'plugins', connectors: 'plugins/connectors', skills: 'plugins/skills', agents: 'plugins/agents', mod: 'mods',
  shortcuts: 'desktop/shortcuts', 'keyboard-shortcuts': 'desktop/shortcuts', 'api-keys': 'providers', billing: 'usage', permissions: 'always-allow', alwaysallow: 'always-allow', remembered: 'always-allow'
}

const LS_KEY = 'nimbus.settings.page'

function resolve(id?: string | null): string | null {
  if (!id) return null
  const a = ALIASES[id] ?? id
  const [base, sub] = a.split('/')
  if (!PAGES.some((p) => p.id === base)) return null
  if (sub && !((base === 'desktop' && sub === 'shortcuts') || (base === 'plugins' && ['connectors', 'skills', 'agents'].includes(sub)))) return base
  return a
}

function remembered(): string | null {
  try { return resolve(localStorage.getItem(LS_KEY)) } catch { return null }
}

export function SettingsModal({ open, onClose, config, onConfigChange, initialPage }: SettingsModalProps) {
  if (session.hw === null) session.hw = config.desktop.hardwareAcceleration

  const [page, setPage] = useState<string>(() => resolve(initialPage) ?? remembered() ?? 'account')
  const [query, setQuery] = useState('')
  const scroller = useRef<HTMLDivElement | null>(null)

  // Always read the newest config when several edits land in one tick.
  const cfgRef = useRef(config)
  useEffect(() => { cfgRef.current = config }, [config])
  const emit = useRef(onConfigChange)
  emit.current = onConfigChange

  const update = useCallback((fn: (c: AppConfig) => AppConfig) => {
    const next = fn(cfgRef.current)
    cfgRef.current = next
    emit.current(next)
  }, [])
  const patch = useCallback((path: string, value: unknown) => update((c) => setIn(c, path.split('.'), value)), [update])

  const goto = useCallback((id: string) => {
    const r = resolve(id)
    if (!r) return
    setPage(r)
    try { localStorage.setItem(LS_KEY, r.split('/')[0]) } catch { /* private mode */ }
  }, [])

  // (Re)open on the requested page.
  useEffect(() => {
    if (!open) return
    setPage(resolve(initialPage) ?? remembered() ?? 'account')
    setQuery('')
  }, [open, initialPage])

  const [base, sub = ''] = page.split('/')
  const q = query.trim()

  const visible = useMemo(
    () => PAGES.filter((p) => !q || matches(q, p.label) || matches(q, p.index)),
    [q]
  )

  // If the search hides the page you're on, move to the first page that still matches.
  useEffect(() => {
    if (q && visible.length && !visible.some((p) => p.id === base)) setPage(visible[0].id)
  }, [q, visible, base])

  useEscape(open && !!query, () => setQuery(''))

  useEffect(() => { scroller.current?.scrollTo({ top: 0 }) }, [page])

  const cur = PAGES.find((p) => p.id === base)
  // When the page name itself matches, show the whole page; otherwise only matching rows.
  const rowQuery = cur && q && !matches(q, cur.label) ? q : ''

  const ctx: PageCtx = { config, patch, update, goto, sub, close: onClose }

  let body: ReactNode = null
  switch (base) {
    case 'account': body = <AccountPage ctx={ctx} />; break
    case 'providers': body = <ProvidersPage ctx={ctx} />; break
    case 'usage': body = <UsagePage ctx={ctx} />; break
    case 'appearance': body = <AppearancePage ctx={ctx} />; break
    case 'your-nimbus': body = <YourNimbusPage ctx={ctx} />; break
    case 'capabilities': body = <CapabilitiesPage ctx={ctx} />; break
    case 'notifications': body = <NotificationsPage ctx={ctx} />; break
    case 'privacy': body = <PrivacyPage ctx={ctx} />; break
    case 'wellbeing': body = <WellbeingPage ctx={ctx} />; break
    case 'mods': body = <ModsPage ctx={ctx} />; break
    case 'plugins': body = <PluginsPage ctx={ctx} />; break
    case 'code': body = <CodePage ctx={ctx} />; break
    case 'always-allow': body = <AlwaysAllowPage ctx={ctx} />; break
    case 'desktop': body = sub === 'shortcuts' ? <ShortcutsPage ctx={ctx} /> : <DesktopPage ctx={ctx} />; break
  }

  const t = makeT(resolveLocale(config.desktop.locale ?? ''))
  const railLabel = (id: string): string => {
    const key: Record<string, string> = { account: 'settings.account', providers: 'settings.providers', usage: 'settings.usage', appearance: 'settings.appearance', 'your-nimbus': 'settings.yourNimbus', capabilities: 'settings.capabilities', notifications: 'settings.notifications', privacy: 'settings.privacy', wellbeing: 'settings.wellbeing', mods: 'settings.mods', plugins: 'settings.plugins', code: 'settings.code', 'always-allow': 'settings.alwaysAllow', desktop: 'settings.desktop' }
    return key[id] ? t(key[id]) : (visible.find((p) => p.id === id)?.label ?? id)
  }
  const groups = [0, 1, 2, 3].map((g) => visible.filter((p) => p.group === g)).filter((g) => g.length)

  return (
    <Modal open={open} onClose={onClose} title={t('settings.title')} width={1020} height={775} className="st-modal">
      <div className="st-root">
        <nav className="st-rail" aria-label={t('settings.pagesAria')}>
          <div className="st-rail-search">
            <SearchInput value={query} onChange={setQuery} placeholder={t('settings.searchPlaceholder')} size="md" />
          </div>
          <div className="st-rail-scroll">
            {groups.map((g, i) => (
              <div key={i} className="st-rail-group">
                {g.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={'st-rail-item' + (p.id === base ? ' is-on' : '')}
                    aria-current={p.id === base ? 'page' : undefined}
                    onClick={() => goto(p.id)}
                  >
                    {p.icon}
                    <span>{railLabel(p.id)}</span>
                  </button>
                ))}
              </div>
            ))}
            {groups.length === 0 && <div className="st-rail-empty">{t('settings.noMatch', { query: q })}</div>}
          </div>
          <button type="button" className="st-rail-foot" onClick={() => goto('providers')}>
            <span>{t('settings.apiKeys')}</span>
            <ArrowUpRight size={15} />
          </button>
        </nav>
        <div className="st-content" ref={scroller} data-page={page}>
          <SearchCtx.Provider value={rowQuery}>
            <div className="st-page" key={page}>{body}</div>
          </SearchCtx.Provider>
        </div>
      </div>
    </Modal>
  )
}
