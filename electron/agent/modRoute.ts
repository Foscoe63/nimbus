// Which provider and model answers a mod's model request (electron-free, so it can be tested directly).
import type { AppConfig } from '../../shared/types'

export interface ModRoute { providerId: string; model: string; baseURL?: string; apiKey?: string }

export type SmallUse = 'mods' | 'memory' | 'web' | 'agent'

/** The Small model from settings, when one is chosen, switched on for `use`, and its provider is on. */
export function smallRoute(cfg: AppConfig, use: SmallUse): ModRoute | undefined {
  if (!cfg.smallModel?.[use]) return undefined
  const { providerId, model } = cfg.smallModel
  const own = (cfg.providers as Record<string, { enabled?: boolean; baseURL?: string; apiKey?: string }>)[providerId]
  return own && model && own.enabled !== false ? { providerId, model, baseURL: own.baseURL, apiKey: own.apiKey } : undefined
}

/**
 * A "provider:model" id in `want` wins. Then the Small model (unless `useSmall` is false), then the
 * chat being forked when its provider is still switched on, and last the user's default model.
 */
export function modRoute(cfg: AppConfig, want: string, chat?: { providerId?: string; model?: string } | null, useSmall = true): ModRoute {
  const providers = cfg.providers as Record<string, { enabled?: boolean; baseURL?: string; apiKey?: string; model?: string }>
  const route = (providerId: string, model: string): ModRoute => ({ providerId, model, baseURL: providers[providerId]?.baseURL, apiKey: providers[providerId]?.apiKey })
  const hit = Object.keys(providers).find((id) => want.startsWith(id + ':'))
  if (hit) return route(hit, want.slice(hit.length + 1))
  const small = useSmall ? smallRoute(cfg, 'mods') : undefined
  if (small) return small
  if (chat?.providerId && chat.model && providers[chat.providerId] && providers[chat.providerId].enabled !== false) return route(chat.providerId, chat.model)
  const defaultId = cfg.defaults.providerId || cfg.defaultProviderId
  let providerId: string = defaultId
  if (providers[providerId]?.enabled === false) {
    const fb = ['lmstudio', 'ollama', 'custom', 'openrouter', 'omlx', 'localmlx', 'opencode', 'anthropic'].find((id) => providers[id]?.enabled !== false)
    if (fb) providerId = fb
  }
  const own = providers[providerId]?.model || ''
  return route(providerId, providerId === defaultId ? cfg.defaults.model || own : own)
}
