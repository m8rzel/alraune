// Areas of load tests on a part that was built again with other sizes. Such a part has the same faces and holes in the same order,
// only elsewhere: an area on the shelf goes with the shelf, one around a screw with its hole.
import type { MeshPart, ModelCircle, Vec3 } from './model3d'
import type { LoadArea } from './model-load'

export interface Shape {
  part: MeshPart
  circles: ModelCircle[]
}

/** Places of the flat faces across each axis, in ascending order */
export function levels(p: MeshPart): [number[], number[], number[]] {
  const out: [number[], number[], number[]] = [[], [], []]
  for (let i = 0; i < p.indices.length; i += 3)
    for (const k of [0, 1, 2]) {
      const [a, b, c] = [p.indices[i], p.indices[i + 1], p.indices[i + 2]]
      const x = p.positions[a * 3 + k]
      const [u, v] = [(k + 1) % 3, (k + 2) % 3]
      // The narrow strips of a cylinder almost look like flat faces, but their normals lean a little
      if (![a, b, c].every((i) => !p.normals[i * 3 + u] && !p.normals[i * 3 + v] && Math.abs(p.positions[i * 3 + k] - x) < 1e-3)) continue
      const at = (i: number, j: number): number => p.positions[i * 3 + j]
      if (Math.abs((at(b, u) - at(a, u)) * (at(c, v) - at(a, v)) - (at(b, v) - at(a, v)) * (at(c, u) - at(a, u))) < 1e-3) continue
      if (!out[k].some((y) => Math.abs(y - x) < 0.02)) out[k].push(x)
    }
  for (const l of out) l.sort((a, b) => a - b)
  return out
}

const ends = (p: MeshPart, k: number): [number, number] => {
  let [lo, hi] = [Infinity, -Infinity]
  for (let i = k; i < p.positions.length; i += 3) [lo, hi] = [Math.min(lo, p.positions[i]), Math.max(hi, p.positions[i])]
  return [lo, hi]
}

/** From one row of places to the other: those in it exactly, those between in proportion, those outside at the same distance */
function along(from: number[], to: number[], x: number): number {
  const n = from.length
  if (x <= from[0]) return to[0] + x - from[0]
  if (x >= from[n - 1]) return to[n - 1] + x - from[n - 1]
  const i = from.findIndex((y) => y > x)
  const [a, b, c, d] = [from[i - 1], from[i], to[i - 1], to[i]]
  // Close to a face the distance counts, otherwise a thin area could miss it
  const near = Math.min(3, (b - a) / 4, (d - c) / 4)
  if (x - a <= near) return c + x - a
  if (b - x <= near) return d + x - b
  return c + near + ((x - a - near) / (b - a - 2 * near)) * (d - c - 2 * near)
}

export function areaMover(from: Shape, to: Shape): (a: LoadArea) => LoadArea {
  const [f, g] = [levels(from.part), levels(to.part)]
  const rows = [0, 1, 2].map((k): [number[], number[]] => (f[k].length > 1 && f[k].length === g[k].length ? [f[k], g[k]] : [ends(from.part, k), ends(to.part, k)]))
  const map = (p: Vec3): Vec3 => p.map((x, k) => along(rows[k][0], rows[k][1], x)) as Vec3
  const same = from.circles.length === to.circles.length
  /** Movement of the hole closest to a point, if one lies within the distance */
  const withHole = (p: Vec3, r: number): Vec3 | null => {
    if (!same) return null
    let [best, least] = [-1, r]
    from.circles.forEach((c, i) => {
      const d = Math.hypot(c.c[0] - p[0], c.c[1] - p[1], c.c[2] - p[2])
      if (d < least) [best, least] = [i, d]
    })
    if (best < 0) return null
    const [a, b] = [from.circles[best].c, to.circles[best].c]
    return [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  }
  const shifted = (p: Vec3, d: Vec3): Vec3 => [p[0] + d[0], p[1] + d[1], p[2] + d[2]]
  return (a) => {
    if ('at' in a) {
      const d = withHole(a.at, a.radius)
      return { ...a, at: d ? shifted(a.at, d) : map(a.at) }
    }
    // A small box around a single hole goes with it as well
    const mid = a.min.map((x, k) => (x + a.max[k]) / 2) as Vec3
    const wide = a.max.map((x, k) => x - a.min[k])
    const size = Math.max(...[0, 1, 2].map((k) => ends(from.part, k)[1] - ends(from.part, k)[0]))
    const d = Math.max(...wide) < size * 0.2 ? withHole(mid, Math.max(...wide) / 2) : null
    return d ? { ...a, min: shifted(a.min, d), max: shifted(a.max, d) } : { ...a, min: map(a.min), max: map(a.max) }
  }
}
