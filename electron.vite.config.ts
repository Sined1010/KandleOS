import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))

export default defineConfig({
  // forecastWorker runs as a process of its own (forecast.ts), so it needs a file of its own in out/main.
  main: { build: { rollupOptions: { input: { index: 'src/main/index.ts', forecastWorker: 'src/main/forecastWorker.ts' } } } },
  preload: {},
  renderer: {
    plugins: [react(), tailwindcss()],
    define: { __APP_VERSION__: JSON.stringify(version) }
  }
})
