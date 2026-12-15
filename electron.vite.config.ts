import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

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
    plugins: [react()]
  }
})
