// Safe-ish extraction of user-supplied zip-like bundles (.plugin, .zip) with the system unzip.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export function listEntries(file: string): string[] {
  return execFileSync('unzip', ['-Z1', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').filter(Boolean)
}

/** Entry names that must never be extracted: absolute, parent-relative, backslash, NUL, or a macOS resource-fork dir. */
export function unsafeEntry(name: string): boolean {
  return name.startsWith('/') || name.includes('\0') || name.includes('\\') || name.split('/').includes('..') || /^[A-Za-z]:/.test(name)
}

/** Total uncompressed bytes and entry count from `unzip -Zt`-style summary lines ("N files, B bytes uncompressed"). */
export function parseSummary(out: string): { files: number; bytes: number } | null {
  const m = /(\d+)\s+files?,\s+(\d+)\s+bytes\s+uncompressed/.exec(out)
  return m ? { files: Number(m[1]), bytes: Number(m[2]) } : null
}

/** True when a `zipinfo` long-format line describes a symlink (mode starts with "l"). */
export function isSymlinkLine(line: string): boolean { return /^l[rwx-]{9}\s/.test(line) }

const MAX_UNCOMPRESSED = 500 * 1024 * 1024
const MAX_ENTRIES = 20000

// Extracts into a fresh temp dir; rejects absolute paths, ".." segments and oversized archives. Returns the dir.
export function extractToTemp(file: string, opts: { maxBytes?: number; prefix?: string } = {}): string {
  const maxBytes = opts.maxBytes ?? 200 * 1024 * 1024
  const st = fs.statSync(file)
  if (st.size > maxBytes) throw new Error(`That file is too large (${Math.round(maxBytes / 1048576)} MB max).`)
  const entries = listEntries(file)
  if (entries.length > MAX_ENTRIES) throw new Error('The archive has too many files and was not opened.')
  for (const e of entries) if (unsafeEntry(e)) throw new Error('The archive contains unsafe paths and was not opened.')
  // Guard against zip bombs and symlink tricks before anything is written to disk.
  const longList = execFileSync('unzip', ['-Z', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (longList.split('\n').some(isSymlinkLine)) throw new Error('The archive contains symbolic links and was not opened.')
  const sum = parseSummary(execFileSync('unzip', ['-Zt', file], { encoding: 'utf8' }))
  if (sum && sum.bytes > MAX_UNCOMPRESSED) throw new Error('The archive expands to more than ' + Math.round(MAX_UNCOMPRESSED / 1048576) + ' MB and was not opened.')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), opts.prefix || 'nimbus-arc-'))
  try { execFileSync('unzip', ['-q', '-o', file, '-d', tmp]) } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('Could not unzip that file.') }
  // Belt and braces: nothing extracted may resolve outside the temp dir.
  const base = fs.realpathSync(tmp)
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name)
      if (e.isSymbolicLink() || !fs.realpathSync(f).startsWith(base)) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('The archive contained an unsafe entry and was not opened.') }
      if (e.isDirectory()) walk(f)
    }
  }
  walk(base)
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