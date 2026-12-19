import { useSyncExternalStore } from 'react'
import { getActiveLocale, getT, subscribeLocale, type LocaleCode, type TFunction } from './index'

/**
 * React hook: translator for the active locale, re-rendering when the locale
 * changes via setActiveLocale(). Pass keys and params to t(key, params).
 */
export function useT(): TFunction {
  useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale)
  return getT()
}

/** React hook: the active effective locale code. */
export function useLocale(): LocaleCode {
  return useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale)
}
