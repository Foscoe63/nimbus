import type { ProviderDef, ChatChunk, ChatRequest } from './types'
import { chatOpenAI, listOpenAIModels, checkOpenAI } from './openaiCompatible'
import { chatAnthropic, listAnthropicModels, checkAnthropic } from './anthropic'
import { checkMlxAvailability, isMlxBaseURL, resolveMlxTarget, scanMlxModels } from '../services/mlx'

export const PROVIDERS: ProviderDef[] = [
  {
    id: 'lmstudio',
    name: 'LM Studio',
    type: 'openai',
    defaultBaseURL: 'http://localhost:1234/v1',
    requiresKey: false,
    description: 'Local models served by LM Studio (OpenAI-compatible).'
  },
  {
    id: 'ollama',
    name: 'Ollama',
    type: 'openai',
    defaultBaseURL: 'http://localhost:11434/v1',
    requiresKey: false,
    description: 'Local models via Ollama\'s OpenAI-compatible endpoint.'
  },
  {
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    type: 'openai',
    defaultBaseURL: '',
    requiresKey: false,
    description: 'Any OpenAI-compatible server: vLLM, LocalAI, OpenRouter, cloud, etc.'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    type: 'openai',
    defaultBaseURL: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    description: 'OpenRouter cloud gateway — hundreds of models (Anthropic, OpenAI, Google, open weights) behind one API key.'
  },
  {
    id: 'omlx',
    name: 'oMLX',
    type: 'openai',
    defaultBaseURL: 'http://127.0.0.1:8000/v1',
    requiresKey: false,
    description: 'oMLX local MLX server on Apple Silicon (OpenAI-compatible). Start the oMLX server, then Load models.'
  },
  {
    id: 'localmlx',
    name: 'Local MLX',
    type: 'openai',
    defaultBaseURL: 'mlx://in-process',
    requiresKey: false,
    description: "Built-in Apple Silicon runtime. Nimbus installs the latest mlx-lm on first use, runs mlx_lm.server, and downloads models from Hugging Face (mlx-community)."
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    type: 'openai',
    defaultBaseURL: 'https://opencode.ai/zen/v1',
    requiresKey: true,
    description: 'OpenCode Zen gateway — curated frontier and open models behind one API key (opencode.ai/zen).'
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    type: 'anthropic',
    defaultBaseURL: 'https://api.anthropic.com/v1',
    requiresKey: true,
    description: 'Claude through the Anthropic API.'
  }
]

export interface ProviderCfg {
  baseURL?: string
  apiKey?: string
  enabled?: boolean
}

export function getProvider(id: string): ProviderDef | undefined {
  return PROVIDERS.find((p) => p.id === id)
}

export async function listModels(id: string, cfg: ProviderCfg): Promise<string[]> {
  const p = getProvider(id)
  if (!p) throw new Error('Unknown provider: ' + id)
  if (cfg.enabled === false) return []
  if (p.type === 'anthropic') return listAnthropicModels(cfg.apiKey || '', cfg.baseURL)
  if (id === 'localmlx' || isMlxBaseURL(cfg.baseURL || p.defaultBaseURL)) return scanMlxModels().models.map((m) => m.id)
  return listOpenAIModels(cfg.baseURL || p.defaultBaseURL, cfg.apiKey)
}

export async function check(id: string, cfg: ProviderCfg): Promise<{ ok: boolean; model?: string; error?: string }> {
  const p = getProvider(id)
  if (!p) return { ok: false, error: 'Unknown provider' }
  if (cfg.enabled === false) return { ok: false, error: 'Provider is turned off in Settings → Providers.' }
  if (p.type === 'anthropic') return checkAnthropic(cfg.apiKey || '', cfg.baseURL)
  if (id === 'localmlx' || isMlxBaseURL(cfg.baseURL || p.defaultBaseURL)) {
    const avail = await checkMlxAvailability()
    if (!avail.available) return { ok: false, error: avail.message }
    const models = scanMlxModels().models
    if (!models.length) return { ok: false, error: 'No MLX models found — download one in Settings → Providers → Local MLX.' }
    return { ok: true, model: models[0].id }
  }
  return checkOpenAI(cfg.baseURL || p.defaultBaseURL, cfg.apiKey)
}

export async function* streamChat(req: ChatRequest): AsyncGenerator<ChatChunk> {
  const p = getProvider(req.providerId)
  if (!p) {
    yield { type: 'error', error: 'Unknown provider: ' + req.providerId }
    return
  }
  if (req.enabled === false) {
    yield { type: 'error', error: 'This provider is turned off in Settings → Providers.' }
    return
  }
  if (p.type === 'anthropic') {
    yield* chatAnthropic({
      model: req.model,
      messages: req.messages,
      apiKey: req.apiKey || '',
      baseURL: req.baseURL,
      signal: req.signal
    })
  } else {
    let baseURL = req.baseURL || p.defaultBaseURL
    let model = req.model
    if (p.id === 'localmlx' || isMlxBaseURL(baseURL)) {
      const target = await resolveMlxTarget(model, baseURL, req.signal)
      baseURL = target.baseURL
      model = target.model
    }
    yield* chatOpenAI({
      model,
      messages: req.messages,
      apiKey: req.apiKey,
      baseURL,
      signal: req.signal
    })
  }
}
