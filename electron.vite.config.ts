import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { cadAssets } from './cad.vite'

// pdf.js needs fonts, CMaps, color profiles and image decoders (wasm or JS fallback) at runtime:
// copy them to out/renderer/pdfjs/ in the build, serve them under /pdfjs/ in the dev server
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
    // Crypto is bundled: otherwise electron-builder does not reliably find the indirect dependency libsodium-sumo.
    // Likewise Yjs including lib0 (concurrent editing): a single copy in the main process, nothing missing from the package
    plugins: [externalizeDepsPlugin({ exclude: ['libsodium-wrappers-sumo', 'libsodium-sumo', '@scure/bip39', '@noble/hashes', 'shamir-secret-sharing', 'yjs', 'lib0'] }), cadAssets()],
    resolve: { alias: { '@shared': resolve('src/shared'), '@protocol': resolve('packages/protocol/src') } },
    // Secret of the Google desktop client (src/main/hub/google-connectors.ts); without it, Google is missing from the catalog
    define: { __GOOGLE_OAUTH_CLIENT_SECRET__: JSON.stringify(process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? '') },
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts'), 'dictation-worker': resolve('src/main/dictation/worker.ts') } } }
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
