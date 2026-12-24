// One load test: the part becomes cubes, supports and loads act on its surface, the solver finds how it bends, and from that
// follows how much of its strength is used at every point of the surface. An estimate: linear, without breaking or folding.
import type { MeshPart, Vec3 } from '@shared/model3d'
import { inArea, MATERIALS, refine, spread, warmth, type LoadArea, type LoadCase, type LoadNote, type LoadResult } from '@shared/model-load'
import { Vector3 } from 'three'
import { meshField, meshMass } from '../try/shapes'
import { elasticity, strainAt } from './element'
import { Solver, type Cubes } from './solver'

const CUBES = 34_000
const POINTS = 22_000
/** Width of one printed line, mm */
const LINE = 0.45
/** Infill of 20 % is far softer than 20 % of the material */
const infillShare = (x: number): number => Math.max(0.02, x) ** 1.5

export class LoadError extends Error {}

export interface LoadValues {
  result: Omit<LoadResult, 'offset'>
  /** Per point of the refined surface */
  share: Uint16Array
  move: Int16Array
  area: Uint8Array
}

interface Spot {
  p: Vector3
  n: Vector3
  area: number
}

/** Points on the surface in an area, each standing for a piece of it */
function spots(part: MeshPart, area: LoadArea, step: number): Spot[] {
  const out: Spot[] = []
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()]
  const { positions: x, indices: t } = part
  for (let f = 0; f < t.length; f += 3) {
    a.fromArray(x, t[f] * 3)
    b.fromArray(x, t[f + 1] * 3)
    c.fromArray(x, t[f + 2] * 3)
    const n = b.clone().sub(a).cross(c.clone().sub(a))
    const size = n.length() / 2
    if (size < 1e-9) continue
    n.normalize()
    if (area.facing && !inArea({ min: [-1e9, -1e9, -1e9], max: [1e9, 1e9, 1e9], facing: area.facing }, [0, 0, 0], n.toArray())) continue
    const m = Math.min(300, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / step))
    for (let i = 0; i < m; i++)
      for (let j = 0; j < 2 * i + 1; j++) {
        // Middles of the m² small triangles
        const row = i + (j % 2 ? 1 / 3 : 2 / 3)
        const col = (j >> 1) + (j % 2 ? 2 / 3 : 1 / 3)
        const p = a.clone().addScaledVector(b.clone().sub(a), (row - col) / m).addScaledVector(c.clone().sub(a), col / m)
        if (inArea(area, p.toArray(), n.toArray())) out.push({ p, n: n.clone(), area: size / (m * m) })
      }
  }
  return out
}

export interface Prepared {
  key: string
  solver: Solver
  cubes: Cubes
  h: number
  min: Vector3
  where: (p: Vector3) => number
  fixed: Spot[]
  thin: boolean
}

function prepare(part: MeshPart, c: LoadCase, key: string): Prepared {
  const mass = meshMass(part.positions, part.indices)
  const field = meshField(part.positions, part.indices, 90)
  const size = field.max.clone().sub(field.min)
  let h = Math.cbrt(mass.volume / CUBES)
  const count = (): number[] => size.toArray().map((x) => Math.max(1, Math.ceil(x / h - 1e-6)))
  while (count().reduce((a, b) => a * b, 1) > 6e6) h *= 1.1
  const n = count() as [number, number, number]
  // Centered, so that both sides are cut alike
  const min = field.min.clone().addScaledVector(size, 0.5).sub(new Vector3(...n).multiplyScalar(h / 2))
  const { print } = c.material
  const shell = print ? print.walls * LINE : Infinity
  const core = print ? infillShare(print.infill) : 1
  const id = new Int32Array(n[0] * n[1] * n[2]).fill(-1)
  const at: number[] = []
  const rho: number[] = []
  const p = new Vector3()
  const S = 4
  for (let k = 0; k < n[2]; k++)
    for (let j = 0; j < n[1]; j++)
      for (let i = 0; i < n[0]; i++) {
        const mid = field.distance(p.set(min.x + (i + 0.5) * h, min.y + (j + 0.5) * h, min.z + (k + 0.5) * h))
        if (mid > h) continue
        let sum = 0
        if (mid < -h) sum = -mid - h * 0.87 > shell ? core : -mid + h * 0.87 < shell ? 1 : -1
        if (sum <= 0) {
          sum = 0
          for (let q = 0; q < S * S * S; q++) {
            const d = field.distance(p.set(min.x + (i + ((q % S) + 0.5) / S) * h, min.y + (j + ((((q / S) | 0) % S) + 0.5) / S) * h, min.z + (k + (((q / S / S) | 0) + 0.5) / S) * h))
            if (d < 0) sum += -d < shell ? 1 : core
          }
          sum /= S * S * S
        }
        if (sum < 0.03) continue
        id[i + n[0] * (j + n[1] * k)] = rho.length
        at.push(i, j, k)
        rho.push(sum)
      }
  if (!rho.length) throw new LoadError('The part is too thin for its size to be computed. Compute a piece of it, or make it thicker.')
  const cubes: Cubes = { n, at: Int32Array.from(at), rho: Float64Array.from(rho) }
  /** The cube at a point, or the nearest one with enough material */
  const where = (q: Vector3): number => {
    const g = [(q.x - min.x) / h, (q.y - min.y) / h, (q.z - min.z) / h].map(Math.floor)
    let best = -1
    let least = Infinity
    for (let z = -1; z <= 1; z++)
      for (let y = -1; y <= 1; y++)
        for (let x = -1; x <= 1; x++) {
          const [i, j, k] = [g[0] + x, g[1] + y, g[2] + z]
          if (i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2]) continue
          const e = id[i + n[0] * (j + n[1] * k)]
          if (e < 0) continue
          const d = Math.hypot(min.x + (i + 0.5) * h - q.x, min.y + (j + 0.5) * h - q.y, min.z + (k + 0.5) * h - q.z) / h + (rho[e] < 0.25 ? 1 : 0)
          if (d < least) [best, least] = [e, d]
        }
    return best
  }
  const held = c.fixed.map((f) => {
    const s = spots(part, f.area, h * 0.7)
    if (!s.length) throw new LoadError(`fixed "${f.label}": there is no surface of the part in this area. Coordinates are those of the model.`)
    return { s, slides: !!f.slides }
  })
  const nu = MATERIALS[c.material.id].nu
  const solver = new Solver(cubes, nu, (nodes, conn) => {
    const k = new Float64Array(nodes * 9)
    for (const { s, slides } of held)
      for (const q of s) {
        const e = where(q.p.clone().addScaledVector(q.n, -0.35 * h))
        if (e < 0) continue
        const g = weights(q.p, min, h, at, e)
        const v = [q.n.x, q.n.y, q.n.z]
        for (let i = 0; i < 8; i++)
          for (let a = 0; a < 3; a++)
            for (let b = 0; b < 3; b++) k[conn[e * 8 + i] * 9 + a * 3 + b] += ((100 * q.area) / (h * h)) * g[i] * (slides ? v[a] * v[b] : a === b ? 1 : 0)
      }
    // A part that can still slide or turn is held very softly, otherwise there is no answer; the check afterwards finds it
    for (let i = 0; i < nodes; i++) for (let a = 0; a < 3; a++) k[i * 9 + a * 4] += 1e-9
    return k
  })
  return { key, solver, cubes, h, min, where, fixed: held.flatMap((x) => x.s), thin: (2 * mass.volume) / meshArea(part) < 2 * h }
}

function meshArea(p: MeshPart): number {
  let s = 0
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()]
  for (let f = 0; f < p.indices.length; f += 3) {
    a.fromArray(p.positions, p.indices[f] * 3)
    s += b.fromArray(p.positions, p.indices[f + 1] * 3).sub(a).cross(c.fromArray(p.positions, p.indices[f + 2] * 3).sub(a)).length() / 2
  }
  return s
}

/** Shares of the eight corners at a point in or near a cube */
function weights(p: Vector3, min: Vector3, h: number, at: ArrayLike<number>, e: number): number[] {
  const l = [0, 1, 2].map((k) => Math.max(0, Math.min(1, (p.getComponent(k) - min.getComponent(k)) / h - at[e * 3 + k])))
  return Array.from({ length: 8 }, (_, i) => (i & 1 ? l[0] : 1 - l[0]) * (i & 2 ? l[1] : 1 - l[1]) * (i & 4 ? l[2] : 1 - l[2]))
}

/** Computes a case; `before` saves the work if only the loads differ */
export function runLoad(part: MeshPart, c: LoadCase, before: Prepared | null, until: number): { values: LoadValues; prepared: Prepared } {
  const key = JSON.stringify([c.part, c.fixed.map((f) => [f.area, f.slides]), MATERIALS[c.material.id].nu, c.material.print?.walls, c.material.print?.infill])
  const s = before?.key === key ? before : prepare(part, c, key)
  const { solver, cubes, h, min, where } = s
  const m = MATERIALS[c.material.id]
  const warm = warmth(c.material)
  if (warm < 0.05) throw new LoadError(`${m.name} is soft at ${c.material.temperature} °C. Choose another material or temperature.`)
  const E = m.stiffness * warm * (c.material.lasting ? m.creep : 1)
  const strength = m.strength * warm * (c.material.lasting ? m.creep : 1)

  // Loads in N on the corners; the solver works with modulus 1 and edge 1: u = f / (E·h)
  const f = new Float64Array(solver.nodes * 3)
  let pressed: Spot[] = []
  for (const l of c.loads) {
    const list = spots(part, l.area, h * 0.7)
    if (!list.length) throw new LoadError(`load "${l.label}": there is no surface of the part in this area. Coordinates are those of the model.`)
    pressed = pressed.concat(list) // push(...) would overflow the stack with large areas
    const all = list.reduce((a, q) => a + q.area, 0)
    const d = new Vector3(...(l.direction ?? [0, 0, -1])).normalize().multiplyScalar((l.kg * 9.81 * (c.sudden ? 2 : 1)) / (E * h * all))
    for (const q of list) {
      const e = where(q.p.clone().addScaledVector(q.n, -0.35 * h))
      if (e < 0) continue
      const g = weights(q.p, min, h, cubes.at, e)
      for (let i = 0; i < 8; i++) for (let a = 0; a < 3; a++) f[solver.conn[e * 8 + i] * 3 + a] += d.getComponent(a) * q.area * g[i]
    }
  }
  const { u, residual } = solver.solve(f, until)
  if (!(residual < 0.02)) throw new LoadError('The computation did not come to an end. The part may be loose at its supports, or it is too large and thin.')
  const size = new Vector3(...cubes.n).multiplyScalar(h).length()
  let bend = 0
  for (let i = 0; i < u.length; i += 3) bend = Math.max(bend, Math.hypot(u[i], u[i + 1], u[i + 2]))
  if (bend > size * 3) throw new LoadError('Nothing holds the part against this load: it would slide or turn away. Add a fixed area, or remove slides.')

  // Strain in the middle of each cube, the most exact place
  const mid = strainAt([0.5, 0.5, 0.5])
  const count = cubes.rho.length
  const strain = new Float64Array(count * 6)
  for (let e = 0; e < count; e++)
    for (let r = 0; r < 6; r++) {
      let x = 0
      for (let i = 0; i < 24; i++) x += mid[r * 24 + i] * u[solver.conn[e * 8 + ((i / 3) | 0)] * 3 + (i % 3)]
      strain[e * 6 + r] = x / h
    }
  const D = elasticity(m.nu)
  const up = c.material.print ? new Vector3(...(c.material.print.up ?? [0, 0, 1])).normalize() : null
  const judge = (e: ArrayLike<number>): { share: number; stress: number; kind: LoadResult['kind'] } => {
    const t = [0, 1, 2, 3, 4, 5].map((i) => {
      let x = 0
      for (let j = 0; j < 6; j++) x += D[i * 6 + j] * e[j]
      return x * E
    })
    const mises = Math.sqrt(((t[0] - t[1]) ** 2 + (t[1] - t[2]) ** 2 + (t[2] - t[0]) ** 2) / 2 + 3 * (t[3] ** 2 + t[4] ** 2 + t[5] ** 2))
    let [share, stress, kind]: [number, number, LoadResult['kind']] = [mises / strength, mises, t[0] + t[1] + t[2] >= 0 ? 'pull' : 'press']
    if (up && m.across < 1) {
      // Layers come apart when pulled or slid against each other
      const v = new Vector3(t[0] * up.x + t[3] * up.y + t[5] * up.z, t[3] * up.x + t[1] * up.y + t[4] * up.z, t[5] * up.x + t[4] * up.y + t[2] * up.z)
      const across = v.dot(up)
      const along = v.addScaledVector(up, -across).length()
      const s2 = Math.sqrt(Math.max(0, across) ** 2 + 3 * along ** 2)
      if (s2 / (strength * m.across) > share) [share, stress, kind] = [s2 / (strength * m.across), s2, 'layers']
    }
    return { share, stress, kind }
  }

  // The surface, fine enough to show the values
  let edge = Math.max(1.5 * h, Math.sqrt(meshArea(part) / (0.8 * POINTS)))
  const old = part.positions.length / 3
  let fine = refine(old, part.positions, part.indices, edge)
  while (old + fine.pairs.length / 2 > Math.max(POINTS, old * 1.3)) {
    edge *= 1.25
    fine = refine(old, part.positions, part.indices, edge)
  }
  const pos = spread(part.positions, 3, fine.pairs)
  const points = pos.length / 3
  const share = new Float64Array(points)
  const move = new Int16Array(points * 3)
  const area = new Uint8Array(points)
  const near = nearness([...s.fixed, ...pressed], h * 1.1)
  const grid = new Map<number, number>()
  const code = (x: number, y: number, z: number): number => x + 4096 * (y + 4096 * z)
  for (let e = 0; e < count; e++) grid.set(code(cubes.at[e * 3], cubes.at[e * 3 + 1], cubes.at[e * 3 + 2]), e)
  const fixedNear = nearness(s.fixed, edge * 0.75)
  const pressedNear = nearness(pressed, edge * 0.75)
  let best = { share: 0, stress: 0, kind: 'pull' as LoadResult['kind'], at: [0, 0, 0] as Vec3 }
  let edgeBest = best
  const p = new Vector3()
  const known = new Map<string, number>()
  for (let i = 0; i < points; i++) {
    p.fromArray(pos, i * 3)
    const name = p.toArray().map((x) => Math.round(x * 1000)).join()
    const twin = known.get(name)
    if (twin !== undefined) {
      share[i] = share[twin]
      area[i] = area[twin]
      for (let a = 0; a < 3; a++) move[i * 3 + a] = move[twin * 3 + a]
      continue
    }
    known.set(name, i)
    const e = where(p)
    if (e < 0) continue
    const g = weights(p, min, h, cubes.at, e)
    for (let a = 0; a < 3; a++) move[i * 3 + a] = Math.round((32767 * g.reduce((x, w, k) => x + w * u[solver.conn[e * 8 + k] * 3 + a], 0)) / (bend || 1))
    const j = judge(fit(p, min, h, cubes, grid, code, strain))
    share[i] = j.share
    area[i] = fixedNear(p) ? 1 : pressedNear(p) ? 2 : 0
    const here = { ...j, at: p.toArray() as Vec3 }
    // Right at the edge of a support or load the values are those of the assumption, not of the part
    if (near(p)) edgeBest = j.share > edgeBest.share ? here : edgeBest
    else if (j.share > best.share) best = here
  }
  if (!best.share) best = edgeBest
  const top = Math.max(best.share, 1e-9)
  const notes: LoadNote[] = []
  if (s.thin) notes.push('thin')
  if (bend > size * 0.08) notes.push('large')
  if (residual > 1e-3) notes.push('rough')
  return {
    prepared: s,
    values: {
      result: { peak: top, at: best.at, kind: best.kind, stress: best.stress, strength: best.kind === 'layers' ? strength * m.across : strength, bend, cubes: count, cube: h, notes, edge, points },
      // More than the peak occurs only next to supports and loads: shown as the peak
      share: Uint16Array.from(share, (x) => Math.round(65535 * Math.min(1, x / top))),
      move,
      area
    }
  }
}

/** Whether a point is near one of the spots */
function nearness(list: Spot[], r: number): (p: Vector3) => boolean {
  const cells = new Map<string, Vector3[]>()
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`
  for (const { p } of list) {
    const k = key(Math.floor(p.x / r), Math.floor(p.y / r), Math.floor(p.z / r))
    const l = cells.get(k)
    if (l) l.push(p)
    else cells.set(k, [p])
  }
  return (p) => {
    const [x, y, z] = [p.x, p.y, p.z].map((v) => Math.floor(v / r))
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (cells.get(key(x + a, y + b, z + c))?.some((q) => q.distanceTo(p) < r)) return true
    return false
  }
}

/** Strain at a point of the surface: a plane through the values of the cubes around it, so bending goes on up to the skin */
function fit(p: Vector3, min: Vector3, h: number, cubes: Cubes, grid: Map<number, number>, code: (x: number, y: number, z: number) => number, strain: Float64Array): Float64Array {
  const g = [(p.x - min.x) / h, (p.y - min.y) / h, (p.z - min.z) / h]
  const c = g.map(Math.floor)
  const m = new Float64Array(16)
  const b = new Float64Array(24)
  for (let z = -2; z <= 2; z++)
    for (let y = -2; y <= 2; y++)
      for (let x = -2; x <= 2; x++) {
        const at = [c[0] + x, c[1] + y, c[2] + z]
        if (at.some((v, k) => v < 0 || v >= cubes.n[k])) continue
        const e = grid.get(code(at[0], at[1], at[2]))
        if (e === undefined) continue
        const d = [1, at[0] + 0.5 - g[0], at[1] + 0.5 - g[1], at[2] + 0.5 - g[2]]
        const r2 = d[1] ** 2 + d[2] ** 2 + d[3] ** 2
        if (r2 > 4.4) continue
        const w = cubes.rho[e] * Math.exp(-r2 / 2)
        for (let i = 0; i < 4; i++) {
          for (let j = 0; j < 4; j++) m[i * 4 + j] += w * d[i] * d[j]
          for (let k = 0; k < 6; k++) b[i * 6 + k] += w * d[i] * strain[e * 6 + k]
        }
      }
  // A little resistance against slopes, for places with only one layer of cubes
  for (let i = 1; i < 4; i++) m[i * 5] += 0.02 * m[0] + 1e-9
  for (let i = 0; i < 4; i++)
    for (let r = i + 1; r < 4; r++) {
      const f = m[r * 4 + i] / (m[i * 5] || 1)
      for (let j = i; j < 4; j++) m[r * 4 + j] -= f * m[i * 4 + j]
      for (let k = 0; k < 6; k++) b[r * 6 + k] -= f * b[i * 6 + k]
    }
  for (let i = 3; i >= 0; i--)
    for (let k = 0; k < 6; k++) {
      for (let j = i + 1; j < 4; j++) b[i * 6 + k] -= m[i * 4 + j] * b[j * 6 + k]
      b[i * 6 + k] /= m[i * 5] || 1
    }
  return b.subarray(0, 6)
}
