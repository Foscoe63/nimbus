// Electron-side computer driver: wraps the compiled CGEvent helper (agent/computerSwift.ts).
import { app } from 'electron'
import path from 'path'
import type { ComputerDriver } from '../agent/types'
import { ensureComputerHelper, type ComputerHelper } from '../agent/computerSwift'
import { axBinDir, runAxTree } from '../agent/axSwift'

let helperPromise: Promise<ComputerHelper> | null = null

export function computerBinDir(): string {
  return path.join(app.getPath('userData'), 'bin')
}

export async function getComputerHelper(): Promise<ComputerHelper> {
  if (!helperPromise) helperPromise = ensureComputerHelper(computerBinDir()).catch((e) => { helperPromise = null; throw e })
  return helperPromise
}

export class ElectronComputerDriver implements ComputerDriver {
  private async run(args: string[]): Promise<void> {
    const h = await getComputerHelper()
    const r = await h.run(args)
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || 'nimbus-input exited ' + r.code).trim().slice(0, 400))
  }
  async click(x: number, y: number, button = 'left', clicks = 1): Promise<void> { await this.run(['click', String(x), String(y), button, String(clicks)]) }
  async drag(x1: number, y1: number, x2: number, y2: number): Promise<void> { await this.run(['drag', String(x1), String(y1), String(x2), String(y2)]) }
  async move(x: number, y: number): Promise<void> { await this.run(['move', String(x), String(y)]) }
  async type(text: string): Promise<void> { await this.run(['type', text]) }
  async key(keys: string[]): Promise<void> { await this.run(['key', keys.join('+')]) }
  async scroll(x: number, y: number, dy: number): Promise<void> { await this.run(['scroll', String(x), String(y), String(dy)]) }
  async axTree(maxNodes = 80): Promise<string> { return runAxTree(axBinDir(app.getPath('userData')), maxNodes) }
  async permissions(): Promise<{ accessibility: 'granted' | 'denied' | 'unknown'; screenRecording: 'granted' | 'denied' | 'unknown' }> {
    try {
      const h = await getComputerHelper()
      const r = await h.run(['permissions'])
      if (r.code !== 0) return { accessibility: 'unknown', screenRecording: 'unknown' }
      const v = JSON.parse(r.stdout.trim())
      const norm = (x: unknown): 'granted' | 'denied' | 'unknown' => (x === 'granted' || x === 'denied' ? x : 'unknown')
      return { accessibility: norm(v.accessibility), screenRecording: norm(v.screenRecording) }
    } catch {
      return { accessibility: 'unknown', screenRecording: 'unknown' }
    }
  }
}

export const electronComputerDriver = new ElectronComputerDriver()
