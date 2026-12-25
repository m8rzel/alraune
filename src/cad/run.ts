// Runs the source code of a model and turns the result into mesh, drawing, measurements and STEP. Runs only in the
// hidden builder window (src/main/cad/builder.ts) and in tests; never in the main process, because the code comes from
// an agent or, with a shared project, from someone else.
import * as B from 'brepjs'
import { limitSize, MODEL_MAX_PARTS, packGeometry, sizeLabels, SIZES_MAX, type BuildRequest, type BuildResult, type MeshPart, type ModelCircle, type ModelGeometry, type ModelPartInfo, type ModelSize, type Vec3 } from '@shared/model3d'
import { drawingSvg, type Places } from './drawing'

/** Error in the code of the model, with the line in the source where known */
export class ModelError extends Error {}

const PALETTE = ['#8fa3b8', '#d9a066', '#7fb08a', '#c98a8a', '#9a8fc4', '#c4b56a', '#6fb1b5', '#b88fa8']
const RESERVED = new Set(['default'])
const NAMES = Object.keys(B).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n) && !RESERVED.has(n))
const round = (n: number, d = 3): number => Math.round(n * 10 ** d) / 10 ** d

interface Part {
  shape: B.AnyShape
  name: string
  color: string
  bought?: boolean
  print?: Vec3
}

/** Line in the model source from the stack; the function wrapper puts the code on its own lines. */
function lineOf(err: unknown, offset: number): number | null {
  const m = /<anonymous>:(\d+):\d+/.exec(err instanceof Error ? (err.stack ?? '') : '')
  const n = m ? Number(m[1]) - offset : 0
  return n > 0 ? n : null
}

/** Lines the engine and the wrapper put in front of the code */
function wrapperOffset(): number {
  try {
    new Function('a', "return (()=>{\nthrow new Error('x')\n})()")()
  } catch (e) {
    return (lineOf(e, 0) ?? 1) - 1
  }
  return 0
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object' && 'message' in err) return String((err as { message: unknown }).message)
  return String(err)
}

/** param(label, value, { min, max, step, unit }) in the source: a size with a slider */
function paramOf(source: string, given: Record<string, number>, sizes: ModelSize[]): (label: unknown, value: unknown, o?: Partial<ModelSize>) => number {
  const written = sizeLabels(source)
  return (label, value, o = {}) => {
    if (typeof label !== 'string' || !label.trim() || label.length > 40) throw new Error('param needs a label of at most 40 characters')
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`param "${label}": the value has to be a number`)
    if (written.filter((x) => x === label).length !== 1) throw new Error(`param "${label}": write it exactly once in the source, with text and number directly in the call: param('${label}', ${value}, { min, max })`)
    const { min, max, unit = 'mm' } = o
    if (typeof min !== 'number' || typeof max !== 'number' || !(min < max) || value < min || value > max) throw new Error(`param "${label}" needs min and max around the value ${value}`)
    const step = o.step ?? ((max - min) % 1 || min % 1 || value % 1 ? 0.1 : 1)
    if (!(step > 0)) throw new Error(`param "${label}": step has to be more than 0`)
    if (sizes.length >= SIZES_MAX) throw new Error(`At most ${SIZES_MAX} sizes with param; the others stay constants`)
    const s: ModelSize = { label, value, min, max, step, unit: String(unit).slice(0, 6) }
    if (Object.hasOwn(given, label)) s.value = limitSize(s, given[label])
    sizes.push(s)
    return s.value
  }
}

async function evaluate(source: string, logs: string[], param: unknown): Promise<unknown> {
  const log = (...a: unknown[]): void => {
    if (logs.length < 50) logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x) ?? String(x))).join(' ').slice(0, 500))
  }
  const quiet = { log, info: log, warn: log, error: log, debug: log }
  const offset = wrapperOffset()
  try {
    // The inner function allows the code to reuse names such as "box" for its own constants
    const fn = new Function(...NAMES, 'param', 'console', `return (async()=>{\n${source}\n})()`)
    return await fn(...NAMES.map((n) => (B as unknown as Record<string, unknown>)[n]), param, quiet)
  } catch (e) {
    const line = lineOf(e, offset)
    throw new ModelError(`${line ? `Line ${line}: ` : ''}${describe(e)}`)
  }
}

/** Accepts what brepjs hands out: a shape, the fluent wrapper (.val) or a Result */
function unwrapShape(v: unknown, what: string): B.AnyShape {
  let x = v as Record<string, unknown> | null
  for (let i = 0; i < 3 && x && typeof x === 'object'; i++) {
    if ('ok' in x && typeof x.ok === 'boolean') {
      if (!x.ok) throw new ModelError(`${what}: ${describe(x.error)}`)
      x = x.value as Record<string, unknown>
    } else if ('val' in x && x.val) x = x.val as Record<string, unknown>
    else break
  }
  let solids = 0
  try {
    solids = B.getSolids(x as never).length
  } catch {
    throw new ModelError(`${what} is not a shape. Return a solid, e.g. return shape(box(60, 30, 5)).fillet(1).val`)
  }
  if (!solids) throw new ModelError(`${what} contains no solid body (only faces or edges, or a cut removed everything).`)
  return x as unknown as B.AnyShape
}

/** Joining bodies leaves seams on faces that lie in one plane. They would show up as edges in the view and the drawing. */
function tidy(shape: B.AnyShape): B.AnyShape {
  try {
    const volume = (s: B.AnyShape): number => B.unwrap(B.measureVolume(s as never))
    const r = B.simplify(shape as never) as unknown
    const s = (r && typeof r === 'object' && 'ok' in r ? B.unwrap(r as never) : r) as B.AnyShape
    const v = volume(shape)
    return B.isValid(s) && Math.abs(volume(s) - v) <= v * 1e-6 && B.getSolids(s).length === B.getSolids(shape).length ? s : shape
  } catch {
    return shape
  }
}

function toParts(value: unknown, title: string): Part[] {
  const list = Array.isArray(value) ? value : [value]
  if (!list.length || value === undefined || value === null) throw new ModelError('The code returns nothing. End it with return <shape> or return [{ shape, name, color }, …].')
  if (list.length > MODEL_MAX_PARTS) throw new ModelError(`Too many parts: ${list.length}, at most ${MODEL_MAX_PARTS}.`)
  return list.map((v, i) => {
    const o = v && typeof v === 'object' && 'shape' in v && typeof (v as { shape: unknown }).shape !== 'function' ? (v as { shape: unknown; name?: unknown; color?: unknown; bought?: unknown; print?: unknown }) : null
    const name = (typeof o?.name === 'string' && o.name.trim().slice(0, 80)) || (list.length === 1 ? title : `Part ${i + 1}`)
    const color = typeof o?.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color.toLowerCase() : PALETTE[i % PALETTE.length]
    const print = o?.print
    if (print !== undefined && !(Array.isArray(print) && print.length === 3 && print.every((x) => Number.isFinite(x)))) throw new ModelError(`Part "${name}": print has to be three angles in degrees, e.g. print: [180, 0, 0].`)
    return { shape: tidy(unwrapShape(o ? o.shape : v, list.length === 1 ? 'The result' : `Part "${name}"`)), name, color, ...(o?.bought === true ? { bought: true } : {}), ...(print ? { print: print as Vec3 } : {}) }
  })
}

const sizeOf = (b: B.Bounds3D): Vec3 => [round(b.xMax - b.xMin), round(b.yMax - b.yMin), round(b.zMax - b.zMin)]
const boundsOverlap = (a: B.Bounds3D, b: B.Bounds3D): boolean => a.xMin < b.xMax - 1e-3 && b.xMin < a.xMax - 1e-3 && a.yMin < b.yMax - 1e-3 && b.yMin < a.yMax - 1e-3 && a.zMin < b.zMax - 1e-3 && b.zMin < a.zMax - 1e-3

const OVERLAP_MS = 15_000
/** Parts that lie in each other, the worst first */
function overlapsOf(parts: Part[], bounds: B.Bounds3D[]): string[] {
  const pairs = parts.flatMap((_, i) => parts.slice(i + 1).map((_, k) => [i, i + 1 + k] as const)).filter(([i, j]) => boundsOverlap(bounds[i], bounds[j]))
  const until = Date.now() + OVERLAP_MS
  const found: { text: string; v: number }[] = []
  let done = 0
  for (const [i, j] of pairs) {
    if (Date.now() > until) break
    done++
    const x = B.intersect(parts[i].shape as never, parts[j].shape as never)
    const v = x.ok && B.getSolids(x.value).length ? B.measureVolume(x.value as never) : null
    if (v?.ok && v.value > 0.01) found.push({ v: v.value, text: `"${parts[i].name}" and "${parts[j].name}" overlap by ${round(v.value, 2)} mm³.` })
  }
  const out = found.sort((a, b) => b.v - a.v).slice(0, 30).map((x) => x.text)
  if (found.length > 30) out.push(`${found.length - 30} more pairs of parts overlap by less.`)
  if (done < pairs.length) out.push(`Overlaps: only ${done} of ${pairs.length} pairs of neighbouring parts were checked, the shapes take long to compare.`)
  return out
}

function meshPart(p: Part, tolerance: number, angularTolerance: number): MeshPart {
  const m = B.mesh(p.shape, { tolerance, angularTolerance, cache: false })
  const normals = new Int8Array(m.normals.length)
  for (let i = 0; i < normals.length; i++) normals[i] = Math.max(-127, Math.min(127, Math.round(m.normals[i] * 127)))
  return { positions: m.vertices, normals, indices: m.triangles, edges: B.meshEdges(p.shape, { tolerance, angularTolerance, cache: false }).lines }
}

function circlesOf(parts: Part[]): ModelCircle[] {
  const out = new Map<string, ModelCircle>()
  for (const p of parts)
    for (const e of B.getEdges(p.shape)) {
      if (out.size >= 2000) return [...out.values()]
      if (B.getCurveType(e) !== 'CIRCLE' || !B.curveIsClosed(e)) continue
      const a = B.curveAxis(e)
      if (!a) continue
      const v = (x: readonly number[]): Vec3 => [round(x[0], 4), round(x[1], 4), round(x[2], 4)]
      const c: ModelCircle = { c: v(a.origin), n: v(a.direction), r: round(B.curveLength(e) / 2 / Math.PI, 4) }
      out.set(`${c.c}/${c.r}`, c)
    }
  return [...out.values()]
}

/** Screws, pegs and the like: far smaller than the whole. Their sizes would only hide the others in a drawing. */
function smallParts(parts: Part[], bounds: B.Bounds3D[]): Part[] {
  const size = (b: B.Bounds3D): number => Math.max(...sizeOf(b))
  const whole = Math.max(...bounds.map(size))
  return parts.length < 4 ? [] : parts.filter((_, i) => size(bounds[i]) < whole * 0.15)
}

/** Corners of the small parts per axis, without those where a large part has one as well */
function placesOf(small: Part[], large: Part[]): Places {
  const corners = (list: Part[]): Places => {
    const out: [Set<number>, Set<number>, Set<number>] = [new Set(), new Set(), new Set()]
    for (const p of list) for (const e of B.getEdges(p.shape)) for (const at of [0, 1]) B.curvePointAt(e, at).forEach((x, k) => out[k].add(round(x, 2)))
    return [[...out[0]], [...out[1]], [...out[2]]]
  }
  if (!small.length) return [[], [], []]
  const [a, b] = [corners(small), corners(large)]
  return a.map((l, k) => l.filter((x) => !b[k].some((y) => Math.abs(x - y) < 0.02))) as Places
}

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function toBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

/** STEP is an ASCII format: other characters are written as \X2\…\X0\ (ISO 10303-21) */
export const stepAscii = (s: string): string =>
  s.replace(/[^\x00-\x7f]+/g, (x) => `\\X2\\${Array.from({ length: x.length }, (_, i) => x.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')).join('')}\\X0\\`)

/** Builds the model with each slider at both ends, then with all of them, so that the agent hears about it and not the user */
async function tryEnds(req: BuildRequest, sizes: ModelSize[], solids: number[]): Promise<string[]> {
  const until = Date.now() + 8000
  const ends = (k: 'min' | 'max') => Object.fromEntries(sizes.map((s) => [s.label, s[k]]))
  const cases = [...sizes.flatMap((s) => [{ [s.label]: s.min }, { [s.label]: s.max }]), ...(sizes.length > 1 ? [ends('min'), ends('max')] : [])]
  const out: string[] = []
  for (const [i, given] of cases.entries()) {
    if (Date.now() > until) {
      out.push(`Sliders: only ${i} of ${cases.length} end positions were tried, the model takes long to build.`)
      break
    }
    let bad = ''
    try {
      const parts = toParts(await evaluate(req.source, [], paramOf(req.source, given, [])), req.title)
      const broken = parts.find((p, k) => {
        const n = B.getSolids(p.shape).length
        return !n || n > (solids[k] ?? 1) || !B.isValid(p.shape)
      })
      if (broken) bad = `"${broken.name}" is empty, falls apart or is not a valid solid`
    } catch (e) {
      bad = describe(e)
    }
    if (bad) out.push(`Slider problem at ${Object.entries(given).map(([l, v]) => `${l} ${v}`).join(', ')}: ${bad}. Derive the other sizes from it or narrow the limits.`)
  }
  return out
}

export async function buildModel(req: BuildRequest): Promise<BuildResult> {
  const logs: string[] = []
  const sizes: ModelSize[] = []
  const parts = toParts(await evaluate(req.source, logs, paramOf(req.source, req.sizes ?? {}, sizes)), req.title)
  const warnings: string[] = []
  const bounds = parts.map((p) => B.getBounds(p.shape))
  const infos = parts.map((p, i): ModelPartInfo => {
    const solids = B.getSolids(p.shape).length
    const valid = B.isValid(p.shape)
    if (solids > 1 && !p.bought) warnings.push(`"${p.name}" consists of ${solids} separate bodies that do not touch or are not fused.`)
    if (!valid) warnings.push(`"${p.name}" is not a valid solid; exports may fail.`)
    return { name: p.name, color: p.color, volume: round(B.unwrap(B.measureVolume(p.shape as never))), area: round(B.unwrap(B.measureArea(p.shape as never))), size: sizeOf(bounds[i]), solids, valid, ...(p.bought ? { bought: true } : {}), ...(p.print ? { print: p.print } : {}) }
  })
  if (infos.some((p) => !(p.volume > 0))) throw new ModelError('A part has no volume.')
  const all = bounds.reduce((a, b) => ({
    xMin: Math.min(a.xMin, b.xMin), xMax: Math.max(a.xMax, b.xMax),
    yMin: Math.min(a.yMin, b.yMin), yMax: Math.max(a.yMax, b.yMax),
    zMin: Math.min(a.zMin, b.zMin), zMax: Math.max(a.zMax, b.zMax)
  }))
  const size = sizeOf(all)
  const diag = Math.hypot(...size)
  let data: string

  if (req.want === 'step') {
    const r = B.exportAssemblySTEP(parts.map((p) => ({ shape: p.shape, name: p.name, color: p.color })), { unit: 'MM' })
    if (!r.ok) throw new ModelError(describe(r.error))
    data = toBase64(new TextEncoder().encode(stepAscii(await r.value.text())))
  } else if (req.want === 'print') {
    // Fine enough for printing: a deviation of a hundredth to a twentieth of a millimeter
    const tol = Math.min(0.05, Math.max(0.01, diag / 5000))
    data = toBase64(packGeometry({ parts: parts.map((p) => meshPart(p, tol, 0.15)), circles: [], drawing: '' }))
  } else {
    // While a slider moves, a picture is what counts
    if (!req.sizes || parts.length <= 12) warnings.push(...overlapsOf(parts, bounds))
    const circles = circlesOf(parts)
    let drawing = ''
    const edges = parts.reduce((n, p) => n + B.getEdges(p.shape).length, 0)
    if (edges > 6000) warnings.push('No drawing: the model has too many edges.')
    else
      try {
        const whole = parts.length === 1 ? parts[0].shape : B.compound(parts.map((p) => p.shape) as never)
        const small = smallParts(parts, bounds)
        drawing = drawingSvg(B, whole as B.AnyShape, req.title, small.length ? circlesOf(parts.filter((p) => !small.includes(p))) : circles, placesOf(small, parts.filter((p) => !small.includes(p))))
      } catch (e) {
        warnings.push(`No drawing: ${describe(e)}`)
      }
    const max = req.maxBytes ?? Infinity
    const tol = Math.max(0.005, diag / 4000)
    // From coarse to fine: the kernel keeps a finer mesh once it exists and would never give back a coarser one
    let zipped: Uint8Array | null = null
    for (const [k, angle] of [[15, 0.7], [4, 0.4], [1, 0.25]]) {
      const g: ModelGeometry = { parts: parts.map((p) => meshPart(p, tol * k, angle)), circles, drawing }
      const next = await gzip(packGeometry(g))
      if (next.length > max) {
        if (zipped) warnings.push('The displayed mesh is coarser than usual because the model is large. Exports stay exact.')
        break
      }
      zipped = next
    }
    if (!zipped) throw new ModelError('The model is too detailed to display. Simplify it (fewer small features, no modeled threads or textures).')
    data = toBase64(zipped)
  }
  // With given sizes a user is moving a slider: that has to be fast
  if (req.want === 'view' && !req.sizes && sizes.length) warnings.push(...(await tryEnds(req, sizes, infos.map((p) => p.solids))))
  return {
    parts: infos,
    size,
    min: [round(all.xMin), round(all.yMin), round(all.zMin)],
    volume: round(infos.reduce((n, p) => n + p.volume, 0)),
    area: round(infos.reduce((n, p) => n + p.area, 0)),
    warnings,
    sizes,
    logs,
    data
  }
}
