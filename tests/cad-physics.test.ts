// Physics of "Try it" (src/cad/try) against cases with a known result
import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { World, type Body } from '../src/cad/try/physics'
import { meshField, meshMass, meshPoints, primitivesField, primitivesMass, primitivesPoints, type Primitive } from '../src/cad/try/shapes'

const add = (w: World, name: string, shapes: Primitive[], mass: number, at: [number, number, number], more: { friction?: number; bounce?: number; rotation?: Quaternion; gap?: number } = {}): Body => {
  const m = primitivesMass(shapes)
  return w.add({ name, mass, center: m.center, inertia: m.inertia.map((x) => (x * mass) / m.volume), field: primitivesField(shapes), points: primitivesPoints(shapes, more.gap ?? 12), position: new Vector3(...at), ...more })
}
const run = (w: World, seconds: number, each?: () => void): void => {
  for (let i = 0; i < seconds * 60; i++) {
    w.step(1 / 60)
    each?.()
  }
}
const floor = (w: World, friction = 0.5, rotation?: Quaternion): Body => add(w, 'floor', [{ type: 'box', size: [4000, 4000, 100], at: [0, 0, -50] }], 0, [0, 0, 0], { friction, rotation, gap: 800 })

describe('physics', () => {
  it('falls like a stone', () => {
    const w = new World()
    const b = add(w, 'ball', [{ type: 'sphere', r: 20 }], 0.1, [0, 0, 2000])
    run(w, 0.5)
    expect(2000 - b.x.z).toBeGreaterThan(1226 * 0.96)
    expect(2000 - b.x.z).toBeLessThan(1226 * 1.03)
  })

  it('a box comes to rest flat on the floor and stays there', () => {
    const w = new World()
    floor(w)
    const b = add(w, 'box', [{ type: 'box', size: [80, 50, 40] }], 0.4, [0, 0, 120], { rotation: new Quaternion().setFromAxisAngle(new Vector3(1, 0.4, 0).normalize(), 0.4) })
    run(w, 4)
    const up = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((a) => Math.abs(a.applyQuaternion(b.q).z))
    expect(Math.max(...up)).toBeGreaterThan(0.9995)
    const at = b.x.clone()
    run(w, 2)
    expect(b.x.distanceTo(at)).toBeLessThan(0.5)
    expect(w.touching()[0].force).toBeGreaterThan(0)
  })

  it('a stack of three stays standing', () => {
    const w = new World()
    floor(w)
    const s = [0, 1, 2].map((i) => add(w, `b${i}`, [{ type: 'box', size: [60, 60, 40] }], 0.2, [0, 0, 20.5 + i * 41]))
    run(w, 4)
    s.forEach((b, i) => {
      expect(b.x.z).toBeCloseTo(20 + i * 40, 0)
      expect(Math.hypot(b.x.x, b.x.y)).toBeLessThan(1)
    })
  })

  it('a leaning thing on a table does not creep while something else still moves', () => {
    const w = new World()
    floor(w)
    const mug = add(w, 'mug', [{ type: 'cylinder', r: 41, h: 95 }, { type: 'capsule', r: 7, h: 40, at: [50, 0, 0] }], 0.35, [0, 0, 48])
    const swing = add(w, 'ball', [{ type: 'sphere', r: 20 }], 0.1, [400, 0, 900], { bounce: 0.9 })
    run(w, 6)
    expect(swing.x.z).toBeLessThan(900)
    expect(Math.hypot(mug.x.x, mug.x.y)).toBeLessThan(1)
  })

  it('friction decides whether a box slides down a slope of 20 degrees (tan = 0.36)', () => {
    for (const [mu, slides] of [[0.25, true], [0.5, false]] as const) {
      const w = new World()
      const tilt = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (20 * Math.PI) / 180)
      floor(w, mu, tilt)
      const up = new Vector3(0, 0, 20.2).applyQuaternion(tilt)
      const b = add(w, 'box', [{ type: 'box', size: [80, 80, 40] }], 0.5, up.toArray(), { friction: mu, rotation: tilt })
      run(w, 1)
      const way = b.x.distanceTo(up)
      if (slides) {
        const g = 9810 * (Math.sin((20 * Math.PI) / 180) - mu * Math.cos((20 * Math.PI) / 180))
        expect(way).toBeGreaterThan((g / 2) * 0.85)
        expect(way).toBeLessThan((g / 2) * 1.15)
      } else {
        // It settles by the gap of 0.2 mm and stays
        expect(way).toBeLessThan(3)
        run(w, 3)
        expect(b.x.distanceTo(up)).toBeLessThan(3)
      }
    }
  })

  it('a ring on a rod swings with the period of a pendulum and does not fall off', () => {
    const w = new World()
    add(w, 'rod', [{ type: 'cylinder', r: 5, h: 200, turn: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] }], 0, [0, 0, 1000], { friction: 0.05 })
    // Ring at the top, weight 300 mm below; the ring lies in the plane x z
    const shapes: Primitive[] = [
      { type: 'torus', r: 20, tube: 3, turn: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] },
      { type: 'sphere', r: 30, at: [0, 0, -300] }
    ]
    const b = add(w, 'pendulum', shapes, 1, [0, 0, 1000 - 12.2], { friction: 0.05, gap: 5 })
    run(w, 0.5)
    b.v.set(150, 0, 0)
    b.still = 0
    const cross: number[] = []
    let last = b.x.x
    run(w, 6, () => {
      if (last < 0 !== b.x.x < 0) cross.push(w.time)
      last = b.x.x
    })
    expect(b.x.z).toBeGreaterThan(600)
    const period = ((cross[cross.length - 1] - cross[0]) / (cross.length - 1)) * 2
    // Physical pendulum around the contact point
    const m = primitivesMass(shapes)
    const arm = 17 - m.center.z
    const t = 2 * Math.PI * Math.sqrt((m.inertia[1] / m.volume + arm * arm) / (9810 * arm))
    expect(Math.abs(period / t - 1)).toBeLessThan(0.08)
  })

  it('follows the hand and falls when let go', () => {
    const w = new World()
    floor(w)
    const b = add(w, 'box', [{ type: 'box', size: [50, 50, 50] }], 0.3, [0, 0, 25.2])
    w.grips.push({ body: b, local: new Vector3(), target: new Vector3(100, 0, 300), force: 40 })
    run(w, 2)
    expect(b.x.distanceTo(new Vector3(100, 0, 300))).toBeLessThan(15)
    w.grips.length = 0
    run(w, 2)
    expect(b.x.z).toBeLessThan(27)
  })
})

describe('shapes from a mesh', () => {
  // Cube 40 mm with outward triangles
  const c = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? 40 : 0, i & 2 ? 40 : 0, i & 4 ? 40 : 0])
  const f = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]
  it('distance is right inside, outside and near the surface', () => {
    const d = meshField(c, f, 32)
    expect(d.distance(new Vector3(20, 20, 20))).toBeLessThan(-17)
    expect(d.distance(new Vector3(38, 20, 20))).toBeCloseTo(-2, 1)
    expect(d.distance(new Vector3(41, 20, 20))).toBeCloseTo(1, 1)
    expect(d.distance(new Vector3(90, 20, 20))).toBeGreaterThan(40)
  })
  it('mass, center and inertia of a cube', () => {
    const m = meshMass(c, f)
    expect(m.volume).toBeCloseTo(64000, 3)
    expect(m.center.toArray().every((x) => Math.abs(x - 20) < 1e-6)).toBe(true)
    expect(m.inertia[0]).toBeCloseTo((64000 * 1600) / 6, 0)
    expect(Math.abs(m.inertia[3])).toBeLessThan(1)
  })
  it('a large mesh gets a coarser grid of points, not points on its first faces only', () => {
    const p = meshPoints(c, f, 0.5, 300)
    expect(p.length).toBeLessThanOrEqual(300)
    for (const k of [0, 1, 2] as const) {
      const all = Array.from({ length: c.length / 3 }, (_, i) => c[i * 3 + k])
      const middle = (Math.min(...all) + Math.max(...all)) / 2
      const low = p.filter((x) => x.getComponent(k) < middle).length
      expect(low / p.length).toBeGreaterThan(0.35)
      expect(low / p.length).toBeLessThan(0.65)
    }
  })

  it('points cover the surface', () => {
    const p = meshPoints(c, f, 10)
    expect(p.length).toBeGreaterThan(60)
    expect(p.every((x) => [x.x, x.y, x.z].some((k) => Math.abs(k) < 1e-6 || Math.abs(k - 40) < 1e-6))).toBe(true)
  })
})
