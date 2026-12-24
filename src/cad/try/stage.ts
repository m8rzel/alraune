// "Try it": draws a scene, lets the user pull and push things in it, and films it for the agent.
import { ACESFilmicToneMapping, AlwaysStencilFunc, Color, DirectionalLight, DoubleSide, Fog, Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshStandardMaterial, NotEqualStencilFunc, PCFShadowMap, PerspectiveCamera, Plane, PMREMGenerator, Raycaster, ReplaceStencilOp, Scene, Vector2, Vector3, WebGLRenderer, type BufferGeometry, type Object3D } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { FilmResult, ModelScene, SceneAction } from '@shared/model-scene'
import { Hand } from './hand'
import { roomView } from './rooms'
import { movedPose, partShapes, Simulation, STEP, type Item, type PartShapes } from './sim'
import { ROOM_SHAPES } from './things'
import { thingView } from './things-view'

export interface StagePart {
  name: string
  color: string
  geometry: BufferGeometry
}

/** Something the pointer holds */
export interface Held {
  at: () => Vector3
  /** Pointer in −1 … 1 */
  move: (x: number, y: number) => void
  end: () => void
}

/** Closer to a small thing than this, a hand would fill the picture */
const NEAR = 340
const CHECK_MS = 40_000
/** Half the angle of view at which the picture is laid out, and the width to height for which that is meant */
const HALF = Math.tan((16 * Math.PI) / 180)
const WIDE = 1.45

type Meshes = Parameters<typeof partShapes>[0][]

// Outline of the thing under the pointer: first a mask of it, then a slightly inflated copy wherever the mask is not
const thick = { value: 1 }
const maskLook = new MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false, stencilWrite: true, stencilRef: 1, stencilFunc: AlwaysStencilFunc, stencilZPass: ReplaceStencilOp })
const rimLook = new MeshBasicMaterial({ color: '#3b82f6', toneMapped: false, depthWrite: false, side: DoubleSide, stencilWrite: true, stencilRef: 1, stencilFunc: NotEqualStencilFunc })
rimLook.onBeforeCompile = (s) => {
  s.uniforms.thick = thick
  s.vertexShader = `uniform float thick;\n${s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + normalize(normal) * thick;')}`
}

export class Stage {
  readonly gl: WebGLRenderer
  readonly camera = new PerspectiveCamera(32, 1, 5, 9000)
  readonly controls: OrbitControls
  sim: Simulation | null = null
  /** Called after every picture (labels) */
  onFrame: (() => void) | null = null
  onKnock: ((speed: number, mass: number) => void) | null = null
  paused = false
  private scene = new Scene()
  private readonly env
  private readonly hand = new Hand()
  private readonly views = new Map<Item, Object3D>()
  private shapes: PartShapes[] | null = null
  private spec: ModelScene | null = null
  private running = false
  private last = 0
  private rest = 0
  private dirty = true
  private first = { from: new Vector3(), to: new Vector3() }
  private marked: Item | null = null
  private readonly rim = new Group()

  constructor(private readonly parts: StagePart[], private readonly meshes: Meshes) {
    this.gl = new WebGLRenderer({ antialias: true, stencil: true })
    this.gl.shadowMap.enabled = true
    this.gl.shadowMap.type = PCFShadowMap
    this.gl.toneMapping = ACESFilmicToneMapping
    this.gl.toneMappingExposure = 0.82
    this.camera.up.set(0, 0, 1)
    const pmrem = new PMREMGenerator(this.gl)
    this.env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    pmrem.dispose()
    this.controls = new OrbitControls(this.camera, this.gl.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.12
    this.controls.addEventListener('change', () => {
      // Near plane as far away as possible: keeps thin layers (pictures on walls) apart
      this.camera.near = Math.max(4, this.camera.position.distanceTo(this.controls.target) / 25)
      this.camera.updateProjectionMatrix()
      this.dirty = true
    })
  }

  load(spec: ModelScene, atRest = false): void {
    this.spec = spec
    this.shapes ??= this.meshes.map(partShapes)
    this.free(this.scene)
    const scene = (this.scene = new Scene())
    const room = roomView(spec.room)
    scene.background = new Color(room.sky)
    scene.fog = new Fog(room.sky, 3500, 8500)
    scene.environment = this.env
    // The environment comes with its light from above along y
    scene.environmentRotation.set(Math.PI / 2, 0, 0)
    scene.environmentIntensity = room.ambient
    scene.add(room.node, this.hand.node, new HemisphereLight('#ffffff', '#b59d82', 0.35))
    const { from, to } = this.lookout(spec)
    const sun = new DirectionalLight(room.sun.color, room.sun.strength)
    sun.position.copy(to).addScaledVector(new Vector3(...room.sun.from).normalize(), 2200)
    sun.target.position.copy(to)
    sun.castShadow = true
    // The sharp part of the shadow covers what the camera sees
    const reach = Math.max(260, Math.min(1500, from.distanceTo(to) * 0.75))
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 100, far: 5200 })
    sun.shadow.mapSize.set(2048, 2048)
    sun.shadow.radius = 5
    sun.shadow.bias = -0.0004
    sun.shadow.normalBias = reach / 900
    scene.add(sun, sun.target)
    this.reset(atRest)
    this.first = { from, to }
    this.home()
    this.controls.minDistance = 60
    this.controls.maxDistance = 3500
  }

  /** Back to the camera of the scene */
  home(): void {
    this.camera.position.copy(this.first.from)
    this.controls.target.copy(this.first.to)
    this.controls.update()
    this.dirty = true
  }

  /** Back to the start of the scene; at rest = without the first swinging, as the user sees it */
  reset(atRest = false): void {
    const spec = this.spec!
    this.mark(null)
    for (const o of this.views.values()) {
      this.scene.remove(o)
      this.free(o)
    }
    this.views.clear()
    this.dirty = true
    this.sim = new Simulation(spec, this.parts.map((p, i) => ({ name: p.name, shapes: this.shapes![i] })))
    for (const i of this.sim.items) {
      let o: Object3D
      if (i.kind === 'part') {
        const p = this.parts[i.index]
        const m = new Mesh(p.geometry, new MeshStandardMaterial({ color: p.color, roughness: 0.55, metalness: 0.02 }))
        m.castShadow = m.receiveShadow = true
        o = new Group().add(m)
      } else o = thingView(spec.objects![i.index])
      o.userData.item = i
      this.views.set(i, o)
      this.scene.add(o)
    }
    if (atRest) this.sim.settle(4)
    this.sync()
  }

  /** Room and things are made anew for each scene; the parts and the hand stay */
  private free(root: Object3D): void {
    const keep = new Set<unknown>(this.parts.map((p) => p.geometry))
    this.hand.node.traverse((o) => keep.add((o as Mesh).geometry))
    root.traverse((o) => {
      const g = (o as Mesh).geometry
      if (g && !keep.has(g)) g.dispose()
      if (o instanceof DirectionalLight) o.dispose()
    })
  }

  /** Outlines a thing */
  mark(item: Item | null): void {
    if (this.marked === item) return
    this.marked = item
    this.dirty = true
    this.rim.clear()
    this.rim.removeFromParent()
    const view = item && this.views.get(item)
    if (!view) return
    view.updateMatrixWorld(true)
    const inv = view.matrixWorld.clone().invert()
    const add: Mesh[] = []
    view.traverse((o) => {
      if (!(o instanceof Mesh)) return
      for (const look of [maskLook, rimLook]) {
        const m = new Mesh(o.geometry, look)
        m.matrixAutoUpdate = false
        m.matrix.multiplyMatrices(inv, o.matrixWorld)
        m.renderOrder = look === maskLook ? 900 : 901
        add.push(m)
      }
    })
    view.add(this.rim.add(...add))
  }

  /** Something outside changed the picture (size, a new action) */
  touch(): void {
    this.dirty = true
  }

  /** Camera of the scene; without one: everything of the model and the objects in view, a little from the left and above */
  private lookout(spec: ModelScene): { from: Vector3; to: Vector3 } {
    if (spec.view) {
      const [from, to] = [new Vector3(...spec.view.from), new Vector3(...spec.view.to)]
      const way = from.clone().sub(to)
      return { to, from: way.setLength(Math.max(NEAR, way.length())).add(to) }
    }
    const sim = new Simulation(spec, this.parts.map((p, i) => ({ name: p.name, shapes: this.shapes![i] })))
    const lo = new Vector3(Infinity, Infinity, Infinity)
    const hi = lo.clone().negate()
    for (const i of sim.items) {
      const r = new Vector3().setScalar(i.body.radius * 0.8)
      lo.min(i.body.x.clone().sub(r))
      hi.max(i.body.x.clone().add(r))
    }
    const to = lo.clone().add(hi).multiplyScalar(0.5)
    const d = Math.max(NEAR, lo.distanceTo(hi) * 1.3)
    return { to, from: to.clone().addScaledVector(new Vector3(-0.42, -0.86, 0.3).normalize(), d) }
  }

  private sync(): void {
    for (const [i, o] of this.views) {
      i.body.origin(o.position)
      o.quaternion.copy(i.body.q)
    }
    this.hand.show(this.sim!.hand, ROOM_SHAPES[this.spec!.room])
  }

  size(w: number, h: number, ratio: number): void {
    this.gl.setPixelRatio(ratio)
    this.gl.setSize(w, h, false)
    this.camera.aspect = w / h
    // The agent looks at wide pictures; narrower windows open the angle, so the sides stay visible
    this.camera.fov = Math.min(64, (2 * Math.atan(HALF * Math.max(1, WIDE / this.camera.aspect)) * 180) / Math.PI)
    this.camera.updateProjectionMatrix()
    this.dirty = true
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.last = 0
    const loop = (now: number): void => {
      if (!this.running) return
      requestAnimationFrame(loop)
      const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0
      this.last = now
      if (!this.paused) this.rest += dt
      let n = 0
      const sim = this.sim!
      while (this.rest >= STEP && n < 4) {
        // At rest nothing is computed or drawn
        if (sim.busy) {
          sim.step()
          this.dirty = true
          if (sim.world.knock.speed > 150) this.onKnock?.(sim.world.knock.speed, sim.world.knock.mass)
        }
        this.rest -= STEP
        n++
      }
      if (n === 4) this.rest = 0
      this.controls.update()
      if (!this.dirty) return
      this.dirty = false
      this.sync()
      if (this.marked) thick.value = this.camera.position.distanceTo(this.marked.body.x) * 0.0028
      this.gl.render(this.scene, this.camera)
      this.onFrame?.()
    }
    requestAnimationFrame(loop)
  }
  stop(): void {
    this.running = false
  }

  private readonly ray = new Raycaster()
  /** What lies under the pointer (position in −1 … 1), nearest first */
  pick(x: number, y: number): { item: Item; point: Vector3 } | null {
    this.ray.setFromCamera(new Vector2(x, y), this.camera)
    const hit = this.ray.intersectObjects([...this.views.values()], true).find((h) => h.object.parent !== this.rim)
    for (let o: Object3D | null = hit?.object ?? null; o; o = o.parent) if (o.userData.item) return { item: o.userData.item as Item, point: hit!.point }
    return null
  }
  /** Whether the user can pull it: free things anywhere, lids, drawers and cranks along their way */
  canPull(item: Item): boolean {
    return !!this.sim!.way(item) || item.body.movable
  }
  grab(p: { item: Item; point: Vector3 }): Held | null {
    const sim = this.sim!
    const local = p.item.body.toLocal(p.point)
    const at = (): Vector3 => p.item.body.toWorld(local)
    const way = sim.way(p.item)
    if (way) {
      const { action, motion } = way
      const origin = local.clone().add(p.item.body.center)
      // Not more than a quarter turn at once, otherwise a crank would jump by whole turns
      const span = motion.angle && !motion.by ? Math.min(1, 90 / Math.abs(motion.angle)) : 1
      return {
        at,
        move: (x, y) => {
          const now = sim.progress(action)
          let [goal, least] = [now, Infinity]
          for (let i = -40; i <= 40; i++) {
            const m = now + (i / 40) * span
            if (!sim.endless(action) && (m < 0 || m > 1)) continue
            const pose = movedPose(motion, p.item, m)
            const s = this.project(origin.clone().applyQuaternion(pose.rotation).add(pose.position))
            const far = s ? Math.hypot((s.x - x) * this.camera.aspect, s.y - y) + Math.abs(i) * 1e-5 : Infinity
            if (far < least) [goal, least] = [m, far]
          }
          sim.pull(action, goal)
          this.dirty = true
        },
        end: () => sim.pull(null)
      }
    }
    const grip = sim.grab(p.item, p.point)
    if (!grip) return null
    const plane = new Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new Vector3()), p.point)
    return {
      at,
      move: (x, y) => {
        this.ray.setFromCamera(new Vector2(x, y), this.camera)
        this.ray.ray.intersectPlane(plane, grip.target)
        this.dirty = true
      },
      end: () => sim.release(grip)
    }
  }
  /**
   * Where the buttons of a thing go, in −1 … 1 at the height of its middle: right of it, for parts right of the whole model.
   * What the hand holds has them on its left, the arm is on the right.
   */
  edge(item: Item): { at: Vector2; left: boolean } | null {
    const at = this.project(item.body.x)
    if (!at) return null
    const left = item.kind === 'object' && item.body.held
    const p = new Vector3()
    for (const { body } of item.kind === 'part' ? this.sim!.items.filter((i) => i.kind === 'part') : [item])
      for (let i = 0; i < body.points.length; i += Math.ceil(body.points.length / 60)) {
        const x = this.project(body.toWorld(body.points[i], p))?.x
        if (x !== undefined) at.x = left ? Math.min(at.x, x) : Math.max(at.x, x)
      }
    return { at, left }
  }
  /** Position on the screen in −1 … 1; null = behind the camera */
  project(p: Vector3): Vector2 | null {
    const v = p.clone().project(this.camera)
    return v.z > 1 ? null : new Vector2(v.x, v.y)
  }

  /** Eight pictures of one scene, before, during and after an action, with the report */
  film(spec: ModelScene, action: SceneAction | null, seconds: number, w = 480, h = 330): FilmResult {
    this.load(spec)
    this.size(w, h, 1)
    this.controls.update()
    const sim = this.sim!
    const early = sim.overlaps()
    const out = document.createElement('canvas')
    out.width = w * 4
    out.height = h * 2
    const g = out.getContext('2d')!
    let n = 0
    const shoot = (text: string): void => {
      this.sync()
      this.gl.render(this.scene, this.camera)
      const [x, y] = [(n % 4) * w, Math.floor(n / 4) * h]
      g.drawImage(this.gl.domElement, x, y)
      g.font = '600 15px system-ui, sans-serif'
      g.fillStyle = '#fff'
      g.fillRect(x + 6, y + 6, g.measureText(text).width + 12, 24)
      g.fillStyle = '#1d1d21'
      g.fillText(text, x + 12, y + 23)
      n++
    }
    shoot('start')
    sim.settle()
    const calm = sim.report()
    shoot('at rest')
    // The button of a place action may start with the way back
    const name = action && (sim.labelOf(action) ?? action.label)
    if (action) sim.run(action)
    for (let i = 1; i <= 6; i++) {
      for (let t = 0; t < seconds / 6; t += STEP) sim.step()
      shoot(`${name ? `"${name}" ` : ''}+${Math.round((seconds / 6) * i * 10) / 10} s`)
    }
    const end = sim.report()
    return {
      picture: out.toDataURL('image/png'),
      report: { text: ['At rest:', ...calm.text, ...(action ? [`After "${name}":`, ...end.text] : [])], problems: [...new Set([...early, ...calm.problems, ...end.problems])] }
    }
  }

  /** Runs all scenes with all their actions without drawing, and tells what went wrong */
  check(scenes: ModelScene[]): string[] {
    this.shapes ??= this.meshes.map(partShapes)
    const parts = this.parts.map((p, i) => ({ name: p.name, shapes: this.shapes![i] }))
    const out: string[] = []
    const until = performance.now() + CHECK_MS
    for (const scene of scenes) {
      const found = (sim: Simulation, when: string, known: Set<string>): void => {
        for (const p of sim.report().problems) if (!known.has(p)) known.add(p), out.push(`"${scene.name}"${when}: ${p}`)
      }
      const known = new Set<string>()
      const first = new Simulation(scene, parts)
      out.push(...first.overlaps().map((p) => `"${scene.name}": ${p}`))
      first.settle()
      found(first, '', known)
      for (const a of scene.actions ?? []) {
        if (performance.now() > until) {
          out.push(`"${scene.name}": "${a.label}" was not checked, the scenes take too long to compute. Look at it with show.`)
          continue
        }
        const sim = new Simulation(scene, parts)
        sim.settle()
        if (!sim.run(a)) {
          out.push(`"${scene.name}": "${a.label}" does nothing: ${sim.whyNot(a)}`)
          continue
        }
        // Slow slipping shows only after a while
        sim.untilStill(12)
        found(sim, ` after "${a.label}"`, new Set(known))
      }
    }
    return out
  }
}
