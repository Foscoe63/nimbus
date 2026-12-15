import fs from 'fs'
import path from 'path'
import type { AgentInstance } from '../instance'
import { expandHome } from '../env'

export const MAX_RESULT_CHARS = 30000

export function truncateMiddle(s: string, max = MAX_RESULT_CHARS): string {
  if (s.length <= max) return s
  const head = Math.floor(max * 0.6)
  const tail = max - head
  return s.slice(0, head) + '\n… [' + (s.length - max) + ' characters truncated] …\n' + s.slice(s.length - tail)
}

export function resolvePath(inst: AgentInstance, p: unknown): string {
  const s = typeof p === 'string' && p ? p : '.'
  return path.resolve(inst.cwd, expandHome(s))
}

export function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tiff', '.heic'])

export function errText(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e)
}

export function statSafe(p: string): fs.Stats | null {
  try { return fs.statSync(p) } catch { return null }
}

/** Small unified-diff hunk for a single replacement inside a file (context lines around it). */
export function replacementDiff(before: string, startIdx: number, oldStr: string, newStr: string, ctxLines = 3): string {
  const lineOf = (idx: number): number => before.slice(0, idx).split('\n').length
  const startLine = lineOf(startIdx)
  const lines = before.split('\n')
  const oldLines = oldStr.split('\n')
  const newLines = newStr.split('\n')
  const from = Math.max(1, startLine - ctxLines)
  const endOld = startLine + oldLines.length - 1
  const to = Math.min(lines.length, endOld + ctxLines)
  const out: string[] = []
  out.push('@@ -' + from + ',' + (to - from + 1) + ' +' + from + ',' + (to - from + 1 - oldLines.length + newLines.length) + ' @@')
  for (let l = from; l < startLine; l++) out.push(' ' + lines[l - 1])
  for (const l of oldLines) out.push('-' + l)
  for (const l of newLines) out.push('+' + l)
  for (let l = endOld + 1; l <= to; l++) out.push(' ' + lines[l - 1])
  return out.join('\n')
}
