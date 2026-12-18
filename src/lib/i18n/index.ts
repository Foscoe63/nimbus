// Renderer i18n (dependency-free). Components that already receive cfg build
// their translator as makeT(resolveLocale(cfg.desktop.locale)).
// '' in config means "follow system" (navigator.language in the renderer).
import { catalogs, type LocaleCode } from './catalogs'

export { catalogs } from './catalogs'
export type { LocaleCode } from './catalogs'

export type TFunction = (key: string, params?: Record<string, string | number>) => string

export const SUPPORTED_LOCALES: LocaleCode[] = ['en', 'de', 'es', 'fr', 'ja', 'zh']

/** Base language subtag if supported ('es-419' -> 'es', 'zh-Hans' -> 'zh'), else null. */
function normalize(raw?: string | null): LocaleCode | null {
  if (!raw) return null
  const base = raw.trim().toLowerCase().replace(/_/g, '-').split('-')[0]
  return (SUPPORTED_LOCALES as string[]).includes(base) ? (base as LocaleCode) : null
}

/**
 * Resolve the effective locale. A non-empty supported cfgLocale wins;
 * otherwise the system locale (passed in, else navigator.language) is used,
 * falling back to English for anything unsupported.
 */
export function resolveLocale(cfgLocale: string, systemLocale?: string): LocaleCode {
  const explicit = normalize(cfgLocale)
  if (explicit) return explicit
  const system = systemLocale ?? (globalThis as { navigator?: { language?: string } }).navigator?.language
  return normalize(system) ?? 'en'
}

/**
 * Translator for a locale: catalog value, else English value, else the key
 * itself. {name} placeholders are filled from params (left as-is if absent).
 */
export function makeT(locale: LocaleCode): TFunction {
  const cat = catalogs[locale] ?? catalogs.en
  return (key, params) => {
    const raw = cat[key] ?? catalogs.en[key] ?? key
    if (!params) return raw
    return raw.replace(/\{(\w+)\}/g, (m, name: string) =>
      params[name] !== undefined ? String(params[name]) : m
    )
  }
}
