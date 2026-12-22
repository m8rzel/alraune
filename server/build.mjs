// Bundles the server together with packages/protocol into dist/server.js (runs without the rest of the repo)
// and the web view for links into web/dist/link.js (browser, libsodium from server/node_modules).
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
  // resolve dependencies of packages/protocol from server/node_modules
  nodePaths: [resolve(here, 'node_modules')],
  // pg-native is optional and not used
  external: ['pg-native'],
  // CommonJS packages in the ESM bundle need require
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
})

// Web view for links: decrypts in the browser. The Node branches of libsodium (fs, path, crypto) never run in the
// browser and are therefore left out.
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

// Frame for pages with scripts: frame.html with embedded frame-vfs.js (the frame's CSP allows no scripts from its
// own server, only inline scripts) → web/dist/frame.html
{
  const { readFile, writeFile, mkdir } = await import('node:fs/promises')
  const vfs = await build({
    entryPoints: [resolve(here, 'web/frame-vfs.js')],
    bundle: true,
    write: false,
    platform: 'browser',
    target: ['es2022'],
    format: 'iife',
    globalName: '__alrauneVfs',
    minify: true,
    legalComments: 'none',
  })
  const code = vfs.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
  const page = (await readFile(resolve(here, 'web/frame.html'), 'utf8')).replace('/*FRAME_VFS*/', () => code)
  await mkdir(resolve(here, 'web/dist'), { recursive: true })
  await writeFile(resolve(here, 'web/dist/frame.html'), page)
}
