// MLX model discovery and scanning (pure Node, no Electron imports; unit-tested).
// Finds MLX model bundles in Nimbus's own folder, GrizzyCode/GrizzyBot folders, the Hugging Face cache,
// LM Studio's model folders and any user-chosen folders.
import fs from 'fs'
import path from 'path'
import os from 'os'
import type { MlxModelInfo, MlxScanReport, MlxSkippedModel } from '../../shared/types'

export interface MlxScanRoot {
  path: string
  source: string
  layout: 'nested' | 'huggingFaceCache'
}

export const MAX_SCAN_DEPTH = 4
const USER_DATA_DIR_NAME = 'Nimbus'

export function defaultUserDataDir(): string {
  return process.env.NIMBUS_MLX_USER_DATA || path.join(os.homedir(), 'Library', 'Application Support', USER_DATA_DIR_NAME)
}

/** Scan roots for MLX models. Nimbus's own folder comes first so its downloaded copy wins on duplicate ids. */
export function getDefaultScanRoots(userDataDir = defaultUserDataDir(), home = os.homedir()): MlxScanRoot[] {
  const appSupport = path.dirname(userDataDir)
  return [
    { path: path.join(userDataDir, 'MLXModels'), source: 'Downloaded in Nimbus', layout: 'nested' },
    { path: path.join(appSupport, 'GrizzyCode', 'MLXModels'), source: 'Downloaded in GrizzyCode', layout: 'nested' },
    { path: path.join(appSupport, 'GrizzyBot', 'MLXModels'), source: 'Downloaded in GrizzyBot', layout: 'nested' },
    { path: path.join(home, '.cache', 'huggingface', 'hub'), source: 'Hugging Face cache', layout: 'huggingFaceCache' },
    { path: path.join(home, '.lmstudio', 'models'), source: 'LM Studio', layout: 'nested' },
    { path: path.join(home, '.cache', 'lm-studio', 'models'), source: 'LM Studio', layout: 'nested' }
  ]
}

/** True when a directory looks like a complete, runnable MLX model bundle. */
export function isValidMLXBundle(dirPath: string): boolean {
  try {
    if (!fs.existsSync(path.join(dirPath, 'config.json'))) return false
    const tokenizerFiles = ['tokenizer.json', 'tokenizer.model', 'spiece.model', 'tokenizer_config.json']
    if (!tokenizerFiles.some((f) => fs.existsSync(path.join(dirPath, f)))) return false
    const files = fs.readdirSync(dirPath)
    if (!files.some((f) => f.endsWith('.safetensors'))) return false
    // A sharded model is only usable once every shard named in its index is present.
    if (files.includes('model.safetensors.index.json')) {
      try {
        const idx = JSON.parse(fs.readFileSync(path.join(dirPath, 'model.safetensors.index.json'), 'utf8')) as { weight_map?: Record<string, string> }
        const shards = new Set(Object.values(idx.weight_map || {}).map(String))
        for (const shard of shards) if (!fs.existsSync(path.join(dirPath, shard))) return false
      } catch {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

export function getModelInfo(dirPath: string): { modelType: string | null; quantizationBits: number | null; maxPositionEmbeddings: number | null } {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(dirPath, 'config.json'), 'utf8')) as {
      model_type?: string
      quantization_config?: { bits?: number }
      max_position_embeddings?: number
    }
    return {
      modelType: config.model_type || null,
      quantizationBits: config.quantization_config?.bits || null,
      maxPositionEmbeddings: config.max_position_embeddings || null
    }
  } catch {
    return { modelType: null, quantizationBits: null, maxPositionEmbeddings: null }
  }
}

export function getDirectorySize(dirPath: string): number {
  try {
    let total = 0n
    for (const file of fs.readdirSync(dirPath)) {
      const stat = fs.statSync(path.join(dirPath, file))
      if (stat.isFile()) total += BigInt(stat.size)
    }
    return Number(total)
  } catch {
    return 0
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

/** True when the folder path/name says MLX or the first safetensors header declares the mlx format. */
export function looksMLX(dirPath: string): boolean {
  try {
    if (/mlx/i.test(dirPath)) return true
    const f = fs.readdirSync(dirPath).find((x) => x.endsWith('.safetensors'))
    if (!f) return false
    const fd = fs.openSync(path.join(dirPath, f), 'r')
    try {
      const len = Buffer.alloc(8)
      fs.readSync(fd, len, 0, 8, 0)
      const n = Number(len.readBigUInt64LE(0))
      if (!n || n > 64 << 20) return false
      const buf = Buffer.alloc(n)
      fs.readSync(fd, buf, 0, n, 8)
      const header = JSON.parse(buf.toString('utf8')) as { __metadata__?: { format?: string } }
      return header.__metadata__?.format === 'mlx'
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

function getSummary(modelInfo: { modelType: string | null; quantizationBits: number | null }, size: number, source: string): string {
  const parts: string[] = []
  if (modelInfo.quantizationBits) parts.push(modelInfo.quantizationBits + '-bit')
  if (size > 0) parts.push(formatBytes(size))
  if (modelInfo.modelType) parts.push(modelInfo.modelType)
  parts.push(source)
  return parts.join(' · ')
}

/** Scan one root recursively; any folder that is a valid MLX bundle is a model. HF cache snapshots resolve to their repo name. */
export function scanRoot(root: MlxScanRoot): { models: MlxModelInfo[]; skipped: MlxSkippedModel[] } {
  const models: MlxModelInfo[] = []
  const skipped: MlxSkippedModel[] = []
  if (!fs.existsSync(root.path)) return { models, skipped }
  const add = (dir: string, id: string): void => {
    const info = getModelInfo(dir)
    const size = getDirectorySize(dir)
    models.push({
      id,
      name: id,
      path: dir,
      source: root.source,
      sizeBytes: size,
      modelType: info.modelType,
      quantizationBits: info.quantizationBits,
      summary: getSummary(info, size, root.source)
    })
  }
  const walk = (dir: string, depth: number, rootDir: string): void => {
    let items: fs.Dirent[]
    try { items = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    if (isValidMLXBundle(dir)) {
      if (looksMLX(dir)) {
        const hf = dir.match(/models--[^/]+--([^/]+)\/snapshots\//)
        add(dir, hf ? hf[1] : path.basename(dir))
      } else {
        skipped.push({ path: dir, reason: 'not_mlx', detail: 'Has weights but they are not in MLX format' })
      }
      return
    }
    if (depth >= MAX_SCAN_DEPTH) return
    for (const it of items) {
      if (it.name.startsWith('.') || it.name === 'blobs' || it.name === 'refs') continue
      // HF cache snapshots link to blobs; do not follow directory symlinks outside the root tree.
      if (it.isSymbolicLink()) {
        // Files are symlinks in the HF cache; directory symlinks are followed only when they stay under this root.
        let isDir = false
        let real: string | null = null
        try { const st = fs.statSync(path.join(dir, it.name)); isDir = st.isDirectory(); real = fs.realpathSync(path.join(dir, it.name)) } catch { /* broken link */ }
        if (!isDir) continue
        if (!real || !path.resolve(real).startsWith(path.resolve(rootDir) + path.sep)) continue
        walk(path.join(dir, it.name), depth + 1, rootDir)
        continue
      }
      if (it.isDirectory()) walk(path.join(dir, it.name), depth + 1, rootDir)
    }
  }
  walk(root.path, 0, root.path)
  const seen = new Set<string>()
  return { models: models.filter((m) => !seen.has(m.id) && seen.add(m.id)), skipped }
}

/** Scan all default roots plus custom folders; duplicate model ids keep the first (highest-priority) root. */
export function scan(customFolders: string[] = [], userDataDir = defaultUserDataDir(), home = os.homedir()): MlxScanReport {
  const roots: MlxScanRoot[] = [...getDefaultScanRoots(userDataDir, home)]
  for (const folder of customFolders) {
    if (!folder || !fs.existsSync(folder)) continue
    if (roots.some((r) => path.resolve(r.path) === path.resolve(folder))) continue
    roots.push({ path: folder, source: 'Custom model folder', layout: 'nested' })
  }
  const allModels: MlxModelInfo[] = []
  const allSkipped: MlxSkippedModel[] = []
  const scannedRoots: string[] = []
  for (const root of roots) {
    const result = scanRoot(root)
    allModels.push(...result.models)
    allSkipped.push(...result.skipped)
    scannedRoots.push(root.path)
  }
  const seen = new Set<string>()
  const keep = allModels.filter((m) => !seen.has(m.id) && seen.add(m.id))
  keep.sort((a, b) => a.id.localeCompare(b.id))
  return { models: keep, skipped: allSkipped, rootsScanned: scannedRoots }
}

/** Resolve a model id (or absolute / ~ path) to a usable local MLX bundle directory. */
export function resolveModelPath(modelId: string, customFolders: string[] = [], userDataDir = defaultUserDataDir(), home = os.homedir()): string | null {
  const id = String(modelId || '').trim()
  if (!id) return null
  if (id.startsWith('/') || id === '~' || id.startsWith('~/')) {
    const resolvedPath = id === '~' || id.startsWith('~/') ? path.join(home, id.slice(1)) : id
    return isValidMLXBundle(resolvedPath) ? resolvedPath : null
  }
  const report = scan(customFolders, userDataDir, home)
  const match = report.models.find((m) => m.id.toLowerCase() === id.toLowerCase())
  return match ? match.path : null
}
