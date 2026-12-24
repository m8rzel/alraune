// A scene as a simulation: bodies, actions and the report for the agent. No DOM and no drawing, so tests can run it.
import { Quaternion, Vector3 } from 'three'
import type { ModelScene, PropName, SceneAction, SceneObject, SceneReport } from '@shared/model-scene'
import type { MeshPart, Vec3 } from '@shared/model3d'
import { World, type Body, type Grip } from './physics'
import { meshField, meshMass, meshPoints, primitivesField, primitivesMass, primitivesPoints } from './shapes'
import { DEFAULT_MASS, ROOM_SHAPES, roomBodies, thingShapes, turned } from './things'

export const STEP = 1 / 60

export interface Pose {
  position: Vector3
  rotation: Quaternion
}

/** Where the hand is, for the view: the point it touches or holds and the direction the arm comes from */
export interface HandState {
  kind: 'grip' | 'point'
  at: Vector3
  from: Vector3
  /** 0 = away, 1 = there */
  near: number
}

export interface Item {
  body: Body
  kind: 'part' | 'object'
  /** Index of the part or object */
  index: number
  name: string
  home: Pose
  loose: boolean
}

interface Running {
  action: SceneAction
  item: Item
  t: number
  /** place: towards its place or away from it */
  there: boolean
  done: boolean
  hit?: { point: Vector3; local: Vector3 }
}

const ease = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const REACH = 0.55
const LIGHTEST = 8
/** Length of the arm that has to stay clear, mm */
const ARM = 1100
/** Where hanging things are taken, from their origin */
const LOOPS: Partial<Record<PropName, Vec3>> = { backpack: [24, -6, -28], bag: [62, -14, -45], weight: [16, 0, -20], keys: [0, -3, -50] }
const PUSH_SPEED = { light: 330, medium: 600, strong: 1000 }

/** Mesh fields are expensive and the same in all scenes of a model */
export interface PartShapes {
  field: ReturnType<typeof meshField>
  points: Vector3[]
  mass: ReturnType<typeof meshMass>
}
export function partShapes(p: MeshPart): PartShapes {
  const field = meshField(p.positions, p.indices)
  const size = field.max.clone().sub(field.min)
  return { field, points: meshPoints(p.positions, p.indices, Math.max(1.2, Math.max(size.x, size.y, size.z) / 40)), mass: meshMass(p.positions, p.indices) }
}

export class Simulation {
  readonly world = new World()
  readonly items: Item[] = []
  hand: HandState | null = null
  running: Running | null = null
  /** Targets of place actions that are away from their place (held by the hand) */
  readonly away = new Set<SceneAction>()
  readonly problems: string[] = []
  private readonly start = new Map<Item, Vector3>()
  private readonly held = new Map<SceneAction, { from: Vector3; local: Vector3 }>()

  constructor(readonly scene: ModelScene, parts: { name: string; shapes: PartShapes }[]) {
    const { world } = this
    for (const r of roomBodies(scene.room)) {
      const m = primitivesMass([r.shape])
      // Points of the room are not needed: everything that lands on it brings its own
      world.add({ name: r.name, mass: 0, center: m.center, inertia: [0, 0, 0, 0, 0, 0], field: primitivesField([r.shape]), points: [], friction: 0.55 })
    }
    const base: Pose = { position: new Vector3(...scene.model.at), rotation: turned(scene.model.turn) }
    for (const n of scene.loose ?? []) if (!parts.some((p) => p.name === n)) this.problems.push(`loose: the model has no part "${n}" (parts: ${parts.map((p) => p.name).join(', ')}).`)
    parts.forEach((p, index) => {
      const loose = !!scene.loose?.includes(p.name)
      const { field, points, mass } = p.shapes
      const kg = mass.volume * (scene.density ?? 1.25) * 1e-6
      const body = world.add({ name: p.name, mass: loose ? kg : 0, center: mass.center, inertia: mass.inertia.map((x) => (x * kg) / mass.volume), field, points, position: base.position, rotation: base.rotation, friction: 0.45 })
      this.items.push({ body, kind: 'part', index, name: p.name, home: { position: base.position.clone(), rotation: base.rotation.clone() }, loose })
    })
    ;(scene.objects ?? []).forEach((o, index) => this.addObject(o, index))
    // A clip of 20 g between a pipe and a bag of 6 kg would be squeezed through one of them: the solver copes with a ratio of
    // about ten. Light things therefore resist like heavier ones; falling and hanging stay the same, the report keeps the real mass.
    const heaviest = Math.max(0, ...this.items.map((i) => i.body.mass))
    for (const i of this.items) i.body.resistLike(heaviest / LIGHTEST)
    for (const a of scene.actions ?? []) {
      const item = this.find(a.target)
      if (!item) this.problems.push(`Action "${a.label}": there is no part or object "${a.target}".`)
      else if (a.type !== 'place' && !item.loose) this.problems.push(`Action "${a.label}": "${a.target}" cannot move (list it in loose, or remove fixed).`)
      else if (a.type === 'place' && a.start === 'away') this.putAway(a, item)
    }
  }

  private addObject(o: SceneObject, index: number): void {
    const shapes = thingShapes(o)
    if (!shapes.length) return void this.problems.push(`"${o.name}": a custom object needs shapes.`)
    const m = primitivesMass(shapes)
    const kg = o.fixed ? 0 : (o.mass ?? DEFAULT_MASS[o.prop])
    const small = Math.min(...shapes.map((s) => (s.type === 'torus' ? s.tube * 2.2 : s.type === 'box' ? Math.max(12, Math.min(...s.size)) : Math.max(5, s.r * 0.7))))
    const home: Pose = { position: new Vector3(...o.at), rotation: turned(o.turn) }
    const body = this.world.add({
      name: o.name,
      mass: kg,
      center: m.center,
      inertia: m.inertia.map((x) => (x * kg) / m.volume),
      field: primitivesField(shapes),
      points: primitivesPoints(shapes, Math.max(3, Math.min(25, small))),
      position: home.position,
      rotation: home.rotation,
      friction: o.prop === 'ball' ? 0.6 : 0.5,
      bounce: o.prop === 'ball' ? 0.65 : 0.1
    })
    this.items.push({ body, kind: 'object', index, name: o.name, home, loose: !o.fixed })
  }

  find(name: string): Item | undefined {
    return this.items.find((i) => i.name === name)
  }

  /** The offset pose of a place action */
  private offPose(a: SceneAction & { type: 'place' }, item: Item, k = 0): Pose {
    // k: 0 = away, 1 = in place, on the way through the via points
    const stops = [new Vector3(...a.from), ...(a.via ?? []).map((v) => new Vector3(...v)), new Vector3()]
    const x = Math.max(0, Math.min(1, k)) * (stops.length - 1)
    const i = Math.min(stops.length - 2, Math.floor(x))
    const offset = stops[i].clone().lerp(stops[i + 1], x - i)
    const rotation = turned(a.turn).slerp(new Quaternion(), Math.max(0, Math.min(1, k))).multiply(item.home.rotation)
    // Turn around the middle of the object, not around its origin
    const middle = item.body.center.clone().applyQuaternion(item.home.rotation).add(item.home.position).add(offset)
    return { rotation, position: middle.sub(item.body.center.clone().applyQuaternion(rotation)) }
  }

  private putAway(a: SceneAction & { type: 'place' }, item: Item): void {
    const p = this.offPose(a, item)
    item.body.moveTo(p.position, p.rotation)
    item.body.held = true
    item.body.v.set(0, 0, 0)
    item.body.w.set(0, 0, 0)
    this.away.add(a)
    this.hand = this.gripHand(a, item, 1)
  }

  private gripHand(a: SceneAction & { type: 'place' }, item: Item, near: number): HandState {
    let hold = this.held.get(a)
    if (!hold) {
      // One direction for the whole way, clear at both ends of it
      const from = (a.hand_from ? new Vector3(...a.hand_from) : this.armFrom(item)).normalize()
      const home = item.body.center.clone().applyQuaternion(item.home.rotation).add(item.home.position)
      for (const at of [home, home.clone().add(new Vector3(...a.from))]) this.clearOf(from, at, 0.4)
      this.held.set(a, (hold = { from, local: this.holdPoint(a, item, from) }))
    }
    const { from, local } = hold
    return { kind: 'grip', at: item.body.toWorld(local), from, near }
  }

  /** Turns the direction of the arm so that it does not run through table, floor or wall: then it comes from above */
  private clearOf(from: Vector3, at: Vector3, steep: number): Vector3 {
    const { table, wall, floor } = ROOM_SHAPES[this.scene.room]
    if (wall && from.y > 0 && at.y + from.y * ARM > -60) {
      from.y = 0
      if (Math.hypot(from.x, from.z) < 0.3) from.x = -0.8
    }
    const over = !!table && at.z > -table.thick && at.y > -table.depth
    // As far as the front edge of the table, beyond it the arm may go down
    const reach = over && from.y < 0 ? Math.min(ARM, (at.y + table.depth) / -from.y) : ARM
    if (at.z - (over || !table ? 0 : floor) + from.z * reach < 90) from.z = Math.max(from.z, steep * Math.hypot(from.x, from.y))
    return from.normalize()
  }

  /** Where the hand holds a thing, seen from its center of mass: given, at the loop, or where the arm meets the surface */
  private holdPoint(a: SceneAction & { type: 'place' }, item: Item, from: Vector3): Vector3 {
    const { body } = item
    const prop = item.kind === 'object' ? this.scene.objects![item.index].prop : null
    if (a.hand_at) return new Vector3(...a.hand_at).sub(body.center)
    // At the sides of the loop, so the fingers stay clear of the hook
    if (prop && LOOPS[prop]) return new Vector3(...LOOPS[prop]).sub(body.center)
    const d = from.clone().negate()
    const hit = this.surfacePoint(body, d)
    if (hit) return hit.local.addScaledVector(d.applyQuaternion(body.q.clone().conjugate()), Math.min(14, body.radius / 3))
    return body.points.reduce((x, p) => (p.lengthSq() < x.lengthSq() ? p : x)).clone()
  }

  /** What the button of an action says now; null = there is nothing to do */
  labelOf(a: SceneAction): string | null {
    if (a.type !== 'place') return a.label
    return this.away.has(a) ? a.label : (a.back ?? (a.start === 'away' ? null : a.label))
  }

  /** To a part the arm comes from the front left below. To things from the right: there it hides neither them nor the part */
  private armFrom(item: Item): Vector3 {
    return item.kind === 'object' ? new Vector3(0.9, -0.3, 0.3) : new Vector3(-0.7, -0.7, -0.35)
  }

  canRun(a: SceneAction): boolean {
    const item = this.find(a.target)
    return !this.running && !!item && (a.type === 'place' || (item.loose && !item.body.held))
  }

  run(a: SceneAction): boolean {
    const item = this.find(a.target)
    if (!item || !this.canRun(a)) return false
    this.world.wake()
    this.running = { action: a, item, t: 0, there: this.away.has(a), done: false }
    if (a.type === 'push') {
      const d = new Vector3(...a.direction).normalize()
      this.running.hit = this.surfacePoint(item.body, d) ?? { point: item.body.x.clone(), local: new Vector3() }
    }
    return true
  }

  /** Where a finger coming along d meets the body: straight through its center of mass */
  private surfacePoint(b: Body, d: Vector3): { point: Vector3; local: Vector3 } | null {
    const p = b.x.clone().addScaledVector(d, -b.radius * 1.1)
    for (let i = 0; i < 80; i++) {
      const f = b.field.distance(b.toLocal(p).add(b.center))
      if (f < 0.3) return { point: p.clone(), local: b.toLocal(p) }
      p.addScaledVector(d, Math.min(f, b.radius / 10))
    }
    return null
  }

  step(): void {
    this.animate(STEP)
    this.world.step(STEP)
  }

  private animate(dt: number): void {
    const r = this.running
    if (!r) return
    r.t += dt
    const { action: a, item } = r
    const b = item.body
    if (a.type === 'drop') {
      b.moveTo(b.origin().add(new Vector3(0, 0, a.height)), b.q.clone())
      b.v.set(0, 0, 0)
      b.w.set(0, 0, 0)
      this.running = null
      return
    }
    if (a.type === 'push') {
      const d = new Vector3(...a.direction).normalize()
      const at = b.toWorld(r.hit!.local)
      const from = this.clearOf(d.clone().negate(), at, 0.45)
      if (!r.done && r.t < REACH) {
        const near = ease(r.t / REACH)
        this.hand = { kind: 'point', at: at.clone().addScaledVector(from, 160 * (1 - near)), from, near }
        r.hit!.point.copy(at)
      } else if (!r.done) {
        r.done = true
        const lever = at.clone().sub(b.x)
        const w = b.weight(lever, d)
        if (w) b.kick(d.clone().multiplyScalar(PUSH_SPEED[a.strength ?? 'medium'] / w), lever, 1)
      } else {
        const back = ease((r.t - REACH) / 0.45)
        this.hand = { kind: 'point', at: r.hit!.point.clone().addScaledVector(d, 25 * Math.min(1, (r.t - REACH) / 0.08)).addScaledVector(from, 220 * back), from, near: 1 - back }
        if (back >= 1) this.finish()
      }
      return
    }
    // place
    const stops = (a.via?.length ?? 0) + 1
    const travel = Math.min(2.2, 0.9 + new Vector3(...a.from).length() / 400) * Math.sqrt(stops)
    const reach = r.there ? 0 : REACH
    const s = r.t - reach
    if (s < 0) {
      this.hand = this.gripHand(a, item, ease(r.t / REACH))
      return
    }
    if (!r.done) {
      const k = ease(s / travel)
      const next = this.offPose(a, item, r.there ? k : 1 - k)
      this.follow(b, next, dt)
      this.hand = this.gripHand(a, item, 1)
      if (s < travel + dt) return
      r.done = true
      b.v.set(0, 0, 0)
      b.w.set(0, 0, 0)
      if (!r.there) {
        // Stays in the hand until it is put back
        this.away.add(a)
        this.running = null
        return
      }
      this.away.delete(a)
      b.moveTo(item.home.position, item.home.rotation)
      b.held = false
      b.through.clear()
      this.world.wake()
    }
    const back = ease((s - travel) / 0.5)
    this.hand = this.gripHand(a, item, 1 - back)
    if (back >= 1) this.finish()
  }

  private finish(): void {
    this.running = null
    this.hand = null
    for (const a of this.away) if (a.type === 'place') this.hand = this.gripHand(a, this.find(a.target)!, 1)
  }

  /** Gives a held body the speed that takes it to the pose within this step */
  private follow(b: Body, to: Pose, dt: number): void {
    if (!b.held) {
      b.held = true
      // Snap fits bend in reality; the rigid bodies here pass through each other on the way instead
      for (const i of this.items) if (i.body !== b && !i.body.movable) b.through.add(i.body)
    }
    const x = b.center.clone().applyQuaternion(to.rotation).add(to.position)
    b.v.copy(x).sub(b.x).divideScalar(dt)
    const q = to.rotation.clone().multiply(b.q.clone().conjugate())
    const s = (q.w < 0 ? -2 : 2) / dt
    b.w.set(q.x * s, q.y * s, q.z * s)
  }

  grab(item: Item, world: Vector3): Grip | null {
    if (!item.body.movable) return null
    const g: Grip = { body: item.body, local: item.body.toLocal(world), target: world.clone(), force: 60 + item.body.mass * 15 }
    this.world.grips.push(g)
    this.world.wake()
    return g
  }
  release(g: Grip): void {
    const i = this.world.grips.indexOf(g)
    if (i >= 0) this.world.grips.splice(i, 1)
    this.world.wake()
  }

  /** Lets everything come to rest and notes the start for the report */
  settle(longest = 8): void {
    for (const i of this.items) this.start.set(i, i.body.x.clone())
    this.untilStill(longest)
  }

  /** Runs until nothing moves any more, at most this many seconds */
  untilStill(longest: number): void {
    for (let t = 0; t < longest && (this.running || this.world.awake || !t); t += STEP) this.step()
  }

  report(): SceneReport {
    const text: string[] = []
    const problems = [...this.problems]
    const n = (x: number): string => String(Math.round(x * 10) / 10)
    const room = ROOM_SHAPES[this.scene.room]
    const touching = this.world.touching()
    for (const i of this.items) {
      const b = i.body
      const placed = this.scene.actions?.find((a) => a.type === 'place' && a.target === i.name)
      if (b.held || (placed && !i.loose)) text.push(`${i.name}: ${b.held ? 'held by the hand' : 'in its place, firm'}.`)
      if (!i.loose || b.held) continue
      const from = this.start.get(i)
      const moved = from ? b.x.clone().sub(from) : new Vector3()
      const speed = b.v.length()
      const partners = touching.filter((c) => c.a === b || c.b === b).map((c) => `${(c.a === b ? c.b : c.a).name}`)
      const at = b.origin()
      text.push(`${i.name} (${b.mass < 1 ? `${n(b.mass * 1000)} g` : `${n(b.mass)} kg`}): origin at ${[at.x, at.y, at.z].map(n).join(', ')}; moved ${n(moved.length())} mm since the start (${moved.toArray().map(n).join(', ')}); ${speed < 15 ? 'at rest' : `still moving with ${n(speed)} mm/s`}; touches ${partners.join(', ') || 'nothing'}.`)
      const low = room.table ? 0 : room.floor
      if (from && moved.z < -150 && partners.some((p) => p === 'floor' || p === 'table')) problems.push(`${i.name} has fallen ${n(-moved.z)} mm to the ${b.x.z < low ? 'floor' : partners.find((p) => p === 'floor' || p === 'table')}. If that is not intended, correct its place.`)
      else if (!partners.length && speed > 1500) problems.push(`${i.name} is falling and touches nothing.`)
    }
    if (!text.length) text.push('Nothing here can move freely.')
    return { text, problems }
  }

  /** Overlaps at the start, before anything has moved */
  overlaps(): string[] {
    const out: string[] = []
    const told = new Set<Body>()
    const p = new Vector3()
    const l = new Vector3()
    for (const a of this.items) {
      told.add(a.body)
      for (const b of this.world.bodies) {
        // Each pair once, but looked at from both sides
        if (told.has(b) || (!a.loose && !b.movable)) continue
        let deep = 0
        for (const [x, y] of [[a.body, b], [b, a.body]]) for (const q of x.points) deep = Math.min(deep, y.field.distance(y.toLocal(x.toWorld(q, p), l).add(y.center)))
        if (deep < -1.5) out.push(`${a.name} starts ${Math.round(-deep * 10) / 10} mm inside ${b.name}.`)
      }
    }
    return out
  }
}

export const vec = (v: Vec3): Vector3 => new Vector3(...v)
