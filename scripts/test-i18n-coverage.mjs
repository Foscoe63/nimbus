#!/usr/bin/env node
// i18n coverage scanner: finds remaining hardcoded UI strings in JSX.
// Usage: node scripts/test-i18n-coverage.mjs [--json] [--all]
// Scans src/components/{settings,shell,common,chat,code,mods} for JSXText nodes and
// translatable JSX string attributes that are not wrapped in t()/useT().
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scopes = [
  'src/components/settings',
  'src/components/shell',
  'src/components/common',
  'src/components/chat',
  'src/components/code',
  'src/components/mods'
]
const exclude = new Set([
  'src/components/shell/ArtifactStudio.tsx',
  'src/components/shell/DesignPage.tsx',
  'src/components/shell/WatchHud.tsx',
  'src/components/code/ArtifactPane.tsx'
])

// Attributes whose literal string value is user-visible copy.
const TEXT_ATTRS = new Set([
  'aria-label', 'title', 'placeholder', 'alt', 'label', 'description', 'hint',
  'tooltip', 'confirmLabel', 'cancelLabel', 'emptyLabel', 'aria-description',
  'aria-placeholder', 'loadingLabel', 'okLabel', 'errorLabel', 'subtitle', 'caption'
])

// Words/codes that are not natural-language copy.
const IGNORE = /^(?:[-–—·•/|:;,.!?()[\]{}<>+*=#%&@\\"'\s\d]+|nimbus|ok|id|url|http[s]?:\/\/\S*|[A-Z0-9_]{1,6}|\$\{[^}]*\}|[a-z0-9_-]+\.[a-z0-9_.-]+|v\d+(?:\.\d+)*|⌘\S*|Esc|Enter|Tab|Shift|⌥\S*|⇧\S*)$/i

// Non-translatable technical tokens: paths, code samples, hashes, key formats.
const TECHNICAL = [
  /^\//, /^~\//, /^<project>/, /^https?:\/\//,
  /^SHA-256$/, /^GOCSPX-/, /googleusercontent\.com$/,
  /^"Hello, "$/, /^[a-z] [·•]$/i,
  /^assembleDebug$/, /^\.MainActivity$/, /^MyApp\.xcodeproj/, /^'nimbus'$/
]
function looksLikeCopy(s) {
  const t = s.replace(/\s+/g, ' ').trim()
  if (!t) return false
  if (!/[A-Za-z]/.test(t)) return false
  if (IGNORE.test(t)) return false
  if (TECHNICAL.some((re) => re.test(t))) return false
  // Single lowercase technical token (e.g. "json", "apiKey", "stdout")
  if (!/\s/.test(t) && /^[a-z0-9_.:/-]+$/.test(t)) return false
  return true
}

function walk(node, fn) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const n of node) walk(n, fn); return }
  if (typeof node.type === 'string') {
    if (fn(node) === false) return
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments' || k === 'extra') continue
      walk(node[k], fn)
    }
  }
}

function scanFile(rel) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8')
  let ast
  try {
    ast = parse(src, { sourceType: 'module', plugins: ['jsx', 'typescript'] })
  } catch (e) {
    return [{ file: rel, line: 0, kind: 'parse-error', text: String(e.message) }]
  }
  const hits = []
  walk(ast, (n) => {
    if (n.type === 'JSXText') {
      const raw = n.value
      if (!looksLikeCopy(raw)) return
      hits.push({ file: rel, line: n.loc?.start.line ?? 0, kind: 'text', text: raw.replace(/\s+/g, ' ').trim() })
    } else if (n.type === 'JSXAttribute' && n.name?.type === 'JSXIdentifier' && TEXT_ATTRS.has(n.name.name)) {
      const v = n.value
      if (v?.type === 'StringLiteral' && looksLikeCopy(v.value)) {
        hits.push({ file: rel, line: n.loc?.start.line ?? 0, kind: 'attr:' + n.name.name, text: v.value })
      }
    }
    return true
  })
  return hits
}

const files = []
function collect(dir) {
  const abs = path.join(root, dir)
  if (!fs.existsSync(abs)) return
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(dir, ent.name).split(path.sep).join('/')
    if (ent.isDirectory()) collect(rel)
    else if (/\.tsx$/.test(ent.name) && !exclude.has(rel)) files.push(rel)
  }
}
for (const s of scopes) collect(s)
files.sort()

const byFile = {}
let total = 0
for (const f of files) {
  const hits = scanFile(f)
  if (hits.length) byFile[f] = hits
  total += hits.length
}

const args = new Set(process.argv.slice(2))
if (args.has('--json')) {
  console.log(JSON.stringify({ total, files: byFile }, null, 2))
} else {
  const verbose = args.has('--all') || args.has('--list')
  const sorted = Object.entries(byFile).sort((a, b) => b[1].length - a[1].length)
  for (const [f, hits] of sorted) {
    console.log(String(hits.length).padStart(4) + '  ' + f)
    if (verbose) for (const h of hits) console.log('        ' + h.line + ' [' + h.kind + '] ' + h.text)
  }
  console.log('\nTotal remaining hardcoded UI strings: ' + total + ' in ' + sorted.length + ' files (' + files.length + ' scanned)')
}
