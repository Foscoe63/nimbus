// Keep the Mac awake while an agent run is active (Settings > Code > Sleep).
import { powerMonitor, powerSaveBlocker } from 'electron'
import { getConfigSync } from '../store'

let blockerId: number | null = null
let active = 0

export function setActiveRuns(n: number): void {
  active = n
  refreshKeepAwake()
}

export function refreshKeepAwake(): void {
  const cfg = getConfigSync()
  let want = active > 0 && cfg.code.keepAwake
  if (want && !cfg.code.keepAwakeOnBattery) {
    try { if (powerMonitor.isOnBatteryPower()) want = false } catch { /* unsupported */ }
  }
  if (want && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension')
  else if (!want && blockerId !== null) {
    try { powerSaveBlocker.stop(blockerId) } catch { /* already stopped */ }
    blockerId = null
  }
}

export function initPower(): void {
  powerMonitor.on('on-battery', refreshKeepAwake)
  powerMonitor.on('on-ac', refreshKeepAwake)
}
