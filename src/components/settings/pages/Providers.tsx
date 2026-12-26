import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, RefreshCw } from 'lucide-react'
import { Button, Card, IconButton, Section, Segmented, Select, Spinner, Toggle } from '../../common'
import { api } from '../../../lib/api'
import { PROVIDERS_INFO, providerEnabled } from '../../../lib/providers'
import type { Effort, PermissionMode, ProviderConfig } from '../../../lib/types'
import { DText, Dot, Notice, SRow, errMsg, type PageCtx } from '../kit'
import { MlxPanel } from './MlxPanel'
import { useT } from '../../../lib/i18n/useT'

type Status = 'idle' | 'checking' | 'ok' | 'error'

// Kept across page switches so models you loaded stay in the dropdowns.
const modelCache: Record<string, string[]> = {}
const statusCache: Record<string, Status> = {}
const errorCache: Record<string, string> = {}

const SMALL_USES = [['mods', 'settings.providers.smallForMods'], ['memory', 'settings.providers.smallForMemory'], ['web', 'settings.providers.smallForWeb'], ['agent', 'settings.providers.smallAgent']] as const

const EMPTY: ProviderConfig = { baseURL: '', apiKey: '', model: '', enabled: true }

export function ProvidersPage({ ctx }: { ctx: PageCtx }) {
  const t = useT()
  const { config } = ctx
  const broadcast = config.desktop.broadcastMode
  const [models, setModels] = useState<Record<string, string[]>>({ ...modelCache })
  const [status, setStatus] = useState<Record<string, Status>>({ ...statusCache })
  const [errors, setErrors] = useState<Record<string, string>>({ ...errorCache })
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx
  const [reveal, setReveal] = useState<Record<string, boolean>>({})

  const mark = (id: string, s: Status, err = '') => {
    statusCache[id] = s
    errorCache[id] = err
    setStatus((x) => ({ ...x, [id]: s }))
    setErrors((x) => ({ ...x, [id]: err }))
  }

  const patchProvider = (id: string, p: Partial<ProviderConfig>) => {
    const cur = ctx.config.providers[id] ?? EMPTY
    ctx.patch('providers.' + id, { ...cur, ...p })
  }

  const updateModels = useCallback((id: string, list: string[]) => {
    modelCache[id] = list
    setModels((m) => ({ ...m, [id]: list }))
  }, [])
  const onMlxModels = useCallback((list: string[]) => updateModels('localmlx', list), [updateModels])

  const loadModels = useCallback(async (id: string, quiet = false) => {
    const p = ctxRef.current.config.providers[id] ?? EMPTY
    if (!quiet) mark(id, 'checking')
    try {
      const list = await api.listModels(id, { baseURL: p.baseURL, apiKey: p.apiKey })
      modelCache[id] = list
      setModels((m) => ({ ...m, [id]: list }))
      if (!quiet) mark(id, 'ok')
    } catch (e) {
      if (!quiet) mark(id, 'error', errMsg(e))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const test = async (id: string) => {
    const p = ctx.config.providers[id] ?? EMPTY
    mark(id, 'checking')
    try {
      const res = await api.checkProvider(id, { baseURL: p.baseURL, apiKey: p.apiKey })
      if (res.ok) mark(id, 'ok')
      else mark(id, 'error', res.error || t('settings.providers.connectionFailed'))
    } catch (e) {
      mark(id, 'error', errMsg(e))
    }
  }

  // Quietly fetch the default provider's models so the default-model menu is useful.
  const defId = providerEnabled(config, config.defaults.providerId) ? config.defaults.providerId : (PROVIDERS_INFO.find((p) => providerEnabled(config, p.id))?.id || config.defaults.providerId)
  useEffect(() => {
    if (!modelCache[defId]) void loadModels(defId, true)
  }, [defId, loadModels])

  const setDefaultProvider = (id: string) => {
    const keep = (modelCache[id] ?? []).includes(ctx.config.defaults.model)
    ctx.update((c) => ({
      ...c,
      defaultProviderId: id,
      defaults: { ...c.defaults, providerId: id, model: keep ? c.defaults.model : c.providers[id]?.model || '' }
    }))
  }

  const smallId = config.smallModel.providerId
  useEffect(() => {
    if (smallId && !modelCache[smallId]) void loadModels(smallId, true)
  }, [smallId, loadModels])
  const smallModels = Array.from(new Set([...(models[smallId] ?? []), ...(config.smallModel.model ? [config.smallModel.model] : [])]))

  const defModels = Array.from(new Set([...(models[defId] ?? []), ...(config.defaults.model ? [config.defaults.model] : [])]))

  return (
    <>
      <Section title={t('settings.providers.defaults')} description={t('settings.providers.usedForEveryNewChat')}>
        <SRow
          title={t('settings.providers.defaultProvider')}
          control={
            <Select
              width={220}
              value={defId}
              aria-label={t('settings.providers.defaultProvider')}
              options={PROVIDERS_INFO.filter((p) => providerEnabled(config, p.id)).map((p) => ({ value: p.id, label: p.name }))}
              onChange={setDefaultProvider}
            />
          }
        />
        <SRow
          title={t('settings.providers.defaultModel')}
          description={defModels.length ? undefined : t('settings.providers.loadModelsOrTypeId')}
          control={
            <div className="st-inline-gap">
              {defModels.length ? (
                <Select
                  width={260}
                  searchable
                  value={config.defaults.model || ''}
                  placeholder={t('settings.providers.chooseAModel')}
                  aria-label={t('settings.providers.defaultModel')}
                  options={defModels.map((m) => ({ value: m, label: m }))}
                  onChange={(m) => ctx.patch('defaults.model', m)}
                />
              ) : (
                <DText className="st-w-260" mono value={config.defaults.model} placeholder={t('settings.providers.modelId')} aria-label={t('settings.providers.defaultModel')} onCommit={(v) => ctx.patch('defaults.model', v.trim())} />
              )}
              <IconButton label={t('settings.providers.reloadModels')} icon={<RefreshCw size={15} />} onClick={() => void loadModels(defId)} />
            </div>
          }
        />
        <SRow
          title={t('settings.providers.defaultEffort')}
          description={t('settings.providers.howMuchThinkingTheModel')}
          control={
            <Segmented<Effort>
              aria-label={t('settings.providers.defaultEffort')}
              value={config.defaults.effort}
              onChange={(v) => ctx.patch('defaults.effort', v)}
              options={[{ value: 'low', label: t('settings.providers.effortLow') }, { value: 'medium', label: t('settings.providers.effortMedium') }, { value: 'high', label: t('settings.providers.effortHigh') }]}
            />
          }
        />
        <SRow
          title={t('settings.providers.defaultPermissionMode')}
          description={t('settings.providers.manualAsksBeforeUsingTools')}
          control={
            <Segmented<PermissionMode>
              aria-label={t('settings.providers.defaultPermissionMode')}
              value={config.defaults.permissionMode}
              onChange={(v) => ctx.patch('defaults.permissionMode', v)}
              options={[{ value: 'manual', label: t('settings.providers.modeManual') }, { value: 'auto', label: t('settings.providers.modeAuto') }, { value: 'acceptEdits', label: t('settings.providers.modeAcceptEdits') }, { value: 'dontAsk', label: t('settings.providers.modeDontAsk') }]}
            />
          }
        />
      </Section>

      <Section title={t('settings.providers.smallModel')} description={t('settings.providers.smallModelDesc')}>
        <SRow
          title={t('settings.providers.smallProvider')}
          control={
            <Select
              width={220}
              value={smallId || 'off'}
              aria-label={t('settings.providers.smallProvider')}
              options={[{ value: 'off', label: t('settings.providers.smallOff') }, ...PROVIDERS_INFO.filter((p) => providerEnabled(config, p.id)).map((p) => ({ value: p.id, label: p.name }))]}
              onChange={(id) => ctx.patch('smallModel', { ...config.smallModel, providerId: id === 'off' ? '' : id, model: id === 'off' ? '' : config.providers[id]?.model || '' })}
            />
          }
        />
        {smallId && (
          <SRow
            title={t('settings.providers.smallModelName')}
            description={smallModels.length ? undefined : t('settings.providers.loadModelsOrTypeId')}
            control={
              <div className="st-inline-gap">
                {smallModels.length ? (
                  <Select
                    width={260}
                    searchable
                    value={config.smallModel.model}
                    placeholder={t('settings.providers.chooseAModel')}
                    aria-label={t('settings.providers.smallModelName')}
                    options={smallModels.map((m) => ({ value: m, label: m }))}
                    onChange={(m) => ctx.patch('smallModel.model', m)}
                  />
                ) : (
                  <DText className="st-w-260" mono value={config.smallModel.model} placeholder={t('settings.providers.modelId')} aria-label={t('settings.providers.smallModelName')} onCommit={(v) => ctx.patch('smallModel.model', v.trim())} />
                )}
                <IconButton label={t('settings.providers.reloadModels')} icon={<RefreshCw size={15} />} onClick={() => void loadModels(smallId)} />
              </div>
            }
          />
        )}
        {smallId && SMALL_USES.map(([use, key]) => (
          <SRow
            key={use}
            title={t(key)}
            description={use === 'agent' ? t('settings.providers.smallAgentDesc') : undefined}
            control={<Toggle checked={config.smallModel[use]} label={t(key)} onChange={(v) => ctx.patch('smallModel.' + use, v)} />}
          />
        ))}
      </Section>

      <Section title={t('settings.providers.providers')} description={t('settings.providers.connectLocalOrCloudModels')}>
        {broadcast && <Notice tone="neutral">{t('settings.providers.broadcastModeIsOnSo')}</Notice>}
        <div className="st-cards">
          {PROVIDERS_INFO.map((p) => {
            const prov = config.providers[p.id] ?? EMPTY
            const enabled = providerEnabled(config, p.id)
            const st = status[p.id] || 'idle'
            const list = models[p.id]
            const showKey = !broadcast && !!reveal[p.id]
            return (
              <Card key={p.id} className={'st-prov' + (enabled ? '' : ' is-off')} padding={16}>
                <div className="st-prov-head">
                  <div className="st-prov-id">
                    <div className="st-prov-name">{p.name}</div>
                    <div className="st-prov-desc">{p.description}</div>
                  </div>
                  <span className={'st-status is-' + st}>
                    {!enabled ? <Dot tone="idle" /> : st === 'checking' ? <Spinner size={12} /> : <Dot tone={st === 'ok' ? 'ok' : st === 'error' ? 'error' : 'idle'} />}
                    {!enabled ? t('settings.providers.statusOff') : st === 'ok' ? t('settings.providers.statusConnected') : st === 'checking' ? t('settings.providers.statusChecking') : st === 'error' ? t('settings.providers.statusOffline') : t('settings.providers.statusNotTested')}
                  </span>
                  <Toggle checked={enabled} label={t(enabled ? 'settings.providers.turnOffProvider' : 'settings.providers.turnOnProvider', { name: p.name })} onChange={(v) => patchProvider(p.id, { enabled: v })} />
                </div>

                {p.id === 'localmlx' && <MlxPanel ctx={ctx} onModels={onMlxModels} />}

                <div className="st-prov-fields">
                  {p.type === 'openai' && p.id !== 'localmlx' && (
                    <DText
                      label={t('settings.providers.baseUrl')}
                      mono
                      value={prov.baseURL}
                      placeholder={p.defaultBaseURL || t('settings.providers.baseUrlPlaceholder')}
                      onCommit={(v) => patchProvider(p.id, { baseURL: v.trim() })}
                    />
                  )}
                  {(p.requiresKey || p.id === 'custom') && (
                    <DText
                      label={p.requiresKey ? t('settings.providers.apiKey') : t('settings.providers.apiKeyOptional')}
                      mono
                      className={broadcast ? 'st-masked is-hard' : ''}
                      type={showKey ? 'text' : 'password'}
                      autoComplete="off"
                      value={prov.apiKey}
                      placeholder={p.requiresKey ? t('settings.providers.apiKeyPlaceholder') : t('settings.providers.keyPlaceholder')}
                      onCommit={(v) => patchProvider(p.id, { apiKey: v.trim() })}
                      trailing={
                        broadcast ? undefined : (
                          <button type="button" className="st-eye" aria-label={showKey ? t('settings.providers.hideKey') : t('settings.providers.showKey')} onClick={() => setReveal((r) => ({ ...r, [p.id]: !r[p.id] }))}>
                            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        )
                      }
                    />
                  )}
                  {list && list.length > 0 ? (
                    <label className="nb-field-wrap">
                      <span className="nb-field-label">{t('settings.providers.model')}</span>
                      <Select
                        searchable
                        width="100%"
                        value={prov.model || ''}
                        placeholder={t('settings.providers.chooseAModel')}
                        aria-label={t('settings.providers.modelForProvider', { name: p.name })}
                        options={[...(prov.model && !list.includes(prov.model) ? [prov.model] : []), ...list].map((m) => ({ value: m, label: m }))}
                        onChange={(m) => patchProvider(p.id, { model: m })}
                      />
                    </label>
                  ) : (
                    <DText label={t('settings.providers.model')} mono value={prov.model} placeholder={t('settings.providers.loadModelsOrTypeAn')} onCommit={(v) => patchProvider(p.id, { model: v.trim() })} />
                  )}
                </div>

                <div className="st-prov-actions">
                  <Button size="sm" onClick={() => void loadModels(p.id)} disabled={!enabled || st === 'checking'}>
                    {list ? t('settings.providers.reloadModelsCount', { count: list.length }) : t('settings.providers.loadModels')}
                  </Button>
                  <Button size="sm" onClick={() => void test(p.id)} disabled={!enabled || st === 'checking'}>{t('settings.providers.testConnection')}</Button>
                  {config.defaults.providerId !== p.id && enabled && (
                    <Button size="sm" variant="ghost" onClick={() => setDefaultProvider(p.id)}>{t('settings.providers.makeDefault')}</Button>
                  )}
                </div>
                {errors[p.id] && <div className="st-error">{errors[p.id]}</div>}
              </Card>
            )
          })}
        </div>
      </Section>
    </>
  )
}
