import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, RefreshCw } from 'lucide-react'
import { Button, Card, IconButton, Section, Segmented, Select, Spinner, Toggle } from '../../common'
import { api } from '../../../lib/api'
import { PROVIDERS_INFO, providerEnabled } from '../../../lib/providers'
import type { Effort, PermissionMode, ProviderConfig } from '../../../lib/types'
import { DText, Dot, Notice, SRow, errMsg, type PageCtx } from '../kit'

type Status = 'idle' | 'checking' | 'ok' | 'error'

// Kept across page switches so models you loaded stay in the dropdowns.
const modelCache: Record<string, string[]> = {}
const statusCache: Record<string, Status> = {}
const errorCache: Record<string, string> = {}

const EMPTY: ProviderConfig = { baseURL: '', apiKey: '', model: '', enabled: true }

export function ProvidersPage({ ctx }: { ctx: PageCtx }) {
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
      else mark(id, 'error', res.error || 'Connection failed')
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
      defaults: { ...c.defaults, providerId: id, model: keep ? c.defaults.model : c.providers[id]?.model || c.defaults.model }
    }))
  }

  const defModels = Array.from(new Set([...(models[defId] ?? []), ...(config.defaults.model ? [config.defaults.model] : [])]))

  return (
    <>
      <Section title="Defaults" description="Used for every new chat and Code session. You can still change these per conversation.">
        <SRow
          title="Default provider"
          control={
            <Select
              width={220}
              value={defId}
              aria-label="Default provider"
              options={PROVIDERS_INFO.filter((p) => providerEnabled(config, p.id)).map((p) => ({ value: p.id, label: p.name }))}
              onChange={setDefaultProvider}
            />
          }
        />
        <SRow
          title="Default model"
          description={defModels.length ? undefined : 'Load models below, or type a model id.'}
          control={
            <div className="st-inline-gap">
              {defModels.length ? (
                <Select
                  width={260}
                  searchable
                  value={config.defaults.model || ''}
                  placeholder="Choose a model"
                  aria-label="Default model"
                  options={defModels.map((m) => ({ value: m, label: m }))}
                  onChange={(m) => ctx.patch('defaults.model', m)}
                />
              ) : (
                <DText className="st-w-260" mono value={config.defaults.model} placeholder="model id" aria-label="Default model" onCommit={(v) => ctx.patch('defaults.model', v.trim())} />
              )}
              <IconButton label="Reload models" icon={<RefreshCw size={15} />} onClick={() => void loadModels(defId)} />
            </div>
          }
        />
        <SRow
          title="Default effort"
          description="How much thinking the model is asked to do."
          control={
            <Segmented<Effort>
              aria-label="Default effort"
              value={config.defaults.effort}
              onChange={(v) => ctx.patch('defaults.effort', v)}
              options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]}
            />
          }
        />
        <SRow
          title="Default permission mode"
          description="Manual asks before using tools. Auto runs on its own inside trusted folders and asks for risky things. Accept edits allows edits without asking. Don't ask never asks."
          control={
            <Segmented<PermissionMode>
              aria-label="Default permission mode"
              value={config.defaults.permissionMode}
              onChange={(v) => ctx.patch('defaults.permissionMode', v)}
              options={[{ value: 'manual', label: 'Manual' }, { value: 'auto', label: 'Auto' }, { value: 'acceptEdits', label: 'Accept edits' }, { value: 'dontAsk', label: "Don't ask" }]}
            />
          }
        />
      </Section>

      <Section title="Providers" description="Connect local or cloud models. API keys are stored only on this Mac.">
        {broadcast && <Notice tone="neutral">Broadcast mode is on, so keys can't be revealed and are blurred on screen.</Notice>}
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
                    {!enabled ? 'Off' : st === 'ok' ? 'Connected' : st === 'checking' ? 'Checking…' : st === 'error' ? 'Offline' : 'Not tested'}
                  </span>
                  <Toggle checked={enabled} label={'Turn ' + p.name + (enabled ? ' off' : ' on')} onChange={(v) => patchProvider(p.id, { enabled: v })} />
                </div>

                <div className="st-prov-fields">
                  {p.type === 'openai' && (
                    <DText
                      label="Base URL"
                      mono
                      value={prov.baseURL}
                      placeholder={p.defaultBaseURL || 'http://localhost:11434/v1'}
                      onCommit={(v) => patchProvider(p.id, { baseURL: v.trim() })}
                    />
                  )}
                  {(p.requiresKey || p.id === 'custom') && (
                    <DText
                      label={p.requiresKey ? 'API key' : 'API key (optional)'}
                      mono
                      className={broadcast ? 'st-masked is-hard' : ''}
                      type={showKey ? 'text' : 'password'}
                      autoComplete="off"
                      value={prov.apiKey}
                      placeholder={p.requiresKey ? 'sk-ant-…' : 'key'}
                      onCommit={(v) => patchProvider(p.id, { apiKey: v.trim() })}
                      trailing={
                        broadcast ? undefined : (
                          <button type="button" className="st-eye" aria-label={showKey ? 'Hide key' : 'Show key'} onClick={() => setReveal((r) => ({ ...r, [p.id]: !r[p.id] }))}>
                            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        )
                      }
                    />
                  )}
                  {list && list.length > 0 ? (
                    <label className="nb-field-wrap">
                      <span className="nb-field-label">Model</span>
                      <Select
                        searchable
                        width="100%"
                        value={prov.model || ''}
                        placeholder="Choose a model"
                        aria-label={p.name + ' model'}
                        options={[...(prov.model && !list.includes(prov.model) ? [prov.model] : []), ...list].map((m) => ({ value: m, label: m }))}
                        onChange={(m) => patchProvider(p.id, { model: m })}
                      />
                    </label>
                  ) : (
                    <DText label="Model" mono value={prov.model} placeholder="Load models, or type an id" onCommit={(v) => patchProvider(p.id, { model: v.trim() })} />
                  )}
                </div>

                <div className="st-prov-actions">
                  <Button size="sm" onClick={() => void loadModels(p.id)} disabled={!enabled || st === 'checking'}>
                    {list ? 'Reload models (' + list.length + ')' : 'Load models'}
                  </Button>
                  <Button size="sm" onClick={() => void test(p.id)} disabled={!enabled || st === 'checking'}>Test connection</Button>
                  {config.defaults.providerId !== p.id && enabled && (
                    <Button size="sm" variant="ghost" onClick={() => setDefaultProvider(p.id)}>Make default</Button>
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
