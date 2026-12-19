// Privileged custom scheme for the packaged renderer (nimbus-ui://app/...).
// Serving the UI from a standard, secure scheme instead of file:// lets Electron's
// GrantFileProtocolExtraPrivileges fuse stay disabled.
// WIRING (electron/main/main.ts):
//   import { registerRendererScheme, handleRendererProtocol } from './rendererProtocol'
//   registerRendererScheme()   // top level, before app.whenReady()
//   handleRendererProtocol()   // inside app.whenReady(), before createMainWindow()
import { protocol } from 'electron'
import fs from 'fs'
import path from 'path'

export const RENDERER_SCHEME = 'nimbus-ui'
export const RENDERER_HOST = 'app'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf'
}

let schemeRegistered = false
let protocolRegistered = false

/** Must run before app 'ready' (Electron requires privileged schemes to be registered early). */
export function registerRendererScheme(): void {
  if (schemeRegistered) return
  schemeRegistered = true
  protocol.registerSchemesAsPrivileged([
    {
      scheme: RENDERER_SCHEME,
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

export function rendererUrl(query?: Record<string, string>): string {
  const u = new URL(RENDERER_SCHEME + '://' + RENDERER_HOST + '/index.html')
  for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, v)
  return u.toString()
}

/** Serve out/renderer via nimbus-ui://app. Must run after app 'ready'. */
export function handleRendererProtocol(rendererRoot: string = path.join(__dirname, '../renderer')): void {
  if (protocolRegistered) return
  protocolRegistered = true
  const root = path.resolve(rendererRoot)
  protocol.handle(RENDERER_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== RENDERER_HOST) return new Response('Not found', { status: 404 })
      let rel = decodeURIComponent(url.pathname || '/')
      if (rel === '/' || rel === '') rel = '/index.html'
      if (rel.includes('\0')) return new Response('Bad request', { status: 400 })
      const target = path.resolve(root, '.' + rel)
      if (target !== root && !target.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 })
      let data: Buffer
      try { data = await fs.promises.readFile(target) } catch { return new Response('Not found', { status: 404 }) }
      const ext = path.extname(target).toLowerCase()
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          'content-type': MIME[ext] || 'application/octet-stream',
          'cache-control': 'no-cache',
          'x-content-type-options': 'nosniff'
        }
      })
    } catch {
      return new Response('Bad request', { status: 400 })
    }
  })
}