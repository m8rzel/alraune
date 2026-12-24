// Bundles for 3D models (docs/ARCHITECTURE.md, "3D models"): the builder with the CAD kernel for the hidden window and the
// viewer that goes into every model page. Both land in out/cad next to the kernel, which stays a file of its own (LGPL).
import { copyFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build, type Plugin } from 'vite'

const KERNEL = resolve('node_modules/occt-wasm')

/** Library builds put every referenced asset into the script as a data URL; the kernel has to stay a separate file. */
const kernelStaysOutside: Plugin = {
  name: 'cad-kernel-outside',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/occt-wasm/dist/occt-wasm.js')) return null
    const out = code.replace(/new URL\((["'])occt-wasm\.wasm\1,\s*import\.meta\.url\)\.href/g, '"occt-wasm.wasm"')
    if (out === code) this.error('occt-wasm loads its .wasm differently than expected; adjust cad.vite.ts')
    return { code: out, map: null }
  }
}

export async function buildCad(outDir = resolve('out/cad')): Promise<void> {
  const common = { configFile: false as const, logLevel: 'warn' as const, publicDir: false as const, plugins: [kernelStaysOutside], resolve: { alias: { '@shared': resolve('src/shared') } } }
  const lib = (entry: string, format: 'es' | 'iife') => ({
    outDir,
    emptyOutDir: false,
    minify: true,
    target: 'es2022',
    lib: { entry: resolve(`src/cad/${entry}.ts`), formats: [format], name: 'AlrauneModelViewer', fileName: () => `${entry}.js` },
    rollupOptions: { output: { codeSplitting: false } }
  })
  mkdirSync(outDir, { recursive: true })
  await Promise.all([build({ ...common, build: lib('builder', 'es') }), build({ ...common, build: lib('viewer', 'iife') })])
  copyFileSync(join(KERNEL, 'dist/occt-wasm.wasm'), join(outDir, 'occt-wasm.wasm'))
}

/** Runs with the build of the main process (also in the dev server). */
export function cadAssets(): Plugin {
  return { name: 'cad-assets', apply: 'build', closeBundle: () => buildCad() }
}
