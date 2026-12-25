// The CAD run itself (src/cad/run.ts) with the real kernel, without the window around it
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { OcctWasmAdapter, registerKernel } from 'brepjs'
import { OcctKernel } from 'occt-wasm'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildModel, stepAscii } from '../src/cad/run'
import { onPlate, stlFile, threeMfFile, weld } from '../src/main/cad/mesh-files'
import { MODEL_EXAMPLES } from '../src/main/mcp/model-guide'
import { unpackGeometry, writeSizes, type MeshPart } from '../src/shared/model3d'

beforeAll(async () => {
  registerKernel('occt-wasm', OcctWasmAdapter.fromKernel((await OcctKernel.init({ wasm: readFileSync('node_modules/occt-wasm/dist/occt-wasm.wasm') })) as never))
})

const view = (source: string) => buildModel({ source, title: 'Test', want: 'view' })
const geometry = (data: string) => unpackGeometry(gunzipSync(Buffer.from(data, 'base64')))

/** Closed surface: every edge is used exactly once in each direction */
function closed(p: MeshPart): boolean {
  const edges = new Set<string>()
  for (const [a, b, c] of weld(p).triangles)
    for (const e of [[a, b], [b, c], [c, a]]) {
      if (edges.has(e.join())) return false
      edges.add(e.join())
    }
  return [...edges].every((e) => edges.has(e.split(',').reverse().join()))
}

describe('examples of the guide', () => {
  for (const [name, source] of Object.entries(MODEL_EXAMPLES))
    it(name, async () => {
      const r = await view(source)
      expect(r.warnings).toEqual([])
      expect(r.parts.every((p) => p.valid && p.solids === 1)).toBe(true)
      const g = geometry(r.data)
      expect(g.parts).toHaveLength(r.parts.length)
      expect(g.drawing).toMatch(/^<svg /)
      const print = unpackGeometry(Buffer.from((await buildModel({ source, title: 'Test', want: 'print' })).data, 'base64'))
      expect(print.parts.every(closed)).toBe(true)
      expect(stlFile(print.parts).length).toBe(84 + 50 * print.parts.reduce((n, p) => n + p.indices.length / 3, 0))
      expect(threeMfFile(print.parts, r.parts).subarray(0, 2).toString()).toBe('PK')
    })
})

describe('building', () => {
  it('measures size, volume and holes', async () => {
    const r = await view('return shape(box(60, 30, 5)).cutAll([15, 45].map((x) => cylinder(3, 9, { at: [x, 15, -2] }))).val')
    expect(r.size).toEqual([60, 30, 5])
    expect(r.volume).toBeCloseTo(60 * 30 * 5 - 2 * Math.PI * 9 * 5, 1)
    const g = geometry(r.data)
    expect(g.circles).toHaveLength(4)
    expect(g.drawing).toContain('2× Ø6')
    expect(g.drawing).toContain('60 × 30 × 5 mm')
  })
  it('writes numbers in the drawing with a decimal comma', async () => {
    const { drawing } = geometry((await view('return shape(box(20.5, 30, 5)).cut(cylinder(1.25, 9, { at: [10, 15, -2] })).val')).data)
    expect(drawing).toContain('>Ø2,5<')
    expect(drawing).toContain('20,5 × 30 × 5 mm')
  })
  it('dimensions holes, walls and roundings in the drawing', async () => {
    const { drawing } = geometry((await view(MODEL_EXAMPLES[Object.keys(MODEL_EXAMPLES)[0]])).data)
    for (const n of ['25', '20', '15', '5', '45', '60', '2× Ø6', 'R4']) expect(drawing).toContain(`>${n}<`)
  })
  it('leaves no seam where joined bodies are flush', async () => {
    const g = geometry((await view('return shape(box(60, 30, 5)).fuse(box(5, 30, 45)).val')).data)
    // An L profile has 18 straight edges
    expect(g.parts[0].edges.length / 6).toBe(18)
  })
  it('allows own names that a function of the kernel already has', async () => {
    expect((await view('const box2 = box(1, 2, 3)\nconst cut = 4\nreturn box2')).volume).toBeCloseTo(6)
  })
  it('names the line of an error', async () => {
    await expect(view('const a = 1\nconst b = 2\nreturn nope(a)')).rejects.toThrow('Line 3: nope is not defined')
  })
  it('explains missing and useless results', async () => {
    await expect(view('box(1, 1, 1)')).rejects.toThrow('returns nothing')
    await expect(view('return 5')).rejects.toThrow('not a shape')
    await expect(view('return shape(box(1, 1, 1)).cut(box(5, 5, 5, { centered: true })).val')).rejects.toThrow('no solid')
    await expect(view('return drawCircle(3).sketchOnPlane("XY").face()')).rejects.toThrow('no solid')
  })
  it('files for printing leave out bought parts and lay the others flat next to each other', async () => {
    const source = `return [
      { shape: box(40, 30, 2, { at: [0, 0, 51] }), name: 'Lid', print: [180, 0, 0] },
      { shape: box(20, 20, 20, { at: [0, 0, 20] }), name: 'Motor', bought: true },
      { shape: box(10, 4, 60, { at: [0, 0, 100] }), name: 'Arm', print: [90, 0, 0] }
    ]`
    const r = await buildModel({ title: 'x', want: 'print', source })
    expect(r.parts.map((p) => !!p.bought)).toEqual([false, true, false])
    const { parts, infos } = onPlate(unpackGeometry(Buffer.from(r.data, 'base64')).parts, r.parts)
    expect(infos.map((p) => p.name)).toEqual(['Lid', 'Arm'])
    const box = (p: { positions: Float32Array }, k: number): [number, number] => {
      const v = [...p.positions].filter((_, i) => i % 3 === k)
      return [Math.min(...v), Math.max(...v)]
    }
    const size = (p: { positions: Float32Array }): number[] => [0, 1, 2].map((k) => Math.round(box(p, k)[1] - box(p, k)[0]))
    expect(parts.map(size)).toEqual([[40, 30, 2], [10, 60, 4]])
    for (const p of parts) expect(box(p, 2)[0]).toBeCloseTo(0, 4)
    expect([0, 1].some((k) => box(parts[0], k)[0] >= box(parts[1], k)[1] + 4.9 || box(parts[1], k)[0] >= box(parts[0], k)[1] + 4.9)).toBe(true)
    await expect(buildModel({ title: 'x', want: 'view', source: "return [{ shape: box(1, 1, 1), name: 'A', print: 'flat' }]" })).rejects.toThrow(/three angles/)
  })

  it('several screws may be one bought part', async () => {
    const r = await buildModel({ title: 'x', want: 'view', source: "return { shape: shape(cylinder(2, 10)).fuse(cylinder(2, 10, { at: [20, 0, 0] })).val, name: '2 screws', bought: true }" })
    expect(r.parts[0].solids).toBe(2)
    expect(r.warnings).toEqual([])
  })

  it('compares the parts of large models as well', async () => {
    const r = await buildModel({ title: 'x', want: 'view', source: "return Array.from({ length: 30 }, (_, i) => ({ shape: box(10, 10, 10, { at: [i * 12, 0, 0] }), name: 'P' + i })).concat({ shape: box(4, 4, 4, { at: [120, 0, 6] }), name: 'Inside' })" })
    expect(r.warnings.filter((w) => w.includes('overlap'))).toEqual(['"P10" and "Inside" overlap by 16 mm³.'])
  })

  it('warns about separate bodies and overlapping parts', async () => {
    const r = await view(`return [
      { shape: compound([box(5, 5, 5), box(5, 5, 5, { at: [20, 0, 0] })]), name: 'A' },
      { shape: shape(box(5, 5, 5)).translate([4, 0, 0]), name: 'B', color: '#FF0000' }]`)
    expect(r.warnings.join('\n')).toContain('"A" consists of 2 separate bodies')
    expect(r.warnings.join('\n')).toContain('"A" and "B" overlap by 25 mm³')
    expect(r.parts[1].color).toBe('#ff0000')
  })
  it('makes the mesh coarser until it fits, or says why it does not', async () => {
    const source = 'return sphere(50)'
    const full = Buffer.from((await view(source)).data, 'base64').length
    const small = await buildModel({ source, title: 'T', want: 'view', maxBytes: Math.floor(full * 0.7) })
    expect(Buffer.from(small.data, 'base64').length).toBeLessThanOrEqual(full * 0.7)
    expect(small.warnings.join()).toContain('coarser')
    await expect(buildModel({ source, title: 'T', want: 'view', maxBytes: 100 })).rejects.toThrow('too detailed')
  })
  it('writes STEP with parts, unit and plain ASCII', async () => {
    const r = await buildModel({ source: "return [{ shape: box(5, 5, 5), name: 'Gehäuse' }, { shape: box(1, 1, 1, { at: [9, 0, 0] }), name: 'Deckel' }]", title: 'T', want: 'step' })
    const step = Buffer.from(r.data, 'base64').toString('utf8')
    expect(step.startsWith('ISO-10303-21;')).toBe(true)
    expect(step).toContain("PRODUCT('Geh\\X2\\00E4\\X0\\use'")
    expect(step).toContain('SI_UNIT(.MILLI.,.METRE.)')
    expect(/[^\x00-\x7f]/.test(step)).toBe(false)
    expect(stepAscii('a–b')).toBe('a\\X2\\2013\\X0\\b')
  })
})

describe('sizes with a slider', () => {
  const source = "const w = param('Width', 60, { min: 40, max: 120 })\nconst hole = param('Hole', 6, { min: 3, max: 10, step: 0.5 })\nreturn shape(box(w, 30, 5)).cut(cylinder(hole / 2, 9, { at: [w / 2, 15, -2] })).val"
  it('reports them and builds with other numbers within the limits', async () => {
    const r = await view(source)
    expect(r.sizes).toEqual([{ label: 'Width', value: 60, min: 40, max: 120, step: 1, unit: 'mm' }, { label: 'Hole', value: 6, min: 3, max: 10, step: 0.5, unit: 'mm' }])
    expect(r.warnings).toEqual([])
    const other = await buildModel({ source, title: 'Test', want: 'view', sizes: { Width: 80, Hole: 99 } })
    expect(other.size).toEqual([80, 30, 5])
    expect(other.sizes.map((s) => s.value)).toEqual([80, 10])
  })
  it('gives the same part once the numbers are written into the source', async () => {
    const next = writeSizes(source, { Width: 80, Hole: 4.5 })
    expect(next).toContain("param('Width', 80, {")
    expect(next).toContain("param('Hole', 4.5, {")
    expect((await view(next)).volume).toBe((await buildModel({ source, title: 'Test', want: 'view', sizes: { Width: 80, Hole: 4.5 } })).volume)
  })
  it('warns when an end of a slider breaks the part', async () => {
    const r = await view("const w = param('Width', 60, { min: 10, max: 80 })\nreturn shape(box(w, 30, 5)).cut(box(20, 40, 9, { at: [10, 15, 2] })).val")
    expect(r.warnings.join()).toContain('Slider problem at Width 10')
    expect(r.warnings).toHaveLength(1)
  })
  it('asks for a number that a slider can change', async () => {
    await expect(view("const n = 60\nreturn box(param('Width', n, { min: 1, max: 99 }), 5, 5)")).rejects.toThrow('exactly once')
    await expect(view("return box(param('Width', 60, { min: 70, max: 99 }), 5, 5)")).rejects.toThrow('min and max')
  })
})
