import type { ProviderDef } from './types'

export const PROVIDERS_INFO: ProviderDef[] = [
  {
    id: 'lmstudio',
    name: 'LM Studio',
    type: 'openai',
    defaultBaseURL: 'http://localhost:1234/v1',
    requiresKey: false,
    description: 'Local models served by LM Studio. Enable the local server in LM Studio (Share Local Server).'
  },
  {
    id: 'ollama',
    name: 'Ollama',
    type: 'openai',
    defaultBaseURL: 'http://localhost:11434/v1',
    requiresKey: false,
    description: 'Local models via Ollama. Run \`ollama serve\` and pull a model with \`ollama pull llama3.2\`.'
  },
  {
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    type: 'openai',
    defaultBaseURL: '',
    requiresKey: false,
    description: 'Any OpenAI-compatible server: vLLM, LocalAI, OpenRouter, Together, cloud, etc.'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    type: 'openai',
    defaultBaseURL: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    description: 'OpenRouter cloud gateway — hundreds of models behind one API key. Get a key at openrouter.ai/keys.'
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
    description: 'Claude through the Anthropic API. Requires an API key.'
  }
]

export function providerInfo(id: string): ProviderDef | undefined {
  return PROVIDERS_INFO.find((p) => p.id === id)
}

/** A provider is on unless explicitly turned off in Settings → Providers. */
export function providerEnabled(cfg: { providers?: Record<string, { enabled?: boolean }> } | null | undefined, id: string): boolean {
  return cfg?.providers?.[id]?.enabled !== false
}

/** Why a switched-on provider may have nothing to pick (an i18n key), or undefined when it has models. */
export function providerNoteKey(
  cfg: { providers?: Record<string, { apiKey?: string; baseURL?: string }> },
  id: string,
  loaded: number
): string | undefined {
  const pc = cfg.providers?.[id]
  if (providerInfo(id)?.requiresKey && !pc?.apiKey) return 'common.modelPicker.needsKey'
  if (!pc?.baseURL) return 'common.modelPicker.needsAddress'
  return loaded ? undefined : 'common.modelPicker.noModelsLoaded'
}
