// Offline artifact libraries: resolve bundled Chart.js / Grid.js / Mermaid / fonts
// from build/artifact-libs (dev) or process.resourcesPath/artifact-libs (packaged),
// serve them safely over the nimbus-artifact:// custom protocol, register preview
// documents and build self-contained standalone HTML exports.
import { app } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import {
  ARTIFACT_BRIDGE_SHIM_JS,
  ARTIFACT_LIB_DEFS,
  ARTIFACT_LIB_PATHS,
  ARTIFACT_LIB_SCHEME,
  ARTIFACT_CSP,
  artifactLibsUsed
} from '../../shared/artifactBridgeShim'

export interface ArtifactLibAssetMeta {
  bytes: number
  sha256?: string
  kind?: string
  library?: string
  package?: string
  family?: string
  subset?: string
  style?: string
  weight?: string
  generated?: boolean
  virtual?: boolean
  note?: string
}

export interface ArtifactLibsManifest {
  name: string
  schemaVersion: number
  version: number
  generatedBy?: string
  versions: Record<string, string>
  totalBytes: number
  assets: Record<string, ArtifactLibAssetMeta>
  entrypoints: Record<string, string>
  globals?: Record<string, string>
  fonts?: string[]
  fontFiles?: string[]
}

let cachedManifest: { root: string; mtimeMs: number; data: ArtifactLibsManifest } | null = null

/** Root folder containing manifest.json, libs/ and fonts/. */
export function artifactLibsRoot(): string {
  const override = process.env.NIMBUS_ARTIFACT_LIBS_DIR
  if (override && override.trim()) return path.resolve(override)
  if (app && app.isPackaged) return path.join(process.resourcesPath, 'artifact-libs')
  const candidates: string[] = []
  try { candidates.push(path.join(app.getAppPath(), 'build', 'artifact-libs')) } catch { /* app not ready */ }
  candidates.push(path.join(process.cwd(), 'build', 'artifact-libs'))
  for (const c of candidates) if (fs.existsSync(path.join(c, 'manifest.json'))) return c
  return candidates[0]
}

export function readArtifactLibsManifest(root: string = artifactLibsRoot()): ArtifactLibsManifest | null {
  const file = path.join(root, 'manifest.json')
  let stat: fs.Stats
  try { stat = fs.statSync(file) } catch { return null }
  if (cachedManifest && cachedManifest.root === root && cachedManifest.mtimeMs === stat.mtimeMs) return cachedManifest.data
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as ArtifactLibsManifest
    if (!data || typeof data !== 'object' || !data.assets || typeof data.assets !== 'object') return null
    cachedManifest = { root, mtimeMs: stat.mtimeMs, data }
    return data
  } catch { return null }
}

function contentTypeFor(rel: string): string {
  const ext = path.extname(rel).toLowerCase()
  switch (ext) {
    case '.js': case '.mjs': return 'text/javascript; charset=utf-8'
    case '.css': return 'text/css; charset=utf-8'
    case '.woff2': return 'font/woff2'
    case '.woff': return 'font/woff'
    case '.ttf': return 'font/ttf'
    case '.json': return 'application/json; charset=utf-8'
    case '.html': case '.htm': return 'text/html; charset=utf-8'
    case '.svg': return 'image/svg+xml'
    case '.png': return 'image/png'
    case '.jpg': case '.jpeg': return 'image/jpeg'
    case '.gif': return 'image/gif'
    case '.webp': return 'image/webp'
    case '.txt': return 'text/plain; charset=utf-8'
    default: return 'application/octet-stream'
  }
}

/** Normalize a requested asset path and reject anything that could escape the allowlist or root. */
export function safeArtifactLibRel(rel: string): string | null {
  let clean = String(rel || '').split('?')[0].split('#')[0].replace(/\\/g, '/')
  try { clean = decodeURIComponent(clean) } catch { return null }
  clean = clean.replace(/^\/+/, '')
  if (!clean || clean.length > 240 || clean.includes('\0')) return null
  const parts = clean.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
  if (parts.length < 2) return null
  return clean
}

export interface ArtifactLibAsset {
  rel: string
  body: Buffer
  bytes: number
  contentType: string
}

/** Read one allowlisted library/font asset (manifest asset keys + virtual bridge.js). */
export function readArtifactLibAsset(rel: string, root: string = artifactLibsRoot()): ArtifactLibAsset | null {
  const clean = safeArtifactLibRel(rel)
  if (!clean) return null
  if (clean === ARTIFACT_LIB_PATHS.bridge) {
    const body = Buffer.from(ARTIFACT_BRIDGE_SHIM_JS, 'utf8')
    return { rel: clean, body, bytes: body.length, contentType: 'text/javascript; charset=utf-8' }
  }
  const manifest = readArtifactLibsManifest(root)
  if (!manifest) return null
  if (!Object.prototype.hasOwnProperty.call(manifest.assets, clean)) return null
  const absRoot = path.resolve(root)
  const target = path.resolve(absRoot, clean)
  if (!target.startsWith(absRoot + path.sep)) return null
  try {
    const st = fs.statSync(target)
    if (!st.isFile()) return null
    const body = fs.readFileSync(target)
    return { rel: clean, body, bytes: body.length, contentType: contentTypeFor(clean) }
  } catch { return null }
}

/** Compact info for the renderer / preload bridge. */
export function artifactLibsInfo(root: string = artifactLibsRoot()) {
  const manifest = readArtifactLibsManifest(root)
  return {
    available: Boolean(manifest),
    root,
    scheme: ARTIFACT_LIB_SCHEME,
    version: manifest?.version || 0,
    manifestSchema: manifest?.schemaVersion || 0,
    versions: manifest?.versions || {},
    totalBytes: manifest?.totalBytes || 0,
    assetCount: manifest ? Object.keys(manifest.assets).filter((k) => !manifest.assets[k].virtual).length : 0,
    fonts: manifest?.fonts || ['Inter', 'JetBrains Mono', 'Source Serif 4'],
    libs: {
      chart: { ...ARTIFACT_LIB_DEFS.chart, version: manifest?.versions?.['chart.js'] || '' },
      gridjs: { ...ARTIFACT_LIB_DEFS.gridjs, version: manifest?.versions?.['gridjs'] || '' },
      mermaid: { ...ARTIFACT_LIB_DEFS.mermaid, version: manifest?.versions?.['mermaid'] || '' }
    },
    urls: {
      chart: ARTIFACT_LIB_DEFS.chart.url,
      gridjs: ARTIFACT_LIB_DEFS.gridjs.url,
      gridjsCss: ARTIFACT_LIB_DEFS.gridjs.cssUrl,
      mermaid: ARTIFACT_LIB_DEFS.mermaid.url,
      fontsCss: ARTIFACT_LIB_SCHEME + '://lib/' + ARTIFACT_LIB_PATHS.fontsCss,
      bridge: ARTIFACT_LIB_SCHEME + '://lib/' + ARTIFACT_LIB_PATHS.bridge
    }
  }
}

export { ARTIFACT_CSP, ARTIFACT_LIB_SCHEME }

// --- Preview documents served from nimbus-artifact://preview/<token>/... ---
// ArtifactPane registers the already-injected HTML here; serving it as a real
// protocol document gives the sandboxed iframe its own CSP (inline artifact
// scripts + bundled offline libs work without weakening the main app CSP).
export interface ArtifactPreviewDoc {
  token: string
  html: string
  baseDir?: string
  title?: string
  /** Artifact id (folder id) this preview belongs to; enables scoped blob assets and device permissions. */
  artifactId?: string
  createdAt: number
}

const previews = new Map<string, ArtifactPreviewDoc>()
const PREVIEW_MAX = 96
const PREVIEW_ASSET_MAX = 12 * 1024 * 1024

export function registerArtifactPreview(input: { html?: string; baseDir?: string; title?: string; artifactId?: string }): string {
  const html = String(input?.html ?? '')
  if (!html) throw new Error('Preview HTML is required')
  const token = crypto.randomBytes(16).toString('hex')
  let baseDir: string | undefined
  if (input?.baseDir) {
    try {
      const dir = path.resolve(String(input.baseDir))
      if (fs.statSync(dir).isDirectory()) baseDir = dir
    } catch { baseDir = undefined }
  }
  let artifactId: string | undefined
  if (input?.artifactId) {
    const raw = String(input.artifactId).trim()
    if (/^[A-Za-z0-9_-]{1,100}$/.test(raw)) artifactId = raw
  }
  previews.set(token, { token, html, baseDir, title: input?.title ? String(input.title).slice(0, 200) : undefined, artifactId, createdAt: Date.now() })
  while (previews.size > PREVIEW_MAX) {
    const oldest = previews.keys().next().value as string | undefined
    if (!oldest) break
    previews.delete(oldest)
  }
  return ARTIFACT_LIB_SCHEME + '://preview/' + token + '/index.html'
}

export function getArtifactPreview(token: string): ArtifactPreviewDoc | undefined {
  if (!/^[a-f0-9]{16,64}$/.test(token)) return undefined
  return previews.get(token)
}

function safePreviewRel(rel: string): string | null {
  let clean = String(rel || '').split('?')[0].split('#')[0].replace(/\\/g, '/')
  try { clean = decodeURIComponent(clean) } catch { return null }
  clean = clean.replace(/^\/+/, '')
  if (!clean || clean.includes('\0')) return null
  const parts = clean.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.'))) return null
  if (clean === 'artifact.json') return null
  return clean
}

/** Serve a relative asset next to the registered artifact entry (styles/scripts/images in the artifact folder). */
export function readArtifactPreviewAsset(token: string, rel: string): ArtifactLibAsset | null {
  const doc = getArtifactPreview(token)
  if (!doc || !doc.baseDir) return null
  const clean = safePreviewRel(rel)
  if (!clean) return null
  const base = path.resolve(doc.baseDir)
  const target = path.resolve(base, clean)
  if (!target.startsWith(base + path.sep)) return null
  try {
    const st = fs.statSync(target)
    if (!st.isFile() || st.size > PREVIEW_ASSET_MAX) return null
    const body = fs.readFileSync(target)
    return { rel: clean, body, bytes: body.length, contentType: contentTypeFor(clean) }
  } catch { return null }
}

// --- Standalone export: inline only the libraries/fonts the artifact actually uses ---
function escapeInlineScript(js: string): string {
  return js.replace(/<\/script/gi, '<\\/script')
}

function injectHead(html: string, payload: string): string {
  const head = /<head[^>]*>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + payload + html.slice(head.index + head[0].length)
  const doc = /<!doctype[^>]*>/i.exec(html)
  if (doc) return html.slice(0, doc.index + doc[0].length) + payload + html.slice(doc.index + doc[0].length)
  return payload + html
}

function inlineFontCss(html: string, root: string): string {
  const asset = readArtifactLibAsset(ARTIFACT_LIB_PATHS.fontsCss, root)
  if (!asset) return ''
  const wanted = ['Inter', 'JetBrains Mono', 'Source Serif 4'].filter((family) => new RegExp('(?:font-family|font)\\s*:[^;}]*[\'"]?' + family.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b|[\'"]' + family.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\'"]', 'i').test(html))
  if (!wanted.length) return ''
  const blocks = asset.body.toString('utf8').split(/\n\n+/)
  const kept: string[] = []
  for (const block of blocks) {
    const m = /font-family:\s*'([^']+)'/.exec(block)
    if (!m || !block.includes('@font-face')) continue
    const base = m[1].replace(/ Variable$/, '')
    if (!wanted.includes(base)) continue
    const withData = block.replace(/url\((['"]?)\.?\/([^)'"]+)\1\)/g, (full, _q, file) => {
      const rel = 'fonts/' + String(file).replace(/^\.?\//, '')
      const clean = safeArtifactLibRel(rel)
      if (!clean) return full
      const font = readArtifactLibAsset(clean, root)
      if (!font) return full
      return 'url(data:font/woff2;base64,' + font.body.toString('base64') + ')'
    })
    kept.push(withData)
  }
  return kept.length ? '<style data-nimbus-fonts="standalone">\n' + kept.join('\n') + '\n</style>' : ''
}

/**
 * Return a fully self-contained copy of an artifact HTML document: used libraries
 * are inlined (Chart.js, Grid.js + CSS, Mermaid), fonts are embedded as data URLs
 * when referenced, and the bridge shim is included. No custom-protocol or network
 * references remain, so the file works offline in any browser.
 */
export function standaloneArtifactHtml(html: string, root: string = artifactLibsRoot()): string {
  const source = String(html || '')
  if (!source.trim()) return source
  if (source.includes('data-nimbus-standalone-runtime')) return source
  const usage = artifactLibsUsed(source)
  const parts: string[] = []
  const standaloneCsp = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; font-src data: blob:; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src data: blob:; worker-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'"
  parts.push('<meta charset="utf-8">')
  parts.push('<meta http-equiv="Content-Security-Policy" content="' + standaloneCsp.replace(/"/g, '&quot;') + '" data-nimbus-standalone-runtime="1">')
  parts.push('<!-- Nimbus standalone artifact: offline libraries and fonts are inlined; no network requests. -->')
  if (usage.fonts) {
    const fontCss = inlineFontCss(source, root)
    if (fontCss) parts.push(fontCss)
  }
  const inlineScript = (rel: string, attrs: string): void => {
    const a = readArtifactLibAsset(rel, root)
    if (!a) return
    parts.push('<script ' + attrs + '>' + escapeInlineScript(a.body.toString('utf8')) + '</scr' + 'ipt>')
  }
  const inlineStyle = (rel: string, attrs: string): void => {
    const a = readArtifactLibAsset(rel, root)
    if (!a) return
    parts.push('<style ' + attrs + '>' + a.body.toString('utf8') + '</style>')
  }
  inlineScript(ARTIFACT_LIB_PATHS.bridge, 'data-nimbus-lib="bridge"')
  if (usage.chart) inlineScript(ARTIFACT_LIB_PATHS.chart, 'data-nimbus-lib="chart"')
  if (usage.gridjs) {
    inlineStyle(ARTIFACT_LIB_PATHS.gridjsCss, 'data-nimbus-lib="gridjs-css"')
    inlineScript(ARTIFACT_LIB_PATHS.gridjs, 'data-nimbus-lib="gridjs"')
    parts.push('<script data-nimbus-lib="compat">' + 'try{if(typeof window.Grid==="undefined"&&window.gridjs&&window.gridjs.Grid)window.Grid=window.gridjs.Grid;}catch(e){}' + '</scr' + 'ipt>')
  }
  if (usage.mermaid) inlineScript(ARTIFACT_LIB_PATHS.mermaid, 'data-nimbus-lib="mermaid"')
  return injectHead(source, parts.join('\n'))
}
