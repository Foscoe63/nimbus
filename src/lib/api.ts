import type { NimbusApi } from '../types/preload'

export const api: NimbusApi = new Proxy({} as NimbusApi, {
  get: (_t, prop: string) => (window.nimbus as any)[prop]
})

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}