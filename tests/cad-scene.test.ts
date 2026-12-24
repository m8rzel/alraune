// Scenes of "Try it" with a real part from the kernel: hanging, pushing, taking off and dropping
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { OcctWasmAdapter, registerKernel } from 'brepjs'
import { OcctKernel } from 'occt-wasm'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildModel } from '../src/cad/run'
import { partShapes, Simulation, STEP, type PartShapes } from '../src/cad/try/sim'
import { PROPS, type ModelScene } from '../src/shared/model-scene'
import { unpackGeometry } from '../src/shared/model3d'

let hook: { name: string; shapes: PartShapes }[]
beforeAll(async () => {
  registerKernel('occt-wasm', OcctWasmAdapter.fromKernel((await OcctKernel.init({ wasm: readFileSync('node_modules/occt-wasm/dist/occt-wasm.wasm') })) as never))
  // Wall hook: plate at y = 0, arm towards the viewer, tip upwards
  const r = await buildModel({ title: 'Hook', want: 'view', source: 'return shape(box(30, 6, 80, { at: [0, -3, 0] })).fuse(box(16, 60, 12, { at: [0, -33, 0] })).fuse(box(16, 8, 34, { at: [0, -62, 11] })).val' })
  hook = unpackGeometry(gunzipSync(Buffer.from(r.data, 'base64'))).parts.map((p, i) => ({ name: r.parts[i].name, shapes: partShapes(p) }))
})

const run = (s: Simulation, seconds: number): void => {
  for (let t = 0; t < seconds; t += STEP) s.step()
}
const scene = (more: Partial<ModelScene>): ModelScene => ({ name: 'Test', room: 'hallway', model: { at: [0, 0, 1500] }, ...more })
const backpack = { name: 'Rucksack', prop: 'backpack' as const, at: [0, -35, 1507] as [number, number, number] }

describe('scenes', () => {
  it('a backpack hangs on the hook, swings after a push and stays there', () => {
    const s = new Simulation(scene({ objects: [backpack], actions: [{ type: 'push', label: 'Anstoßen', target: 'Rucksack', direction: [1, 0, 0] }] }), hook)
    expect(s.problems).toEqual([])
    s.settle()
    expect(s.report().problems).toEqual([])
    const b = s.find('Rucksack')!.body
    const x = b.x.x
    let wide = 0
    s.run(s.scene.actions![0])
    for (let t = 0; t < 3; t += STEP) {
      s.step()
      wide = Math.max(wide, Math.abs(b.x.x - x))
    }
    expect(wide).toBeGreaterThan(20)
    run(s, 4)
    expect(s.report().problems).toEqual([])
  })

  it('without the hook in the right place it falls and the report says so', () => {
    const s = new Simulation(scene({ objects: [{ ...backpack, at: [200, -35, 1507] }] }), hook)
    s.settle()
    expect(s.report().problems.join()).toMatch(/Rucksack has fallen .* to the floor/)
  })

  it('the hand takes the part off and puts it back exactly', () => {
    const s = new Simulation(scene({ actions: [{ type: 'place', label: 'Aufstecken', back: 'Abziehen', target: hook[0].name, from: [0, -120, -60], turn: [20, 0, 0] }] }), hook)
    const a = s.scene.actions![0]
    const b = s.items[0].body
    const home = b.x.clone()
    s.run(a)
    run(s, 4)
    expect(s.away.has(a)).toBe(true)
    expect(b.x.distanceTo(home)).toBeCloseTo(Math.hypot(120, 60), 0)
    expect(s.hand?.kind).toBe('grip')
    s.run(a)
    run(s, 4)
    expect(b.x.distanceTo(home)).toBeLessThan(1e-6)
    expect(s.hand).toBeNull()
  })

  it('names mistakes: unknown parts, targets that cannot move', () => {
    const s = new Simulation(scene({ loose: ['Deckel'], actions: [{ type: 'push', label: 'x', target: 'nix', direction: [1, 0, 0] }, { type: 'drop', label: 'y', target: hook[0].name, height: 50 }] }), hook)
    expect(s.problems).toHaveLength(3)
  })

  it('every thing stands or lies still on the table after a moment', () => {
    for (const prop of PROPS) {
      if (prop === 'custom') continue
      const up = ['backpack', 'bag', 'headphones', 'keys', 'weight', 'hammer', 'screwdriver'].includes(prop) ? 520 : prop === 'rod' ? 12 : 0.5
      const s = new Simulation({ name: 'x', room: 'desk', model: { at: [0, 2000, 0] }, objects: [{ name: prop, prop, at: [0, -350, up] }] }, [])
      s.settle(6)
      const b = s.items[0].body
      expect(Number.isFinite(b.x.z), prop).toBe(true)
      expect(b.x.z, prop).toBeGreaterThan(-745)
    }
  })
})
