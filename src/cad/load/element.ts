// The cube element of the load test: eight corners and inner bending modes (Wilson), so that even walls of two or three
// cubes bend as they should. Everything for edge length 1 and stiffness 1; a real cube has size × modulus times that.

/** Corners as x, y, z in 0 … 1, x fastest */
export const CORNERS = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, i >> 2] as const)

/** Stress from strain (xx, yy, zz, xy, yz, zx; shear as angles) for modulus 1 */
export function elasticity(nu: number): Float64Array {
  const f = 1 / ((1 + nu) * (1 - 2 * nu))
  const d = new Float64Array(36)
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) d[i * 6 + j] = f * (i === j ? 1 - nu : nu)
    d[(i + 3) * 7] = (f * (1 - 2 * nu)) / 2
  }
  return d
}

/** Rows of the strain matrix for one shape function with gradient g */
function fill(b: Float64Array, columns: number, at: number, g: readonly number[]): void {
  const [x, y, z] = g
  const put = (row: number, k: number, v: number): void => void (b[row * columns + at + k] = v)
  put(0, 0, x)
  put(1, 1, y)
  put(2, 2, z)
  put(3, 0, y)
  put(3, 1, x)
  put(4, 1, z)
  put(4, 2, y)
  put(5, 0, z)
  put(5, 2, x)
}

/** Strain (6) from the corner displacements (24) at a point of the cube */
export function strainAt(p: readonly number[]): Float64Array {
  const b = new Float64Array(6 * 24)
  CORNERS.forEach((c, i) => {
    const n = [0, 1, 2].map((k) => (c[k] ? p[k] : 1 - p[k]))
    const s = [0, 1, 2].map((k) => (c[k] ? 1 : -1))
    fill(b, 24, i * 3, [s[0] * n[1] * n[2], n[0] * s[1] * n[2], n[0] * n[1] * s[2]])
  })
  return b
}

/** Stiffness matrix 24 × 24 */
export function stiffness(nu: number): Float64Array {
  const d = elasticity(nu)
  const N = 33 // 24 corner displacements, 9 inner modes
  const k = new Float64Array(N * N)
  const g = Math.sqrt(1 / 12)
  for (let q = 0; q < 8; q++) {
    const p = CORNERS[q].map((c) => 0.5 + (c ? g : -g))
    const b = new Float64Array(6 * N)
    const s = strainAt(p)
    for (let r = 0; r < 6; r++) for (let c = 0; c < 24; c++) b[r * N + c] = s[r * 24 + c]
    // Bubbles 1 − ξ² along each axis
    for (let m = 0; m < 3; m++) fill(b, N, 24 + m * 3, [0, 1, 2].map((a) => (a === m ? -4 * (2 * p[m] - 1) : 0)))
    for (let i = 0; i < N; i++)
      for (let j = 0; j < N; j++) {
        let x = 0
        for (let r = 0; r < 6; r++) if (b[r * N + i]) for (let c = 0; c < 6; c++) x += b[r * N + i] * d[r * 6 + c] * b[c * N + j]
        k[i * N + j] += x / 8
      }
  }
  // The inner modes follow from the corners: eliminate them
  for (let e = N - 1; e >= 24; e--)
    for (let i = 0; i < e; i++) {
      const f = k[i * N + e] / k[e * N + e]
      if (f) for (let j = 0; j < e; j++) k[i * N + j] -= f * k[e * N + j]
    }
  const out = new Float64Array(576)
  for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) out[i * 24 + j] = k[i * N + j]
  return out
}
