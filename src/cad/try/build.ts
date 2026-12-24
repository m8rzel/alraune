// Small helpers to put things together from three.js shapes
import { BoxGeometry, CapsuleGeometry, CatmullRomCurve3, CylinderGeometry, ExtrudeGeometry, Group, LatheGeometry, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Shape, SphereGeometry, TorusGeometry, TubeGeometry, Vector2, Vector3, type BufferGeometry, type Material, type Object3D } from 'three'
import type { Surface } from './textures'

type V3 = [number, number, number]

export interface Look {
  color?: string
  rough?: number
  metal?: number
  surface?: Surface
  /** Millimetres one picture of the surface covers */
  tile?: V3 | [number, number]
  bump?: number
  coat?: number
  clear?: number
}

export function material(l: Look): MeshStandardMaterial {
  const m = l.coat || l.clear ? new MeshPhysicalMaterial({ clearcoat: l.coat ?? 0, clearcoatRoughness: 0.25 }) : new MeshStandardMaterial()
  m.color.set(l.color ?? '#ffffff')
  m.roughness = l.rough ?? 0.7
  m.metalness = l.metal ?? 0
  if (l.surface) {
    m.map = l.surface.map
    m.bumpMap = l.surface.bump
    m.bumpScale = l.bump ?? 1
  }
  if (l.clear) {
    m.transparent = true
    m.opacity = 1 - l.clear
  }
  return m
}

/** Lays a surface on a geometry by millimetres: each triangle takes the two axes it is most parallel to */
export function wrap(g: BufferGeometry, tile: [number, number]): BufferGeometry {
  const f = g.index ? g.toNonIndexed() : g
  const [p, n, uv] = [f.getAttribute('position'), f.getAttribute('normal'), f.getAttribute('uv')]
  for (let i = 0; i < p.count; i += 3) {
    let [a, b, c] = [0, 0, 0]
    for (let k = 0; k < 3; k++) {
      a += n.getX(i + k)
      b += n.getY(i + k)
      c += n.getZ(i + k)
    }
    ;[a, b, c] = [Math.abs(a), Math.abs(b), Math.abs(c)]
    for (let k = i; k < i + 3; k++) {
      const [x, y, z] = [p.getX(k), p.getY(k), p.getZ(k)]
      const [u, v] = c >= a && c >= b ? [x, y] : b >= a ? [x, z] : [y, z]
      uv.setXY(k, u / tile[0], v / tile[1])
    }
  }
  return f
}

export function mesh(g: BufferGeometry, m: Material, at: V3 = [0, 0, 0], turn: V3 = [0, 0, 0]): Mesh {
  const o = new Mesh(g, m)
  o.position.set(...at)
  o.rotation.set(...turn)
  o.castShadow = o.receiveShadow = true
  return o
}

/** Box with rounded edges; its middle at 0 */
export function roundBox(w: number, d: number, h: number, r = 2): BufferGeometry {
  r = Math.min(r, w / 2.01, d / 2.01, h / 2.01)
  if (r <= 0.05) return new BoxGeometry(w, d, h)
  const s = new Shape()
  const [x, y] = [w / 2 - r, d / 2 - r]
  const q = Math.min(r * 0.9, x, y)
  s.moveTo(-x + q, -y)
  s.lineTo(x - q, -y)
  s.quadraticCurveTo(x, -y, x, -y + q)
  s.lineTo(x, y - q)
  s.quadraticCurveTo(x, y, x - q, y)
  s.lineTo(-x + q, y)
  s.quadraticCurveTo(-x, y, -x, y - q)
  s.lineTo(-x, -y + q)
  s.quadraticCurveTo(-x, -y, -x + q, -y)
  const g = new ExtrudeGeometry(s, { depth: h - 2 * r, bevelEnabled: true, bevelSize: r, bevelThickness: r, bevelSegments: 4, curveSegments: 5 })
  g.translate(0, 0, r - h / 2)
  g.computeVertexNormals()
  return smooth(g)
}

/** Averages normals of points at the same place that point in a similar direction, for soft roundings */
export function smooth(g: BufferGeometry, limit = 0.8): BufferGeometry {
  const p = g.getAttribute('position')
  const n = g.getAttribute('normal')
  const at = new Map<string, number[]>()
  for (let i = 0; i < p.count; i++) {
    const k = `${Math.round(p.getX(i) * 20)},${Math.round(p.getY(i) * 20)},${Math.round(p.getZ(i) * 20)}`
    const l = at.get(k)
    if (l) l.push(i)
    else at.set(k, [i])
  }
  const out = new Float32Array(p.count * 3)
  const [a, b, s] = [new Vector3(), new Vector3(), new Vector3()]
  for (const l of at.values())
    for (const i of l) {
      a.fromBufferAttribute(n, i)
      s.set(0, 0, 0)
      for (const j of l) if (a.dot(b.fromBufferAttribute(n, j)) > limit) s.add(b)
      s.normalize().toArray(out, i * 3)
    }
  for (let i = 0; i < p.count; i++) n.setXYZ(i, out[i * 3], out[i * 3 + 1], out[i * 3 + 2])
  return g
}

/** Cylinder along z */
export const rod = (r: number, h: number, r2 = r, n = 40): BufferGeometry => new CylinderGeometry(r2, r, h, n).rotateX(Math.PI / 2)
export const pill = (r: number, h: number): BufferGeometry => new CapsuleGeometry(r, h, 8, 24).rotateX(Math.PI / 2)
/** Ring around z */
export const ring = (r: number, tube: number, arc = 2 * Math.PI): BufferGeometry => new TorusGeometry(r, tube, 14, 56, arc)
export const ball = (r: number): BufferGeometry => new SphereGeometry(r, 36, 24)
/** Turned around z: pairs of radius and height */
export const lathe = (points: [number, number][], n = 48): BufferGeometry => new LatheGeometry(points.map((p) => new Vector2(...p)), n).rotateX(Math.PI / 2)
export const tube = (points: V3[], r: number, closed = false): BufferGeometry => new TubeGeometry(new CatmullRomCurve3(points.map((p) => new Vector3(...p)), closed), Math.max(24, points.length * 12), r, 10, closed)
export const group = (...o: Object3D[]): Group => new Group().add(...o)
