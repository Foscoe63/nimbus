// Menu-bar (tray) item with a template icon generated in code (no asset files).
import { app, Menu, nativeImage, Tray } from 'electron'
import type { NativeImage } from 'electron'
import { showMainWindow, sendToMain } from './windows'
import { toggleQuick } from './quick'
import { getConversationsSync } from '../store'

let tray: Tray | null = null

/** Draws a small cloud glyph as a 2x (36x36) alpha bitmap and marks it as a template image. */
export function makeTrayIcon(): NativeImage {
  const S = 2
  const W = 18 * S
  const H = 18 * S
  const buf = Buffer.alloc(W * H * 4, 0)
  // union of circles + a base rounded bar, in 18x18 logical units
  const circles: Array<[number, number, number]> = [[6.2, 9.6, 3.4], [10.2, 7.6, 4.2], [13.4, 10.4, 3]]
  const inside = (x: number, y: number): boolean => {
    for (const [cx, cy, r] of circles) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) return true
    return x >= 6.2 && x <= 13.4 && y >= 10.4 && y <= 13
  }
  const SS = 4
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      let hit = 0
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        if (inside((px + (sx + 0.5) / SS) / S, (py + (sy + 0.5) / SS) / S)) hit++
      }
      const a = Math.round((hit / (SS * SS)) * 255)
      const o = (py * W + px) * 4
      buf[o] = 0 // B
      buf[o + 1] = 0 // G
      buf[o + 2] = 0 // R
      buf[o + 3] = a
    }
  }
  const img = nativeImage.createFromBitmap(buf, { width: W, height: H, scaleFactor: S })
  img.setTemplateImage(true)
  return img
}

function usageSummary(): string {
  const cs = getConversationsSync().filter((c) => !c.ephemeral)
  const tokens = cs.reduce((n, c) => n + (c.usage?.inputTokens || 0) + (c.usage?.outputTokens || 0), 0)
  return cs.length + ' chats · ' + tokens.toLocaleString() + ' tokens'
}

function menu(): Menu {
  return Menu.buildFromTemplate([
    { label: 'Show Nimbus', click: () => showMainWindow() },
    { label: usageSummary(), enabled: false },
    { type: 'separator' },
    { label: 'New Chat', click: () => { showMainWindow(); sendToMain({ id: 'go-chat' }, { focus: true }); sendToMain({ id: 'new-chat' }) } },
    { label: 'New Code Session', click: () => { showMainWindow(); sendToMain({ id: 'go-code' }, { focus: true }); sendToMain({ id: 'new-chat' }) } },
    { label: 'Quick Entry', click: () => toggleQuick(true) },
    { label: 'Dictation HUD', click: () => { void import('./dictationHud').then((m) => m.toggleDictationHud()) } },
    { label: 'Usage…', click: () => { showMainWindow(); sendToMain({ id: 'open-settings-page', payload: { page: 'usage' } }, { focus: true }) } },
    { type: 'separator' },
    { label: 'Settings\u2026', click: () => { showMainWindow(); sendToMain({ id: 'settings' }, { focus: true }) } },
    { type: 'separator' },
    { label: 'Quit Nimbus', click: () => app.quit() }
  ])
}

export function syncTray(enabled: boolean): void {
  if (enabled && !tray) {
    try {
      tray = new Tray(makeTrayIcon())
      tray.setToolTip('Nimbus')
      tray.setContextMenu(menu())
      tray.on('click', () => showMainWindow())
    } catch { tray = null }
  } else if (!enabled && tray) {
    tray.destroy()
    tray = null
  }
}
