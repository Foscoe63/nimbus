// Config persistence + side effects (login item, theme, menu, tray, shortcut, zoom, reminders, broadcast).
import { app, nativeTheme } from 'electron'
import type { AppConfig } from '../../shared/types'
import { deepMerge } from '../../shared/defaults'
import { loadConfig, saveConfig as persistConfig, getConfigSync } from '../store'
import { applyZoomAll, broadcast } from './windows'
import { rebuildMenu } from '../menu'
import { syncTray } from './tray'
import { syncQuickShortcut } from './quick'
import { syncDictationHud } from './dictationHud'
import { syncChromeBridge } from './chromeBridge'
import { syncBreakReminders } from './notify'
import { refreshKeepAwake } from './power'
import { log } from './log'
import { configureMlx } from './mlx'

export function applySideEffects(cfg: AppConfig): void {
  configureMlx({ userDataDir: app.getPath('userData'), modelsDir: cfg.mlx?.modelsDir || '', extraFolders: cfg.mlx?.extraFolders || [] })
  try { nativeTheme.themeSource = cfg.theme } catch { /* ignore */ }
  try {
    // Registering the dev Electron binary as a login item would be wrong; only do it for the packaged app.
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: Boolean(cfg.desktop.launchAtLogin) })
  } catch (e) { log.warn('setLoginItemSettings failed', e) }
  syncTray(Boolean(cfg.desktop.menuBar))
  syncQuickShortcut(cfg)
  syncDictationHud(cfg)
  syncChromeBridge(cfg)
  applyZoomAll(cfg)
  syncBreakReminders(cfg)
  refreshKeepAwake()
  rebuildMenu()
}

/** Save, apply all side effects and broadcast config:updated to every window. */
export async function setConfig(next: AppConfig): Promise<AppConfig> {
  const saved = await persistConfig(next)
  applySideEffects(saved)
  broadcast('config:updated', saved)
  return saved
}

/** Read-modify-write helper for main-process changes (zoom, hardware acceleration, memory, MCP servers...). */
export async function updateConfig(mutate: (cfg: AppConfig) => void): Promise<AppConfig> {
  const cur = JSON.parse(JSON.stringify(await loadConfig())) as AppConfig
  mutate(cur)
  return setConfig(deepMerge(cur, {}))
}

export function currentConfig(): AppConfig {
  return getConfigSync()
}
