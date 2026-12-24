// A right hand made of rounded bones that melt into each other (distance field), turned into a mesh once per pose.
// Own coordinates: fingers along +x, thumb side +y, palm looks to −z; the wrist is at x = −50, the arm goes on behind it.
import { BufferAttribute, BufferGeometry, Color, Matrix4, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, Quaternion, SRGBColorSpace, Vector3 } from 'three'
import { lathe, material, mesh, wrap } from './build'
import type { HandState } from './sim'
import { cloth } from './textures'
import type { RoomShape } from './things'

interface Bone {
  a: Vector3
  b: Vector3
  ra: number
  rb: number
}

const bone = (a: Vector3, b: Vector3, ra: number, rb = ra): Bone => ({ a, b, ra, rb })
const p = new Vector3()
const d = new Vector3()

function boneDistance(q: Vector3, s: Bone): number {
  d.subVectors(s.b, s.a)
  const k = Math.max(0, Math.min(1, p.subVectors(q, s.a).dot(d) / d.lengthSq()))
  return p.addScaledVector(d, -k).length() - (s.ra + (s.rb - s.ra) * k)
}

/** Union with a soft transition of width k */
const melt = (a: number, b: number, k: number): number => {
  const h = Math.max(0, k - Math.abs(a - b)) / k
  return Math.min(a, b) - h * h * k * 0.25
}

interface Finger {
  /** Knuckle, lengths of the bones, thickness */
  at: [number, number, number]
  bones: [number, number, number]
  r: number
  /** Bend per joint in degrees, and spreading to the side */
  bend: [number, number, number]
  spread: number
}

export type HandPose = HandState['kind']

function fingers(pose: HandPose): Finger[] {
  const base: Omit<Finger, 'bend' | 'spread'>[] = [
    { at: [44, 27, 0], bones: [43, 26, 19], r: 9.3 },
    { at: [48, 8.5, 2.5], bones: [47, 30, 20], r: 9.5 },
    { at: [44, -10, 1.5], bones: [43, 28, 20], r: 9 },
    { at: [35, -27, -2.5], bones: [34, 20, 17], r: 7.9 }
  ]
  const bends: Record<HandPose, [number, number, number][]> = {
    grip: [[36, 52, 26], [52, 60, 34], [62, 66, 38], [68, 70, 40]],
    pinch: [[28, 30, 16], [44, 50, 28], [60, 66, 38], [68, 72, 42]],
    point: [[4, 7, 5], [72, 88, 50], [76, 90, 52], [76, 88, 52]]
  }
  const spreads: Record<HandPose, number[]> = { grip: [5, 1, -3, -8], pinch: [2, 1, -3, -8], point: [2, 1, -1, -4] }
  return base.map((f, i) => ({ ...f, bend: bends[pose][i], spread: spreads[pose][i] }))
}

/** Point of the hand that lies on the object: between thumb and fingers, or the tip of the index finger */
export const HAND_POINT: Record<HandPose, Vector3> = { grip: new Vector3(80, 18, -44), pinch: new Vector3(95, 30, -71), point: new Vector3(139, 30, -13) }

function skeleton(pose: HandPose): { fingers: Bone[][]; palm: Bone[]; tips: { at: Vector3; dir: Vector3; up: Vector3; r: number }[] } {
  const out: Bone[][] = []
  const tips: { at: Vector3; dir: Vector3; up: Vector3; r: number }[] = []
  for (const f of fingers(pose)) {
    let a = new Vector3(...f.at)
    let angle = 0
    const side = (f.spread * Math.PI) / 180
    const list: Bone[] = []
    f.bones.forEach((l, i) => {
      angle += (f.bend[i] * Math.PI) / 180
      const dir = new Vector3(Math.cos(angle) * Math.cos(side), Math.sin(side), -Math.sin(angle))
      const b = a.clone().addScaledVector(dir, l)
      // Joints a little thicker than the bone between them
      list.push(bone(a, b, f.r * (1 - i * 0.07), f.r * (0.95 - i * 0.075)))
      if (i === 2) tips.push({ at: b, dir, up: new Vector3(Math.sin(angle), 0, Math.cos(angle)), r: f.r * 0.8 })
      a = b
    })
    out.push(list)
  }
  const thumb: Record<HandPose, number[][]> = {
    grip: [[-26, 20, -8], [8, 41, -30], [40, 40, -47], [66, 28, -53]],
    pinch: [[-26, 20, -8], [8, 42, -38], [48, 42, -72], [86, 33, -84]],
    point: [[-26, 20, -8], [8, 40, -24], [36, 26, -34], [54, 8, -36]]
  }
  const t = thumb[pose].map((v) => new Vector3(...(v as [number, number, number])))
  out.push([bone(t[0], t[1], 14, 11.5), bone(t[1], t[2], 11, 10), bone(t[2], t[3], 10, 8.4)])
  const dir = t[3].clone().sub(t[2]).normalize()
  tips.push({ at: t[3], dir, up: new Vector3(0, 1, 0).addScaledVector(dir, -dir.y).normalize(), r: 8.8 })
  const knuckles: [number, number, number][] = [[42, 26, -2], [46, 8.5, 0], [42, -10, -1], [33, -26, -4]]
  const wrist: [number, number, number][] = [[-40, 13, -2], [-42, 5, 0], [-42, -5, 0], [-40, -13, -3]]
  const palm = knuckles.map((k, i) => bone(new Vector3(...wrist[i]), new Vector3(...k), 15, 11.5))
  // Heel of the hand, wrist and forearm
  palm.push(bone(new Vector3(-24, -20, -9), new Vector3(10, -24, -8), 13, 11))
  palm.push(bone(new Vector3(-26, 14, -10), new Vector3(2, 28, -14), 14, 12))
  for (const y of [-9, 9]) palm.push(bone(new Vector3(-45, y, -1), new Vector3(-140, y * 1.35, -1), 19, 25), bone(new Vector3(-140, y * 1.35, -1), new Vector3(-420, y * 1.9, -1), 25, 36))
  return { fingers: out, palm, tips }
}

function handDistance(s: ReturnType<typeof skeleton>): (q: Vector3) => number {
  return (q) => {
    let palm = Infinity
    for (const b of s.palm) palm = palm === Infinity ? boneDistance(q, b) : melt(palm, boneDistance(q, b), 14)
    let all = palm
    for (const f of s.fingers) {
      let one = Infinity
      for (const b of f) one = one === Infinity ? boneDistance(q, b) : melt(one, boneDistance(q, b), 3)
      // Fingers melt into the palm only near their knuckle; two fingers never into each other
      const near = q.distanceTo(f[0].a)
      const soft = near < 34 ? 13 * (1 - near / 34) + 0.01 : 0.01
      all = Math.min(all, melt(palm, one, soft))
    }
    for (const t of s.tips) {
      // Flat bed of the nail
      p.copy(t.at).addScaledVector(t.up, t.r * 1.02).addScaledVector(t.dir, t.r * 0.15)
      const k = q.distanceTo(p)
      if (k < t.r * 0.85) all += 0.55 * (1 - k / (t.r * 0.85))
    }
    return all
  }
}

/** Surface of a distance field as a smooth mesh ("surface nets"), normals from the field itself */
export function surface(f: (q: Vector3) => number, min: Vector3, max: Vector3, step: number): BufferGeometry {
  const n = [0, 1, 2].map((k) => Math.ceil((max.getComponent(k) - min.getComponent(k)) / step) + 1)
  const [nx, ny, nz] = n
  const v = new Float32Array(nx * ny * nz)
  const q = new Vector3()
  // Coarse first: where the surface is further away than a block is large, nothing has to be computed exactly
  const B = 4
  for (let k = 0; k < nz; k += B)
    for (let j = 0; j < ny; j += B)
      for (let i = 0; i < nx; i += B) {
        const c = f(q.set(min.x + (i + 1.5) * step, min.y + (j + 1.5) * step, min.z + (k + 1.5) * step))
        const far = Math.abs(c) > step * B * 1.1
        for (let z = k; z < Math.min(nz, k + B); z++)
          for (let y = j; y < Math.min(ny, j + B); y++)
            for (let x = i; x < Math.min(nx, i + B); x++) v[x + nx * (y + ny * z)] = far ? c : f(q.set(min.x + x * step, min.y + y * step, min.z + z * step))
      }
  const id = new Int32Array(v.length).fill(-1)
  const pos: number[] = []
  const at = (i: number, j: number, k: number): number => i + nx * (j + ny * k)
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let [x, y, z, c] = [0, 0, 0, 0]
        for (let e = 0; e < 12; e++) {
          const axis = e >> 2
          const [u, w] = [e & 1, (e >> 1) & 1]
          const a = axis === 0 ? [0, u, w] : axis === 1 ? [u, 0, w] : [u, w, 0]
          const b = [...a]
          b[axis] = 1
          const va = v[at(i + a[0], j + a[1], k + a[2])]
          const vb = v[at(i + b[0], j + b[1], k + b[2])]
          if (va < 0 === vb < 0) continue
          const t = va / (va - vb)
          x += a[0] + (b[0] - a[0]) * t
          y += a[1] + (b[1] - a[1]) * t
          z += a[2] + (b[2] - a[2]) * t
          c++
        }
        if (!c) continue
        id[at(i, j, k)] = pos.length / 3
        pos.push(min.x + (i + x / c) * step, min.y + (j + y / c) * step, min.z + (k + z / c) * step)
      }
  const index: number[] = []
  const quad = (a: number, b: number, c: number, e: number, flip: boolean): void => {
    if (a < 0 || b < 0 || c < 0 || e < 0) return
    if (flip) index.push(a, c, b, a, e, c)
    else index.push(a, b, c, a, c, e)
  }
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const o = v[at(i, j, k)] < 0
        if (o !== v[at(i + 1, j, k)] < 0) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j, k)], id[at(i, j - 1, k)], !o)
        if (o !== v[at(i, j + 1, k)] < 0) quad(id[at(i - 1, j, k - 1)], id[at(i - 1, j, k)], id[at(i, j, k)], id[at(i, j, k - 1)], !o)
        if (o !== v[at(i, j, k + 1)] < 0) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i, j, k)], id[at(i - 1, j, k)], !o)
      }
  const normals = new Float32Array(pos.length)
  const h = step * 0.35
  for (let i = 0; i < pos.length; i += 3) {
    // Once onto the surface along its normal: removes the steps of the grid
    q.set(pos[i], pos[i + 1], pos[i + 2])
    const g = [0, 1, 2].map((k) => {
      const o = q.getComponent(k)
      const a = f(q.setComponent(k, o + h))
      const b = f(q.setComponent(k, o - h))
      q.setComponent(k, o)
      return a - b
    })
    const l = Math.hypot(g[0], g[1], g[2]) || 1
    const e = f(q)
    for (let k = 0; k < 3; k++) {
      normals[i + k] = g[k] / l
      pos[i + k] -= (g[k] / l) * e * 0.9
    }
  }
  const out = new BufferGeometry()
  out.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3))
  out.setAttribute('normal', new BufferAttribute(normals, 3))
  out.setIndex(index)
  return out
}

/** Skin that is slightly redder at fingertips and knuckles */
function skin(g: BufferGeometry, s: ReturnType<typeof skeleton>): void {
  const pos = g.getAttribute('position')
  const c = new Float32Array(pos.count * 3)
  const q = new Vector3()
  const nail = new Vector3()
  const tone = new Color()
  for (let i = 0; i < pos.count; i++) {
    q.fromBufferAttribute(pos, i)
    let red = 0
    let isNail = 0
    for (const t of s.tips) {
      red = Math.max(red, 1 - q.distanceTo(t.at) / 26)
      nail.copy(t.at).addScaledVector(t.up, t.r).addScaledVector(t.dir, t.r * 0.1)
      isNail = Math.max(isNail, q.distanceTo(nail) < t.r * 0.72 ? 1 : 0)
    }
    for (const f of s.fingers) for (const b of f) red = Math.max(red, 0.55 * (1 - q.distanceTo(b.a) / 15))
    red = Math.max(0, red)
    tone.setRGB(...((isNail ? [0.93, 0.74, 0.67] : [0.87, 0.67 - 0.1 * red, 0.55 - 0.1 * red]) as [number, number, number]), SRGBColorSpace)
    tone.toArray(c, i * 3)
  }
  g.setAttribute('color', new BufferAttribute(c, 3))
}

const made = new Map<HandPose, BufferGeometry>()
function handGeometry(pose: HandPose): BufferGeometry {
  let g = made.get(pose)
  if (!g) {
    const s = skeleton(pose)
    g = surface(handDistance(s), new Vector3(-400, -62, -98), new Vector3(168, 66, 42), 3.4)
    skin(g, s)
    made.set(pose, g)
  }
  return g
}

export class Hand {
  readonly node = new Mesh<BufferGeometry, MeshPhysicalMaterial>(new BufferGeometry(), new MeshPhysicalMaterial({ vertexColors: true, roughness: 0.55, sheen: 0.35, sheenRoughness: 0.5 }))
  private pose: HandPose | null = null
  /** Fills the depth first, so that a faint hand does not show its own back */
  private readonly depth = new Mesh<BufferGeometry, MeshBasicMaterial>(new BufferGeometry(), new MeshBasicMaterial({ colorWrite: false, transparent: true }))
  private readonly sleeve: Mesh

  constructor() {
    this.node.castShadow = this.node.receiveShadow = true
    this.node.visible = false
    // Sleeve with a cuff; it also hides that the arm ends somewhere
    const sleeve = lathe([[36, 6], [44, 0], [50, 3], [51, 10], [51, 50], [48, 56], [54, 90], [60, 200], [70, 420], [80, 1500], [70, 1500], [40, 60], [36, 6]], 40)
    this.sleeve = mesh(wrap(sleeve.rotateY(-Math.PI / 2), [60, 60]), material({ surface: cloth('#4a6076'), rough: 0.95, bump: 1.2 }), [-185, 0, -1])
    this.depth.renderOrder = 10
    this.node.renderOrder = this.sleeve.renderOrder = 11
    this.node.add(this.sleeve, this.depth)
  }

  /** Some points of hand and arm, to keep them out of the furniture */
  private probes: Vector3[] = []

  /** Moves the hand out of table, floor and wall where a finger would still stick in them */
  private keepOut(room: RoomShape): void {
    const p = new Vector3()
    this.node.updateMatrixWorld()
    let up = 0
    let out = 0
    for (const q of this.probes) {
      p.copy(q).applyMatrix4(this.node.matrixWorld)
      const t = room.table
      const top = t && p.y > -t.depth && p.x > -t.left && p.x < t.right && p.z > -140 ? 0 : room.floor
      up = Math.max(up, top + 2 - p.z)
      if (room.wall) out = Math.max(out, p.y + 2)
    }
    this.node.position.z += Math.min(up, 90)
    this.node.position.y -= Math.min(out, 90)
  }

  /** Puts the hand to the point; from = direction from which the arm comes */
  show(s: HandState | null, room: RoomShape): void {
    this.node.visible = !!s && s.near > 0.01
    if (!s || !this.node.visible) return
    if (this.pose !== s.kind) {
      this.node.geometry = handGeometry(s.kind)
      this.depth.geometry = this.node.geometry
      this.pose = s.kind
      const at = this.node.geometry.getAttribute('position')
      this.probes = Array.from({ length: Math.floor(at.count / 25) }, (_, i) => new Vector3().fromBufferAttribute(at, i * 25))
    }
    const clear = s.clear ?? 0
    this.depth.visible = clear > 0
    for (const m of [this.node, this.sleeve]) {
      const look = m.material as MeshPhysicalMaterial
      if (look.transparent !== clear > 0) look.needsUpdate = true
      look.transparent = clear > 0
      look.opacity = 1 - 0.6 * clear
      m.castShadow = clear < 0.5
    }
    const x = s.from.clone().negate().normalize()
    // From the right comes a left hand: the same one mirrored, so its back always looks to the viewer
    const side = s.from.x > 0 ? -1 : 1
    // Thumb up; with a steep arm the thumb looks to the viewer
    const up = s.thumb ? s.thumb.clone().cross(s.from).multiplyScalar(side) : Math.abs(x.z) > 0.9 ? new Vector3(0, -1, 0) : new Vector3(0, 0, 1)
    const y = up.addScaledVector(x, -up.dot(x)).normalize()
    const z = new Vector3().crossVectors(x, y)
    const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z))
    // Comes in from outside the picture; a pointing finger already brings its own way
    const away = s.kind !== 'point' ? 420 * (1 - s.near) : 260 * Math.max(0, 0.25 - s.near) * 4
    this.node.quaternion.copy(q)
    this.node.scale.z = side
    this.node.position.copy(HAND_POINT[s.kind]).setZ(HAND_POINT[s.kind].z * side).applyQuaternion(q).negate().add(s.at).addScaledVector(s.from, away)
    this.keepOut(room)
  }
}
