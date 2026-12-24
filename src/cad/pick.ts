// Geometry for picking points in the 3D view, without DOM and three.js so the tests can check it.
import type { ModelCircle, Vec3 } from '@shared/model3d'

interface P2 {
  x: number
  y: number
}

/** Distance of a point to a segment on the screen; k = position of the nearest point on it (0…1) */
export function nearestOnSegment(p: P2, a: P2, b: P2): { d: number; k: number } {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = dx * dx + dy * dy
  const k = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0
  return { d: Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy), k }
}

/** Does a point lie on this circle? tol in mm; chords of the mesh run slightly inside, hence the allowance by radius. */
export function onCircle(p: Vec3, c: ModelCircle, tol: number): boolean {
  const d: Vec3 = [p[0] - c.c[0], p[1] - c.c[1], p[2] - c.c[2]]
  const h = d[0] * c.n[0] + d[1] * c.n[1] + d[2] * c.n[2]
  if (Math.abs(h) > Math.min(tol, c.r * 0.05)) return false
  const r = Math.sqrt(Math.max(0, d[0] ** 2 + d[1] ** 2 + d[2] ** 2 - h * h))
  return Math.abs(r - c.r) <= Math.max(1e-4, Math.min(tol, c.r * 0.05))
}
