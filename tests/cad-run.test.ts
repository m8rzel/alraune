// The CAD run itself (src/cad/run.ts) with the real kernel, without the window around it
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { OcctWasmAdapter, registerKernel } from 'brepjs'
import { OcctKernel } from 'occt-wasm'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildModel, stepAscii } from '../src/cad/run'
import { stlFile, threeMfFile, weld } from '../src/main/cad/mesh-files'
import { MODEL_EXAMPLES } from '../src/main/mcp/model-guide'
import { unpackGeometry, type MeshPart } from '../src/shared/model3d'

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
