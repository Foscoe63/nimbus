import type { AppConfig } from './types'
import { setToastPersist } from '../components/common'

const LEGACY_CODE_THEMES: Record<string, { light: string; dark: string }> = {
  default: { light: 'nimbus-light', dark: 'tokyo-night' },
  github: { light: 'github-light', dark: 'github-dark' },
  dracula: { light: 'nimbus-light', dark: 'dracula' },
  monokai: { light: 'nimbus-light', dark: 'monokai' }
}

export function resolveTheme(cfg: AppConfig): 'light' | 'dark' {
  if (cfg.theme === 'light' || cfg.theme === 'dark') return cfg.theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/**
 * Writes every appearance setting onto <html> as data-* attributes / CSS variables.
 * Zoom is NOT applied here: the main process owns it.
 */
export function applyAppearance(cfg: AppConfig): void {
  const root = document.documentElement
  const a = cfg.appearance
  const theme = resolveTheme(cfg)
  root.setAttribute('data-theme', theme)
  root.setAttribute('data-palette', a?.colorTheme === 'gold-noir' ? 'gold-noir' : 'default')

  const legacy = LEGACY_CODE_THEMES[cfg.codeTheme] || LEGACY_CODE_THEMES.default
  const light = a?.codeThemeLight || legacy.light
  const dark = a?.codeThemeDark || legacy.dark
  root.setAttribute('data-code-theme-light', light)
  root.setAttribute('data-code-theme-dark', dark)
  root.setAttribute('data-code-theme', theme === 'dark' ? dark : light)

  root.setAttribute('data-interface-font', a?.interfaceFont || 'system')
  root.setAttribute('data-response-font', a?.responseFont || 'match')
  root.setAttribute('data-transcript-width', a?.transcriptWidth || 'normal')

  const contrast = a?.contrast || 'system'
  root.setAttribute(
    'data-contrast',
    contrast === 'system' ? (window.matchMedia('(prefers-contrast: more)').matches ? 'more' : 'normal') : contrast
  )

  const motion = a?.motion || 'system'
  const legacyReduce = !!(cfg.wellbeing && cfg.wellbeing.reduceMotion)
  root.setAttribute(
    'data-reduce-motion',
    motion === 'reduce' ? 'true' : motion === 'full' ? 'false' : legacyReduce ? 'true' : 'system'
  )

  root.style.setProperty('--msg-font', (cfg.fontSize || 15) + 'px')
  const font = (a?.codeFont || '').trim()
  const stack = font ? font + ', ' + getComputedStyle(root).getPropertyValue('--font-mono-stack') : ''
  if (font) {
    root.style.setProperty('--code-font', stack)
    root.style.setProperty('--font-mono', stack)
  } else {
    root.style.removeProperty('--code-font')
    root.style.removeProperty('--font-mono')
  }
  root.style.setProperty('--code-font-size', (a?.codeFontSize || 13) + 'px')

  root.setAttribute('data-broadcast', cfg.desktop?.broadcastMode ? 'true' : 'false')
  root.setAttribute('data-density', cfg.ui?.newLook === false ? 'compact' : 'comfortable')
  setToastPersist(a?.popups === 'persist')
}

/** Re-apply when the OS theme / contrast preference changes. Returns a disposer. */
export function watchSystemAppearance(getCfg: () => AppConfig | null): () => void {
  const mqs = [window.matchMedia('(prefers-color-scheme: dark)'), window.matchMedia('(prefers-contrast: more)')]
  const h = (): void => {
    const c = getCfg()
    if (c) applyAppearance(c)
  }
  mqs.forEach((m) => m.addEventListener('change', h))
  return () => mqs.forEach((m) => m.removeEventListener('change', h))
}