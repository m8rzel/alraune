// Signed distances for the physics of "Try it": simple bodies exactly, finished parts as a grid. Pure functions, all in mm.
import { Quaternion, Vector3 } from 'three'

/** A simple body; at/turn place it inside its object. Cylinder, capsule and torus stand along z. */
export type Primitive = { at?: [number, number, number]; turn?: [number, number, number, number] } & (
  | { type: 'box'; size: [number, number, number]; round?: number }
  | { type: 'sphere'; r: number }
  | { type: 'cylinder'; r: number; h: number }
  | { type: 'capsule'; r: number; h: number }
  | { type: 'torus'; r: number; tube: number }
)

export interface Field {
  /** Distance to the surface (negative inside) */
  distance(p: Vector3): number
  /** Half extents around center: outside of it nothing is closer than the distance to this box */
  min: Vector3
  max: Vector3
  /** Width of the grid, if it is one */
  step?: number
}

const q = new Quaternion()
const v = new Vector3()

function primitiveDistance(s: Primitive, p: Vector3): number {
  v.copy(p)
  if (s.at) v.set(v.x - s.at[0], v.y - s.at[1], v.z - s.at[2])
  if (s.turn) v.applyQuaternion(q.set(-s.turn[0], -s.turn[1], -s.turn[2], s.turn[3]))
  const { x, y, z } = v
  switch (s.type) {
    case 'sphere':
      return Math.hypot(x, y, z) - s.r
    case 'capsule':
      return Math.hypot(x, y, z - Math.max(-s.h / 2, Math.min(s.h / 2, z))) - s.r
    case 'torus':
      return Math.hypot(Math.hypot(x, y) - s.r, z) - s.tube
    case 'cylinder': {
      const a = Math.hypot(x, y) - s.r
      const b = Math.abs(z) - s.h / 2
      return Math.min(Math.max(a, b), 0) + Math.hypot(Math.max(a, 0), Math.max(b, 0))
    }
    case 'box': {
      const r = s.round ?? 0
      const a = Math.abs(x) - s.size[0] / 2 + r
      const b = Math.abs(y) - s.size[1] / 2 + r
      const c = Math.abs(z) - s.size[2] / 2 + r
      return Math.min(Math.max(a, b, c), 0) + Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) - r
    }
  }
}

function halfExtent(s: Primitive): Vector3 {
  switch (s.type) {
    case 'sphere':
      return new Vector3(s.r, s.r, s.r)
    case 'capsule':
      return new Vector3(s.r, s.r, s.h / 2 + s.r)
    case 'cylinder':
      return new Vector3(s.r, s.r, s.h / 2)
    case 'torus':
      return new Vector3(s.r + s.tube, s.r + s.tube, s.tube)
    case 'box':
      return new Vector3(...s.size).multiplyScalar(0.5)
  }
}

/** Point on the primitive in the coordinates of its object */
function place(s: Primitive, x: number, y: number, z: number): Vector3 {
  const p = new Vector3(x, y, z)
  if (s.turn) p.applyQuaternion(new Quaternion(...s.turn))
  if (s.at) p.add(new Vector3(...s.at))
  return p
}

export function primitivesField(list: Primitive[]): Field {
  const min = new Vector3(Infinity, Infinity, Infinity)
  const max = min.clone().negate()
  for (const s of list) {
    const h = halfExtent(s)
    for (let i = 0; i < 8; i++) {
      const c = place(s, i & 1 ? h.x : -h.x, i & 2 ? h.y : -h.y, i & 4 ? h.z : -h.z)
      min.min(c)
      max.max(c)
    }
  }
  return {
    min,
    max,
    distance: (p) => {
      let d = Infinity
      for (const s of list) d = Math.min(d, primitiveDistance(s, p))
      return d
    }
  }
}

/** Points on the surface, about `gap` apart; those inside a neighbour are left out */
export function primitivesPoints(list: Primitive[], gap: number): Vector3[] {
  const out: Vector3[] = []
  const ring = (r: number, min = 6): number => Math.max(min, Math.min(40, Math.ceil((2 * Math.PI * r) / gap)))
  for (const s of list) {
    const add = (x: number, y: number, z: number): number => out.push(place(s, x, y, z))
    if (s.type === 'box') {
      const n = s.size.map((x) => Math.max(1, Math.min(12, Math.ceil(x / gap))))
      const r = (s.round ?? 0) * (1 - Math.SQRT1_2)
      const at = (k: number, i: number, inner: boolean): number => (inner ? s.size[k] - 2 * r : s.size[k]) * (i / n[k] - 0.5)
      for (let i = 0; i <= n[0]; i++)
        for (let j = 0; j <= n[1]; j++)
          for (let k = 0; k <= n[2]; k++) {
            const rim = [i === 0 || i === n[0], j === 0 || j === n[1], k === 0 || k === n[2]]
            const c = rim.filter(Boolean).length
            // Rounded edges: the point lies on the rounding, not on the sharp corner
            if (c) add(at(0, i, c > 1), at(1, j, c > 1), at(2, k, c > 1))
          }
    } else if (s.type === 'torus') {
      const a = ring(s.r, 12)
      const b = ring(s.tube)
      for (let i = 0; i < a; i++)
        for (let j = 0; j < b; j++) {
          const [u, w] = [(i / a) * 2 * Math.PI, (j / b) * 2 * Math.PI]
          const r = s.r + s.tube * Math.cos(w)
          add(r * Math.cos(u), r * Math.sin(u), s.tube * Math.sin(w))
        }
    } else {
      const n = ring(s.r, 8)
      if (s.type === 'cylinder' || s.type === 'capsule') {
        const m = Math.max(1, Math.min(16, Math.ceil(s.h / gap)))
        for (let k = 0; k <= m; k++) for (let i = 0; i < n; i++) add(s.r * Math.cos((i / n) * 2 * Math.PI), s.r * Math.sin((i / n) * 2 * Math.PI), s.h * (k / m - 0.5))
      }
      if (s.type === 'cylinder')
        for (let r = s.r - gap; r > 0; r -= gap) for (let i = 0, c = ring(r); i < c; i++) for (const z of [-s.h / 2, s.h / 2]) add(r * Math.cos((i / c) * 2 * Math.PI), r * Math.sin((i / c) * 2 * Math.PI), z)
      if (s.type === 'cylinder') for (const z of [-s.h / 2, s.h / 2]) add(0, 0, z)
      if (s.type === 'sphere' || s.type === 'capsule') {
        const h = s.type === 'capsule' ? s.h / 2 : 0
        const rows = Math.max(3, Math.min(10, Math.ceil((Math.PI * s.r) / gap / 2)))
        for (let k = 0; k <= rows; k++) {
          const w = (k / rows) * (Math.PI / 2)
          const c = k === rows ? 1 : ring(s.r * Math.cos(w))
          for (let i = 0; i < c; i++)
            for (const up of k === 0 && !h ? [1] : [1, -1]) add(s.r * Math.cos(w) * Math.cos((i / c) * 2 * Math.PI), s.r * Math.cos(w) * Math.sin((i / c) * 2 * Math.PI), up * (h + s.r * Math.sin(w)))
        }
      }
    }
  }
  if (list.length < 2) return out
  const f = primitivesField(list)
  return out.filter((p) => f.distance(p) > -0.05 * gap)
}

const ab = new Vector3()
const ac = new Vector3()
const ap = new Vector3()
/** Squared distance of p to the triangle a b c (Ericson, Real-Time Collision Detection, 5.1.5) */
function triangleDistance2(p: Vector3, a: Vector3, b: Vector3, c: Vector3): number {
  ab.subVectors(b, a)
  ac.subVectors(c, a)
  ap.subVectors(p, a)
  const d1 = ab.dot(ap)
  const d2 = ac.dot(ap)
  if (d1 <= 0 && d2 <= 0) return ap.lengthSq()
  const d3 = d1 - ab.lengthSq()
  const d4 = d2 - ab.dot(ac)
  if (d3 >= 0 && d4 <= d3) return p.distanceToSquared(b)
  const d5 = d1 - ab.dot(ac)
  const d6 = d2 - ac.lengthSq()
  if (d6 >= 0 && d5 <= d6) return p.distanceToSquared(c)
  let s: number
  let t: number
  const vc = d1 * d4 - d3 * d2
  const vb = d5 * d2 - d1 * d6
  const va = d3 * d6 - d5 * d4
  if (vc <= 0 && d1 >= 0 && d3 <= 0) [s, t] = [d1 / (d1 - d3), 0]
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) [s, t] = [0, d2 / (d2 - d6)]
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + d5 - d6)
    ;[s, t] = [1 - w, w]
  } else {
    const m = 1 / (va + vb + vc)
    ;[s, t] = [vb * m, vc * m]
  }
  return (ap.x - ab.x * s - ac.x * t) ** 2 + (ap.y - ab.y * s - ac.y * t) ** 2 + (ap.z - ab.z * s - ac.z * t) ** 2
}

/**
 * Distance grid of a closed mesh. Exact near the surface, further away carried on from cell to cell (good enough: only the
 * neighbourhood of the surface matters for contacts). Inside or outside: majority of three rays along the axes.
 */
export function meshField(positions: ArrayLike<number>, indices: ArrayLike<number>, cells = 64, finest = 1.2e6): Field {
  const min = new Vector3(Infinity, Infinity, Infinity)
  const max = min.clone().negate()
  for (let i = 0; i < positions.length; i += 3) {
    v.set(positions[i], positions[i + 1], positions[i + 2])
    min.min(v)
    max.max(v)
  }
  const box = { min: min.clone(), max: max.clone() }
  const size = max.clone().sub(min)
  const step = Math.max(size.x, size.y, size.z, 1e-3) / cells
  min.addScalar(-3 * step)
  const n = [0, 1, 2].map((k) => Math.ceil(size.getComponent(k) / step) + 7)
  const [nx, ny, nz] = n
  const at = (i: number, j: number, k: number): number => i + nx * (j + ny * k)
  const d = new Float32Array(nx * ny * nz).fill(Infinity)
  const votes = new Uint8Array(d.length)
  const cross: Map<number, number[]>[] = [new Map(), new Map(), new Map()]
  const t = [new Vector3(), new Vector3(), new Vector3()]
  const p = new Vector3()
  for (let f = 0; f < indices.length; f += 3) {
    for (let m = 0; m < 3; m++) {
      const i = indices[f + m] * 3
      t[m].set(positions[i], positions[i + 1], positions[i + 2])
    }
    const lo = [0, 1, 2].map((k) => Math.min(t[0].getComponent(k), t[1].getComponent(k), t[2].getComponent(k)))
    const hi = [0, 1, 2].map((k) => Math.max(t[0].getComponent(k), t[1].getComponent(k), t[2].getComponent(k)))
    const from = lo.map((x, k) => Math.max(0, Math.floor((x - min.getComponent(k)) / step) - 1))
    const to = hi.map((x, k) => Math.min(n[k] - 1, Math.ceil((x - min.getComponent(k)) / step) + 1))
    for (let k = from[2]; k <= to[2]; k++)
      for (let j = from[1]; j <= to[1]; j++)
        for (let i = from[0]; i <= to[0]; i++) {
          p.set(min.x + i * step, min.y + j * step, min.z + k * step)
          const c = at(i, j, k)
          const e = triangleDistance2(p, t[0], t[1], t[2])
          if (e < d[c]) d[c] = e
        }
    // Where does a grid line along each axis pass through this triangle? The tiny offset avoids hitting edges exactly.
    for (let axis = 0; axis < 3; axis++) {
      const [a, b] = [(axis + 1) % 3, (axis + 2) % 3]
      const [ax, ay, bx, by, cx, cy] = t.flatMap((w) => [w.getComponent(a), w.getComponent(b)])
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
      if (Math.abs(area) < 1e-12) continue
      for (let j = from[b]; j <= to[b]; j++)
        for (let i = from[a]; i <= to[a]; i++) {
          const x = min.getComponent(a) + (i + 1.37e-3) * step
          const y = min.getComponent(b) + (j + 2.11e-3) * step
          const u = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / area
          const w = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / area
          if (u < 0 || w < 0 || u + w > 1) continue
          const depth = t[0].getComponent(axis) * (1 - u - w) + t[1].getComponent(axis) * u + t[2].getComponent(axis) * w
          const key = i + n[a] * j
          const list = cross[axis].get(key)
          if (list) list.push(depth)
          else cross[axis].set(key, [depth])
        }
    }
  }
  // Walls thinner than the grid would let things through: then once more with a finer one. The thinnest tenth does not count,
  // that is where lines graze edges and roundings.
  const walls: number[] = []
  for (const lines of cross)
    for (const list of lines.values()) {
      list.sort((x, y) => x - y)
      for (let k = 1; k < list.length; k += 2) walls.push(list[k] - list[k - 1])
    }
  const thin = walls.sort((x, y) => x - y)[Math.floor(walls.length / 10)] ?? Infinity
  if (thin < 1.6 * step && finest > d.length) {
    const finer = Math.floor(cells * Math.min((1.6 * step) / Math.max(thin, 1e-3), Math.cbrt(finest / d.length)))
    if (finer > cells * 1.1) return meshField(positions, indices, finer, 0)
  }
  for (let axis = 0; axis < 3; axis++) {
    const [a, b] = [(axis + 1) % 3, (axis + 2) % 3]
    for (const [key, list] of cross[axis]) {
      const c = [0, 0, 0]
      c[a] = key % n[a]
      c[b] = Math.floor(key / n[a])
      for (let i = 0, k = 0; i < n[axis]; i++) {
        const x = min.getComponent(axis) + i * step
        while (k < list.length && list[k] < x) k++
        c[axis] = i
        if (k % 2) votes[at(c[0], c[1], c[2])]++
      }
    }
  }
  for (let i = 0; i < d.length; i++) d[i] = Math.sqrt(d[i])
  // Two passes over the grid carry the distance on to the cells further away
  for (const dir of [1, -1])
    for (let k0 = 0; k0 < nz; k0++)
      for (let j0 = 0; j0 < ny; j0++)
        for (let i0 = 0; i0 < nx; i0++) {
          const [i, j, k] = dir > 0 ? [i0, j0, k0] : [nx - 1 - i0, ny - 1 - j0, nz - 1 - k0]
          const c = at(i, j, k)
          for (let dk = 0; dk <= 1; dk++)
            for (let dj = dk ? -1 : 0; dj <= 1; dj++)
              for (let di = dk || dj ? -1 : 1; di <= 1; di++) {
                const [a, b, e] = [i - di * dir, j - dj * dir, k - dk * dir]
                if (a < 0 || b < 0 || e < 0 || a >= nx || b >= ny || e >= nz) continue
                const w = d[at(a, b, e)] + step * Math.sqrt(di * di + dj * dj + dk * dk)
                if (w < d[c]) d[c] = w
              }
        }
  for (let i = 0; i < d.length; i++) if (votes[i] >= 2) d[i] = -d[i]
  return {
    min: box.min,
    max: box.max,
    step,
    distance: (w) => {
      const x = (w.x - min.x) / step
      const y = (w.y - min.y) / step
      const z = (w.z - min.z) / step
      const cx = Math.max(0, Math.min(nx - 1.001, x))
      const cy = Math.max(0, Math.min(ny - 1.001, y))
      const cz = Math.max(0, Math.min(nz - 1.001, z))
      const [i, j, k] = [Math.floor(cx), Math.floor(cy), Math.floor(cz)]
      const [a, b, c] = [cx - i, cy - j, cz - k]
      const o = at(i, j, k)
      const [sy, sz] = [nx, nx * ny]
      const r =
        (1 - c) * ((1 - b) * ((1 - a) * d[o] + a * d[o + 1]) + b * ((1 - a) * d[o + sy] + a * d[o + sy + 1])) +
        c * ((1 - b) * ((1 - a) * d[o + sz] + a * d[o + sz + 1]) + b * ((1 - a) * d[o + sz + sy] + a * d[o + sz + sy + 1]))
      // Outside of the grid: at least as far as to the grid
      return r + step * Math.hypot(x - cx, y - cy, z - cz)
    }
  }
}

/** Volume (mm³), center of mass and inertia (per unit density) of a closed mesh, summed over tetrahedra to the origin */
export function meshMass(positions: ArrayLike<number>, indices: ArrayLike<number>): { volume: number; center: Vector3; inertia: number[] } {
  let volume = 0
  const c = new Vector3()
  // Second moments xx yy zz xy yz zx
  const m = [0, 0, 0, 0, 0, 0]
  for (let f = 0; f < indices.length; f += 3) {
    const [a, b, e] = [0, 1, 2].map((k) => new Vector3(positions[indices[f + k] * 3], positions[indices[f + k] * 3 + 1], positions[indices[f + k] * 3 + 2]))
    const w = a.dot(new Vector3().crossVectors(b, e)) / 6
    volume += w
    const s = a.clone().add(b).add(e)
    c.addScaledVector(s, w / 4)
    const pairs: [('x' | 'y' | 'z'), ('x' | 'y' | 'z')][] = [['x', 'x'], ['y', 'y'], ['z', 'z'], ['x', 'y'], ['y', 'z'], ['z', 'x']]
    pairs.forEach(([p, r], i) => (m[i] += (w / 20) * (a[p] * a[r] + b[p] * b[r] + e[p] * e[r] + s[p] * s[r])))
  }
  c.divideScalar(volume || 1)
  const x2 = m[0] - volume * c.x * c.x
  const y2 = m[1] - volume * c.y * c.y
  const z2 = m[2] - volume * c.z * c.z
  return { volume, center: c, inertia: [y2 + z2, x2 + z2, x2 + y2, -(m[3] - volume * c.x * c.y), -(m[4] - volume * c.y * c.z), -(m[5] - volume * c.z * c.x)] }
}

/** Volume of simple bodies (overlaps count twice) and the same values as meshMass */
export function primitivesMass(list: Primitive[]): { volume: number; center: Vector3; inertia: number[] } {
  const each = list.map((s) => {
    const h = halfExtent(s)
    let vol: number
    let [ix, iz]: [number, number] = [0, 0]
    let iy: number | null = null
    if (s.type === 'box') {
      vol = 8 * h.x * h.y * h.z
      ix = (h.y ** 2 + h.z ** 2) / 3
      iy = (h.x ** 2 + h.z ** 2) / 3
      iz = (h.x ** 2 + h.y ** 2) / 3
    } else if (s.type === 'sphere') {
      vol = (4 / 3) * Math.PI * s.r ** 3
      ix = iz = 0.4 * s.r ** 2
    } else if (s.type === 'torus') {
      vol = 2 * Math.PI ** 2 * s.r * s.tube ** 2
      iz = s.r ** 2 + 0.75 * s.tube ** 2
      ix = s.r ** 2 / 2 + 0.625 * s.tube ** 2
    } else {
      // A capsule counts as a cylinder of the same volume
      const l = s.type === 'capsule' ? s.h + (4 / 3) * s.r : s.h
      vol = Math.PI * s.r ** 2 * l
      ix = s.r ** 2 / 4 + l ** 2 / 12
      iz = s.r ** 2 / 2
    }
    return { vol, c: new Vector3(...(s.at ?? [0, 0, 0])), i: new Vector3(ix, iy ?? ix, iz), q: new Quaternion(...(s.turn ?? [0, 0, 0, 1])) }
  })
  const volume = each.reduce((a, e) => a + e.vol, 0)
  const center = new Vector3()
  for (const e of each) center.addScaledVector(e.c, e.vol / volume)
  const inertia = [0, 0, 0, 0, 0, 0]
  for (const e of each) {
    const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map((a) => a.applyQuaternion(e.q))
    const o = e.c.clone().sub(center)
    const pairs = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [2, 0]]
    pairs.forEach(([a, b], k) => {
      let sum = 0
      for (let m = 0; m < 3; m++) sum += e.i.getComponent(m) * axes[m].getComponent(a) * axes[m].getComponent(b)
      sum += (a === b ? o.lengthSq() : 0) - o.getComponent(a) * o.getComponent(b)
      inertia[k] += e.vol * sum
    })
  }
  return { volume, center, inertia }
}

/** Points on the surface of a mesh: corners first, then spread evenly; at most one per cell of size `gap` */
export function meshPoints(positions: ArrayLike<number>, indices: ArrayLike<number>, gap: number, limit = 6000): Vector3[] {
  const corner = (i: number): Vector3 => new Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])
  // The whole surface or a coarser grid, never a part of it: where points are missing, things pass through
  for (let g = gap; ; g *= 1.25) {
    const seen = new Set<string>()
    const out: Vector3[] = []
    const add = (p: Vector3, step: number): boolean => {
      const key = `${step === g ? '' : 'f'}${Math.round(p.x / step)},${Math.round(p.y / step)},${Math.round(p.z / step)}`
      if (!seen.has(key)) {
        seen.add(key)
        out.push(p)
      }
      return out.length <= limit
    }
    const fill = (): boolean => {
      for (let i = 0; i < positions.length / 3; i++) if (!add(corner(i), g)) return false
      // Edges close together, because they are what cuts into other things; faces a little wider, but closer than a phone is thick
      for (let f = 0; f < indices.length; f += 3) for (let k = 0; k < 3; k++) {
        const [a, b] = [corner(indices[f + k]), corner(indices[f + ((k + 1) % 3)])]
        const n = Math.ceil(a.distanceTo(b) / g)
        for (let i = 1; i < n; i++) if (!add(a.clone().lerp(b, i / n), g)) return false
      }
      const wide = g * 1.25
      for (let f = 0; f < indices.length; f += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => corner(indices[f + k]))
        const n = Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / wide)
        for (let i = 1; i < n; i++) for (let j = 1; j < n - i; j++) if (!add(a.clone().multiplyScalar(1 - (i + j) / n).addScaledVector(b, i / n).addScaledVector(c, j / n), wide)) return false
      }
      return true
    }
    if (fill() || g > gap * 1000) return out
  }
}
