// A scene as a simulation: bodies, actions and the report for the agent. No DOM and no drawing, so tests can run it.
import { Quaternion, Vector3 } from 'three'
import type { ModelScene, Motion, PropName, SceneAction, SceneObject, SceneReport } from '@shared/model-scene'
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
  kind: 'grip' | 'pinch' | 'point'
  at: Vector3
  from: Vector3
  /** pinch: direction from the held point to the thumb; default: thumb and finger left and right of it */
  thumb?: Vector3
  /** 1 = drawn faint, because it is in front of what is to be seen */
  clear?: number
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

/** Actions in which the hand takes a thing along */
type Carrying = Extract<SceneAction, { type: 'place' | 'move' }>
const carries = (a: SceneAction): a is Carrying => a.type === 'place' || a.type === 'move'

interface Running {
  action: SceneAction
  item: Item
  t: number
  /** Carrying: from where to where, 0 = in its place, 1 = moved or taken away */
  from: number
  to: number
  /** Where it lay when the hand had to fetch it first */
  lay?: Pose
  jammed?: boolean
  done: boolean
  hit?: { point: Vector3; local: Vector3; from: Vector3 }
}

const ease = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const REACH = 0.55
/** Time for fetching a thing that lies elsewhere */
const FETCH = 0.8
/** From this far away (mm) a thing no longer counts as being in its place */
const STRAYED = 25
/** How deep (mm) a free thing may be squeezed before a moving part gives up */
const JAM = 3.5
/** The same against firm parts whose thin walls are never that deep, if it lasts this many steps */
const JAM_FIRM = 1.2
const JAM_STEPS = 4
const LIGHTEST = 8
/** A pulled drawer follows the pointer no faster than this (mm/s), otherwise it jumps over what is in its way */
const PULL_SPEED = 450
interface Hold {
  local: Vector3
  from: Vector3
  thumb?: Vector3
  kind: 'grip' | 'pinch'
  /** The hand turns with the part (lid), instead of keeping its direction (crank) */
  turns?: boolean
}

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
  /** Actions whose target is not in its place: held by the hand (place) or moved (move) */
  readonly away = new Set<SceneAction>()
  readonly problems: string[] = []
  /** Free things as they lay before a part began to move, to put them back there if they got stuck */
  private lay = new Map<Item, Pose>()
  /** What stuck in something even before */
  private wedged = new Set<Item>()
  private squeeze = 0
  /** While pulling: something is in the way from here on, in this direction */
  private stopped: { at: number; up: boolean } | null = null
  private readonly passed = new Map<string, { deep: number; move: boolean }>()
  private readonly start = new Map<Item, Vector3>()
  private readonly held = new Map<SceneAction, Hold>()
  /** How far each move action is, 0 … 1 */
  private readonly moved = new Map<SceneAction, number>()
  private pulledFrom: number | null = null
  /** leaving: let go while something was squeezed, the part goes back to where the pull began */
  private pulled: { action: Carrying & { type: 'move' }; goal: number; leaving?: boolean } | null = null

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
      else if (!carries(a) && !item.loose) this.problems.push(`Action "${a.label}": "${a.target}" cannot move (list it in loose, or remove fixed).`)
      else if (a.type === 'place' && a.start === 'away') this.putAway(a, item)
      if (a.type === 'move') for (const m of a.also ?? []) if (!this.find(m.target)) this.problems.push(`Action "${a.label}": there is no part or object "${m.target}".`)
    }
  }

  private addObject(o: SceneObject, index: number): void {
    const shapes = thingShapes(o)
    if (!shapes.length) return void this.problems.push(`"${o.name}": a custom object needs shapes.`)
    const m = primitivesMass(shapes)
    const kg = o.fixed ? 0 : (o.mass ?? DEFAULT_MASS[o.prop])
    const small = Math.min(...shapes.map((s) => (s.type === 'torus' ? s.tube * 2.2 : s.type === 'box' ? Math.max(6, Math.min(...s.size) * 0.7) : Math.max(5, s.r * 0.7))))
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

  /** The offset pose of an action */
  private offPose(a: Carrying, item: Item, k = 0): Pose {
    if (a.type === 'move') return movedPose(a, item, 1 - k)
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

  private gripHand(a: Carrying, item: Item, near: number, clear = 0): HandState {
    let hold = this.held.get(a)
    if (!hold) {
      hold = a.type === 'move' ? this.handle(a, item) : { kind: 'grip', local: new Vector3(), from: (a.hand_from ? new Vector3(...a.hand_from) : this.armFrom(item)).normalize() }
      if (a.type === 'place') hold.local = this.holdPoint(a, item, hold.from)
      // One direction for the whole way, clear at both ends of it
      if (!hold.turns) for (const k of [0, 0.5, 1]) {
        const p = this.offPose(a, item, k)
        this.clearOf(hold.from, hold.local.clone().add(item.body.center).applyQuaternion(p.rotation).add(p.position), hold.kind === 'pinch' ? 0.15 : 0.4)
      }
      this.held.set(a, hold)
    }
    const { local, kind } = hold
    const from = hold.from.clone()
    const thumb = hold.thumb?.clone()
    if (hold.turns) {
      const turn = item.body.q.clone().multiply(item.home.rotation.clone().conjugate())
      from.applyQuaternion(turn)
      thumb!.applyQuaternion(turn)
      if (ROOM_SHAPES[this.scene.room].wall) from.y = Math.min(from.y, 0)
      from.normalize()
    }
    return { kind, at: item.body.toWorld(local), from, thumb, near, clear }
  }

  /** Where and how the hand takes a lid, a drawer or a crank: at its knob if it has one, otherwise at the edge that moves most */
  private handle(a: Carrying & { type: 'move' }, item: Item): Hold {
    const { body, home } = item
    const world = body.points.map((p) => p.clone().add(body.center).applyQuaternion(home.rotation).add(home.position))
    const local = (w: Vector3): Vector3 => w.clone().sub(home.position).applyQuaternion(home.rotation.clone().conjugate()).sub(body.center)
    const given = a.hand_at && new Vector3(...a.hand_at).applyQuaternion(home.rotation).add(home.position)
    const out = (from: Vector3, at: Vector3, more: Partial<Hold> = {}): Hold => ({ kind: 'pinch', ...more, from: from.normalize(), local: local(at) })
    /** What sticks out furthest in a direction: middle and size across */
    const front = (u: Vector3, near = 2.5): { at: Vector3; size: Vector3 } => {
      const top = Math.max(...world.map((w) => w.dot(u)))
      const lo = new Vector3(Infinity, Infinity, Infinity)
      const hi = lo.clone().negate()
      for (const w of world) if (w.dot(u) > top - near) lo.min(w), hi.max(w)
      return { at: lo.clone().add(hi).multiplyScalar(0.5), size: hi.sub(lo) }
    }
    const up = new Vector3(0, 0, 1)
    if (a.axis && a.at) {
      const n = new Vector3(...a.axis).normalize()
      const o = new Vector3(...a.at)
      const outward = (w: Vector3): Vector3 => { const r = w.clone().sub(o); return r.addScaledVector(n, -r.dot(n)) }
      const most = Math.max(...world.map((w) => outward(w).length()))
      // Crank, knob or wheel: the handle sticks out along the axis, towards the viewer or upwards
      const u = n.y > 0.2 || n.z < -0.2 ? n.clone().negate() : n.clone()
      const knob = front(u)
      const sticks = Math.abs(n.x) < 0.8 && outward(knob.at).length() > most * 0.25 && knob.size.length() < 60
      if (sticks || Math.abs(n.y) > 0.8 || Math.abs(a.angle ?? 0) > 200) {
        const rim = world.reduce((x, w) => (outward(w).length() > outward(x).length() ? w : x))
        const at = sticks ? knob.at.addScaledVector(u, -7) : (given ?? rim)
        return out(u.clone().multiplyScalar(Math.abs(u.z) > 0.7 ? 0.55 : 0.15).add(new Vector3(this.leftOf(at) ? -0.85 : 0.85, -0.1, 0.3)), at)
      }
      // Lid, flap or door: finger on it, thumb at its edge
      const rim = world.filter((w) => outward(w).length() > most * 0.985)
      const middle = rim.reduce((x, w) => x.add(w), new Vector3()).divideScalar(rim.length)
      const along = (w: Vector3): number => (given ? w.distanceTo(given) : w.distanceTo(middle))
      const at = rim.reduce((x, w) => (along(w) < along(x) ? w : x)).clone()
      const r = outward(at).normalize()
      const rise = n.clone().cross(r).multiplyScalar(Math.sign(a.angle ?? 1))
      const side = Math.abs(n.z) > 0.7 ? up.clone().multiplyScalar(0.4).add(rise) : n.clone().multiplyScalar(n.x < 0 ? -0.8 : 0.8)
      return { ...out(side.addScaledVector(r, 0.45).addScaledVector(rise, 0.35), at.addScaledVector(r, -1)), thumb: r.clone().sub(rise).normalize(), turns: true }
    }
    // Drawer or slider: a knob between thumb and finger, a bar from above and below, otherwise the upper edge of the front
    const u = new Vector3(...(a.by ?? [0, -1, 0])).normalize()
    const f = front(u)
    const right = Math.abs(u.x) > 0.7 ? new Vector3(0, -1, 0) : new Vector3(1, 0, 0)
    const from = u.clone().multiplyScalar(0.8).addScaledVector(right, 0.65).addScaledVector(up, 0.25)
    // Close to the table there is no room for the little finger: palm down, thumb below the knob
    const low = f.at.z - (ROOM_SHAPES[this.scene.room].table ? 0 : ROOM_SHAPES[this.scene.room].floor) < 75
    if (f.size.length() < 60) return out(from, f.at.addScaledVector(u, -7), low ? { thumb: up.clone().negate() } : {})
    if (Math.abs(u.z) < 0.5 && f.size.z < 22) return out(from, (given && given.distanceTo(f.at) < f.size.length() / 2 ? f.at.setX(given.x) : f.at).addScaledVector(u, -5), { thumb: up.clone().negate() })
    const edge = given ?? f.at.setZ(f.at.z + f.size.z / 2)
    return out(up.clone().multiplyScalar(0.6).addScaledVector(u, 0.5).addScaledVector(right, 0.6), edge, { thumb: u.clone() })
  }

  /** Whether a point is in the left third of the model */
  private leftOf(w: Vector3): boolean {
    const sides = this.items.filter((i) => i.kind === 'part').flatMap((i) => [i.body.x.x - i.body.radius, i.body.x.x + i.body.radius])
    const [lo, hi] = [Math.min(...sides), Math.max(...sides)]
    return w.x < lo + (hi - lo) * 0.35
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
  private holdPoint(a: Carrying, item: Item, from: Vector3): Vector3 {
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
    if (a.type === 'move') return Math.abs(this.goal(a)) < Math.abs(this.progress(a)) && (!this.endless(a) || Number.isInteger(this.progress(a))) ? (a.back ?? null) : a.label
    if (a.type !== 'place' || this.away.has(a) || this.strayed(a)) return a.label
    return a.back ?? (a.start === 'away' ? null : a.label)
  }

  /** Pulled or knocked away from its place */
  private strayed(a: SceneAction): boolean {
    const i = this.find(a.target)
    return !!i && a.type === 'place' && !this.away.has(a) && i.body.movable && i.body.x.distanceTo(i.body.center.clone().applyQuaternion(i.home.rotation).add(i.home.position)) > STRAYED
  }

  /** To a part the arm comes from the front left below, to things from the right: there it hides neither them nor the part */
  private armFrom(item: Item): Vector3 {
    return item.kind === 'object' ? new Vector3(0.9, -0.3, 0.3) : new Vector3(-0.7, -0.7, -0.35)
  }

  canRun(a: SceneAction): boolean {
    const item = this.find(a.target)
    if (this.running || this.pulled || !item) return false
    return a.type === 'move' ? !this.blockedBy(a) : a.type === 'place' || (item.loose && !item.body.held)
  }

  /** Another action that has moved the same part. Whole turns do not count, after them everything is as before. */
  private blockedBy(a: SceneAction): SceneAction | undefined {
    return [...this.away].find((b) => b !== a && b.target === a.target && !this.wholeTurns(b))
  }
  private wholeTurns(a: SceneAction): boolean {
    const m = this.moved.get(a) ?? 0
    return a.type === 'move' && [a, ...(a.also ?? [])].every((x) => !x.by && Math.abs(((x.angle ?? 0) * m) % 360) < 1e-6)
  }
  /** A crank can go on turning beyond its action, in both directions: its progress may be any number */
  endless(a: SceneAction & { type: 'move' }): boolean {
    return [a, ...(a.also ?? [])].every((m) => !m.by) && Math.abs(a.angle ?? 0) >= 360
  }
  /** Where the button takes a part from here */
  private goal(a: SceneAction & { type: 'move' }): number {
    const m = this.progress(a)
    if (!this.endless(a)) return m > 0.5 ? 0 : 1
    return m && Number.isInteger(m) ? m - Math.sign(m) : Math.floor(m) + 1
  }

  /** Why an action cannot start, for the agent */
  whyNot(a: SceneAction): string {
    return this.find(a.target)?.body.held ? `"${a.target}" is still held by the hand from another action (start: 'away'). Give it a scene of its own, or let it start placed.` : `"${a.target}" cannot move.`
  }

  run(a: SceneAction): boolean {
    const item = this.find(a.target)
    if (!item || !this.canRun(a)) return false
    this.world.wake()
    const from = a.type === 'move' ? (this.moved.get(a) ?? 0) : this.away.has(a) || this.strayed(a) ? 1 : 0
    this.running = { action: a, item, t: 0, from, to: a.type === 'move' ? this.goal(a) : 1 - from, done: false }
    if (this.strayed(a)) this.running.lay = { position: item.body.origin(), rotation: item.body.q.clone() }
    if (a.type === 'move') {
      this.forget(a)
      this.remember()
    }
    if (a.type === 'push') {
      this.running.hit = this.reachable(item, new Vector3(...a.direction).normalize())
    }
    return true
  }

  /** Whole turns of the same part start again from zero */
  private forget(a: SceneAction): void {
    for (const b of [...this.away]) if (b !== a && b.target === a.target) {
      this.away.delete(b)
      this.moved.delete(b)
    }
  }

  /** The point for a push at which neither finger nor arm goes through something else, if there is one */
  private reachable(item: Item, d: Vector3): { point: Vector3; local: Vector3; from: Vector3 } {
    const b = item.body
    const others = this.items.filter((i) => i !== item)
    const side = Math.abs(d.z) > 0.8 ? new Vector3(1, 0, 0) : new Vector3().crossVectors(d, new Vector3(0, 0, 1)).normalize()
    let best: { point: Vector3; local: Vector3; from: Vector3 } | null = null
    let least = Infinity
    for (const height of [0, 0.35, -0.35, 0.6, -0.6, 0.85, -0.85])
      for (const tilt of [0, 0.6, -0.6, 1.2, -1.2]) {
        const hit = this.surfacePoint(b, d, b.x.clone().add(new Vector3(0, 0, height * b.radius)))
        if (!hit) continue
        // Tilted towards the viewer or away, never sideways along the push
        const from = this.clearOf(d.clone().negate().addScaledVector(side, tilt), hit.point, 0.45)
        let bad = (Math.abs(height) + Math.abs(tilt)) * 2
        for (let t = 0; t < 500; t += 12) {
          const p = hit.point.clone().addScaledVector(from, t + 4)
          const thick = t < 70 ? 11 : 45
          for (const o of others) bad += Math.max(0, thick - o.body.field.distance(o.body.toLocal(p).add(o.body.center)))
        }
        if (bad < least) {
          least = bad
          best = { ...hit, from }
        }
      }
    return best ?? { point: b.x.clone(), local: new Vector3(), from: this.clearOf(d.clone().negate(), b.x, 0.45) }
  }

  /** Where a finger coming along d meets the body: straight through its center of mass, or another point */
  private surfacePoint(b: Body, d: Vector3, through = b.x): { point: Vector3; local: Vector3 } | null {
    const p = through.clone().addScaledVector(d, -b.radius * 1.1)
    for (let i = 0; i < 80; i++) {
      const f = b.field.distance(b.toLocal(p).add(b.center))
      if (f < 0.3) return { point: p.clone(), local: b.toLocal(p) }
      p.addScaledVector(d, Math.min(f, b.radius / 10))
    }
    return null
  }

  /** The move action with which a part can be pulled by hand, and the way of this part in it */
  way(item: Item): { action: SceneAction & { type: 'move' }; motion: Motion } | null {
    if (this.running) return null
    const all = (this.scene.actions ?? []).filter((a): a is SceneAction & { type: 'move' } => a.type === 'move' && !this.blockedBy(a))
    const rank = (a: SceneAction & { type: 'move' }): number => (this.away.has(a) && !this.wholeTurns(a) ? 2 : 0) + (this.endless(a) ? 1 : 0)
    for (const action of all.sort((a, b) => rank(b) - rank(a))) {
      const motion = action.target === item.name ? action : action.also?.find((m) => m.target === item.name)
      if (motion) return { action, motion }
    }
    return null
  }
  /** How far an action is, 0 … 1 */
  progress(a: SceneAction): number {
    return this.moved.get(a) ?? 0
  }
  /** Pulls a part along its way; null lets go */
  pull(action: (SceneAction & { type: 'move' }) | null, goal = 0): void {
    this.world.wake()
    if (action) {
      this.forget(action)
      if (!this.pulled || this.pulled.leaving) {
        this.stopped = null
        this.remember()
        this.pulledFrom = this.progress(action)
      }
      this.pulled = { action, goal }
      return
    }
    if (!this.pulled || this.pulled.leaving) return
    const { action: a } = this.pulled
    if (this.pulledFrom !== this.progress(a) && this.pinched()) {
      this.stopped = null
      this.pulled = { action: a, goal: this.pulledFrom!, leaving: true }
      return
    }
    this.letGo(a)
  }
  private letGo(a: Carrying & { type: 'move' }): void {
    this.pulled = null
    const m = this.progress(a)
    this.arrive(a, Math.abs(m - Math.round(m)) < 0.02 ? Math.round(m) : m)
    this.free()
    this.stopped = null
  }

  /** The bodies an action takes along, each with its way */
  private carried(a: Carrying, item: Item): { item: Item; pose: (m: number) => Pose }[] {
    const parts = [{ item, pose: (m: number) => this.offPose(a, item, 1 - m) }]
    if (a.type === 'move') for (const o of a.also ?? []) {
      const other = this.find(o.target)
      if (other) parts.push({ item: other, pose: (m) => movedPose(o, other, m) })
    }
    return parts
  }

  /** Ends a way: at 0 everything is in its place again and free */
  private arrive(a: Carrying, m: number): void {
    for (const { item: i } of this.carried(a, this.find(a.target)!)) {
      i.body.v.set(0, 0, 0)
      i.body.w.set(0, 0, 0)
      if (m) continue
      i.body.moveTo(i.home.position, i.home.rotation)
      i.body.held = false
      i.body.through.clear()
    }
    if (m) this.away.add(a)
    else this.away.delete(a)
    if (a.type === 'move') this.moved.set(a, m)
    this.world.wake()
  }

  /** How deep two bodies are in each other, 0 = not at all */
  private depth(a: Body, b: Body): number {
    if (a.x.distanceTo(b.x) > a.radius + b.radius) return 0
    const p = new Vector3()
    const l = new Vector3()
    let deep = 0
    for (const [x, y] of [[a, b], [b, a]]) for (const q of x.points) deep = Math.max(deep, -y.field.distance(y.toLocal(x.toWorld(q, p), l).add(y.center)))
    return deep
  }

  /** Whether a free thing sticks in a part and did not before the part began to move */
  private pinched(): boolean {
    return this.stuck().some((i) => !this.wedged.has(i))
  }
  private stuck(): Item[] {
    const firm = this.items.filter((i) => !i.body.movable)
    return this.items.filter((i) => i.body.movable && firm.some((f) => this.depth(i.body, f.body) > JAM_FIRM))
  }

  /** A free thing that is being squeezed: into a moving part, or by it into a firm one */
  private squeezed(parts: { item: Item }[]): Item | null {
    const moving = parts.map((p) => p.item.body)
    const firm = this.items.filter((i) => !i.body.movable && !moving.includes(i.body))
    let soft: Item | null = null
    for (const i of this.items) {
      if (!i.body.movable) continue
      if (moving.some((b) => this.depth(i.body, b) > JAM)) return i
      if (moving.some((b) => this.depth(i.body, b) > 0.05) && [...moving, ...firm.map((f) => f.body)].some((b) => this.depth(i.body, b) > JAM_FIRM)) soft = i
    }
    this.squeeze = soft ? this.squeeze + 1 : 0
    return this.squeeze >= JAM_STEPS ? soft : null
  }

  private remember(): void {
    this.squeeze = 0
    this.wedged = new Set(this.stuck())
    this.lay = new Map(this.items.filter((i) => i.body.movable).map((i) => [i, { position: i.body.origin(), rotation: i.body.q.clone() }]))
  }
  /** After jamming: what still sticks in something lies again where it was before */
  private free(): void {
    for (const [i, was] of this.lay) {
      if (!i.body.movable || !this.items.some((o) => o !== i && this.depth(i.body, o.body) > 0.5)) continue
      i.body.moveTo(was.position, was.rotation)
      i.body.v.set(0, 0, 0)
      i.body.w.set(0, 0, 0)
    }
  }

  step(): void {
    if (this.pulled) {
      const { action, goal, leaving } = this.pulled
      const parts = this.carried(action, this.find(action.target)!)
      const m = this.progress(action)
      const size = new Vector3(...(action.by ?? [0, 0, 0])).length() / PULL_SPEED + Math.abs(action.angle ?? 0) / 400
      let to = m + Math.max(-1, Math.min(1, (goal - m) / 0.02)) * Math.min(Math.abs(goal - m), STEP / Math.max(0.1, size))
      if (!leaving && Math.abs(m - (this.pulledFrom ?? m)) > 1e-5 && this.squeezed(parts)) {
        // A little back, and not again as far as this
        const way = m - this.pulledFrom!
        this.stopped = { at: m - Math.sign(way) * Math.min(Math.abs(way), 0.06), up: way > 0 }
        this.squeeze = 0
      }
      const { stopped } = this
      if (stopped) to = stopped.up ? Math.min(to, stopped.at) : Math.max(to, stopped.at)
      if (!this.endless(action)) to = Math.max(0, Math.min(1, to))
      for (const p of parts) this.follow(p.item.body, p.pose(to), STEP, true)
      this.moved.set(action, to)
      if (leaving && Math.abs(to - goal) < 1e-5) this.letGo(action)
    }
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
      const { from } = r.hit!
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
    if (!carries(a)) return
    const parts = this.carried(a, item)
    const stops = ((a.type === 'place' && a.via?.length) || 0) + 1
    const way = new Vector3(...((a.type === 'place' ? a.from : a.by) ?? [0, 0, 0])).length()
    const whole = Math.min(2.2, 0.9 + way / 400) * Math.sqrt(stops) + (a.type === 'move' ? Math.min(5, Math.abs(a.angle ?? 0) / 150) : 0)
    const travel = whole * Math.max(0.3, Math.abs(r.to - r.from))
    // What the hand already holds it does not have to reach for
    const reach = a.type === 'place' && !r.to && !r.lay ? 0 : REACH
    let s = r.t - reach
    // A hand that turns something several times is in front of it all the time
    const clear = a.type === 'move' && Math.abs(a.angle ?? 0) > 60 && a.axis && !this.held.get(a)?.turns ? 1 : 0
    if (s < 0) {
      this.hand = this.gripHand(a, item, ease(r.t / REACH), clear)
      return
    }
    if (r.lay && s < FETCH) {
      const k = ease(s / FETCH)
      const to = parts[0].pose(1)
      this.follow(b, { position: r.lay.position.clone().lerp(to.position, k), rotation: r.lay.rotation.clone().slerp(to.rotation, k) }, dt, false)
      this.hand = this.gripHand(a, item, 1)
      return
    }
    if (r.lay) s -= FETCH
    if (!r.done) {
      const m = r.from + (r.to - r.from) * ease(s / travel)
      for (const p of parts) {
        this.follow(p.item.body, p.pose(m), dt, a.type === 'move')
        this.watch(a, p.item, parts.map((x) => x.item.body))
      }
      this.hand = this.gripHand(a, item, 1, clear)
      const stuck = a.type === 'move' && !r.jammed && s > 0.1 ? this.squeezed(parts) : null
      if (stuck) {
        // As in reality: it jams, the hand moves it back
        const name = r.to > r.from ? a.label : (a.back ?? a.label)
        if (!this.problems.some((p) => p.includes(`"${name}"`))) this.problems.push(`"${name}": ${stuck.name} is in the way, ${item.name} jams and goes back.`)
        Object.assign(r, { jammed: true, from: m, to: r.from, t: reach })
        return
      }
      if (s < travel + dt) return
      r.done = true
      this.arrive(a, r.to)
      if (r.jammed) this.free()
      if (r.to && a.type === 'place') {
        // Stays in the hand until it is put back
        this.running = null
        return
      }
    }
    const back = ease((s - travel) / 0.5)
    this.hand = this.gripHand(a, item, 1 - back, clear)
    if (back >= 1) this.finish()
  }

  /** Notes how deep a carried thing goes into firm parts on its way: a clip may, a lid or drawer should not */
  private watch(a: SceneAction, item: Item, together: Body[]): void {
    for (const o of this.items) {
      if (o.body.movable || together.includes(o.body)) continue
      const deep = this.depth(item.body, o.body)
      // The grid rounds off corners: what is less than that is not an overlap
      if (deep > 0.6 + 0.25 * Math.max(item.body.field.step ?? 0, o.body.field.step ?? 0)) {
        const key = `On the way of "${a.label}" ${item.name} goes into ${o.name}`
        this.passed.set(key, { deep: Math.max(this.passed.get(key)?.deep ?? 0, deep), move: a.type === 'move' })
      }
    }
  }

  private finish(): void {
    this.running = null
    this.hand = null
    for (const a of this.away) if (a.type === 'place') this.hand = this.gripHand(a, this.find(a.target)!, 1)
  }

  /** Gives a held body the speed that takes it to the pose within this step */
  private follow(b: Body, to: Pose, dt: number, guided: boolean): void {
    if (!b.held) {
      b.held = true
      // Snap fits bend in reality; the rigid bodies here pass through each other on the way instead. The hand also does not
      // push a loose stand aside when it hangs something on it. A thing that the hand holds right now is not firm: put into the
      // open drawer it has to lie on its floor.
      for (const i of this.items) if (i.body !== b && (i.loose ? !guided && i.kind === 'part' : true)) b.through.add(i.body)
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

  get busy(): boolean {
    return !!this.running || !!this.pulled || this.world.awake
  }

  /** Runs until nothing moves any more, at most this many seconds */
  untilStill(longest: number): void {
    for (let t = 0; t < longest && (this.busy || !t); t += STEP) this.step()
  }

  report(): SceneReport {
    const text: string[] = []
    const problems = [...this.problems]
    const n = (x: number): string => String(Math.round(x * 10) / 10)
    const room = ROOM_SHAPES[this.scene.room]
    const touching = this.world.touching()
    for (const i of this.items) {
      const b = i.body
      const carried = this.scene.actions?.find((a) => carries(a) && a.target === i.name)
      if (b.held || (carried && !i.loose)) text.push(`${i.name}: ${!b.held ? 'in its place, firm' : carried?.type === 'place' ? 'held by the hand' : 'moved'}.`)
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
    for (const [key, { deep, move }] of this.passed) {
      if (move) problems.push(`${key}, up to ${n(deep)} mm. If both move together, name the other part in "with"; otherwise they collide.`)
      else text.push(`${key}, up to ${n(deep)} mm. A clip bends out of the way in reality.`)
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
        // Each pair once, but looked at from both sides. A wall of 2 mm is only 1 mm deep.
        if (told.has(b) || (!a.loose && !b.movable)) continue
        let deep = 0
        for (const [x, y] of [[a.body, b], [b, a.body]]) for (const q of x.points) deep = Math.min(deep, y.field.distance(y.toLocal(x.toWorld(q, p), l).add(y.center)))
        if (deep < -0.9) out.push(`${a.name} starts ${Math.round(-deep * 10) / 10} mm inside ${b.name}.`)
      }
    }
    return out
  }
}

/** Pose of a thing on its way, k from 0 (home) to 1 (moved) */
export function movedPose(m: Motion, item: Item, k: number): Pose {
  const position = item.home.position.clone()
  const rotation = item.home.rotation.clone()
  if (m.axis && m.at && m.angle) {
    const turn = new Quaternion().setFromAxisAngle(new Vector3(...m.axis).normalize(), (m.angle * k * Math.PI) / 180)
    const o = new Vector3(...m.at)
    position.sub(o).applyQuaternion(turn).add(o)
    rotation.premultiply(turn)
  }
  return { rotation, position: position.addScaledVector(new Vector3(...(m.by ?? [0, 0, 0])), k) }
}
