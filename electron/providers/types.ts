import type { ChatMessage, ChatChunk, ProviderDef, ProviderType } from '../../shared/types'

export type { ChatMessage, ChatChunk, ProviderDef, ProviderType }

export interface ChatRequest {
  providerId: string
  model: string
  messages: ChatMessage[]
  apiKey?: string
  baseURL?: string
  requestId?: string
  signal?: AbortSignal
  enabled?: boolean
}
