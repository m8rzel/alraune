// Bündelt den Server samt packages/protocol zu dist/server.js (läuft ohne den Rest des Repos)
// und die Web-Ansicht für Links zu web/dist/link.js (Browser, libsodium aus server/node_modules).
import { build } from 'esbuild'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

await build({
  entryPoints: [resolve(here, 'src/main.ts')],
  outfile: resolve(here, 'dist/server.js'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  legalComments: 'linked',
  alias: { '@alraune/protocol': resolve(here, '../packages/protocol/src/index.ts') },
  // Abhängigkeiten von packages/protocol aus server/node_modules auflösen
  nodePaths: [resolve(here, 'node_modules')],
  // pg-native ist optional und wird nicht genutzt
  external: ['pg-native'],
  // CommonJS-Pakete im ESM-Bündel brauchen require
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
})

// Web-Ansicht für Links: entschlüsselt im Browser. Die Node-Zweige von libsodium (fs, path, crypto) werden im Browser
// nie ausgeführt und bleiben deshalb außen vor.
await build({
  entryPoints: [resolve(here, 'web/link.js')],
  outfile: resolve(here, 'web/dist/link.js'),
  bundle: true,
  platform: 'browser',
  target: ['es2022'],
  format: 'esm',
  minify: true,
  sourcemap: false,
  legalComments: 'linked',
  nodePaths: [resolve(here, 'node_modules')],
  external: ['fs', 'path', 'crypto', 'url', 'module', 'worker_threads'],
  logLevel: 'info',
})
