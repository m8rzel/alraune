// All load tests of a model, one after the other, packed for the page
import type { LoadCase, LoadResult } from '@shared/model-load'
import { unpackGeometry } from '@shared/model3d'
import { LoadError, runLoad, type Prepared } from './run'

export interface LoadRequest {
  /** Geometry as in the page (gzip in base64) */
  data: string
  parts: string[]
  cases: LoadCase[]
  /** Time for everything, ms */
  ms: number
}
export interface LoadAnswer {
  /** case: place in the request */
  results: { case: number; part: string; result: LoadResult }[]
  /** Base64 of the gzipped values */
  data: string
  errors: string[]
}

const stream = async (b: Uint8Array, way: 'pack' | 'unpack'): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(way === 'pack' ? new CompressionStream('gzip') : new DecompressionStream('gzip'))).arrayBuffer())

function base64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

export async function runLoads(req: LoadRequest): Promise<LoadAnswer> {
  const { parts } = unpackGeometry(await stream(Uint8Array.from(atob(req.data), (c) => c.charCodeAt(0)), 'unpack'))
  const until = performance.now() + req.ms
  const results: LoadAnswer['results'] = []
  const chunks: Uint8Array[] = []
  const errors: string[] = []
  let offset = 0
  let before: Prepared | null = null
  for (const [i, c] of req.cases.entries()) {
    const at = c.part === undefined ? 0 : req.parts.indexOf(c.part)
    try {
      if (at < 0) throw new LoadError(`the model has no part "${c.part}" (parts: ${req.parts.join(', ')}).`)
      const { values: v, prepared }: ReturnType<typeof runLoad> = runLoad(parts[at], c, before, performance.now() + (until - performance.now()) / (req.cases.length - i))
      before = prepared
      results.push({ case: i, part: req.parts[at], result: { ...v.result, offset } })
      for (const a of [v.share, v.move, v.area]) chunks.push(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
      offset += v.share.byteLength + v.move.byteLength + v.area.byteLength
    } catch (e) {
      errors.push(`"${c.name}": ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const all = new Uint8Array(offset)
  let o = 0
  for (const c of chunks) {
    all.set(c, o)
    o += c.length
  }
  return { results, data: offset ? base64(await stream(all, 'pack')) : '', errors }
}
