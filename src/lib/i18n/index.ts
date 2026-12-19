// Renderer i18n (dependency-free). Components that already receive cfg build
// their translator as makeT(resolveLocale(cfg.desktop.locale)), while anything
// else can use the active-locale runtime via getT() / useT().
// '' in config means "follow system" (navigator.language in the renderer).
import { catalogs, type LocaleCode } from './catalogs'

export { catalogs } from './catalogs'
export type { LocaleCode } from './catalogs'

export type TFunction = (key: string, params?: Record<string, string | number>) => string

export const SUPPORTED_LOCALES: LocaleCode[] = ['en', 'de', 'es', 'fr', 'ja', 'zh', 'it', 'pt', 'ko', 'ru', 'ar', 'he', 'nl', 'pl', 'tr', 'uk']

/** Base language subtags that are written right-to-left. */
export const RTL_LOCALES: ReadonlySet<string> = new Set(['ar', 'he', 'fa', 'ur'])

/** 'rtl' for right-to-left languages (ar, he, fa, ur), else 'ltr'. Accepts region/variant tags like 'ar-EG'. */
export function localeDirection(locale?: string | null): 'ltr' | 'rtl' {
  if (!locale) return 'ltr'
  const base = locale.trim().toLowerCase().replace(/_/g, '-').split('-')[0]
  return RTL_LOCALES.has(base) ? 'rtl' : 'ltr'
}

/**
 * Apply the active locale to the document: sets <html lang> and <html dir>.
 * Empty string means follow the system locale. Safe to call in tests / non-DOM contexts.
 */
export function applyDocumentLocale(locale: string): LocaleCode {
  const system = (globalThis as { navigator?: { language?: string } }).navigator?.language
  const raw = (locale || system || 'en').trim() || 'en'
  const base = raw.toLowerCase().replace(/_/g, '-').split('-')[0]
  const effective = normalize(locale) ?? normalize(raw)
  const lang = effective ?? (base || 'en')
  const dir = localeDirection(raw)
  const doc = (globalThis as { document?: { documentElement?: { lang: string; dir: string } } }).document
  if (doc?.documentElement) {
    doc.documentElement.lang = lang
    doc.documentElement.dir = dir
  }
  return lang as LocaleCode
}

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

// ---------------------------------------------------------------- active locale

let activeCfgLocale = ''
let activeSystemLocale: string | undefined
const localeListeners = new Set<() => void>()
let cachedLocale: LocaleCode | null = null
let cachedT: TFunction | null = null

/** Current effective locale for the app UI. Defaults to the system language. */
export function getActiveLocale(): LocaleCode {
  if (cachedLocale) return cachedLocale
  cachedLocale = resolveLocale(activeCfgLocale, activeSystemLocale)
  return cachedLocale
}

/** Translator bound to the active locale (stable until the locale changes). */
export function getT(): TFunction {
  const loc = getActiveLocale()
  if (!cachedT) cachedT = makeT(loc)
  return cachedT
}

/**
 * Set the active locale from config. A non-empty supported cfgLocale wins;
 * empty follows the system locale (optionally passed in for tests).
 * Notifies subscribers when the effective locale actually changes.
 */
export function setActiveLocale(cfgLocale: string, systemLocale?: string): void {
  const prev = getActiveLocale()
  activeCfgLocale = cfgLocale ?? ''
  activeSystemLocale = systemLocale === '' ? undefined : systemLocale
  const changed = cachedLocale !== null || cachedT !== null
  cachedLocale = null
  cachedT = null
  const next = getActiveLocale()
  if (changed && next !== prev) {
    for (const l of localeListeners) l()
  }
}

/** Subscribe to effective locale changes (for React useSyncExternalStore). */
export function subscribeLocale(listener: () => void): () => void {
  localeListeners.add(listener)
  return () => { localeListeners.delete(listener) }
}
