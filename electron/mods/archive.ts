// Safe-ish extraction of user-supplied zip-like bundles (.plugin, .zip) with the system unzip.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export function listEntries(file: string): string[] {
  return execFileSync('unzip', ['-Z1', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').filter(Boolean)
}

// Extracts into a fresh temp dir; rejects absolute paths, ".." segments and oversized archives. Returns the dir.
export function extractToTemp(file: string, opts: { maxBytes?: number; prefix?: string } = {}): string {
  const maxBytes = opts.maxBytes ?? 200 * 1024 * 1024
  const st = fs.statSync(file)
  if (st.size > maxBytes) throw new Error(`That file is too large (${Math.round(maxBytes / 1048576)} MB max).`)
  for (const e of listEntries(file)) if (e.startsWith('/') || e.split('/').includes('..')) throw new Error('The archive contains unsafe paths and was not opened.')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), opts.prefix || 'nimbus-arc-'))
  try { execFileSync('unzip', ['-q', '-o', file, '-d', tmp]) } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('Could not unzip that file.') }
  return tmp
}

export function copyTree(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true })
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name)
    if (e.isSymbolicLink()) continue // never follow links out of a bundle
    if (e.isDirectory()) copyTree(a, b); else fs.copyFileSync(a, b)
  }
}

// If the archive wraps everything in one top-level folder, descend into it.
export function root(dir: string, marker: string[]): string {
  if (marker.some((m) => fs.existsSync(path.join(dir, m)))) return dir
  const subs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())
  for (const s of subs) if (marker.some((m) => fs.existsSync(path.join(dir, s.name, m)))) return path.join(dir, s.name)
  return dir
}