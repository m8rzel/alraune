// Scenes of "Try it" with a real part from the kernel: hanging, pushing, taking off and dropping
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { OcctWasmAdapter, registerKernel } from 'brepjs'
import { OcctKernel } from 'occt-wasm'
import { Quaternion, Vector3 } from 'three'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildModel } from '../src/cad/run'
import { partShapes, Simulation, STEP, type PartShapes } from '../src/cad/try/sim'
import { PROPS, type ModelScene } from '../src/shared/model-scene'
import { unpackGeometry } from '../src/shared/model3d'

let hook: { name: string; shapes: PartShapes }[]
let chest: typeof hook
beforeAll(async () => {
  registerKernel('occt-wasm', OcctWasmAdapter.fromKernel((await OcctKernel.init({ wasm: readFileSync('node_modules/occt-wasm/dist/occt-wasm.wasm') })) as never))
  // Wall hook: plate at y = 0, arm towards the viewer, tip upwards
  const r = await buildModel({ title: 'Hook', want: 'view', source: 'return shape(box(30, 6, 80, { at: [0, -3, 0] })).fuse(box(16, 60, 12, { at: [0, -33, 0] })).fuse(box(16, 8, 34, { at: [0, -62, 11] })).val' })
  hook = unpackGeometry(gunzipSync(Buffer.from(r.data, 'base64'))).parts.map((p, i) => ({ name: r.parts[i].name, shapes: partShapes(p) }))
  // Case with a drawer whose floor is only 2 mm thick
  const c = await buildModel({ title: 'Chest', want: 'view', source: `const t = 3
const shell = shape(box(200, 150, 60, { at: [0, 0, 30] })).cut(box(194, 148, 54, { at: [0, -2, 30] })).val
const drawer = shape(box(193, 145, 50, { at: [0, -2.5, 28.5] })).cut(box(187, 139, 50, { at: [0, -2.5, 30.5] })).val
return [{ shape: shell, name: 'Case' }, { shape: drawer, name: 'Drawer' }]` })
  chest = unpackGeometry(gunzipSync(Buffer.from(c.data, 'base64'))).parts.map((p, i) => ({ name: c.parts[i].name, shapes: partShapes(p) }))
}, 60_000)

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

  it('a loose clip of some grams carries a heavy backpack on its pipe', async () => {
    const r = await buildModel({ title: 'Clip', want: 'view', source: `const ring = shape(cylinder(18, 34, { at: [-17, 0, 0], axis: [1, 0, 0] })).cut(cylinder(12.7, 36, { at: [-18, 0, 0], axis: [1, 0, 0] })).cut(box(36, 20, 19, { at: [0, 17, 0] })).val
return shape(ring).fuse(box(34, 8, 40, { at: [0, -14, -30] })).fuse(box(16, 52, 10, { at: [0, -40, -46] })).fuse(box(16, 7, 26, { at: [0, -63, -38] })).val` })
    const clip = unpackGeometry(gunzipSync(Buffer.from(r.data, 'base64'))).parts.map((p) => ({ name: 'Clip', shapes: partShapes(p) }))
    const at: [number, number, number] = [0, -200, 1500]
    const push = { type: 'push' as const, label: 'x', target: 'Rucksack', direction: [1, 0, 0] as [number, number, number] }
    const s = new Simulation(scene({ model: { at }, loose: ['Clip'], objects: [{ name: 'Stange', prop: 'rod', at, size: [25, 600], fixed: true }, { ...backpack, at: [0, -242, 1461], mass: 6 }], actions: [push] }), clip)
    expect(s.find('Clip')!.body.mass).toBeLessThan(0.1)
    s.settle()
    s.run(push)
    s.untilStill(12)
    expect(s.report().problems).toEqual([])
    expect(s.find('Rucksack')!.body.x.z).toBeGreaterThan(1100)
    expect(Math.abs(s.find('Clip')!.body.x.x)).toBeLessThan(60)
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

  it('a drawer opens with its contents, the hand lets go, and it closes again', () => {
    const s = new Simulation({ name: 'x', room: 'desk', model: { at: [0, -330, 0] }, objects: [{ name: 'Ball', prop: 'ball', at: [30, -330, 6], size: [30] }], actions: [{ type: 'move', label: 'Open', back: 'Close', target: 'Drawer', by: [0, -100, 0] }] }, chest)
    expect(s.overlaps()).toEqual([])
    const [drawer, ball] = [s.find('Drawer')!.body, s.find('Ball')!.body]
    const from = drawer.x.y
    s.settle()
    s.run(s.scene.actions![0])
    s.settle(12)
    expect(drawer.x.y - from).toBeCloseTo(-100, 3)
    expect(s.hand).toBeNull()
    // The thin floor carries the ball
    expect(ball.x.z).toBeGreaterThan(18)
    expect(ball.x.y).toBeLessThan(-355)
    expect(s.report().problems).toEqual([])
    expect(s.labelOf(s.scene.actions![0])).toBe('Close')
    s.run(s.scene.actions![0])
    s.settle(12)
    expect(drawer.x.y).toBeCloseTo(from, 3)
  })

  it('parts move together, and the report names what is in the way', () => {
    const s = new Simulation({ name: 'x', room: 'desk', model: { at: [0, -330, 0] }, actions: [
      { type: 'move', label: 'Sideways', target: 'Drawer', by: [40, 0, 0], back: 'Back' },
      { type: 'move', label: 'Turn', target: 'Drawer', axis: [0, 0, 1], at: [0, -330, 0], angle: 90, also: [{ target: 'Case', axis: [0, 0, 1], at: [0, -330, 0], angle: 90 }, { target: 'nix', by: [1, 0, 0] }] }
    ] }, chest)
    expect(s.problems.join()).toMatch(/no part or object "nix"/)
    const [sideways, turn] = s.scene.actions!
    const box = s.find('Case')!.body
    s.run(turn)
    s.settle(12)
    expect(box.q.z).toBeCloseTo(Math.SQRT1_2, 3)
    expect(JSON.stringify(s.report())).not.toMatch(/On the way/)
    // Not from the middle of another way
    expect(s.canRun(sideways)).toBe(false)
    s.run(turn)
    s.settle(12)
    s.run(sideways)
    s.settle(12)
    expect(s.report().problems.join()).toMatch(/On the way of .*Sideways.* Drawer goes into Case/)
  })

  it('a drawer jams when something is in the way, and goes back', () => {
    const s = new Simulation({ name: 'x', room: 'desk', model: { at: [0, -330, 0] }, objects: [{ name: 'Block', prop: 'box', at: [0, -480, 0.5], size: [60, 60, 40], mass: 3 }, { name: 'Wall', prop: 'box', at: [0, -540, 0.5], size: [300, 50, 200], fixed: true }], actions: [{ type: 'move', label: 'Open', target: 'Drawer', by: [0, -120, 0] }] }, chest)
    const from = s.find('Drawer')!.body.x.y
    s.settle()
    s.run(s.scene.actions![0])
    s.settle(12)
    expect(s.report().problems.join()).toMatch(/Block is in the way, Drawer jams/)
    expect(s.find('Drawer')!.body.x.y).toBeCloseTo(from, 1)
  })

  it('something too high keeps the drawer from closing, by button and by hand, and sticks in nothing afterwards', () => {
    for (const pull of [false, true]) {
      const s = new Simulation({ name: 'x', room: 'desk', model: { at: [0, -330, 0] }, objects: [{ name: 'Tin', prop: 'box', at: [0, -900, 100], size: [70, 70, 90] }], actions: [{ type: 'move', label: 'Open', back: 'Close', target: 'Drawer', by: [0, -120, 0] }] }, chest)
      const a = s.way(s.find('Drawer')!)!.action
      const tin = s.find('Tin')!.body
      s.run(a)
      s.settle(5)
      // Now it stands in the open drawer, higher than the opening
      tin.moveTo(new Vector3(20, -470, 6), new Quaternion())
      tin.v.set(0, 0, 0)
      s.settle(3)
      if (pull) {
        s.pull(a, 0)
        run(s, 3)
        s.pull(null)
      } else s.run(a)
      s.settle(12)
      for (const n of ['Case', 'Drawer']) {
        const b = s.find(n)!.body
        expect(Math.min(...tin.points.map((q) => b.field.distance(b.toLocal(tin.toWorld(q)).add(b.center))))).toBeGreaterThan(-1.5)
      }
      expect(s.progress(a)).toBeGreaterThan(0.2)
    }
  })

  it('what the hand puts into the open drawer lies on its floor, and a quick pull with letting go squeezes nothing', () => {
    const open = { type: 'move' as const, label: 'Open', back: 'Close', target: 'Drawer', by: [0, -120, 0] as [number, number, number] }
    const put = { type: 'place' as const, label: 'Put in', target: 'Tin', from: [0, -100, 200] as [number, number, number], start: 'away' as const }
    const s = new Simulation({ name: 'x', room: 'desk', model: { at: [0, -330, 0] }, objects: [{ name: 'Tin', prop: 'box', at: [20, -470, 8], size: [70, 70, 90] }], actions: [open, put] }, chest)
    s.settle()
    s.run(open)
    s.settle(5)
    s.run(put)
    s.settle(5)
    const tin = s.find('Tin')!.body
    expect(tin.origin().z).toBeGreaterThan(5)
    for (let i = 0; i < 200 && s.progress(open) > 0.001; i++) {
      s.pull(open, 0)
      s.step()
    }
    s.pull(null)
    s.settle(5)
    for (const n of ['Case', 'Drawer']) {
      const b = s.find(n)!.body
      expect(Math.min(...tin.points.map((q) => b.field.distance(b.toLocal(tin.toWorld(q)).add(b.center))))).toBeGreaterThan(-1.5)
    }
    expect(s.progress(open)).toBeGreaterThan(0.2)
  })

  it('parts with a way are pulled along it, a crank over the end of its turn', () => {
    const turn = { axis: [0, 0, 1] as [number, number, number], at: [0, -330, 0] as [number, number, number] }
    const s = new Simulation({ name: 'x', room: 'desk', model: { at: [0, -330, 0] }, actions: [{ type: 'move', label: 'Open', back: 'Close', target: 'Drawer', by: [0, -100, 0] }, { type: 'move', label: 'Turn', target: 'Case', ...turn, angle: 360 }] }, chest)
    const drawer = s.find('Drawer')!
    const from = drawer.body.x.y
    const open = s.way(drawer)!.action
    s.pull(open, 0.7)
    run(s, 1)
    s.pull(null)
    expect(drawer.body.x.y - from).toBeCloseTo(-70, 0)
    expect(s.labelOf(open)).toBe('Close')
    s.pull(open, 0.01)
    run(s, 1)
    s.pull(null)
    expect(drawer.body.x.y).toBeCloseTo(from, 3)
    const crank = s.way(s.find('Case')!)!.action
    s.pull(crank, -0.25)
    run(s, 2)
    s.pull(null)
    expect(s.progress(crank)).toBeCloseTo(-0.25, 2)
    s.run(crank)
    s.settle(12)
    expect(s.progress(crank)).toBe(0)
  })

  it('the hand fetches a thing that lies elsewhere, and hanging something up does not move a loose stand', () => {
    const s = new Simulation(scene({ objects: [backpack], actions: [{ type: 'place', label: 'Hang up', back: 'Take off', target: 'Rucksack', from: [0, -200, 80] }] }), hook)
    const a = s.scene.actions![0]
    const b = s.find('Rucksack')!.body
    s.settle()
    expect(s.labelOf(a)).toBe('Take off')
    b.moveTo(b.origin().add(new Vector3(300, -200, -600)), b.q.clone())
    expect(s.labelOf(a)).toBe('Hang up')
    s.run(a)
    s.settle(12)
    expect(b.x.x).toBeCloseTo(s.items[1].home.position.x, -1.5)
    expect(b.x.z).toBeGreaterThan(1200)
    expect(s.labelOf(a)).toBe('Take off')
  })

  it('a push goes past what hangs in front', () => {
    const s = new Simulation(scene({ loose: [hook[0].name], objects: [{ name: 'Board', prop: 'board', at: [-80, 0, 1460], size: [40, 100, 90], fixed: true }], actions: [{ type: 'push', label: 'p', target: hook[0].name, direction: [1, 0, 0] }] }), hook)
    s.run(s.scene.actions![0])
    run(s, 0.5)
    const board = s.find('Board')!.body
    for (let t = 0; t < 120; t += 5) expect(board.field.distance(board.toLocal(s.hand!.at.clone().addScaledVector(s.hand!.from, t)).add(board.center))).toBeGreaterThan(5)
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
