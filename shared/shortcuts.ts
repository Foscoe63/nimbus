// Shared registry of app actions and their default accelerators (Electron accelerator syntax).
// The main-process menu and the Settings > Desktop app > Keyboard shortcuts page both read this.
// User overrides live in config.desktop.shortcuts[actionId].

export interface ShortcutDef {
  id: string // also the MenuAction id sent to the renderer
  label: string
  group: 'General' | 'Navigation' | 'Panes' | 'Sessions' | 'Editing' | 'Window' | 'Help'
  accelerator: string // '' = none
  recommended?: boolean
}

export const SHORTCUTS: ShortcutDef[] = [
  // General
  { id: 'settings', label: 'Open Settings', group: 'General', accelerator: 'CommandOrControl+,' },
  { id: 'palette', label: 'Search or start a session', group: 'General', accelerator: 'CommandOrControl+K', recommended: true },
  { id: 'search', label: 'Search', group: 'General', accelerator: 'CommandOrControl+Shift+K' },
  { id: 'toggle-sidebar', label: 'Toggle sidebar', group: 'General', accelerator: 'CommandOrControl+B' },
  { id: 'toggle-side-panel', label: 'Toggle side panel', group: 'General', accelerator: 'CommandOrControl+.' },
  { id: 'keyboard-shortcuts', label: 'Keyboard shortcuts', group: 'General', accelerator: 'CommandOrControl+/' },
  // Sessions
  { id: 'new-chat', label: 'New chat / session', group: 'Sessions', accelerator: 'CommandOrControl+N' },
  { id: 'new-window', label: 'New window', group: 'Sessions', accelerator: 'CommandOrControl+Alt+N' },
  { id: 'new-side-chat', label: 'New side chat', group: 'Sessions', accelerator: '' },
  { id: 'reopen-closed-session', label: 'Reopen closed session', group: 'Sessions', accelerator: 'CommandOrControl+Shift+T' },
  { id: 'prev-session', label: 'Previous session', group: 'Sessions', accelerator: 'CommandOrControl+Shift+[' },
  { id: 'next-session', label: 'Next session', group: 'Sessions', accelerator: 'CommandOrControl+Shift+]' },
  { id: 'next-waiting-session', label: 'Next waiting session', group: 'Sessions', accelerator: 'CommandOrControl+Shift+J' },
  { id: 'stop-response', label: 'Stop response', group: 'Sessions', accelerator: '', recommended: true }, // Esc handled in renderer
  { id: 'close-pane', label: 'Close tab, pane, or session', group: 'Sessions', accelerator: 'CommandOrControl+\\' },
  // Navigation
  { id: 'go-back', label: 'Back', group: 'Navigation', accelerator: 'CommandOrControl+[' },
  { id: 'go-forward', label: 'Forward', group: 'Navigation', accelerator: 'CommandOrControl+]' },
  { id: 'go-chat', label: 'Go to Chat', group: 'Navigation', accelerator: '' },
  { id: 'go-code', label: 'Go to Code', group: 'Navigation', accelerator: '' },
  // Panes
  { id: 'show-changes', label: 'Toggle changes', group: 'Panes', accelerator: 'CommandOrControl+Shift+D' },
  { id: 'show-browser', label: 'Toggle browser', group: 'Panes', accelerator: 'CommandOrControl+Shift+B' },
  { id: 'show-files', label: 'Toggle files', group: 'Panes', accelerator: 'CommandOrControl+Shift+F', recommended: true },
  { id: 'show-terminal', label: 'Toggle terminal', group: 'Panes', accelerator: 'CommandOrControl+J', recommended: true },
  { id: 'show-side-chat', label: 'Toggle side chat', group: 'Panes', accelerator: 'CommandOrControl+;' },
  // Editing / files
  { id: 'open-file', label: 'Open file…', group: 'Editing', accelerator: 'CommandOrControl+O' },
  { id: 'open-folder', label: 'Open folder…', group: 'Editing', accelerator: 'CommandOrControl+Shift+O' },
  { id: 'find', label: 'Find…', group: 'Editing', accelerator: 'CommandOrControl+F' },
  { id: 'find-next', label: 'Find next', group: 'Editing', accelerator: 'CommandOrControl+G' },
  { id: 'find-prev', label: 'Find previous', group: 'Editing', accelerator: 'CommandOrControl+Shift+G' },
  { id: 'find-in-files', label: 'Find in files…', group: 'Editing', accelerator: '' },
  { id: 'attach-files', label: 'Upload or add files', group: 'Editing', accelerator: 'CommandOrControl+U' },
  // Window
  { id: 'zoom-in', label: 'Zoom in', group: 'Window', accelerator: 'CommandOrControl+Plus' },
  { id: 'zoom-out', label: 'Zoom out', group: 'Window', accelerator: 'CommandOrControl+-' },
  { id: 'zoom-reset', label: 'Actual size', group: 'Window', accelerator: 'CommandOrControl+0' }
]

export const SHORTCUT_BY_ID: Record<string, ShortcutDef> = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s]))

/** Effective accelerator for an action given user overrides. '' means unbound. */
export function accelFor(id: string, overrides: Record<string, string> | undefined): string {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id]
  return SHORTCUT_BY_ID[id] ? SHORTCUT_BY_ID[id].accelerator : ''
}

/** Menu/IPC action sent from main to renderer (preload `onMenuAction`). */
export interface MenuAction {
  id: string // shortcut ids above, plus: 'new-project','quick-submit','deep-link','open-settings-page','about'
  payload?: any
}
/** Problems in a shortcut table: duplicate ids, or two actions bound to the same accelerator (case-insensitive). */
export function validateShortcuts(defs: ShortcutDef[] = SHORTCUTS): string[] {
  const problems: string[] = []
  const ids = new Set<string>()
  const accels = new Map<string, string>()
  for (const d of defs) {
    if (ids.has(d.id)) problems.push('duplicate id: ' + d.id)
    ids.add(d.id)
    if (!d.accelerator) continue
    const k = d.accelerator.toLowerCase()
    const prev = accels.get(k)
    if (prev) problems.push(d.accelerator + ' is bound to both ' + prev + ' and ' + d.id)
    else accels.set(k, d.id)
  }
  return problems
}
