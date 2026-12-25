// Entry of the hidden builder window: loads the CAD kernel from the window's own scheme and waits for the one job that
// the main process hands in with executeJavaScript.
import { OcctWasmAdapter, registerKernel } from 'brepjs'
import { OcctKernel } from 'occt-wasm'
import type { BuildAnswer, BuildRequest } from '@shared/model3d'
import { runLoads, type LoadAnswer, type LoadRequest } from './load/all'
import { buildModel, ModelError } from './run'

declare global {
  interface Window {
    alrauneBuild: (req: BuildRequest) => Promise<BuildAnswer>
    alrauneLoads: (req: LoadRequest) => Promise<LoadAnswer>
  }
}

const ready = OcctKernel.init({ wasm: new URL('occt-wasm.wasm', location.href).href }).then((k) => registerKernel('occt-wasm', OcctWasmAdapter.fromKernel(k as never)))

window.alrauneBuild = async (req) => {
  try {
    await ready
    return { ok: true, result: await buildModel(req) }
  } catch (e) {
    return { ok: false, error: e instanceof ModelError ? e.message : `The CAD kernel failed: ${e instanceof Error ? e.message : String(e)}` }
  }
}

// Needs no kernel, only the finished mesh
window.alrauneLoads = runLoads
