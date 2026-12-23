import { createContext } from 'react'

export interface ProviderActions {
  /** Turn a switched-off provider back on (its models load once the change is saved). */
  enable(providerId: string): void
  /** Open Settings → Providers. */
  manage(): void
}

/** Provided by the app shell so every model picker can act on providers without prop drilling. */
export const ProviderActionsContext = createContext<ProviderActions | null>(null)
