// Solves K·u = f on a grid of cubes: conjugate gradients with multigrid. The coarser grids come from the finer one by adding
// up its elements (Galerkin), so thin walls and holes keep their stiffness on them. No matrix of the whole part is ever built.
import { CORNERS, stiffness } from './element'

/** A part as cubes: only those with material have a number */
export interface Cubes {
  /** Cubes along x, y, z */
  n: [number, number, number]
  /** Position of each cube, three numbers */
  at: Int32Array
  /** Stiffness of each cube, 1 = full material */
  rho: Float64Array
}

interface Level {
  nodes: number
  cubes: number
  /** Eight node numbers per cube */
  conn: Int32Array
  /** One matrix per cube; the finest level shares one and scales it */
  own: Float32Array | null
  shared: Float64Array | null
  rho: Float64Array | null
  springs: Float64Array | null
  /** Inverse 3 × 3 blocks of the diagonal */
  inv: Float64Array
  top: number
  /** To the next finer level: up to eight coarse nodes per fine node with weights */
  from: Int32Array
  weight: Float64Array
  x: Float64Array
  b: Float64Array
  r: Float64Array
  d: Float64Array
  t: Float64Array
}

const CHILD = CORNERS.map((c) => {
  // Corner values of a small cube from those of the large one
  const t = new Float64Array(64)
  CORNERS.forEach((a, i) => CORNERS.forEach((b, j) => (t[i * 8 + j] = [0, 1, 2].reduce((w, k) => w * (b[k] ? (c[k] + a[k]) / 2 : 1 - (c[k] + a[k]) / 2), 1))))
  return t
})

/** Adds Tᵀ·K·T·f */
function lift(t: Float64Array, k: ArrayLike<number>, from: number, f: number, out: Float32Array | Float64Array, to: number): void {
  const m = new Float64Array(576)
  for (let i = 0; i < 24; i++)
    for (let b = 0; b < 8; b++)
      for (let c = 0; c < 3; c++) {
        const v = k[from + i * 24 + b * 3 + c] * f
        if (v) for (let j = 0; j < 8; j++) m[i * 24 + j * 3 + c] += v * t[b * 8 + j]
      }
  for (let a = 0; a < 8; a++)
    for (let i = 0; i < 8; i++) {
      const w = t[a * 8 + i]
      if (w) for (let c = 0; c < 3; c++) for (let j = 0; j < 24; j++) out[to + (i * 3 + c) * 24 + j] += w * m[(a * 3 + c) * 24 + j]
    }
}

function multiply(l: Level, x: Float64Array, y: Float64Array): void {
  y.fill(0)
  const u = new Float64Array(24)
  const { conn, own, shared, rho, springs } = l
  for (let e = 0; e < l.cubes; e++) {
    const c = e * 8
    for (let i = 0; i < 8; i++) {
      const n = conn[c + i] * 3
      u[i * 3] = x[n]
      u[i * 3 + 1] = x[n + 1]
      u[i * 3 + 2] = x[n + 2]
    }
    const k: Float32Array | Float64Array = own ?? shared!
    const f = rho ? rho[e] : 1
    let o = own ? e * 576 : 0
    for (let i = 0; i < 8; i++) {
      const n = conn[c + i] * 3
      for (let a = 0; a < 3; a++, o += 24) {
        let s = 0
        for (let j = 0; j < 24; j += 4) s += k[o + j] * u[j] + k[o + j + 1] * u[j + 1] + k[o + j + 2] * u[j + 2] + k[o + j + 3] * u[j + 3]
        y[n + a] += s * f
      }
    }
  }
  if (springs)
    for (let n = 0; n < l.nodes; n++)
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) y[n * 3 + a] += springs[n * 9 + a * 3 + b] * x[n * 3 + b]
}

function invert3(m: Float64Array, o: number): void {
  const [a, b, c, d, e, f, g, h, i] = m.subarray(o, o + 9)
  const [A, B, C] = [e * i - f * h, f * g - d * i, d * h - e * g]
  const det = a * A + b * B + c * C
  const v = [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d]
  for (let k = 0; k < 9; k++) m[o + k] = det > 0 ? v[k] / det : 0
}

function finish(l: Omit<Level, 'inv' | 'top' | 'x' | 'b' | 'r' | 'd' | 't'>): Level {
  const inv = new Float64Array(l.nodes * 9)
  for (let e = 0; e < l.cubes; e++)
    for (let i = 0; i < 8; i++) {
      const n = l.conn[e * 8 + i] * 9
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) inv[n + a * 3 + b] += l.own ? l.own[e * 576 + (i * 3 + a) * 24 + i * 3 + b] : l.shared![(i * 3 + a) * 24 + i * 3 + b] * l.rho![e]
    }
  if (l.springs) for (let i = 0; i < inv.length; i++) inv[i] += l.springs[i]
  for (let n = 0; n < l.nodes; n++) invert3(inv, n * 9)
  const v = (): Float64Array => new Float64Array(l.nodes * 3)
  const out: Level = { ...l, inv, top: 1, x: v(), b: v(), r: v(), d: v(), t: v() }
  // Largest eigenvalue of the smoothed matrix, for the steps of the smoother
  for (let i = 0; i < out.x.length; i++) out.x[i] = Math.sin(i * 12.9898) // the same in every run
  for (let k = 0; k < 12; k++) {
    multiply(out, out.x, out.t)
    block(out, out.t, out.x)
    out.top = Math.sqrt(dot(out.x, out.x))
    for (let i = 0; i < out.x.length; i++) out.x[i] /= out.top || 1
  }
  return out
}

function block(l: Level, r: Float64Array, z: Float64Array): void {
  const { inv } = l
  for (let n = 0, o = 0; n < l.nodes * 3; n += 3, o += 9) {
    const [a, b, c] = [r[n], r[n + 1], r[n + 2]]
    z[n] = inv[o] * a + inv[o + 1] * b + inv[o + 2] * c
    z[n + 1] = inv[o + 3] * a + inv[o + 4] * b + inv[o + 5] * c
    z[n + 2] = inv[o + 6] * a + inv[o + 7] * b + inv[o + 8] * c
  }
}

const dot = (a: Float64Array, b: Float64Array): number => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/** Chebyshev smoother: x = x + polynomial(M⁻¹K)·(b − K·x) */
function smooth(l: Level, fresh: boolean): void {
  const hi = l.top * 1.15
  const lo = hi / 12
  const [mid, half] = [(hi + lo) / 2, (hi - lo) / 2]
  let rho = half / mid
  const { x, b, r, d, t } = l
  if (fresh) r.set(b)
  else {
    multiply(l, x, r)
    for (let i = 0; i < r.length; i++) r[i] = b[i] - r[i]
  }
  block(l, r, d)
  for (let i = 0; i < d.length; i++) d[i] /= mid
  for (let i = 0; i < x.length; i++) x[i] = (fresh ? 0 : x[i]) + d[i]
  for (let k = 0; k < 2; k++) {
    multiply(l, d, t)
    for (let i = 0; i < r.length; i++) r[i] -= t[i]
    block(l, r, t)
    const next = 1 / ((2 * mid) / half - rho)
    for (let i = 0; i < d.length; i++) {
      d[i] = next * rho * d[i] + ((2 * next) / half) * t[i]
      x[i] += d[i]
    }
    rho = next
  }
}

export class Solver {
  private readonly levels: Level[] = []
  private readonly chol: Float64Array
  /** Numbers of the corners of each cube */
  get conn(): Int32Array {
    return this.levels[0].conn
  }
  get nodes(): number {
    return this.levels[0].nodes
  }

  /** springs: 3 × 3 per node, holds the part; made after the nodes are numbered */
  constructor(cubes: Cubes, nu: number, springs: (nodes: number, conn: Int32Array) => Float64Array) {
    const number = (c: { n: readonly number[]; at: Int32Array }): { conn: Int32Array; nodes: number; where: Int32Array; id: Int32Array } => {
      const [nx, ny, nz] = c.n.map((x) => x + 1)
      const id = new Int32Array(nx * ny * nz).fill(-1)
      const conn = new Int32Array((c.at.length / 3) * 8)
      const where: number[] = []
      for (let e = 0; e < c.at.length / 3; e++)
        for (let i = 0; i < 8; i++) {
          const p = [0, 1, 2].map((k) => c.at[e * 3 + k] + CORNERS[i][k])
          const o = p[0] + nx * (p[1] + ny * p[2])
          if (id[o] < 0) {
            id[o] = where.length / 3
            where.push(...p)
          }
          conn[e * 8 + i] = id[o]
        }
      return { conn, nodes: where.length / 3, where: Int32Array.from(where), id }
    }
    let grid: { n: [number, number, number]; at: Int32Array } = cubes
    let num = number(grid)
    const k0 = stiffness(nu)
    let l = finish({ nodes: num.nodes, cubes: cubes.at.length / 3, conn: num.conn, own: null, shared: k0, rho: cubes.rho, springs: springs(num.nodes, num.conn), from: new Int32Array(0), weight: new Float64Array(0) })
    this.levels.push(l)
    const first = CHILD.map((t) => {
      const m = new Float64Array(576)
      lift(t, k0, 0, 1, m, 0)
      return m
    })
    while (l.nodes > 220 && Math.max(...grid.n) > 2) {
      const n = grid.n.map((x) => Math.ceil(x / 2)) as [number, number, number]
      const parent = new Int32Array(n[0] * n[1] * n[2]).fill(-1)
      const at: number[] = []
      const up = new Int32Array(l.cubes)
      const child = new Uint8Array(l.cubes)
      for (let e = 0; e < l.cubes; e++) {
        const p = [grid.at[e * 3], grid.at[e * 3 + 1], grid.at[e * 3 + 2]]
        const o = (p[0] >> 1) + n[0] * ((p[1] >> 1) + n[1] * (p[2] >> 1))
        if (parent[o] < 0) {
          parent[o] = at.length / 3
          at.push(p[0] >> 1, p[1] >> 1, p[2] >> 1)
        }
        up[e] = parent[o]
        child[e] = (p[0] & 1) | ((p[1] & 1) << 1) | ((p[2] & 1) << 2)
      }
      const own = new Float32Array((at.length / 3) * 576)
      const sprung = new Uint8Array(l.nodes)
      const extra = new Float64Array(576)
      for (let e = 0; e < l.cubes; e++) {
        const to = up[e] * 576
        if (l.own) lift(CHILD[child[e]], l.own, e * 576, 1, own, to)
        else for (let i = 0, m = first[child[e]], f = l.rho![e]; i < 576; i++) own[to + i] += m[i] * f
        if (!l.springs) continue
        // Each spring goes up with one of the cubes at its node
        let any = false
        extra.fill(0)
        for (let i = 0; i < 8; i++) {
          const node = l.conn[e * 8 + i]
          if (sprung[node]) continue
          sprung[node] = 1
          for (let a = 0; a < 3; a++)
            for (let b = 0; b < 3; b++) {
              const v = l.springs[node * 9 + a * 3 + b]
              if (v) any = true
              extra[(i * 3 + a) * 24 + i * 3 + b] = v
            }
        }
        if (any) lift(CHILD[child[e]], extra, 0, 1, own, to)
      }
      grid = { n, at: Int32Array.from(at) }
      const fine = num
      num = number(grid)
      const from = new Int32Array(fine.nodes * 8).fill(-1)
      const weight = new Float64Array(fine.nodes * 8)
      const [nx, ny] = [n[0] + 1, n[1] + 1]
      for (let f = 0; f < fine.nodes; f++)
        for (let i = 0, m = 0; i < 8; i++) {
          const p = [0, 1, 2].map((k) => fine.where[f * 3 + k])
          // Even nodes lie on a coarse one, odd ones in the middle of two
          if (CORNERS[i].some((c, k) => c && !(p[k] & 1))) continue
          const w = p.reduce((s, x) => s * (x & 1 ? 0.5 : 1), 1)
          const id = num.id[(p[0] >> 1) + CORNERS[i][0] + nx * ((p[1] >> 1) + CORNERS[i][1] + ny * ((p[2] >> 1) + CORNERS[i][2]))]
          if (id < 0) continue
          from[f * 8 + m] = id
          weight[f * 8 + m++] = w
        }
      l = finish({ nodes: num.nodes, cubes: at.length / 3, conn: num.conn, own, shared: null, rho: null, springs: null, from, weight })
      this.levels.push(l)
    }
    this.chol = this.factor(l)
  }

  /** The coarsest grid is solved directly */
  private factor(l: Level): Float64Array {
    const n = l.nodes * 3
    const m = new Float64Array(n * n)
    for (let e = 0; e < l.cubes; e++)
      for (let i = 0; i < 24; i++)
        for (let j = 0; j < 24; j++) m[(l.conn[e * 8 + ((i / 3) | 0)] * 3 + (i % 3)) * n + l.conn[e * 8 + ((j / 3) | 0)] * 3 + (j % 3)] += l.own ? l.own[e * 576 + i * 24 + j] : l.shared![i * 24 + j] * l.rho![e]
    if (l.springs) for (let k = 0; k < l.nodes; k++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) m[(k * 3 + a) * n + k * 3 + b] += l.springs[k * 9 + a * 3 + b]
    let most = 0
    for (let i = 0; i < n; i++) most = Math.max(most, m[i * n + i])
    for (let i = 0; i < n; i++)
      for (let j = 0; j <= i; j++) {
        let s = m[i * n + j]
        for (let k = 0; k < j; k++) s -= m[i * n + k] * m[j * n + k]
        m[i * n + j] = i === j ? Math.sqrt(Math.max(s, most * 1e-9)) : s / m[j * n + j]
      }
    return m
  }

  private cycle(i: number): void {
    const l = this.levels[i]
    if (i === this.levels.length - 1) {
      const n = l.nodes * 3
      const { x, b } = l
      const m = this.chol
      for (let r = 0; r < n; r++) {
        let s = b[r]
        for (let k = 0; k < r; k++) s -= m[r * n + k] * x[k]
        x[r] = s / m[r * n + r]
      }
      for (let r = n - 1; r >= 0; r--) {
        let s = x[r]
        for (let k = r + 1; k < n; k++) s -= m[k * n + r] * x[k]
        x[r] = s / m[r * n + r]
      }
      return
    }
    smooth(l, true)
    multiply(l, l.x, l.t)
    const c = this.levels[i + 1]
    c.b.fill(0)
    for (let f = 0; f < l.nodes; f++)
      for (let k = f * 8; k < f * 8 + 8 && c.from[k] >= 0; k++) for (let a = 0; a < 3; a++) c.b[c.from[k] * 3 + a] += c.weight[k] * (l.b[f * 3 + a] - l.t[f * 3 + a])
    this.cycle(i + 1)
    for (let f = 0; f < l.nodes; f++)
      for (let k = f * 8; k < f * 8 + 8 && c.from[k] >= 0; k++) for (let a = 0; a < 3; a++) l.x[f * 3 + a] += c.weight[k] * c.x[c.from[k] * 3 + a]
    smooth(l, false)
  }

  /** Displacements for a load; residual relative to the load. Stops at the time (performance.now) at the latest. */
  solve(f: Float64Array, until = Infinity, exact = 1e-4): { u: Float64Array; rounds: number; residual: number } {
    const l = this.levels[0]
    const u = new Float64Array(f.length)
    const r = f.slice()
    const p = new Float64Array(f.length)
    const q = new Float64Array(f.length)
    const size = Math.sqrt(dot(f, f)) || 1
    let [old, residual, rounds] = [0, 1, 0]
    for (; rounds < 300 && residual > exact && performance.now() < until; rounds++) {
      l.b.set(r)
      this.cycle(0)
      const z = l.x
      const rz = dot(r, z)
      const beta = rounds ? rz / old : 0
      for (let i = 0; i < p.length; i++) p[i] = z[i] + beta * p[i]
      multiply(l, p, q)
      const alpha = rz / dot(p, q)
      for (let i = 0; i < u.length; i++) {
        u[i] += alpha * p[i]
        r[i] -= alpha * q[i]
      }
      old = rz
      residual = Math.sqrt(dot(r, r)) / size
    }
    return { u, rounds, residual }
  }
}
