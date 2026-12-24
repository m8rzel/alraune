// Own load computation against textbook formulas, and the way of the values into the page
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { runLoads } from '../src/cad/load/all'
import { runLoad } from '../src/cad/load/run'
import { parseLoadAnswer } from '../src/main/cad/answer'
import { loadsIn, loadText } from '../src/main/mcp/load-schema'
import { modelPage, readModelInfo, withExtras, type MeshPart, type ModelInfo, type Vec3 } from '../src/shared/model3d'
import { inArea, moveArea, refine, spread, type LoadCase } from '../src/shared/model-load'

/** Box from the origin, turned around Z, as the kernel would mesh it */
function bar(size: Vec3, degrees = 0): MeshPart {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]
  const turn = ([x, y, z]: number[]): number[] => [x * c - y * s, x * s + y * c, z]
  const [positions, normals, indices]: number[][] = [[], [], []]
  for (let a = 0; a < 3; a++)
    for (const up of [0, 1]) {
      const at = positions.length / 3
      const [u, v] = [(a + 1) % 3, (a + 2) % 3]
      for (const [p, q] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const x = [0, 0, 0]
        x[a] = up * size[a]
        x[u] = p * size[u]
        x[v] = q * size[v]
        positions.push(...turn(x))
        const n = [0, 0, 0]
        n[a] = up ? 127 : -127
        normals.push(...turn(n).map(Math.round))
      }
      indices.push(...(up ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map((k) => at + k))
    }
  return { positions: new Float32Array(positions), normals: new Int8Array(normals), indices: new Uint32Array(indices), edges: new Float32Array() } as unknown as MeshPart
}
const everywhere = { min: [-999, -999, -999] as Vec3, max: [999, 999, 999] as Vec3 }
const beam = (degrees = 0): LoadCase => {
  const along = turned(degrees)
  return {
    name: 'Beam',
    fixed: [{ label: 'Wall', area: { ...everywhere, facing: along.map((x) => 0 - x) as Vec3 } }],
    loads: [{ label: 'Weight', kg: 10, area: { ...everywhere, facing: along } }],
    material: { id: 'steel' }
  }
}
const turned = (d: number): Vec3 => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180), 0]
const until = (): number => performance.now() + 60_000

describe('load test', () => {
  it.each([0, 30])('a beam turned by %d° bends as in the textbook', (degrees) => {
    const { result: r } = runLoad(bar([100, 10, 6], degrees), beam(degrees), null, until()).values
    const [force, inertia] = [98.1, (10 * 6 ** 3) / 12]
    expect(r.stress / ((force * 100 * 3) / inertia)).toBeGreaterThan(0.92)
    expect(r.stress / ((force * 100 * 3) / inertia)).toBeLessThan(1.08)
    expect(r.bend / ((force * 100 ** 3) / 3 / 210_000 / inertia)).toBeGreaterThan(0.96)
    expect(r.bend / ((force * 100 ** 3) / 3 / 210_000 / inertia)).toBeLessThan(1.06)
    // The weak point is at the wall
    expect(Math.hypot(r.at[0], r.at[1])).toBeLessThan(16)
  }, 90_000)

  it('takes loads on a large area', () => {
    const wide = { ...beam(), loads: [{ label: 'Books', kg: 20, area: { ...everywhere, facing: [0, 0, 1] as Vec3 } }] }
    // A finely meshed surface, as rounded parts have it
    const b = bar([100, 60, 10])
    const fine = refine(24, b.positions, b.indices, 0.4)
    const part = { ...b, positions: spread(b.positions, 3, fine.pairs), normals: spread(b.normals, 3, fine.pairs), indices: fine.indices } as unknown as MeshPart
    expect(runLoad(part, wide, null, until()).values.result.peak).toBeGreaterThan(0)
  }, 90_000)

  it('counts a jerk twice, layers and warmth as weaker', () => {
    const part = bar([60, 12, 12])
    const peak = (more: Partial<LoadCase>): number => runLoad(part, { ...beam(), ...more }, null, until()).values.result.peak
    const plain = peak({ material: { id: 'pla', print: { walls: 3, infill: 1 } } })
    expect(peak({ sudden: true, material: { id: 'pla', print: { walls: 3, infill: 1 } } }) / plain).toBeCloseTo(2, 1)
    expect(peak({ material: { id: 'pla', print: { walls: 3, infill: 1, up: [1, 0, 0] } } }) / plain).toBeGreaterThan(1.8)
    expect(peak({ material: { id: 'pla', print: { walls: 3, infill: 1 }, temperature: 50 } }) / plain).toBeGreaterThan(1.5)
  }, 90_000)

  it('goes into the page with its values; cases beside the part are named', async () => {
    const part = bar([60, 12, 12])
    const edge = 5
    const fine = refine(24, part.positions, part.indices, edge)
    const points = spread(part.positions, 3, fine.pairs)
    for (let i = 0; i < fine.indices.length; i += 3)
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
        const [p, q] = [fine.indices[i + a] * 3, fine.indices[i + b] * 3]
        expect(Math.hypot(points[p] - points[q], points[p + 1] - points[q + 1], points[p + 2] - points[q + 2])).toBeLessThanOrEqual(edge + 1e-3)
      }
    expect(inArea({ min: [0, 0, 0], max: [1, 1, 1], facing: [0, 0, 1] }, [0.5, 0.5, 1], [0, 0, -1])).toBe(false)

    const info: ModelInfo = { format: 1, unit: 'mm', title: 'Bar', source: 'return 1', size: [60, 12, 12], min: [0, 0, 0], volume: 1, area: 1, parts: [], warnings: [] }
    const loads = parseLoadAnswer({ results: [{ case: 0, part: 'Bar', result: { peak: 0.5, at: [0, 0, 0], kind: 'pull', stress: 1, strength: 2, bend: 1, cubes: 9, cube: 1, notes: [], edge: 1, points: 3, offset: 0 } }], data: 'QUJD', errors: [] }, [beam()])!
    const page = withExtras(modelPage(info, 'MESH', 'OLD'), { loads }, 'NEW')!
    expect(readModelInfo(page.html)?.loads).toEqual([{ ...beam(), part: 'Bar', result: loads.cases[0].result }])
    // Other scenes leave the load tests alone, and the other way round
    expect(withExtras(page.html, { scenes: [] }, 'NEW')!.html).toContain('>QUJD<')
    expect(withExtras(page.html, { loads: { cases: [], data: '' } }, 'NEW')!.info).toEqual(info)
    expect(loadText(loads.cases[0])).toContain('safety factor 2 (required 2), expected to pass')
    expect(parseLoadAnswer({ results: [], data: '<script>', errors: [] }, [])).toBeNull()

    const none = await runLoads({ data: gzipSync(new Uint8Array(8)).toString('base64'), parts: [], cases: [{ ...beam(), part: 'Nope' }], ms: 1000 }).catch((e: Error) => ({ errors: [e.message] }))
    expect(none.errors).toHaveLength(1)
  })

  it('wrong input is refused', () => {
    const ok = (c: object): boolean => loadsIn.safeParse([{ ...beam(), ...c }]).success
    expect(ok({})).toBe(true)
    expect(ok({ fixed: [] })).toBe(false)
    expect(ok({ fixed: [{ label: 'x', area: { at: [0, 0, 0] } }] })).toBe(false)
    expect(ok({ material: { id: 'cheese' } })).toBe(false)
    expect(loadsIn.safeParse([beam(), beam()]).success).toBe(false)
  })
})

it('keeps a load at the end when the part grows', () => {
  const [from, to] = [{ min: [0, 0, 0], size: [60, 30, 45] }, { min: [0, 0, 0], size: [120, 30, 45] }] as { min: Vec3; size: Vec3 }[]
  expect(moveArea({ min: [40, 0, 4], max: [60, 30, 6], facing: [0, 0, 1] }, from, to)).toEqual({ min: [80, 0, 4], max: [120, 30, 6], facing: [0, 0, 1] })
  expect(moveArea({ at: [60, 15, 5], radius: 4 }, from, to)).toEqual({ at: [120, 15, 5], radius: 4 })
})
