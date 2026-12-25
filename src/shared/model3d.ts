// 3D models: an artifact of kind html that carries its viewer, the finished mesh, the drawing and the source code of the
// part in one self-contained page. Everything here is pure (no DOM, no Node), so the builder window, the viewer, the main
// process and the tests share it.

import type { LoadCase, LoadResult, ModelLoads } from './model-load'
import type { ModelSteps } from './model-steps'
import type { ModelScene } from './model-scene'

/** Marker near the top of the page; the only thing that tells a model from any other HTML page. */
export const MODEL_MARKER = '<meta name="alraune-model" content="1">'
/** The marker has to be within the first bytes of the file */
export const MODEL_HEAD_BYTES = 600
export const MODEL_INFO_ID = 'alraune-model-info'
export const MODEL_DATA_ID = 'alraune-model-data'
/** Values of the load tests */
export const MODEL_LOADS_ID = 'alraune-model-loads'
export const MODEL_VIEWER_ID = 'alraune-model-viewer'
/** Message of the page to the thumbnail window after its first picture */
export const MODEL_DRAWN = 'alraune-model-drawn'

/**
 * Messages between the page and the app around it, only for the sliders: the page says `hello`, the app answers with `host`. Without an
 * answer (share link, saved file) there are no sliders, because building needs the CAD kernel of the app.
 */
export const MODEL_SIZES_MESSAGE = 'alraune-model-sizes'
/** A model with other sizes that is not saved; data: geometry as in the page */
export interface ModelSizePreview {
  info: Omit<ModelInfo, 'source' | 'scenes' | 'steps' | 'loads'>
  data: string
}
export type SizesToApp = { type: typeof MODEL_SIZES_MESSAGE; op: 'hello' } | { type: typeof MODEL_SIZES_MESSAGE; op: 'preview' | 'save'; nr: number; sizes: Record<string, number> }
export type SizesToPage = { type: typeof MODEL_SIZES_MESSAGE; op: 'host' } | { type: typeof MODEL_SIZES_MESSAGE; op: 'answer'; nr: number; error?: string; preview?: ModelSizePreview }

export const isModelHead = (head: string): boolean => /^\s*<!doctype html>/i.test(head) && head.slice(0, MODEL_HEAD_BYTES).includes(MODEL_MARKER)

/** The page has to stay below the limit for synced pages (collab-local.ts, 2 MB). */
export const MODEL_PAGE_MAX_BYTES = 1_900_000
export const MODEL_SOURCE_MAX = 100_000
export const MODEL_MAX_PARTS = 60

export type Vec3 = [number, number, number]

export interface ModelPartInfo {
  name: string
  /** #rrggbb */
  color: string
  /** mm³ */
  volume: number
  /** mm² */
  area: number
  size: Vec3
  /** Separate bodies in this part (more than one is often a mistake) */
  solids: number
  valid: boolean
  /** Comes finished (motor, display, screw): not in the files for printing */
  bought?: boolean
  /** Turn in degrees around x, y, z that lays the part flat for printing */
  print?: Vec3
}

/** A size the user can change with a slider; declared in the source with param() */
export interface ModelSize {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit: string
}
export const SIZES_MAX = 12

/** Within the limits and on a step */
export function limitSize(s: ModelSize, v: number): number {
  const x = s.min + Math.round((Math.min(s.max, Math.max(s.min, v)) - s.min) / s.step) * s.step
  return Number(Math.min(s.max, x).toFixed(6))
}

/** param('Width', 60 … in the source: the number has to be written there, so that a slider can change it */
const PARAM = /\bparam\(\s*(['"`])((?:\\.|(?!\1).)*)\1\s*,\s*(-?\d+(?:\.\d+)?)(?=\s*[,)])/g
const plain = (s: string): string => s.replace(/\\(.)/g, '$1')
export const sizeLabels = (source: string): string[] => [...source.matchAll(PARAM)].map((m) => plain(m[2]))
/** The source with other numbers in its param() calls */
export const writeSizes = (source: string, values: Record<string, number>): string =>
  source.replace(PARAM, (all, _q, label: string, n: string) => (Object.hasOwn(values, plain(label)) ? all.slice(0, -n.length) + String(values[plain(label)]) : all))

export interface ModelInfo {
  format: 1
  unit: 'mm'
  title: string
  /** JavaScript that builds the part; the model can be rebuilt from it at any time. */
  source: string
  size: Vec3
  min: Vec3
  volume: number
  area: number
  parts: ModelPartInfo[]
  /** Hints from the build (separate bodies, overlaps, coarser mesh …), English, for the agent */
  warnings: string[]
  /** Sizes with a slider */
  sizes?: ModelSize[]
  /** Scenes for "Try it"; missing = the page has no such tab */
  scenes?: ModelScene[]
  /** Building instructions */
  steps?: ModelSteps
  /** Load tests with their results, one tab each */
  loads?: (LoadCase & { result: LoadResult })[]
}

/** Full circle on the part: for snapping to centers and showing diameters. */
export interface ModelCircle {
  c: Vec3
  n: Vec3
  r: number
}

export interface MeshPart {
  positions: Float32Array
  /** Three signed bytes per vertex */
  normals: Int8Array
  indices: Uint32Array
  /** Edge segments, six numbers each */
  edges: Float32Array
}

export interface ModelGeometry {
  parts: MeshPart[]
  circles: ModelCircle[]
  /** Technical drawing as SVG; empty if it could not be made */
  drawing: string
}

export interface BuildRequest {
  source: string
  title: string
  /** view = geometry for the page, step = STEP file, print = fine mesh for STL and 3MF */
  want: 'view' | 'step' | 'print'
  /** view: highest size of the compressed geometry in bytes */
  maxBytes?: number
  /** Other numbers for the sizes declared with param() */
  sizes?: Record<string, number>
}

export interface BuildResult {
  parts: ModelPartInfo[]
  size: Vec3
  min: Vec3
  volume: number
  area: number
  warnings: string[]
  sizes: ModelSize[]
  logs: string[]
  /** Base64: compressed geometry (view), geometry (print) or STEP text (step) */
  data: string
}

export type BuildAnswer = { ok: true; result: BuildResult } | { ok: false; error: string }

export interface SectionSetting {
  axis: 'x' | 'y' | 'z'
  /** Position in mm; missing = middle */
  at?: number
  flip?: boolean
}

export interface SnapshotOptions {
  width?: number
  height?: number
  section?: SectionSetting | null
}

const MAGIC = 0x314d4c41 // "ALM1"

/** Geometry as one binary block: magic, length of the JSON header, header, then the arrays (4-byte aligned). */
export function packGeometry(g: ModelGeometry): Uint8Array {
  const chunks: Uint8Array[] = []
  let off = 0
  const put = (a: ArrayBufferView): [number, number] => {
    const at = off
    chunks.push(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    const pad = (4 - (a.byteLength % 4)) % 4
    if (pad) chunks.push(new Uint8Array(pad))
    off += a.byteLength + pad
    return [at, a.byteLength]
  }
  const parts = g.parts.map((p) => ({ p: put(p.positions), n: put(p.normals), i: put(p.indices), e: put(p.edges) }))
  const head = new TextEncoder().encode(JSON.stringify({ parts, circles: g.circles, drawing: g.drawing }))
  const start = 8 + head.length + ((4 - (head.length % 4)) % 4)
  const out = new Uint8Array(start + off)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, MAGIC, true)
  dv.setUint32(4, head.length, true)
  out.set(head, 8)
  let at = start
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

export function unpackGeometry(bytes: Uint8Array): ModelGeometry {
  // Own copy (slice() of a Node buffer would not be one): the typed arrays below need an aligned buffer
  const b = new Uint8Array(bytes)
  const dv = new DataView(b.buffer)
  if (b.length < 8 || dv.getUint32(0, true) !== MAGIC) throw new Error('Not a model')
  const len = dv.getUint32(4, true)
  const head = JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + len))) as {
    parts: { p: [number, number]; n: [number, number]; i: [number, number]; e: [number, number] }[]
    circles: ModelCircle[]
    drawing: string
  }
  const start = 8 + len + ((4 - (len % 4)) % 4)
  return {
    parts: head.parts.map((x) => ({
      positions: new Float32Array(b.buffer, start + x.p[0], x.p[1] / 4),
      normals: new Int8Array(b.buffer, start + x.n[0], x.n[1]),
      indices: new Uint32Array(b.buffer, start + x.i[0], x.i[1] / 4),
      edges: new Float32Array(b.buffer, start + x.e[0], x.e[1] / 4)
    })),
    circles: head.circles,
    drawing: head.drawing
  }
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * The finished page. Viewer and geometry are gzip in base64: that keeps the page small and out of reach of everything
 * that rewrites HTML on the way (embedding of local files, share links, comment pins).
 */
export function modelPage(info: ModelInfo, data: string, viewer: string, loads = ''): string {
  const json = JSON.stringify(info).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">${MODEL_MARKER}
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(info.title)}</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:#f3f3f1;color:#26262a;font:14px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif}@media(prefers-color-scheme:dark){html,body{background:#1d1d20;color:#ececef}}#app{position:fixed;inset:0}.boot{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center}</style></head>
<body><div id="app"><div class="boot">${esc(info.title)}</div></div>
<script type="application/json" id="${MODEL_INFO_ID}">${json}</script>
<script type="text/plain" id="${MODEL_DATA_ID}">${data}</script>${loads && `\n<script type="text/plain" id="${MODEL_LOADS_ID}">${loads}</script>`}
<script type="text/plain" id="${MODEL_VIEWER_ID}">${viewer}</script>
<script>(async()=>{const text=id=>document.getElementById(id).textContent.trim();const gunzip=async id=>{const s=atob(text(id)),b=new Uint8Array(s.length);for(let i=0;i<s.length;i++)b[i]=s.charCodeAt(i);return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()};try{const [code,data,loads]=await Promise.all([gunzip('${MODEL_VIEWER_ID}'),gunzip('${MODEL_DATA_ID}')${loads && `,gunzip('${MODEL_LOADS_ID}')`}]);(0,eval)(new TextDecoder().decode(code));window.AlrauneModelViewer.start(document.getElementById('app'),JSON.parse(text('${MODEL_INFO_ID}')),new Uint8Array(data),loads&&new Uint8Array(loads))}catch(e){document.querySelector('.boot')?.append(document.createElement('br'),String(e&&e.message||e))}})()</script>
</body></html>
`
}

const between = (html: string, id: string): string | null => {
  const tag = `id="${id}">`
  const open = html.indexOf(tag)
  if (open < 0) return null
  const from = open + tag.length
  const to = html.indexOf('</script>', from)
  return to < 0 ? null : html.slice(from, to)
}

/** Reads name, sizes and source back out of the page; null = no (intact) model. */
export function readModelInfo(html: string): ModelInfo | null {
  if (!isModelHead(html)) return null
  try {
    const i = JSON.parse(between(html, MODEL_INFO_ID) ?? '') as ModelInfo
    return i && i.format === 1 && typeof i.source === 'string' && Array.isArray(i.parts) ? i : null
  } catch {
    return null
  }
}

export const readModelData = (html: string): string | null => between(html, MODEL_DATA_ID)

/** The same model with other scenes or load tests, without building it again; what is not given stays */
export function withExtras(html: string, more: { scenes?: ModelScene[]; steps?: ModelSteps; loads?: ModelLoads }, viewer: string): { info: ModelInfo; html: string } | null {
  const [old, data] = [readModelInfo(html), readModelData(html)]
  if (!old || !data) return null
  const { scenes, steps, loads, ...rest } = old
  const guide = more.steps ?? steps
  const [s, l] = [more.scenes ?? scenes, more.loads?.cases ?? loads]
  const values = more.loads ? more.loads.data : (between(html, MODEL_LOADS_ID) ?? '')
  const info: ModelInfo = { ...rest, ...(s?.length ? { scenes: s } : {}), ...(guide?.steps.length ? { steps: guide } : {}), ...(l?.length && values ? { loads: l } : {}) }
  return { info, html: modelPage(info, data, viewer, info.loads ? values : '') }
}

/** Replaces exact pieces of the source; each has to occur exactly once. */
export function editSource(source: string, edits: { old_text: string; new_text: string }[]): string {
  for (const [i, e] of edits.entries()) {
    const n = e.old_text ? source.split(e.old_text).length - 1 : 0
    if (n !== 1) throw new Error(`Edit ${i + 1}: old_text occurs ${n} times in the source, it has to occur exactly once.`)
    source = source.replace(e.old_text, () => e.new_text)
  }
  return source
}
