import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// pdf.js braucht zur Laufzeit Schriften, CMaps, Farbprofile und Bild-Decoder (wasm bzw. JS-Ersatz):
// im Build nach out/renderer/pdfjs/ kopieren, im Entwicklungsserver unter /pdfjs/ ausliefern
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs']
function pdfjsAssets(): Plugin {
  const root = resolve('node_modules/pdfjs-dist')
  const files = () => PDFJS_DIRS.flatMap((d) => readdirSync(join(root, d)).filter((f) => statSync(join(root, d, f)).isFile()).map((f) => `${d}/${f}`))
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs/', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\/+/, '')
        if (!files().includes(rel)) return next()
        res.setHeader('Content-Type', rel.endsWith('.js') ? 'text/javascript' : 'application/octet-stream')
        res.end(readFileSync(join(root, rel)))
      })
    },
    generateBundle() {
      for (const rel of files()) this.emitFile({ type: 'asset', fileName: `pdfjs/${rel}`, source: readFileSync(join(root, rel)) })
    }
  }
}

export default defineConfig({
  main: {
    // Krypto wird mitgebündelt: electron-builder findet die indirekte Abhängigkeit libsodium-sumo sonst nicht zuverlässig.
    // Ebenso Yjs samt lib0 (gleichzeitiges Bearbeiten): eine einzige Kopie im Hauptprozess, nichts fehlt im Paket
    plugins: [externalizeDepsPlugin({ exclude: ['libsodium-wrappers-sumo', 'libsodium-sumo', '@scure/bip39', '@noble/hashes', 'shamir-secret-sharing', 'yjs', 'lib0'] })],
    resolve: { alias: { '@shared': resolve('src/shared'), '@protocol': resolve('packages/protocol/src') } },
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts') } } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts'), 'sim-jpeg': resolve('src/preload/sim-jpeg.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias: { '@shared': resolve('src/shared'), '@': resolve('src/renderer/src') } },
    plugins: [react(), tailwindcss(), pdfjsAssets()],
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html') } } }
  }
})
