import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

/** Strict CSP for the packaged renderer; dev keeps Vite's HMR/websocket + inline refresh preamble. */
function nimbusCspPlugin() {
  let dev = false
  return {
    name: 'nimbus-csp',
    configResolved(config: { command?: string }) { dev = config.command === 'serve' },
    transformIndexHtml(html: string) {
      const csp = dev
        ? "default-src 'self' nimbus-ui:; script-src 'self' 'unsafe-inline' nimbus-ui: nimbus-artifact:; style-src 'self' 'unsafe-inline' nimbus-ui: nimbus-artifact:; img-src 'self' data: blob: file: https: nimbus-ui: nimbus-artifact:; media-src 'self' data: blob: file: nimbus-ui: nimbus-artifact:; font-src 'self' data: nimbus-ui: nimbus-artifact:; connect-src 'self' nimbus-ui: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; frame-src 'self' data: blob: file: nimbus-ui: nimbus-artifact:; object-src 'none'; base-uri 'none'; form-action 'none'"
        : "default-src 'self' nimbus-ui:; script-src 'self' nimbus-ui: nimbus-artifact:; style-src 'self' 'unsafe-inline' nimbus-ui: nimbus-artifact:; img-src 'self' data: blob: file: https: nimbus-ui: nimbus-artifact:; media-src 'self' data: blob: file: nimbus-ui: nimbus-artifact:; font-src 'self' nimbus-ui: nimbus-artifact:; connect-src 'self' nimbus-ui:; frame-src 'self' data: blob: file: nimbus-ui: nimbus-artifact:; object-src 'none'; base-uri 'none'; form-action 'none'"
      return html.replace('</head>', '  <meta http-equiv="Content-Security-Policy" content="' + csp + '">\n  </head>')
    }
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: { input: { index: 'electron/main/main.ts', worker: 'electron/mods/worker.ts' } }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: { input: { index: 'electron/preload/preload.ts' } }
    }
  },
  renderer: {
    root: '.',
    build: {
      rollupOptions: { input: { index: 'index.html' } }
    },
    plugins: [react(), nimbusCspPlugin()]
  }
})
