// Rigid bodies for "Try it". Small on purpose: every model page carries it, and pages have to stay below 1.9 MB, which no
// ready-made engine with hollow shapes allows. Method: extended position based dynamics with many small steps (Müller et al.,
// "Detailed Rigid Body Simulation with Extended Position Based Dynamics", 2020). Contacts: points on one surface against the
// distance field of the other, so hooks, rings and holes work without being split into convex pieces. Units: mm, kg, s.
import { Quaternion, Vector3 } from 'three'
import type { Field } from './shapes'

export const GRAVITY = 9810
const SUBSTEPS = 20
const MAX_CONTACTS = 40

export interface BodyInput {
  name: string
  /** kg; 0 = does not move */
  mass: number
  center: Vector3
  /** kg·mm² around the center of mass: xx yy zz xy yz zx */
  inertia: number[]
  field: Field
  points: Vector3[]
  position?: Vector3
  rotation?: Quaternion
  friction?: number
  bounce?: number
}

export class Body {
  readonly name: string
  readonly center: Vector3
  readonly field: Field
  readonly points: Vector3[]
  readonly friction: number
  readonly bounce: number
  readonly radius: number
  readonly mass: number
  /** Center of mass in the world */
  readonly x = new Vector3()
  readonly q = new Quaternion()
  readonly v = new Vector3()
  readonly w = new Vector3()
  readonly px = new Vector3()
  readonly pq = new Quaternion()
  /** Moved by an animation: pushes others, is not pushed */
  held = false
  /** Bodies it passes through for now (a clip that would bend in reality) */
  readonly through = new Set<Body>()
  /** Seconds it has hardly moved; sleeping bodies cost nothing */
  still = 0
  private im: number
  private inv: number[]
  private inertia: number[]

  constructor(b: BodyInput) {
    this.name = b.name
    this.mass = b.mass
    this.center = b.center.clone()
    this.field = b.field
    this.points = b.points.map((p) => p.clone().sub(b.center))
    this.friction = b.friction ?? 0.5
    this.bounce = b.bounce ?? 0.1
    this.radius = Math.max(...this.points.map((p) => p.length()), 1e-3)
    this.im = b.mass > 0 ? 1 / b.mass : 0
    this.inertia = b.inertia
    const [a, e, i, d, f, c] = b.inertia
    const det = a * (e * i - f * f) - d * (d * i - f * c) + c * (d * f - e * c)
    this.inv = b.mass > 0 && det > 0 ? [(e * i - f * f) / det, (a * i - c * c) / det, (a * e - d * d) / det, (c * f - d * i) / det, (c * d - a * f) / det, (d * f - c * e) / det] : [0, 0, 0, 0, 0, 0]
    this.q.copy(b.rotation ?? new Quaternion())
    this.moveTo(b.position ?? new Vector3(), this.q)
  }

  /** Calculates with at least this mass, with the turning resistance to match; `mass` stays the real one */
  resistLike(kg: number): void {
    if (!this.im || kg * this.im <= 1) return
    const k = kg * this.im
    this.im /= k
    this.inv = this.inv.map((x) => x / k)
    this.inertia = this.inertia.map((x) => x * k)
  }

  get movable(): boolean {
    return this.im > 0 && !this.held
  }
  get inverseMass(): number {
    return this.movable ? this.im : 0
  }
  /** Places the origin of the object (not its center of mass) */
  moveTo(position: Vector3, rotation: Quaternion): void {
    this.q.copy(rotation)
    this.x.copy(this.center).applyQuaternion(rotation).add(position)
    this.px.copy(this.x)
    this.pq.copy(this.q)
    this.still = 0
  }
  origin(out = new Vector3()): Vector3 {
    return out.copy(this.center).negate().applyQuaternion(this.q).add(this.x)
  }
  toWorld(local: Vector3, out = new Vector3()): Vector3 {
    return out.copy(local).applyQuaternion(this.q).add(this.x)
  }
  toLocal(world: Vector3, out = new Vector3()): Vector3 {
    return out.copy(world).sub(this.x).applyQuaternion(back.copy(this.q).conjugate())
  }
  private times(m: number[], a: Vector3, out: Vector3): Vector3 {
    // World → body → matrix → world
    out.copy(a).applyQuaternion(back.copy(this.q).conjugate())
    const { x, y, z } = out
    return out.set(m[0] * x + m[3] * y + m[5] * z, m[3] * x + m[1] * y + m[4] * z, m[5] * x + m[4] * y + m[2] * z).applyQuaternion(this.q)
  }
  invInertia(a: Vector3, out: Vector3): Vector3 {
    return this.movable ? this.times(this.inv, a, out) : out.set(0, 0, 0)
  }
  spin(out: Vector3): Vector3 {
    return this.times(this.inertia, this.w, out)
  }
  /** Resistance against a correction along n at the lever r */
  weight(r: Vector3, n: Vector3): number {
    if (!this.movable) return 0
    t1.crossVectors(r, n)
    return this.im + t1.dot(this.invInertia(t1, t2))
  }
  shift(p: Vector3, r: Vector3, sign: number): void {
    if (!this.movable) return
    this.x.addScaledVector(p, sign * this.im)
    t1.crossVectors(r, p).multiplyScalar(sign)
    turn(this.q, this.invInertia(t1, t2))
  }
  kick(p: Vector3, r: Vector3, sign: number): void {
    if (!this.movable) return
    this.v.addScaledVector(p, sign * this.im)
    t1.crossVectors(r, p).multiplyScalar(sign)
    this.w.add(this.invInertia(t1, t2))
  }
  speedAt(r: Vector3, out: Vector3): Vector3 {
    return out.crossVectors(this.w, r).add(this.v)
  }
}

const back = new Quaternion()
const t1 = new Vector3()
const t2 = new Vector3()
const dq = new Quaternion()
function turn(q: Quaternion, a: Vector3): void {
  dq.set(a.x / 2, a.y / 2, a.z / 2, 0).multiply(q)
  q.set(q.x + dq.x, q.y + dq.y, q.z + dq.z, q.w + dq.w).normalize()
}

interface Contact {
  /** a carries the point, b the surface */
  a: Body
  b: Body
  p: Vector3
  n: Vector3
  /** Normal impulse × step of the last correction; 0 = not touching */
  push: number
  speed: number
}

export interface Grip {
  body: Body
  local: Vector3
  target: Vector3
  /** Largest force in N */
  force: number
}

export class World {
  readonly bodies: Body[] = []
  readonly grips: Grip[] = []
  gravity = GRAVITY
  time = 0
  /** Hardest knock of the last step, for the sound: speed in mm/s and the mass behind it in kg */
  knock = { speed: 0, mass: 0 }
  private contacts: Contact[] = []

  add(b: BodyInput): Body {
    const body = new Body(b)
    this.bodies.push(body)
    return body
  }

  wake(): void {
    for (const b of this.bodies) b.still = 0
  }

  /** Bodies that touch, with the force between them in N */
  touching(): { a: Body; b: Body; force: number }[] {
    const out = new Map<string, { a: Body; b: Body; force: number }>()
    for (const c of this.contacts) {
      if (!c.push) continue
      const [a, b] = this.bodies.indexOf(c.a) < this.bodies.indexOf(c.b) ? [c.a, c.b] : [c.b, c.a]
      const key = `${this.bodies.indexOf(a)}-${this.bodies.indexOf(b)}`
      const e = out.get(key) ?? { a, b, force: 0 }
      e.force += c.push / 1000
      out.set(key, e)
    }
    return [...out.values()]
  }

  /** Does anything move at all? */
  get awake(): boolean {
    return this.grips.length > 0 || this.bodies.some((b) => b.held || (b.movable && b.still < 0.6))
  }

  step(dt: number): void {
    for (const g of this.grips) g.body.still = 0
    this.time += dt
    this.knock = { speed: 0, mass: 0 }
    if (!this.awake) return
    this.collect(dt)
    const h = dt / SUBSTEPS
    const before = this.bodies.map((b) => ({ x: b.x.clone(), q: b.q.clone() }))
    for (let i = 0; i < SUBSTEPS; i++) this.substep(h)
    for (const [i, b] of this.bodies.entries()) {
      if (!b.movable) continue
      b.still = b.v.length() + b.w.length() * b.radius < 6 ? b.still + dt : 0
      // What has come to rest stays exactly where it is, even while something else still moves
      if (b.still > 0.6 && b.x.distanceTo(before[i].x) < 0.1) {
        b.x.copy(before[i].x)
        b.q.copy(before[i].q)
        b.v.set(0, 0, 0)
        b.w.set(0, 0, 0)
      }
    }
  }

  /** Points that could touch during this step; only the most important ones per pair */
  private collect(dt: number): void {
    this.contacts = []
    const p = new Vector3()
    const l = new Vector3()
    for (let i = 0; i < this.bodies.length; i++)
      for (let j = 0; j < this.bodies.length; j++) {
        if (i === j) continue
        const a = this.bodies[i]
        const b = this.bodies[j]
        if ((!a.movable && !b.movable) || a.through.has(b) || b.through.has(a)) continue
        const margin = 1 + (a.v.distanceTo(b.v) + a.w.length() * a.radius + b.w.length() * b.radius + this.gravity * dt) * dt * 1.5
        // Is a near the box around b at all?
        b.toLocal(a.x, l).add(b.center)
        const r = a.radius + margin
        if (l.x < b.field.min.x - r || l.y < b.field.min.y - r || l.z < b.field.min.z - r || l.x > b.field.max.x + r || l.y > b.field.max.y + r || l.z > b.field.max.z + r) continue
        const near: { p: Vector3; d: number }[] = []
        // Rooms have no points, therefore no radius
        const reach = b.points.length ? (b.radius + margin) ** 2 : Infinity
        for (const q of a.points) {
          if (a.toWorld(q, p).distanceToSquared(b.x) > reach) continue
          const d = b.field.distance(b.toLocal(p, l).add(b.center))
          if (d < margin) near.push({ p: q, d })
        }
        for (const c of spread(near)) this.contacts.push({ a, b, p: c.p, n: new Vector3(), push: 0, speed: 0 })
      }
  }

  private substep(h: number): void {
    const g = this.gravity
    for (const b of this.bodies) {
      b.px.copy(b.x)
      b.pq.copy(b.q)
      if (!b.movable) {
        // Held bodies follow their animation with the speed given to them
        if (b.held) {
          b.x.addScaledVector(b.v, h)
          turn(b.q, t2.copy(b.w).multiplyScalar(h))
        }
        continue
      }
      b.v.z -= g * h
      // Gyroscopic part, then the turn itself
      b.spin(t2)
      const gy = new Vector3().crossVectors(b.w, t2)
      b.w.addScaledVector(b.invInertia(gy, new Vector3()), -h)
      b.x.addScaledVector(b.v, h)
      turn(b.q, t2.copy(b.w).multiplyScalar(h))
    }
    for (const e of this.grips) this.pull(e, h)
    for (const c of this.contacts) this.separate(c, h)
    // Friction only after all contacts are apart; mixed with them, things creep over the table
    for (const c of this.contacts) if (c.push) this.stick(c, h)
    for (const b of this.bodies) {
      if (!b.movable) continue
      b.v.subVectors(b.x, b.px).divideScalar(h)
      dq.copy(b.q).multiply(back.copy(b.pq).conjugate())
      const s = (dq.w < 0 ? -2 : 2) / h
      b.w.set(dq.x * s, dq.y * s, dq.z * s)
      // Air and joints of real things: movement fades
      b.v.multiplyScalar(1 - 0.12 * h)
      b.w.multiplyScalar(1 - 0.8 * h)
    }
    // A hand does not swing: brake at the point where it holds
    for (const { body, local } of this.grips) {
      if (!body.movable) continue
      const r = w3.copy(local).applyQuaternion(body.q)
      const v = body.speedAt(r, w5)
      const s = v.length()
      if (s < 1e-6) continue
      v.divideScalar(s)
      body.kick(w8.copy(v).multiplyScalar((-s * Math.min(0.5, 35 * h)) / body.weight(r, v)), r, 1)
    }
    for (const c of this.contacts) if (c.push) this.rub(c, h)
  }

  private pull(e: Grip, h: number): void {
    const b = e.body
    const r = e.local.clone().applyQuaternion(b.q)
    const d = e.target.clone().sub(r).sub(b.x)
    const len = d.length()
    if (len < 1e-6) return
    const n = d.divideScalar(len)
    const w = b.weight(r, n)
    if (!w) return
    // Soft, so the object follows the finger without jerking; never stronger than a hand
    const soft = 1 / (900 * h * h * Math.max(b.mass, 0.05))
    const lambda = Math.min(len / (w + soft), e.force * 1000 * h * h)
    b.shift(n.multiplyScalar(lambda), r, 1)
  }

  private separate(c: Contact, h: number): void {
    c.push = 0
    const { a, b } = c
    const p = a.toWorld(c.p, w1)
    const l = b.toLocal(p, w2).add(b.center)
    const d = b.field.distance(l)
    if (d >= 0) return
    normal(b.field, l, c.n)
    c.n.applyQuaternion(b.q)
    const ra = w3.copy(p).sub(a.x)
    const rb = w4.copy(p).addScaledVector(c.n, -d).sub(b.x)
    // Speed before the contact, for bouncing
    c.speed = a.speedAt(ra, w5).sub(b.speedAt(rb, w6)).dot(c.n)
    const w = a.weight(ra, c.n) + b.weight(rb, c.n)
    if (!w) return
    // Deep overlaps (start position, animation) come apart gently instead of exploding
    const lambda = Math.min(-d, 4000 * h) / w
    c.push = lambda / (h * h)
    w5.copy(c.n).multiplyScalar(lambda)
    a.shift(w5, ra, 1)
    b.shift(w5, rb, -1)
  }

  /** Static friction: takes back the sliding of this step as long as the grip suffices */
  private stick(c: Contact, h: number): void {
    const { a, b } = c
    const lambda = c.push * h * h
    const la = c.p
    const now = a.toWorld(la, w5)
    const before = w6.copy(la).applyQuaternion(a.pq).add(a.px)
    const move = w7.copy(now).sub(before)
    const lb = b.toLocal(now, w8)
    move.sub(b.toWorld(lb, w9)).add(w9.copy(lb).applyQuaternion(b.pq).add(b.px))
    move.addScaledVector(c.n, -move.dot(c.n))
    const s = move.length()
    if (s < 1e-9) return
    move.divideScalar(s)
    const ra2 = w5.sub(a.x)
    const rb2 = w9.copy(ra2).add(a.x).sub(b.x)
    const wt = a.weight(ra2, move) + b.weight(rb2, move)
    if (!wt || s / wt > Math.sqrt(a.friction * b.friction) * lambda) return
    move.multiplyScalar(-s / wt)
    a.shift(move, ra2, 1)
    b.shift(move, rb2, -1)
  }

  /** Sliding friction and bouncing act on the speeds */
  private rub(c: Contact, h: number): void {
    const { a, b, n } = c
    const p = a.toWorld(c.p, w1)
    const ra = w3.copy(p).sub(a.x)
    const rb = w4.copy(p).sub(b.x)
    const v = a.speedAt(ra, w5).sub(b.speedAt(rb, w6))
    const vn = v.dot(n)
    const vt = w7.copy(v).addScaledVector(n, -vn)
    const s = vt.length()
    if (s > 1e-6) {
      vt.divideScalar(s)
      const w = a.weight(ra, vt) + b.weight(rb, vt)
      if (w) {
        vt.multiplyScalar(-Math.min(s / w, Math.sqrt(a.friction * b.friction) * c.push * h))
        a.kick(vt, ra, 1)
        b.kick(vt, rb, -1)
      }
    }
    // Small speeds do not bounce, otherwise things at rest would tremble
    const bounce = Math.abs(c.speed) > 120 ? Math.max(a.bounce, b.bounce) : 0
    const dv = Math.max(-bounce * c.speed, 0) - vn
    const w = a.weight(ra, n) + b.weight(rb, n)
    if (!w) return
    if (-c.speed > this.knock.speed) this.knock = { speed: -c.speed, mass: 1 / w }
    w8.copy(n).multiplyScalar(dv / w)
    a.kick(w8, ra, 1)
    b.kick(w8, rb, -1)
  }
}

const [w1, w2, w3, w4, w5, w6, w7, w8, w9] = Array.from({ length: 9 }, () => new Vector3())

const e1 = new Vector3()
function normal(f: Field, p: Vector3, out: Vector3): Vector3 {
  const h = 0.05
  const at = (x: number, y: number, z: number): number => f.distance(e1.set(p.x + x, p.y + y, p.z + z))
  out.set(at(h, 0, 0) - at(-h, 0, 0), at(0, h, 0) - at(0, -h, 0), at(0, 0, h) - at(0, 0, -h))
  return out.lengthSq() < 1e-12 ? out.set(0, 0, 1) : out.normalize()
}

/** The deepest point and then always the one furthest away from those already chosen: few points, but the whole footprint */
function spread(near: { p: Vector3; d: number }[]): { p: Vector3; d: number }[] {
  if (near.length <= MAX_CONTACTS) return near
  near.sort((a, b) => a.d - b.d)
  const pool = near.slice(0, 400)
  const out = [pool[0]]
  const gap = pool.map((c) => c.p.distanceToSquared(pool[0].p))
  while (out.length < MAX_CONTACTS) {
    let best = 0
    // Closer ones count more: a point that already touches is worth more than one at the edge of the margin
    for (let i = 1; i < pool.length; i++) if (gap[i] / (1 + Math.max(0, pool[i].d)) > gap[best] / (1 + Math.max(0, pool[best].d))) best = i
    if (!gap[best]) break
    out.push(pool[best])
    for (let i = 0; i < pool.length; i++) gap[i] = Math.min(gap[i], pool[i].p.distanceToSquared(pool[best].p))
  }
  return out
}
