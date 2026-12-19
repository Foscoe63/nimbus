// Custom protocol + IPC for offline artifact libraries and preview documents.
// Scheme registration must happen before app 'ready'; protocol.handle + IPC after.
// WIRING (electron/main/main.ts):
//   import { registerArtifactLibScheme, registerArtifactLibProtocol } from './ipcArtifactLibs'
//   registerArtifactLibScheme()                      // top level, before app.whenReady()
//   registerArtifactLibProtocol()                    // inside whenReady(), after registerIpc()
import { ipcMain, protocol } from 'electron'
import {
  ARTIFACT_CSP,
  ARTIFACT_LIB_SCHEME,
  artifactLibsInfo,
  getArtifactPreview,
  readArtifactLibAsset,
  readArtifactPreviewAsset,
  registerArtifactPreview,
  standaloneArtifactHtml
} from '../services/artifactLibs'
import { artifactAssetRead, artifactExportStandalone, artifactGet } from '../services/artifacts'

let schemeRegistered = false
let protocolRegistered = false

/** Electron requires custom schemes to be registered as privileged before app ready. */
export function registerArtifactLibScheme(): void {
  if (schemeRegistered) return
  schemeRegistered = true
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ARTIFACT_LIB_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ])
}

const COMMON_HEADERS = {
  'access-control-allow-origin': '*',
  'cross-origin-resource-policy': 'cross-origin',
  'x-content-type-options': 'nosniff'
}

export function registerArtifactLibProtocol(): void {
  if (protocolRegistered) return
  protocolRegistered = true

  protocol.handle(ARTIFACT_LIB_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const host = url.hostname
      const pathname = url.pathname || ''
      if (host === 'lib') {
        const rel = pathname.replace(/^\/+/, '')
        const asset = readArtifactLibAsset(rel)
        if (!asset) return new Response('Not found', { status: 404 })
        return new Response(new Uint8Array(asset.body), {
          status: 200,
          headers: {
            ...COMMON_HEADERS,
            'content-type': asset.contentType,
            'cache-control': 'no-cache'
          }
        })
      }
      if (host === 'preview') {
        const segs = pathname.split('/').filter(Boolean)
        const token = segs[0] || ''
        const doc = getArtifactPreview(token)
        if (!doc) return new Response('Preview not found', { status: 404 })
        const rel = segs.slice(1).join('/')
        if (segs[1] === 'assets' && segs.length >= 3) {
          const assetId = segs[2] || ''
          if (!doc.artifactId) return new Response('Not found', { status: 404 })
          const asset = artifactAssetRead(doc.artifactId, assetId)
          if (!asset) return new Response('Not found', { status: 404 })
          const headers: Record<string, string> = {
            ...COMMON_HEADERS,
            'content-type': asset.contentType,
            'content-length': String(asset.size),
            'cache-control': 'private, max-age=3600'
          }
          if (asset.type === 'image/svg+xml') headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
          return new Response(new Uint8Array(asset.body), { status: 200, headers })
        }
        if (!rel || rel === 'index.html') {
          return new Response(doc.html, {
            status: 200,
            headers: {
              ...COMMON_HEADERS,
              'content-type': 'text/html; charset=utf-8',
              'content-security-policy': ARTIFACT_CSP,
              'cache-control': 'no-store'
            }
          })
        }
        const asset = readArtifactPreviewAsset(token, rel)
        if (!asset) return new Response('Not found', { status: 404 })
        return new Response(new Uint8Array(asset.body), {
          status: 200,
          headers: {
            ...COMMON_HEADERS,
            'content-type': asset.contentType,
            'cache-control': 'no-store'
          }
        })
      }
      return new Response('Not found', { status: 404 })
    } catch {
      return new Response('Bad request', { status: 400 })
    }
  })

  ipcMain.handle('artifact-libs:info', () => artifactLibsInfo())
  ipcMain.handle('artifact-libs:asset', (_e, rel: string) => {
    const asset = readArtifactLibAsset(String(rel || ''))
    if (!asset) return null
    return { rel: asset.rel, bytes: asset.bytes, contentType: asset.contentType, base64: asset.body.toString('base64') }
  })
  ipcMain.handle('artifact-preview:register', (_e, input: { html?: string; baseDir?: string; title?: string; artifactId?: string }) => {
    return registerArtifactPreview(input && typeof input === 'object' ? input : {})
  })
  ipcMain.handle('artifact:export-standalone', (_e, id: string) => {
    const info = artifactGet(String(id || ''))
    if (!info) throw new Error('Artifact not found: ' + id)
    return artifactExportStandalone(String(id))
  })
  ipcMain.handle('artifact:standalone-html', (_e, html: string) => standaloneArtifactHtml(String(html ?? '')))
}
