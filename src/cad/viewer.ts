// The 3D view inside a model page: turn, section, measure, hide parts, show the drawing. Runs in a sandboxed frame without
// access to the app (also in share links and on the iPhone), only from what the page itself contains.
import {
  AlwaysStencilFunc, BackSide, Box3, BufferAttribute, BufferGeometry, CanvasTexture, Color, DecrementWrapStencilOp, DirectionalLight, DoubleSide, FrontSide, HemisphereLight,
  IncrementWrapStencilOp, Line, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshStandardMaterial, NotEqualStencilFunc, PerspectiveCamera, Plane, PlaneGeometry,
  Points, PointsMaterial, Raycaster, RepeatWrapping, ReplaceStencilOp, Scene, SRGBColorSpace, Vector2, Vector3, WebGLRenderer
} from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { MODEL_DRAWN, unpackGeometry, type ModelCircle, type ModelInfo, type SectionSetting, type ModelSizePreview, type SnapshotOptions, type Vec3 } from '@shared/model3d'
import type { FilmAnswer, FilmOptions } from '@shared/model-scene'
import { LOAD_CSS, loadTabs, type LoadTabs } from './load/view'
import { TRY_CSS, tryView } from './try/view'
import { nearestOnSegment, onCircle } from './pick'
import { stepsTab, STEPS_CSS, type Stage, type StepsTab } from './steps'
import { SIZES_CSS, sizesPanel, unzip } from './sizes'
import { translator, viewerLanguage } from './viewer-text'

type Axis = SectionSetting['axis']
const ZERO = new Vector3()
const middle = (g: BufferGeometry): Vector3 => (g.boundingBox ?? (g.computeBoundingBox(), g.boundingBox!)).getCenter(new Vector3())

const VIEWS: Record<string, [number, number, number]> = {
  Iso: [1, -1.25, 0.9], Front: [0, -1, 0], Back: [0, 1, 0], Left: [-1, 0, 0], Right: [1, 0, 0], Top: [0, 0, 1], Bottom: [0, 0, -1]
}

const CSS = `
.m-root{position:absolute;inset:0;--bg:#f3f3f1;--card:#ffffffee;--solid:#fff;--ink:#26262a;--mute:#6c6c75;--line:#0000001c;--on:#26262a;--onink:#fff;background:var(--bg);color:var(--ink);font:13px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-user-select:none;user-select:none}
@media(prefers-color-scheme:dark){.m-root{--bg:#1d1d20;--card:#2a2a2eee;--solid:#2a2a2e;--ink:#ececef;--mute:#a2a2ab;--line:#ffffff22;--on:#ececef;--onink:#1d1d20}}
.m-root canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none}
.m-bar{position:absolute;left:50%;bottom:calc(14px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;gap:2px;padding:4px;max-width:calc(100% - 20px);box-sizing:border-box;overflow-x:auto;scrollbar-width:none}
.m-card{background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 2px 10px #0000001a}
.m-root button,.m-root select{font:inherit;color:inherit;background:none;border:0;border-radius:8px;height:32px;padding:0 11px;white-space:nowrap;cursor:pointer}
.m-root button:hover{background:var(--line)}
.m-root button:focus-visible,.m-root select:focus-visible,.m-root input:focus-visible{outline:2px solid #4a7fd6;outline-offset:1px}
.m-root button[aria-pressed=true]{background:var(--on);color:var(--onink)}
.m-tabs{position:absolute;left:50%;top:12px;transform:translateX(-50%);display:flex;gap:2px;padding:3px}
.m-tabs button{height:28px}
.m-side{position:absolute;left:12px;top:56px;width:230px;max-width:calc(100% - 24px);max-height:calc(100% - 134px);overflow:auto;box-sizing:border-box;padding:6px}
.m-part{display:flex;align-items:center;gap:8px;width:100%;height:auto!important;padding:6px 8px!important;text-align:left}
.m-part i{width:12px;height:12px;border-radius:4px;flex:none;border:1px solid var(--line)}
.m-part span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.m-part small{color:var(--mute);display:block;overflow:hidden;text-overflow:ellipsis}
.m-part.off{opacity:.45}
.m-size{position:absolute;right:14px;top:16px;color:var(--mute);font-variant-numeric:tabular-nums}
.m-size.low{top:56px}
.m-panel{position:absolute;left:50%;bottom:calc(64px + env(safe-area-inset-bottom));transform:translateX(-50%);padding:6px 10px;display:flex;gap:8px;align-items:center;max-width:calc(100% - 20px);box-sizing:border-box}
.m-panel input{width:min(240px,40vw);accent-color:var(--on)}
.m-panel output{font-variant-numeric:tabular-nums;min-width:64px;text-align:right}
.m-measure{flex-direction:column;align-items:flex-start;gap:1px;font-variant-numeric:tabular-nums}
.m-measure b{font-size:16px}
.m-measure small{color:var(--mute)}
.m-sheet{position:absolute;inset:0;overflow:hidden;touch-action:none;background:#dcdcda;cursor:grab}
.m-sheet img{position:absolute;left:0;top:0;transform-origin:0 0;background:#fff;box-shadow:0 2px 14px #0003;pointer-events:none}
.m-note{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;color:var(--mute)}
.m-root [hidden]{display:none!important}
.m-thumb>*:not(canvas){display:none!important}
@media(max-width:620px){.m-size,.m-size.low{top:62px;right:0;left:0;text-align:center;pointer-events:none}.m-panel{width:max-content;gap:4px;padding:5px 6px;bottom:calc(68px + env(safe-area-inset-bottom))}.m-panel button{padding:0 9px}.m-panel input{width:auto;flex:1 1 90px;min-width:60px}.m-panel output{min-width:54px}.m-side{top:56px;max-height:45%}.m-root button,.m-root select{height:38px}.m-bar button,.m-bar select{padding:0 7px;font-size:12px}.m-bar{left:10px;right:10px;transform:none;width:max-content;margin:0 auto}}
`

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text) e.textContent = text
  return e
}

/** Diagonal hatching for the cut faces */
function hatch(color: Color): CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = `#${color.clone().lerp(new Color('#ffffff'), 0.35).getHexString()}`
  g.fillRect(0, 0, 64, 64)
  g.strokeStyle = `#${color.clone().lerp(new Color('#000000'), 0.45).getHexString()}`
  g.lineWidth = 5
  g.beginPath()
  for (const d of [-64, 0, 64]) (g.moveTo(d - 4, 68), g.lineTo(d + 68, -4))
  g.stroke()
  const t = new CanvasTexture(c)
  t.wrapS = t.wrapT = RepeatWrapping
  t.colorSpace = SRGBColorSpace
  return t
}

interface Pick {
  point: Vector3
  kind: 'Circle' | 'Corner' | 'Edge' | 'Face'
  circle?: ModelCircle
  normal?: Vector3
}

let current: { steps: (sheet: boolean) => string[]; loads: (i: number) => string; snapshot: (o: SnapshotOptions) => string; film: (o: FilmOptions) => FilmAnswer | null } | null = null
/** Four views in one picture (data URL) for the agent; only the app calls this in its hidden window. */
export const snapshot = (o: SnapshotOptions = {}): string => current?.snapshot(o) ?? ''

/** One scene as eight pictures with a report, for the agent as well */
export const film = (o: FilmOptions): FilmAnswer | null => current?.film(o) ?? null

/** Four pictures of a load test for the agent */
export const loadPicture = (i: number): string => current?.loads(i) ?? ''

/** Pictures of the building steps: one each (JPEG) for the PDF, or all in one (PNG) for the agent */
export const stepPictures = (sheet: boolean): string[] => current?.steps(sheet) ?? []

export function start(host: HTMLElement, info: ModelInfo, data: Uint8Array, loads?: Uint8Array): void {
  const lang = viewerLanguage(location.hash, navigator.language)
  const t = translator(lang)
  document.documentElement.lang = lang
  const num = (n: number, d = 2): string => n.toLocaleString(lang, { maximumFractionDigits: d })
  let model = unpackGeometry(data)
  host.replaceChildren()
  const style = el('style')
  style.textContent = CSS + TRY_CSS + LOAD_CSS + SIZES_CSS + STEPS_CSS
  // Thumbnails show only the part (hub/thumbnail-render.ts)
  const root = el('div', /[#&]thumb/.test(location.hash) ? 'm-root m-thumb' : 'm-root')
  host.append(style, root)

  let renderer: WebGLRenderer | null = null
  try {
    renderer = new WebGLRenderer({ antialias: true, stencil: true })
  } catch {
    /* no WebGL: the drawing still works */
  }
  const sheet = drawingSheet(model.drawing, t)
  if (!renderer) {
    if (model.drawing) root.append(sheet.node)
    root.append(Object.assign(el('div', model.drawing ? 'm-tabs m-card' : 'm-note', t('This device cannot show the 3D view (no WebGL).')), {}))
    sheet.fit()
    return
  }
  const gl = renderer
  gl.localClippingEnabled = true

  // ---------- Scene ----------
  const min = new Vector3(...info.min)
  const size = new Vector3(...info.size)
  const center = min.clone().addScaledVector(size, 0.5)
  let diag = Math.max(size.length(), 0.001)
  /** The size the distance of the camera was chosen for */
  let seen = diag
  const scene = new Scene()
  const camera = new PerspectiveCamera(30, 1)
  camera.up.set(0, 0, 1)
  scene.add(new HemisphereLight('#ffffff', '#9a9aa5', 1.7), camera)
  const key = new DirectionalLight('#ffffff', 2)
  key.position.set(-0.6, 0.9, 1)
  camera.add(key, key.target)
  key.target.position.set(0, 0, -1)

  const plane = new Plane(new Vector3(-1, 0, 0), 0)
  let section: SectionSetting | null = null
  const build = (infos: ModelInfo['parts']) => model.parts.map((p, i) => {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(p.positions, 3))
    g.setAttribute('normal', new BufferAttribute(p.normals, 3, true))
    g.setIndex(new BufferAttribute(p.indices, 1))
    const color = new Color(infos[i]?.color ?? '#8fa3b8')
    const body = new Mesh(g, new MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.05, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }))
    body.renderOrder = 1000
    const eg = new BufferGeometry()
    eg.setAttribute('position', new BufferAttribute(p.edges, 3))
    const edges = new LineSegments(eg, new LineBasicMaterial({ color: color.clone().lerp(new Color('#000000'), 0.65) }))
    edges.renderOrder = 1001
    // Cut face: back faces count up, front faces count down; where something is left, the ray is inside the body
    const counter = (side: typeof BackSide | typeof FrontSide, op: typeof IncrementWrapStencilOp | typeof DecrementWrapStencilOp): Mesh => {
      const m = new Mesh(g, new MeshBasicMaterial({ side, depthWrite: false, depthTest: false, colorWrite: false, stencilWrite: true, stencilFunc: AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op, clippingPlanes: [plane] }))
      m.renderOrder = i
      return m
    }
    const map = hatch(color)
    map.repeat.setScalar(75)
    const cap = new Mesh(new PlaneGeometry(diag * 2.5, diag * 2.5), new MeshBasicMaterial({ map, side: DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: NotEqualStencilFunc, stencilFail: ReplaceStencilOp, stencilZFail: ReplaceStencilOp, stencilZPass: ReplaceStencilOp }))
    cap.renderOrder = i + 0.5
    cap.onAfterRender = (r) => r.clearStencil()
    const cut = [counter(BackSide, IncrementWrapStencilOp), counter(FrontSide, DecrementWrapStencilOp), cap]
    scene.add(body, edges, ...cut)
    return { body, edges, cut, cap, on: true }
  })
  const parts = build(info.parts)
  let showEdges = true
  /** Load test: this part is drawn by the test itself, the others are only hinted at */
  let tested: number | null = null
  /** Building instructions: only these parts, the new ones on their way */
  let stage: Stage | null = null
  const ways = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: '#d9822b', transparent: true, opacity: 0.8 }))
  ways.renderOrder = 1002
  ways.visible = false
  scene.add(ways)
  const applySection = (): void => {
    if (section) {
      const k = section.axis === 'x' ? 0 : section.axis === 'y' ? 1 : 2
      const at = section.at ?? center.getComponent(k)
      const n = new Vector3().setComponent(k, section.flip ? 1 : -1)
      // For Y the front half goes away by default, so the cut face looks at the viewer
      if (k === 1) n.negate()
      plane.set(n, -n.getComponent(k) * at)
      for (const p of parts) {
        p.cap.position.copy(center).setComponent(k, at)
        p.cap.lookAt(p.cap.position.clone().add(n))
      }
    }
    const lines: number[] = []
    for (const [i, p] of parts.entries()) {
      const on = stage ? stage.seen.has(i) : p.on
      const way = stage?.fresh.get(i)
      p.body.visible = on && tested !== i
      p.edges.visible = on && (showEdges || !!stage) && tested !== i
      p.body.material.emissive.set(way ? '#8a4a08' : '#000000')
      for (const o of [p.body, p.edges]) o.position.copy(way ?? ZERO)
      if (way && way.lengthSq() > 1) {
        const c = middle(p.body.geometry)
        lines.push(...c.toArray(), ...c.clone().add(way).toArray())
      }
      const faint = tested !== null
      for (const [m, o] of [[p.body.material, 0.07], [p.edges.material, 0.15]] as const) {
        if (m.transparent !== faint) m.needsUpdate = true
        Object.assign(m, { transparent: faint, opacity: faint ? o : 1, depthWrite: !faint })
      }
      for (const m of [p.body.material, p.edges.material]) m.clippingPlanes = section ? [plane] : null
      for (const c of p.cut) c.visible = p.on && !!section
    }
    ways.visible = lines.length > 0
    if (lines.length) ways.geometry.setAttribute('position', new BufferAttribute(new Float32Array(lines), 3))
    draw()
  }

  const controls = new OrbitControls(camera, gl.domElement)
  controls.enableDamping = false
  // The distance varies a lot with the angle of view, so near and far follow the camera (precision of the depth buffer)
  const clip = (): void => {
    const d = camera.position.distanceTo(center)
    const reach = diag * 2 + Math.max(0, ...[...(stage?.fresh.values() ?? [])].map((w) => w.length())) * 2
    camera.near = Math.max(diag / 100, d - reach)
    camera.far = d + reach
    camera.updateProjectionMatrix()
  }
  controls.addEventListener('change', () => {
    clip()
    draw()
  })
  /** The whole model in the picture, or a box around parts of it; room: share of the picture that is free, across and down */
  const look = (dir: [number, number, number], aspect = camera.aspect, box = { center, size }, room = [1, 1]): void => {
    const d = new Vector3(...dir).normalize()
    // Straight from above or below the camera needs a small tilt, otherwise "up" is undefined
    if (Math.abs(d.z) > 0.999) d.set(0, -0.0005 * Math.sign(d.z), d.z).normalize()
    // From the front, side or top almost without perspective, as in a drawing: walls of a hole do not hide it
    camera.fov = d.toArray().filter((x) => Math.abs(x) > 0.01).length === 1 ? 3 : 30
    camera.aspect = aspect
    camera.position.copy(box.center).add(d)
    camera.lookAt(box.center)
    camera.updateMatrixWorld()
    // Distance at which all eight corners are in the picture
    const inv = camera.matrixWorld.clone().setPosition(0, 0, 0).invert()
    const tan = Math.tan((camera.fov * Math.PI) / 360)
    let dist = box.size.length() * 0.6
    for (let i = 0; i < 8; i++) {
      const c = new Vector3((i & 1 ? 0.5 : -0.5) * box.size.x, (i & 2 ? 0.5 : -0.5) * box.size.y, (i & 4 ? 0.5 : -0.5) * box.size.z).applyMatrix4(inv)
      dist = Math.max(dist, c.z + Math.abs(c.y) / tan / room[1], c.z + Math.abs(c.x) / (tan * aspect) / room[0])
    }
    camera.position.copy(box.center).addScaledVector(d, dist * 1.22)
    clip()
    controls.target.copy(box.center)
    seen = diag
    controls.update()
  }

  /** The user has turned or zoomed: the view is theirs until "Fit" */
  let own = false
  controls.addEventListener('start', () => (own = true))
  /** Part of the picture that the open panel with the sizes leaves free: beside it, or below it in a narrow window */
  const free = (): { room: [number, number]; x: number; y: number } => {
    const [w, h] = [root.clientWidth, root.clientHeight]
    const panel = root.querySelector<HTMLElement>('.m-sizes')
    if (!panel || panel.hidden || panel.style.visibility === 'hidden' || !w || !h) return { room: [1, 1], x: 0, y: 0 }
    if (w > 620) return { room: [Math.max(0.3, (w - panel.offsetWidth - 12) / w), 1], x: -(panel.offsetWidth + 12) / 2, y: 0 }
    const [top, below] = [panel.offsetTop + panel.offsetHeight, 70]
    return { room: [1, Math.max(0.2, (h - top - below) / h)], x: 0, y: (below - top) / 2 }
  }
  /** Moves the picture into the free part; fit: the whole model again */
  const settle = (fit: boolean, dir?: [number, number, number]): void => {
    const { room, x, y } = free()
    if (fit) {
      own = false
      look(dir ?? camera.position.clone().sub(controls.target).toArray(), camera.aspect, undefined, room)
    }
    if (x || y) camera.setViewOffset(root.clientWidth, root.clientHeight, x, y, root.clientWidth, root.clientHeight)
    else camera.clearViewOffset()
    draw()
  }
  let plain = true

  let tests: LoadTabs | null = null
  let queued = false
  let fitted = false
  let announced = false
  const draw = (): void => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      gl.render(scene, camera)
      tests?.frame()
      // The thumbnail is taken once the part is really there (hub/thumbnail-render.ts)
      if (fitted && !announced && root.classList.contains('m-thumb')) {
        announced = true
        requestAnimationFrame(() => parent.postMessage(MODEL_DRAWN, '*'))
      }
    })
  }
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const paper = (): void => {
    gl.setClearColor(dark.matches ? '#1d1d20' : '#f3f3f1')
    draw()
  }
  dark.addEventListener('change', paper)
  // After a loss of the graphics memory the background would be black
  gl.domElement.addEventListener('webglcontextrestored', paper)
  const resize = (): void => {
    const w = root.clientWidth
    const h = root.clientHeight
    if (!w || !h) return
    gl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    gl.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    if (!fitted) {
      fitted = true
      look(VIEWS.Iso)
    }
    if (plain) settle(!own)
    draw()
  }

  // ---------- Load tests ----------
  tests = info.loads?.length && loads
    ? loadTabs(info, model.parts, loads, {
        root, gl, scene, camera, target: controls.target, diag, draw, look, t, num,
        moved: () => {
          controls.update()
          clip()
          draw()
        },
        only: (i) => {
          tested = i
          applySection()
        }
      })
    : null

  // ---------- Measuring ----------
  let measuring = false
  let picks: Pick[] = []
  const marks = new Points(new BufferGeometry(), new PointsMaterial({ color: '#e0552b', size: 11, sizeAttenuation: false, depthTest: false }))
  const link = new Line(new BufferGeometry(), new LineBasicMaterial({ color: '#e0552b', depthTest: false }))
  marks.renderOrder = link.renderOrder = 2000
  marks.visible = link.visible = false
  scene.add(marks, link)
  const ray = new Raycaster()
  const pickAt = (x: number, y: number): Pick | null => {
    const w = root.clientWidth
    const h = root.clientHeight
    ray.setFromCamera(new Vector2((x / w) * 2 - 1, 1 - (y / h) * 2), camera)
    const hits = ray.intersectObjects(parts.filter((p) => p.on).map((p) => p.body), false)
    const hit = hits.find((q) => !section || plane.distanceToPoint(q.point) >= -diag * 1e-6)
    let face: Pick | null = null
    if (hit) {
      const n = hit.face!.normal.clone()
      face = { point: hit.point, normal: n, kind: 'Face' }
      // Seen from the inside: the ray went in through the cut face
      if (section && n.dot(ray.ray.direction) > 0) {
        const p = ray.ray.intersectPlane(plane, new Vector3())
        if (p) face = { point: p, normal: plane.normal.clone(), kind: 'Face' }
      }
    }
    // Edges within 10 px win over the face behind them, but only those that are not hidden behind it
    const limit = face ? face.point.distanceTo(camera.position) + diag * 0.01 : Infinity
    const cursor = new Vector2(x, y)
    const screen = (v: Vector3): Vector2 => {
      const q = v.clone().project(camera)
      return new Vector2(((q.x + 1) / 2) * w, ((1 - q.y) / 2) * h)
    }
    let best: { d: number; point: Vector3; corner: boolean } | null = null
    const a = new Vector3()
    const b = new Vector3()
    if (showEdges)
      for (const p of parts) {
        if (!p.on) continue
        const e = p.edges.geometry.getAttribute('position')
        for (let i = 0; i + 1 < e.count; i += 2) {
          a.fromBufferAttribute(e, i)
          b.fromBufferAttribute(e, i + 1)
          const sa = screen(a)
          const sb = screen(b)
          const { d, k } = nearestOnSegment(cursor, sa, sb)
          if (d > 10 || (best && d >= best.d)) continue
          const end = k < 0.5 ? (sa.distanceTo(cursor) < 10 ? a : null) : sb.distanceTo(cursor) < 10 ? b : null
          const point = end ? end.clone() : a.clone().lerp(b, k)
          if (point.distanceTo(camera.position) > limit || (section && plane.distanceToPoint(point) < -diag * 1e-6)) continue
          best = { d, point, corner: !!end }
        }
      }
    if (!best) return face
    const p = best.point
    const circle = model.circles.find((c) => onCircle([p.x, p.y, p.z], c, diag * 2e-3))
    if (circle) return { point: new Vector3(...circle.c), kind: 'Circle', circle }
    return { point: p, kind: best.corner ? 'Corner' : 'Edge' }
  }
  const showPicks = (): void => {
    const pos = new Float32Array(picks.flatMap((p) => p.point.toArray()))
    for (const o of [marks, link]) {
      o.geometry.dispose()
      o.geometry = new BufferGeometry()
      o.geometry.setAttribute('position', new BufferAttribute(pos, 3))
    }
    marks.visible = picks.length > 0
    link.visible = picks.length === 2
    const lines: HTMLElement[] = []
    const label = (p: Pick): string => (p.circle ? `${t('Circle')} Ø ${num(p.circle.r * 2)} mm` : t(p.kind))
    if (picks.length < 2) lines.push(el('span', '', t(picks.length ? 'Now the second point.' : 'Click two points. Holes snap to their center.')))
    else {
      const d = picks[1].point.clone().sub(picks[0].point)
      const [m, n] = [picks[0].normal, picks[1].normal]
      lines.push(el('b', '', `${t('Distance')} ${num(d.length())} mm`), el('span', '', `X ${num(Math.abs(d.x))} · Y ${num(Math.abs(d.y))} · Z ${num(Math.abs(d.z))}`))
      const [c, e] = picks.map((p) => p.circle && new Vector3(...p.circle.n))
      if (c && e && Math.abs(c.dot(e)) > 0.9999) lines.push(el('span', '', `${t('Between the axes')} ${num(d.clone().addScaledVector(c, -d.dot(c)).length())} mm`))
      if (m && n && Math.abs(m.dot(n)) > 0.9999) lines.push(el('span', '', `${t('Between the faces')} ${num(Math.abs(d.dot(m)))} mm`))
    }
    if (picks.length) lines.push(el('small', '', picks.map(label).join(' – ')))
    measurePanel.replaceChildren(...lines)
    draw()
  }
  let down: { x: number; y: number } | null = null
  gl.domElement.addEventListener('pointerdown', (e) => (down = e.isPrimary ? { x: e.clientX, y: e.clientY } : null))
  gl.domElement.addEventListener('pointerup', (e) => {
    if (!measuring || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return
    const r = root.getBoundingClientRect()
    const p = pickAt(e.clientX - r.left, e.clientY - r.top)
    if (!p) return
    picks = picks.length === 2 ? [p] : [...picks, p]
    showPicks()
  })

  // ---------- Controls ----------
  const bar = el('div', 'm-bar m-card')
  const button = (label: string, onClick: () => void, pressed?: boolean): HTMLButtonElement => {
    const b = el('button', '', t(label))
    b.type = 'button'
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed))
    b.addEventListener('click', onClick)
    return b
  }
  const views = el('select')
  views.setAttribute('aria-label', t('View'))
  for (const v of Object.keys(VIEWS)) views.append(Object.assign(el('option', '', t(v)), { value: v }))
  views.addEventListener('change', () => settle(true, VIEWS[views.value]))
  const sectionPanel = el('div', 'm-panel m-card')
  const measurePanel = el('div', 'm-panel m-card m-measure')
  measurePanel.setAttribute('role', 'status')
  sectionPanel.hidden = measurePanel.hidden = true
  const range = el('input')
  range.type = 'range'
  range.setAttribute('aria-label', t('Section position'))
  const where = el('output')
  const axes = (['x', 'y', 'z'] as Axis[]).map((a) => button(a.toUpperCase(), () => setSection({ axis: a }), false))
  const setSection = (s: SectionSetting | null): void => {
    section = s
    if (s) {
      const k = { x: 0, y: 1, z: 2 }[s.axis]
      const lo = min.getComponent(k)
      const len = size.getComponent(k)
      range.min = String(lo)
      range.max = String(lo + len)
      range.step = String(len / 500)
      if (s.at === undefined) s.at = lo + len / 2
      range.value = String(s.at)
      where.textContent = `${num(s.at, 1)} mm`
      axes.forEach((b, i) => b.setAttribute('aria-pressed', String(i === k)))
    }
    panels()
    applySection()
  }
  range.addEventListener('input', () => section && setSection({ ...section, at: Number(range.value) }))
  sectionPanel.append(...axes, range, where, button('Flip side', () => section && setSection({ ...section, flip: !section.flip })))
  const sectionButton = button('Section', () => setSection(section ? null : { axis: 'y' }), false)
  const measureButton = button('Measure', () => setMeasuring(!measuring), false)
  const setMeasuring = (on: boolean): void => {
    measuring = on
    picks = []
    gl.domElement.style.cursor = on ? 'crosshair' : ''
    showPicks()
    panels()
  }
  const panels = (): void => {
    sectionButton.setAttribute('aria-pressed', String(!!section))
    measureButton.setAttribute('aria-pressed', String(measuring))
    sectionPanel.hidden = !section
    measurePanel.hidden = !measuring
    // Both open: the measurement sits above the slider
    measurePanel.style.marginBottom = section ? '54px' : ''
  }
  const edgeButton = button('Edges', () => {
    showEdges = !showEdges
    edgeButton.setAttribute('aria-pressed', String(showEdges))
    applySection()
  }, true)
  const list = el('div', 'm-side m-card')
  const side = (open: 'parts' | 'sizes' | null): void => {
    list.hidden = open !== 'parts'
    sizes.node.hidden = open !== 'sizes'
    listButton.setAttribute('aria-pressed', String(open === 'parts'))
    sizesButton.setAttribute('aria-pressed', String(open === 'sizes'))
    settle(!own)
  }
  const listButton = button('Parts', () => side(list.hidden ? 'parts' : null), false)
  const sizesButton = button('Sizes', () => side(sizes.node.hidden ? 'sizes' : null), false)
  const sizes = sizesPanel(info, { t, button }, swap, () => {
    sizesButton.hidden = false
    // Beside the part in a wide window; in a narrow one it would cover it
    if (root.clientWidth >= 760 && list.hidden) side('sizes')
  })
  list.hidden = sizes.node.hidden = sizesButton.hidden = true
  const listParts = (infos: ModelInfo['parts']): void => list.replaceChildren(...infos.map((p, i) => {
    const b = el('button', 'm-part')
    b.type = 'button'
    const dot = el('i')
    dot.style.background = p.color
    const name = el('span', '', p.name)
    name.append(el('small', '', `${p.size.map((n) => num(n, 1)).join(' × ')} mm · ${num(p.volume / 1000)} cm³`))
    b.append(dot, name)
    const mark = (): void => {
      b.classList.toggle('off', !parts[i].on)
      b.setAttribute('aria-label', `${t(parts[i].on ? 'Hide' : 'Show')}: ${p.name}`)
    }
    mark()
    b.addEventListener('click', () => {
      parts[i].on = !parts[i].on
      mark()
      applySection()
    })
    return b
  }))
  listParts(info.parts)
  bar.append(views, button('Fit', () => settle(true)), sectionButton, measureButton, edgeButton, listButton, sizesButton)
  const three = [gl.domElement, bar, list, sizes.node, sectionPanel, measurePanel]
  const tabs = el('div', 'm-tabs m-card')
  const scenes = info.scenes?.length ? tryView(info.scenes, info, parts.map((p) => p.body.geometry), model.parts, { t, button }) : null
  /** Everything that belongs to a step, with the new parts at their place and at their distance */
  const around = (s: Stage): { center: Vector3; size: Vector3 } => {
    const b = new Box3()
    for (const i of s.seen) {
      const g = parts[i]?.body.geometry
      if (!g) continue
      const own = g.boundingBox ?? (g.computeBoundingBox(), g.boundingBox!)
      b.union(own)
      const way = s.fresh.get(i)
      if (way) b.union(own.clone().translate(way))
    }
    return b.isEmpty() ? { center, size } : { center: b.getCenter(new Vector3()), size: b.getSize(new Vector3()) }
  }
  const steps: StepsTab | null = info.steps?.steps.length
    ? stepsTab(info, {
        root, t, num,
        stage: (s) => {
          stage = s
          if (!s) camera.clearViewOffset()
          applySection()
        },
        aim: (dir, s, right, below) => {
          const [w, h] = [root.clientWidth, root.clientHeight]
          if (!w || !h) return
          const top = w > 620 ? 48 : 96
          stage = s
          look(dir, w / h, around(s), [Math.max(0.2, (w - right) / w), Math.max(0.2, (h - below - top) / h)])
          camera.setViewOffset(w, h, right / 2, (below - top) / 2, w, h)
          draw()
        },
        shoot: (dir, s, w, h) => {
          stage = s
          camera.clearViewOffset()
          gl.setPixelRatio(1)
          gl.setSize(w, h, false)
          gl.setClearColor('#ffffff')
          applySection()
          look(dir, w / h, around(s))
          gl.render(scene, camera)
          const c = el('canvas')
          c.width = w
          c.height = h
          c.getContext('2d')!.drawImage(gl.domElement, 0, 0)
          return c
        }
      })
    : null
  type Tab = '3D' | 'Drawing' | 'Try it' | 'Instructions' | number
  /** With many tabs in a narrow window: the chosen one stays in sight */
  function toChosen(): void {
    const b = tabs.querySelector<HTMLElement>('[aria-pressed=true]')
    if (b) tabs.scrollLeft = b.offsetLeft - (tabs.clientWidth - b.offsetWidth) / 2
    // Both next to each other do not always fit
    total.classList.toggle('low', tabs.offsetLeft + tabs.offsetWidth / 2 > total.offsetLeft - 8)
  }
  const show = (tab: Tab): void => {
    plain = tab === '3D'
    const test = typeof tab === 'number' ? tab : null
    sheet.node.hidden = tab !== 'Drawing'
    for (const [name, b] of tabButtons) b.setAttribute('aria-pressed', String(name === tab))
    for (const e of [...three, total]) e.style.visibility = tab === '3D' || ((test !== null || tab === 'Instructions') && e === gl.domElement) ? '' : 'hidden'
    if (tab === 'Drawing') sheet.fit()
    if (test !== null || tab === 'Instructions') {
      setSection(null)
      setMeasuring(false)
    }
    // The one that lets go of the camera goes first
    if (tab !== 'Instructions') steps?.show(false)
    tests?.show(test)
    if (tab === 'Instructions') steps?.show(true)
    toChosen()
    scenes?.show(tab === 'Try it')
    if (plain) settle(!own)
  }
  const tabButtons = ['3D', 'Drawing', ...(steps ? ['Instructions'] : []), ...(scenes ? ['Try it'] : [])].map((n): [Tab, HTMLButtonElement] => [n as Tab, button(n, () => show(n as Tab), n === '3D')])
  info.loads?.forEach((c, i) => {
    if (!tests) return
    const b = button('', () => show(i), false)
    b.textContent = c.name
    tabButtons.push([i, b])
  })
  tabs.append(...tabButtons.map(([, b]) => b))
  sheet.node.hidden = true
  const overall = (s: Vec3): string => `${s.map((n) => num(n, 1)).join(' × ')} mm`
  const total = el('div', 'm-size', overall(info.size))
  gl.domElement.setAttribute('aria-label', info.title)
  root.append(gl.domElement, total, list, sizes.node, sectionPanel, measurePanel, bar, sheet.node, ...(scenes ? [scenes.node] : []), ...(tests ? [tests.node] : []), ...(steps ? [steps.node] : []), tabs)
  /** The same model with other sizes: only the shape changes, the view stays */
  async function swap({ info: next, data: packed }: ModelSizePreview): Promise<void> {
    model = unpackGeometry(await unzip(packed))
    const hidden = parts.map((p) => !p.on)
    for (const p of parts) {
      scene.remove(p.body, p.edges, ...p.cut)
      p.cap.material.map?.dispose()
      for (const m of [p.body, p.edges, ...p.cut]) {
        m.geometry.dispose()
        ;(m.material as MeshBasicMaterial).dispose()
      }
    }
    const before = center.clone()
    min.set(...next.min)
    size.set(...next.size)
    center.copy(min).addScaledVector(size, 0.5)
    diag = Math.max(size.length(), 0.001)
    parts.splice(0, parts.length, ...build(next.parts))
    parts.forEach((p, i) => (p.on = !hidden[i]))
    listParts(next.parts)
    total.textContent = overall(next.size)
    sheet.set(model.drawing)
    // The part stays in the middle; if it outgrows the picture, the camera moves back
    const away = camera.position.clone().sub(controls.target)
    controls.target.add(center).sub(before)
    if (diag > seen * 1.15) {
      away.multiplyScalar(diag / seen)
      seen = diag
    }
    camera.position.copy(controls.target).add(away)
    controls.update()
    clip()
    picks = []
    showPicks()
    if (section) {
      const k = { x: 0, y: 1, z: 2 }[section.axis]
      const lo = min.getComponent(k)
      setSection({ ...section, at: Math.min(lo + size.getComponent(k), Math.max(lo, section.at ?? lo)) })
    } else applySection()
  }
  window.addEventListener('keydown', (e) => e.key === 'Escape' && measuring && setMeasuring(false))
  new ResizeObserver(() => {
    resize()
    if (!sheet.node.hidden) sheet.fit()
    scenes?.resize()
    tests?.resize()
    steps?.resize()
    toChosen()
  }).observe(root)
  paper()
  applySection()
  resize()

  current = {
    steps: (sheet) => {
      const shots = steps?.pictures(sheet) ?? []
      stage = null
      applySection()
      fitted = false
      paper()
      resize()
      return shots
    },
    snapshot: ({ width = 1200, height = 900, section: cut = null }) => {
      camera.clearViewOffset()
      const before = section
      setSection(cut)
      const out = el('canvas')
      out.width = width
      out.height = height
      const g = out.getContext('2d')!
      const w = Math.floor(width / 2)
      const h = Math.floor(height / 2)
      gl.setPixelRatio(1)
      gl.setSize(w, h, false)
      gl.setClearColor('#f3f3f1')
      const shots: [string, [number, number, number]][] = [['iso', VIEWS.Iso], ['iso from behind and below', [-1, 1.25, -0.9]], ['front', VIEWS.Front], ['top', VIEWS.Top]]
      shots.forEach(([label, dir], i) => {
        look(dir, w / h)
        gl.render(scene, camera)
        const x = (i % 2) * w
        const y = Math.floor(i / 2) * h
        g.drawImage(gl.domElement, x, y)
        g.strokeStyle = '#c9c9c6'
        g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
        g.fillStyle = '#55555c'
        g.font = '15px system-ui, sans-serif'
        g.fillText(label, x + 12, y + 24)
      })
      section = before
      setSection(before)
      fitted = false
      paper()
      resize()
      return out.toDataURL('image/png')
    },
    loads: (i) => {
      const url = tests?.picture(i) ?? ''
      fitted = false
      paper()
      resize()
      return url
    },
    film: (o) => scenes?.film(o) ?? null
  }
}

/** Drawing sheet with zooming (wheel, pinch) and panning */
function drawingSheet(svg: string, t: (s: string) => string): { node: HTMLElement; fit: () => void; set: (svg: string) => void } {
  const node = el('div', 'm-sheet')
  if (!svg) {
    node.append(el('div', 'm-note', t('There is no drawing for this model.')))
    return { node, fit: () => undefined, set: () => undefined }
  }
  const img = el('img')
  img.alt = t('Drawing')
  img.draggable = false
  // As an image, scripts in the SVG would never run
  const set = (s: string): void => void (img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`)
  set(svg)
  node.append(img)
  const [W, H] = [420, 297]
  let k = 1
  let x = 0
  let y = 0
  const apply = (): void => {
    // Real size instead of a CSS scale keeps the lines sharp
    img.style.width = `${W * k}px`
    img.style.height = `${H * k}px`
    img.style.transform = `translate(${x}px,${y}px)`
  }
  const fit = (): void => {
    const w = node.clientWidth
    const h = node.clientHeight - 56
    if (!w || h <= 0) return
    k = Math.min((w - 24) / W, (h - 16) / H)
    x = (w - W * k) / 2
    y = 52 + (h - H * k) / 2
    apply()
  }
  const zoom = (f: number, px: number, py: number): void => {
    const n = Math.max(0.4, Math.min(30, k * f))
    x = px - ((px - x) * n) / k
    y = py - ((py - y) * n) / k
    k = n
    apply()
  }
  node.addEventListener('wheel', (e) => {
    e.preventDefault()
    if (e.ctrlKey || e.deltaMode || Math.abs(e.deltaY) >= 40) zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.offsetX, e.offsetY)
    else {
      x -= e.deltaX
      y -= e.deltaY
      apply()
    }
  }, { passive: false })
  const fingers = new Map<number, { x: number; y: number }>()
  node.addEventListener('pointerdown', (e) => {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    node.setPointerCapture(e.pointerId)
  })
  node.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId)
    if (!f) return
    const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1]
    if (other) {
      const r = node.getBoundingClientRect()
      const was = Math.hypot(f.x - other.x, f.y - other.y)
      const now = Math.hypot(e.clientX - other.x, e.clientY - other.y)
      if (was > 0) zoom(now / was, other.x - r.left, other.y - r.top)
    } else {
      x += e.clientX - f.x
      y += e.clientY - f.y
      apply()
    }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  })
  for (const n of ['pointerup', 'pointercancel'] as const) node.addEventListener(n, (e) => fingers.delete(e.pointerId))
  return { node, fit, set }
}
