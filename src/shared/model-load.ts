// Load tests of a 3D model: what holds the part, what pulls on it, what it is made of, and the computed result. The computation
// runs in the builder window (src/cad/load), the page only shows what it finds here.
import type { Vec3 } from './model3d'

/** A piece of the surface, in the coordinates of the model: inside a ball or a box, optionally only what faces a direction */
export type LoadArea = ({ at: Vec3; radius: number } | { min: Vec3; max: Vec3 }) & { facing?: Vec3 }

export const MATERIALS = {
  // Strength in MPa and stiffness in MPa of good prints along the lines, across: share of it between the layers,
  // soft: heat deflection temperature in °C, creep: share that remains under load for months.
  // From data sheets (Polymaker, PLA/PC by orientation: Polymers 2024, 16, 3193), rounded down.
  pla: { name: 'PLA', strength: 45, stiffness: 2300, nu: 0.35, across: 0.42, soft: 58, creep: 0.4 },
  petg: { name: 'PETG', strength: 42, stiffness: 1700, nu: 0.38, across: 0.55, soft: 69, creep: 0.45 },
  abs: { name: 'ABS', strength: 32, stiffness: 1900, nu: 0.36, across: 0.5, soft: 96, creep: 0.5 },
  asa: { name: 'ASA', strength: 38, stiffness: 2000, nu: 0.36, across: 0.5, soft: 98, creep: 0.5 },
  nylon: { name: 'Nylon', strength: 48, stiffness: 1500, nu: 0.39, across: 0.6, soft: 105, creep: 0.4 },
  pc: { name: 'Polycarbonate', strength: 58, stiffness: 1700, nu: 0.37, across: 0.65, soft: 110, creep: 0.5 },
  resin: { name: 'Resin', strength: 45, stiffness: 2200, nu: 0.38, across: 0.9, soft: 60, creep: 0.4 },
  aluminium: { name: 'Aluminium', strength: 215, stiffness: 69000, nu: 0.33, across: 1, soft: 0, creep: 1 },
  steel: { name: 'Steel', strength: 235, stiffness: 210000, nu: 0.3, across: 1, soft: 0, creep: 1 },
  stainless: { name: 'Stainless steel', strength: 200, stiffness: 195000, nu: 0.3, across: 1, soft: 0, creep: 1 },
  plywood: { name: 'Plywood', strength: 25, stiffness: 6000, nu: 0.3, across: 1, soft: 0, creep: 0.6 }
} as const
export type MaterialId = keyof typeof MATERIALS

/** Tabs with load tests in one model */
export const LOAD_CASES_MAX = 4

export interface LoadMaterial {
  id: MaterialId
  /** 3D printed; missing = solid */
  print?: { walls: number; infill: number; up?: Vec3 }
  /** Highest temperature in use, °C, default 23 */
  temperature?: number
  /** Under load for months instead of minutes */
  lasting?: boolean
}

export interface LoadForce {
  label: string
  area: LoadArea
  /** Weight in kg, pulling with 9.81 N each */
  kg: number
  /** Default: down */
  direction?: Vec3
}

export interface LoadCase {
  /** Name of the tab, e.g. "5 kg on the hook" */
  name: string
  /** Name of the part that is computed; missing = the first */
  part?: string
  fixed: { label: string; area: LoadArea; /** Only held across the surface, may slide along it */ slides?: boolean }[]
  loads: LoadForce[]
  material: LoadMaterial
  /** A jerk or a load that is let go suddenly counts double */
  sudden?: boolean
  /** Required safety factor, default 2 */
  required?: number
}

export interface LoadResult {
  /** Highest share of the strength at the given load, 1 = breaks or yields */
  peak: number
  at: Vec3
  /** What gives way there */
  kind: 'pull' | 'press' | 'layers'
  /** Highest stress and strength at the given temperature and duration, MPa */
  stress: number
  strength: number
  /** Largest movement in mm */
  bend: number
  /** Cubes and their edge in mm */
  cubes: number
  cube: number
  notes: LoadNote[]
  /** Longest edge of the finer surface to which the values belong, mm */
  edge: number
  /** Where the parts of the data lie: share of peak (Uint16), movement (Int16 × 3, share of bend), then one byte area per point */
  points: number
  offset: number
}
export type LoadNote = 'thin' | 'large' | 'rough'

export interface ModelLoads {
  cases: (LoadCase & { result: LoadResult })[]
  /** Base64 of the gzipped values */
  data: string
}

export const safetyOf = (r: LoadResult): number => 1 / Math.max(r.peak, 1e-6)
export const requiredOf = (c: LoadCase): number => c.required ?? 2
export const totalKg = (c: LoadCase): number => c.loads.reduce((s, l) => s + l.kg, 0)

/** What is left of strength and stiffness when warm */
export function warmth(m: LoadMaterial): number {
  const { soft } = MATERIALS[m.id]
  const t = m.temperature ?? 23
  return soft && t > 23 ? Math.max(0, (soft + 12 - t) / (soft + 12 - 23)) : 1
}

/** The surface with edges no longer than this, the same in the computation and in the view: new points as pairs of old ones */
export function refine(count: number, positions: ArrayLike<number>, indices: ArrayLike<number>, edge: number): { pairs: Int32Array; indices: Uint32Array } {
  const pos: number[] = Array.from({ length: count * 3 }, (_, i) => positions[i])
  const pairs: number[] = []
  let tri = Array.from(indices)
  const long = (a: number, b: number): boolean => Math.hypot(pos[a * 3] - pos[b * 3], pos[a * 3 + 1] - pos[b * 3 + 1], pos[a * 3 + 2] - pos[b * 3 + 2]) > edge
  for (let round = 0; round < 12; round++) {
    const middle = new Map<number, number>()
    const split = (a: number, b: number): number => {
      if (!long(a, b)) return -1
      const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b)
      let m = middle.get(key)
      if (m === undefined) {
        m = pos.length / 3
        middle.set(key, m)
        for (let k = 0; k < 3; k++) pos.push((pos[a * 3 + k] + pos[b * 3 + k]) / 2)
        pairs.push(a, b)
      }
      return m
    }
    const out: number[] = []
    for (let f = 0; f < tri.length; f += 3) {
      let [a, b, c] = [tri[f], tri[f + 1], tri[f + 2]]
      let [x, y, z] = [split(a, b), split(b, c), split(c, a)]
      const n = Number(x >= 0) + Number(y >= 0) + Number(z >= 0)
      if (!n) {
        out.push(a, b, c)
        continue
      }
      // Turn it so that the first edge is split and, with two, the last one is not
      while (x < 0 || (n === 2 && z >= 0)) [a, b, c, x, y, z] = [b, c, a, y, z, x]
      if (n === 1) out.push(a, x, c, x, b, c)
      else if (n === 2) out.push(x, b, y, a, x, y, a, y, c)
      else out.push(a, x, z, x, b, y, z, y, c, x, y, z)
    }
    tri = out
    if (!middle.size) break
  }
  return { pairs: Int32Array.from(pairs), indices: Uint32Array.from(tri) }
}

/** Values at old points carried over to the new ones */
export function spread(values: ArrayLike<number>, size: number, pairs: Int32Array): Float32Array {
  const out = new Float32Array(values.length + (pairs.length / 2) * size)
  out.set(values)
  for (let i = 0, o = values.length; i < pairs.length; i += 2) for (let k = 0; k < size; k++) out[o++] = (out[pairs[i] * size + k] + out[pairs[i + 1] * size + k]) / 2
  return out
}

/** The area on a part whose bounding box has changed: it keeps its relative place, so a load at the end stays at the end */
export function moveArea(a: LoadArea, from: Box, to: Box): LoadArea {
  const map = (p: Vec3): Vec3 => p.map((v, k) => to.min[k] + (v - from.min[k]) * (from.size[k] > 0 ? to.size[k] / from.size[k] : 1)) as Vec3
  const facing = a.facing ? { facing: a.facing } : {}
  return 'at' in a ? { at: map(a.at), radius: a.radius, ...facing } : { min: map(a.min), max: map(a.max), ...facing }
}
export interface Box {
  min: Vec3
  size: Vec3
}

export function inArea(a: LoadArea, p: ArrayLike<number>, n: ArrayLike<number>): boolean {
  if (a.facing && (a.facing[0] * n[0] + a.facing[1] * n[1] + a.facing[2] * n[2]) / (Math.hypot(...a.facing) || 1) < 0.7) return false
  if ('at' in a) return Math.hypot(p[0] - a.at[0], p[1] - a.at[1], p[2] - a.at[2]) <= a.radius
  return [0, 1, 2].every((k) => p[k] >= a.min[k] - 0.01 && p[k] <= a.max[k] + 0.01)
}
