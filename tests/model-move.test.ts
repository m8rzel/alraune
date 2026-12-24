// Load test areas after a change with the size sliders, on a real bracket from the kernel
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { OcctWasmAdapter, registerKernel } from 'brepjs'
import { OcctKernel } from 'occt-wasm'
import { beforeAll, describe, expect, it } from 'vitest'
import { runLoads } from '../src/cad/load/all'
import { buildModel } from '../src/cad/run'
import type { LoadArea, LoadCase } from '../src/shared/model-load'
import { areaMover, levels } from '../src/shared/model-move'
import { unpackGeometry } from '../src/shared/model3d'

const source = `const w = param('Breite', 200, { min: 140, max: 250 }), d = param('Tiefe', 150, { min: 80, max: 180 }), t = param('Wand', 5, { min: 4, max: 8 }), rim = param('Rand', 15, { min: 8, max: 30 })
const h = 0.8 * d + rim
const shelf = h - rim - t
const rib = (x) => shape(draw([0, 0]).lineTo([-d + 25, 0]).lineTo([0, -shelf + 10]).close().sketchOnPlane('YZ').extrude(t)).translate([x, 0, shelf]).val
return shape(box(w, t, h, { at: [w / 2, t / 2, h / 2] })).fuse(box(w, d, t, { at: [w / 2, t - d / 2, shelf + t / 2] })).fuse(box(w, t, rim + t, { at: [w / 2, t - d + t / 2, h - (rim + t) / 2] }))
  .fuse(rib(30)).fuse(rib(w - 30 - t))
  .cutAll([[14, 12], [w - 14, 12], [14, h - 12], [w - 14, h - 12]].map(([x, z]) => cylinder(2.5, 30, { at: [x, 20, z], axis: [0, -1, 0] }))).val`
const build = async (sizes: Record<string, number>) => {
  const r = await buildModel({ source, title: 'Halterung', want: 'view', sizes })
  const g = unpackGeometry(gunzipSync(Buffer.from(r.data, 'base64')))
  return { data: r.data, part: g.parts[0], circles: g.circles, sizes: Object.fromEntries(r.sizes.map((s) => [s.label, s.value])) }
}
type Built = Awaited<ReturnType<typeof build>>
let old: Built
beforeAll(async () => {
  registerKernel('occt-wasm', OcctWasmAdapter.fromKernel((await OcctKernel.init({ wasm: readFileSync('node_modules/occt-wasm/dist/occt-wasm.wasm') })) as never))
  old = await build({})
})

describe('areas go along with the part', () => {
  // Shelf top at 0.8 × 150 = 120
  const shelf: LoadArea = { min: [40, -100, 119], max: [160, -20, 121], facing: [0, 0, 1] }
  const screw: LoadArea = { at: [14, 5, 12], radius: 6 }
  for (const sizes of <Record<string, number>[]>[{ Tiefe: 160 }, { Tiefe: 120 }, { Rand: 20 }, { Wand: 8 }, { Breite: 250, Tiefe: 180, Wand: 8, Rand: 30 }, { Breite: 140, Tiefe: 80, Wand: 4, Rand: 18 }])
    it(JSON.stringify(sizes), async () => {
      const now = await build(sizes)
      const s = now.sizes
      const move = areaMover(old, now)
      const top = move(shelf) as Extract<LoadArea, { min: unknown }>
      expect(top.min[2]).toBeCloseTo(0.8 * s.Tiefe - 1, 1)
      expect(top.max[2]).toBeCloseTo(0.8 * s.Tiefe + 1, 1)
      expect(top.min[1]).toBeGreaterThan(s.Wand - s.Tiefe)
      const right = move({ at: [186, 5, 123], radius: 6 }) as Extract<LoadArea, { at: unknown }>
      expect(right.at[0]).toBeCloseTo(s.Breite - 14, 1)
      expect(right.at[2]).toBeCloseTo(0.8 * s.Tiefe + s.Rand - 12, 1)
      if (!('Tiefe' in sizes) || Object.keys(sizes).length > 1) return
      const cases: LoadCase[] = [{ name: '3 kg', fixed: [{ label: 'Schraube', area: move(screw) }, { label: 'Schraube 2', area: right }], loads: [{ label: 'Ladestation', kg: 3, area: top }], material: { id: 'petg' } }]
      const a = await runLoads({ data: now.data, parts: ['Halterung'], cases, ms: 60_000 })
      expect(JSON.stringify(a)).not.toMatch(/no surface|does not hit|"errors":\["/)
    }, 60_000)
  it('knows the flat faces', () => {
    expect(levels(old.part)[0].map(Math.round)).toEqual([0, 30, 35, 165, 170, 200])
  })
})
