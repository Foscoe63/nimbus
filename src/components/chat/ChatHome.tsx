import { forwardRef, useImperativeHandle, useRef } from 'react'
import { ArrowDown, Ghost, MessageCircle } from 'lucide-react'
import { IconButton, Menu, greetingFor, type MenuItem } from '../common'
import type { AppConfig, Attachment, Conversation, Effort, PermissionMode, Project, SkillInfo } from '../../lib/types'
import { PageHeader } from '../shell/PageHeader'
import { suggestionPrompts } from '../shell/exploreData'
import { Composer, type ComposerHandle } from './Composer'
import { ModBand, ModStatusLine } from '../mods/ModsChrome'
import { ModelPicker, PermissionPicker, ProjectPicker } from './Pickers'
import { NimbusMark } from './NimbusMark'
import { useT } from '../../lib/i18n/useT'

export interface ChatHomeProps {
  config: AppConfig
  projects: Project[]
  models: Record<string, string[]>
  skills: SkillInfo[]
  loadingModels: boolean
  providerId: string
  model: string
  effort: Effort
  permissionMode: PermissionMode
  draftProjectId: string | null
  seed: { text: string; nonce: number } | null
  recents: Conversation[]
  onDraftProject(id: string | null): void
  onSend(text: string, attachments: Attachment[]): boolean
  onPickModel(providerId: string, model: string): void
  onEffort(e: Effort): void
  onPermission(m: PermissionMode): void
  onLoadModels(): void
  onManageProviders(): void
  onNewProject(): void
  onAddFolder(): void
  onToggleMemory(on: boolean): void
  incognito?: boolean
  onToggleIncognito(): void
  onOpenConversation(id: string): void
  onShowAll(): void
  onWarn(message: string): void
}

/** New-chat screen: greeting, big composer, project / model / permission pickers, Recents. */
export const ChatHome = forwardRef<ComposerHandle, ChatHomeProps>(function ChatHome(p, ref) {
  const t = useT()
  const inner = useRef<ComposerHandle>(null)
  useImperativeHandle(ref, () => ({
    focus: () => inner.current?.focus(),
    setText: (t) => inner.current?.setText(t),
    addAttachments: (a) => inner.current?.addAttachments(a),
    pickFiles: async () => { await inner.current?.pickFiles() }
  }), [])
  const name = p.config.profile.name.trim()
  const incognito = p.incognito ?? !p.config.privacy.localConversations
  const suggestions = p.config.code.promptSuggestions ? suggestionPrompts(4) : []
  const recentItems: MenuItem[] = p.recents.slice(0, 8).map((c) => ({
    id: c.id,
    label: c.title,
    icon: <MessageCircle size={15} />,
    onSelect: () => p.onOpenConversation(c.id)
  }))
  if (recentItems.length) recentItems.push({ id: 'sep', type: 'separator' }, { id: 'all', label: t('chat.home.showAll'), onSelect: p.onShowAll })

  return (
    <div className="ch-home">
      <PageHeader
        right={
          <IconButton
            label={incognito ? t('chat.home.incognitoOn') : t('chat.home.incognitoOff')}
            icon={<Ghost size={17} />}
            active={incognito}
            size="md"
            onClick={p.onToggleIncognito}
          />
        }
      />
      <div className="ch-home-center">
        <h1 className="ch-greeting">
          <NimbusMark size={34} className="ch-greeting-mark" />
          <span>
            {greetingFor()}
            {name ? ', ' : ''}
            {name && <span data-sensitive>{name}</span>}
          </span>
        </h1>
        {incognito && <div className="ch-incognito">{t('chat.home.incognitoNotice')}</div>}
        <div className="ch-home-box">
          <ModBand />
          <Composer
            ref={inner}
            variant="home"
            placeholder={t('chat.home.placeholder')}
            config={p.config}
            skills={p.skills}
            seedText={p.seed?.text}
            seedKey={p.seed?.nonce}
            autoFocus
            onSend={p.onSend}
            onStop={() => undefined}
            onAddFolder={p.onAddFolder}
            onToggleMemory={p.onToggleMemory}
            onWarn={p.onWarn}
          />
          <ModStatusLine />
          <div className="cm-row">
            <ProjectPicker
              projects={p.projects}
              selectedId={p.draftProjectId}
              onSelect={p.onDraftProject}
              onNewProject={p.onNewProject}
              onAddFolder={p.onAddFolder}
            />
            <span className="nb-spacer" />
            <ModelPicker
              config={p.config}
              models={p.models}
              providerId={p.providerId}
              model={p.model}
              effort={p.effort}
              loading={p.loadingModels}
              onPick={p.onPickModel}
              onEffort={p.onEffort}
              onLoadModels={p.onLoadModels}
              onManageProviders={p.onManageProviders}
            />
            <PermissionPicker value={p.permissionMode} onChange={p.onPermission} />
          </div>
          {suggestions.length > 0 && (
            <div className="ch-suggest" role="list" aria-label={t('chat.home.suggestionsAria')}>
              {suggestions.map((s) => (
                <button
                  key={s.title}
                  type="button"
                  role="listitem"
                  className="ch-suggest-chip"
                  onClick={() => inner.current?.setText(s.prompt)}
                >
                  {s.title}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="ch-home-foot">
        <Menu
          placement="top"
          minWidth={280}
          items={recentItems}
          emptyText={t('chat.home.noChats')}
          disabled={!recentItems.length}
          trigger={(tp) => (
            <button type="button" className="ch-recents-btn" {...tp} disabled={!recentItems.length}>
              <span className="ch-recents-thumb" aria-hidden="true"><i /><i /><i /></span>
              {t('chat.home.recents')}
              <ArrowDown size={14} />
            </button>
          )}
        />
      </div>
    </div>
  )
})