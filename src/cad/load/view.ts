// The tabs with load tests: the part in colors from "hardly used" to "at its limit", arrow and slider for the load, and what it means.
// Everything was computed before (src/cad/load/run.ts); more or less load only scales it.
import { BufferAttribute, BufferGeometry, Color, DoubleSide, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, Raycaster, Vector2, Vector3, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three'
import type { MeshPart, ModelInfo } from '@shared/model3d'
import { inArea, MATERIALS, refine, requiredOf, safetyOf, spread, totalKg, type LoadCase, type LoadResult } from '@shared/model-load'

export const LOAD_CSS = `
.m-load{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.m-load>*{pointer-events:auto}
.m-load svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden}
.m-load svg .grab{pointer-events:all;cursor:ns-resize;touch-action:none}
.m-pill{position:absolute;left:0;top:0;pointer-events:none!important;border-radius:16px;padding:4px 13px;font-size:14px;font-weight:500;color:#fff;background:#5f5f5c;border:2px solid #fff;box-shadow:0 1px 6px #0004;white-space:nowrap;will-change:transform}
.m-pill.pull{background:#a3479f;pointer-events:auto!important;cursor:ns-resize;touch-action:none}
.m-pill.tip{background:#1c1c1ee8;border-color:#ffffffb0;border-width:1px;border-radius:7px;padding:4px 9px}
.m-result{position:absolute;right:12px;top:56px;width:308px;max-width:calc(100% - 24px);max-height:calc(100% - 72px);overflow:auto;box-sizing:border-box;-webkit-user-select:text;user-select:text}
.m-result .top{padding:12px 14px;border-radius:11px 11px 0 0;background:var(--tone)}
.m-result .rest{padding:12px 14px;display:flex;flex-direction:column;gap:11px;align-items:flex-start}
.m-result h2{margin:0;font-size:19px;font-weight:600;line-height:1.25}
.m-result .word{font-weight:600;margin:2px 0}
.m-result .two{display:flex;justify-content:space-between;gap:10px;width:100%;color:var(--mute)}
.m-result .two b{color:var(--ink);font-size:16px;font-weight:500;font-variant-numeric:tabular-nums;display:block}
.m-result .two span:last-child{text-align:right}
.m-result p{margin:0;color:var(--mute)}
.m-root .m-result button.do{background:var(--line);font-weight:500}
.m-root .m-result button.do[aria-pressed=true]{background:var(--ink);color:var(--card)}
.m-root .m-result button.why{background:#3b76d622;color:#2a62bd;font-weight:500}
@media(prefers-color-scheme:dark){.m-root .m-result button.why{color:#8fb6f3}}
.m-scale{position:relative;width:100%;height:40px;touch-action:none;cursor:pointer;margin-top:-4px}
.m-scale i{position:absolute;top:6px;height:20px}
.m-scale .rail{left:0;right:0;background:var(--line);border-radius:4px}
.m-scale .reserve{background:#f0a73a33;border-bottom:2px solid #dc9a2c;box-sizing:border-box}
.m-scale .fill{left:0;border-radius:4px 0 0 4px;background-repeat:no-repeat}
.m-scale .end{width:2px;background:#bd3b32;top:3px;height:26px}
.m-scale .knob{width:9px;height:28px;top:2px;margin-left:-5px;background:#fff;border:1px solid #999;border-radius:5px;box-shadow:0 1px 4px #0004}
.m-scale small{position:absolute;top:28px;color:#a0701c;white-space:nowrap;transform:translateX(-50%)}
@media(prefers-color-scheme:dark){.m-scale small{color:#e3b35f}}
.m-root button.m-switch{position:relative;width:40px;height:23px;border-radius:12px;background:var(--mute);padding:0;flex:none;opacity:.6}
.m-root button.m-switch::after{content:'';position:absolute;left:2px;top:2px;width:19px;height:19px;border-radius:50%;background:#fff;transition:transform .15s}
.m-root button.m-switch[aria-pressed=true]{background:#3b76d6;opacity:1}
.m-root button.m-switch[aria-pressed=true]::after{transform:translateX(17px)}
.m-result .row{display:flex;align-items:center;gap:9px;width:100%}
.m-result .row span{flex:1}
.m-result .row[hidden]{display:none}
.m-result details{width:100%;border-top:1px solid var(--line);padding-top:10px}
.m-result summary{cursor:pointer;font-weight:600;font-size:14px}
.m-result dl{display:grid;grid-template-columns:1fr auto;gap:3px 12px;margin:8px 0 0;font-variant-numeric:tabular-nums}
.m-result dt{color:var(--mute)}
.m-result dd{margin:0;text-align:right}
.m-open{position:absolute!important;right:12px;top:12px}
.m-tabs{max-width:calc(100% - 24px);box-sizing:border-box;overflow-x:auto;scrollbar-width:none}
.m-root:has(.m-load:not([hidden])) .m-tabs{max-width:calc(100% - 250px)}
@media(max-width:620px){.m-result{left:10px;right:10px;top:auto;bottom:calc(10px + env(safe-area-inset-bottom));width:auto;max-width:none;max-height:46%}.m-open{top:58px}.m-root:has(.m-load:not([hidden])) .m-tabs{max-width:calc(100% - 24px)}.m-root .m-result .m-switch{height:23px}}
`

const RAMP = ['#38409a', '#4279b8', '#55a6b8', '#6fb584', '#d8d35c', '#e79a45', '#c83a2e'].map((c) => new Color(c))
const css = (share: number): string => {
  const x = Math.max(0, Math.min(1, share)) * (RAMP.length - 1)
  const i = Math.min(RAMP.length - 2, Math.floor(x))
  return `#${RAMP[i].clone().lerp(RAMP[i + 1], x - i).getHexString()}`
}
const NICE = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000]

export interface LoadHost {
  root: HTMLElement
  gl: WebGLRenderer
  scene: Scene
  camera: PerspectiveCamera
  /** Middle of the turning camera */
  target: Vector3
  diag: number
  draw: () => void
  /** Camera moved from outside */
  moved: () => void
  look: (dir: [number, number, number], aspect?: number) => void
  /** Shows the plain parts, or hides one and makes the others faint */
  only: (part: number | null) => void
  t: (s: string) => string
  num: (n: number, d?: number) => string
}

interface Shown {
  mesh: Mesh<BufferGeometry, MeshStandardMaterial>
  lines: LineSegments
  uniforms: { use: { value: number }; bend: { value: number } }
  position: Float32Array
  move: Float32Array
  share: Float32Array
  pulls: { at: Vector3; point: number; dir: Vector3; label: string; kg: number }[]
  holds: { point: number; label: string }[]
  top: number
}

export interface LoadTabs {
  node: HTMLElement
  show: (i: number | null) => void
  resize: () => void
  frame: () => void
  picture: (i: number) => string
}

export function loadTabs(info: ModelInfo, meshes: MeshPart[], bytes: Uint8Array, h: LoadHost): LoadTabs {
  const cases = info.loads ?? []
  const { t, num } = h
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => Object.assign(document.createElement(tag), { className: cls, textContent: text })
  const say = (s: string, v: Record<string, string>): string => Object.entries(v).reduce((x, [k, y]) => x.replace(`{${k}}`, y), t(s))
  const node = el('div', 'm-load')
  node.hidden = true
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const pills = el('div')
  const panel = el('div', 'm-result m-card')
  const tip = el('div', 'm-pill tip')
  tip.hidden = true
  const opener = el('button', 'm-open m-card', t('Results'))
  opener.type = 'button'
  node.append(svg, pills, tip, panel, opener)
  let asked = false
  opener.addEventListener('click', () => {
    asked = true
    panel.hidden = !panel.hidden
    offset()
  })

  const made = new Map<number, Shown>()
  let current: Shown | null = null
  let test: LoadCase & { result: LoadResult } = cases[0]
  let kg = 0
  let large = true
  let weak = false
  let factor = 0

  const make = (i: number): Shown => {
    const old = made.get(i)
    if (old) return old
    const c = cases[i]
    const { result: r } = c
    const at = Math.max(0, info.parts.findIndex((p) => p.name === c.part))
    const part = meshes[at]
    const fine = refine(part.positions.length / 3, part.positions, part.indices, r.edge)
    const position = spread(part.positions, 3, fine.pairs)
    const n = position.length / 3
    if (n !== r.points) throw new Error('Load values do not fit this model')
    const raw = new DataView(bytes.buffer, bytes.byteOffset + r.offset)
    const share = Float32Array.from({ length: n }, (_, k) => (raw.getUint16(k * 2, true) / 65535) * r.peak)
    const move = Float32Array.from({ length: n * 3 }, (_, k) => (raw.getInt16(n * 2 + k * 2, true) / 32767) * r.bend)
    const area = Float32Array.from({ length: n }, (_, k) => raw.getUint8(n * 8 + k))
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(position, 3))
    g.setAttribute('normal', new BufferAttribute(spread(Float32Array.from(part.normals, (x) => x / 127), 3, fine.pairs), 3))
    g.setAttribute('share', new BufferAttribute(share, 1))
    g.setAttribute('move', new BufferAttribute(move, 3))
    g.setAttribute('area', new BufferAttribute(area, 1))
    g.setIndex(new BufferAttribute(fine.indices, 1))
    const uniforms = { use: { value: 1 }, bend: { value: 0 } }
    const look = new MeshStandardMaterial({ roughness: 0.75, metalness: 0, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })
    look.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, uniforms, { ramp: { value: RAMP } })
      s.vertexShader = `attribute float share;attribute float area;attribute vec3 move;uniform float bend;varying float vShare;varying float vArea;\n${s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + move * bend; vShare = share; vArea = area;')}`
      s.fragmentShader = `uniform float use;uniform vec3 ramp[${RAMP.length}];varying float vShare;varying float vArea;\n${s.fragmentShader.replace(
        '#include <color_fragment>',
        `float q = clamp(vShare * use, 0., 1.) * ${RAMP.length - 1}.; vec3 c = ramp[0];
        for (int i = 0; i < ${RAMP.length - 1}; i++) c = mix(c, ramp[i + 1], clamp(q - float(i), 0., 1.));
        float line = step(mod(gl_FragCoord.x + gl_FragCoord.y, 15.), 2.5);
        if (vArea > .5 && vArea < 1.5) c = mix(c, vec3(1.), .12 + .6 * line);
        if (vArea >= 1.5) c = mix(c, vec3(.64, .28, .62), .1 + .55 * line);
        diffuseColor.rgb = c;`
      )}`
    }
    const mesh = new Mesh(g, look)
    mesh.renderOrder = 1000
    // The edges bend along: cut into pieces, each point moves like the nearest point of the surface
    const cell = r.edge * 1.01
    const cells = new Map<string, number[]>()
    const key = (x: number, y: number, z: number): string => `${x},${y},${z}`
    for (let k = 0; k < n; k++) {
      const name = key(...([0, 1, 2].map((a) => Math.floor(position[k * 3 + a] / cell)) as [number, number, number]))
      const l = cells.get(name)
      if (l) l.push(k)
      else cells.set(name, [k])
    }
    const nearest = (p: Vector3): number => {
      let [best, least] = [0, Infinity]
      const o = p.toArray().map((x) => Math.floor(x / cell))
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) for (const k of cells.get(key(o[0] + x, o[1] + y, o[2] + z)) ?? []) {
        const d = (position[k * 3] - p.x) ** 2 + (position[k * 3 + 1] - p.y) ** 2 + (position[k * 3 + 2] - p.z) ** 2
        if (d < least) [best, least] = [k, d]
      }
      return best
    }
    const seams: number[] = []
    const along: number[] = []
    const [a, b, p] = [new Vector3(), new Vector3(), new Vector3()]
    for (let e = 0; e < part.edges.length; e += 6) {
      a.fromArray(part.edges, e)
      b.fromArray(part.edges, e + 3)
      const m = Math.max(1, Math.ceil(a.distanceTo(b) / r.edge))
      for (let k = 0; k < m; k++)
        for (const s of [k / m, (k + 1) / m]) {
          p.copy(a).lerp(b, s)
          const q = nearest(p)
          seams.push(...p.toArray())
          along.push(move[q * 3], move[q * 3 + 1], move[q * 3 + 2])
        }
    }
    const eg = new BufferGeometry()
    eg.setAttribute('position', new BufferAttribute(new Float32Array(seams), 3))
    eg.setAttribute('move', new BufferAttribute(new Float32Array(along), 3))
    const pen = new LineBasicMaterial({ color: '#15181f', transparent: true, opacity: 0.75 })
    pen.onBeforeCompile = (s) => {
      s.uniforms.bend = uniforms.bend
      s.vertexShader = `attribute vec3 move;uniform float bend;\n${s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + move * bend;')}`
    }
    const lines = new LineSegments(eg, pen)
    lines.renderOrder = 1001
    mesh.frustumCulled = lines.frustumCulled = false
    const normal = g.getAttribute('normal')
    /** Point of the surface next to the middle of an area */
    const middle = (area: LoadCase['loads'][0]['area']): number => {
      const test = on(area)
      // A narrow area can lie between the points of the surface
      const where = 'at' in area ? new Vector3(...area.at) : new Vector3(...area.min).add(new Vector3(...area.max)).divideScalar(2)
      const sum = new Vector3()
      const list: number[] = []
      for (let k = 0; k < n; k++) if (test(k)) {
        list.push(k)
        sum.add(p.fromArray(position, k * 3))
      }
      if (!list.length) {
        let [best, least] = [0, Infinity]
        for (let k = 0; k < n; k++) {
          const d = p.fromArray(position, k * 3).distanceToSquared(where)
          if (d < least) [best, least] = [k, d]
        }
        return best
      }
      sum.divideScalar(list.length)
      return list.reduce((x, k) => (a.fromArray(position, k * 3).distanceTo(sum) < b.fromArray(position, x * 3).distanceTo(sum) ? k : x), list[0])
    }
    const on = (area: LoadCase['loads'][0]['area']) => (k: number): boolean => inArea(area, position.subarray(k * 3, k * 3 + 3), [normal.getX(k), normal.getY(k), normal.getZ(k)])
    const top = nearest(new Vector3(...r.at))
    const s: Shown = {
      mesh, lines, uniforms, position, move, share, top,
      pulls: c.loads.map((l) => {
        const point = middle(l.area)
        return { at: new Vector3().fromArray(position, point * 3), point, dir: new Vector3(...(l.direction ?? [0, 0, -1])).normalize(), label: l.label, kg: l.kg }
      }),
      holds: c.fixed.map((f) => ({ point: middle(f.area), label: f.label }))
    }
    made.set(i, s)
    return s
  }

  // ---------- What the numbers say ----------
  const base = (): number => totalKg(test)
  const limit = (): number => base() * safetyOf(test.result)
  /** One digit, rounded down so that "2,0" is never less than 2 */
  const one = (x: number): string => (Math.floor(x * 10 + 1e-6) / 10).toLocaleString(num(0.5, 1).includes(',') ? 'de-DE' : 'en-US', { minimumFractionDigits: 1 })
  /** End of the slider: a little past the limit, or past the given load if that is already too much */
  const span = (): number => Math.max(limit() * 1.02, base() * 1.1)
  const weight = (x: number): string => `${num(x, x < 1 ? 2 : x < 20 ? 1 : 0)} kg`
  /** How much larger the bending is shown: a nice number that makes it visible */
  const zoom = (): number => {
    const want = (h.diag * 0.05) / Math.max(test.result.bend, 1e-9)
    return NICE.reduce((x, n) => (n <= want ? n : x), 1)
  }
  const verdict = (): { word: string; tone: string; color: string; safety: number } => {
    const safety = kg ? limit() / kg : Infinity
    if (safety >= requiredOf(test) - 0.005) return { safety, word: 'Expected to pass', tone: '#3f9b4a24', color: '#3b8d3f' }
    if (safety >= 1) return { safety, word: 'Too little reserve', tone: '#e0a02e2b', color: '#b67c10' }
    return { safety, word: 'Expected to fail', tone: '#cf40352b', color: '#cf4035' }
  }

  const head = el('div', 'top')
  const title = el('h2')
  const word = el('div', 'word')
  const formula = el('div', 'two')
  head.append(title, word, formula)
  const rest = el('div', 'rest')
  panel.append(head, rest)
  const why = el('button', 'why', t('Explain the result'))
  const story = el('p')
  const figures = el('div', 'two')
  const scale = el('div', 'm-scale')
  scale.tabIndex = 0
  scale.setAttribute('role', 'slider')
  scale.setAttribute('aria-label', t('Applied load'))
  const [rail, reserve, fill, end, knob] = ['rail', 'reserve', 'fill', 'end', 'knob'].map((c) => el('i', c))
  const spare = el('small', '', t('Safety reserve'))
  scale.append(rail, reserve, fill, end, knob, spare)
  const find = el('button', 'do', t('Find the weak point'))
  const row = el('div', 'row')
  const times = el('b')
  const bendButton = el('button', 'm-switch')
  bendButton.setAttribute('aria-label', t('Exaggerate the bending'))
  row.append(el('span', '', t('Exaggerate the bending')), times, bendButton)
  const basis = el('p')
  const details = el('details')
  const facts = el('dl')
  const remarks = el('p')
  details.append(el('summary', '', t('Details')), facts, remarks)
  const caution = el('p', '', t('This simulation is an estimate. It has not been verified and can be wrong.'))
  for (const b of [why, find, bendButton]) b.type = 'button'
  rest.append(why, story, figures, scale, find, row, basis, details, caution)

  const explain = (): string => {
    const { result: r } = test
    const v = verdict()
    const m = MATERIALS[test.material.id]
    const out = [say(v.safety >= requiredOf(test) ? 'The part carries {load} with enough reserve: it would only fail at about {limit}.' : v.safety >= 1 ? 'The part probably holds {load}, but fails at about {limit}. That is less reserve than required.' : 'At {load} the part probably fails, its limit is about {limit}.', { load: weight(kg), limit: weight(limit()) })]
    out.push(t(r.kind === 'layers' ? 'At the weak point the printed layers are pulled apart. Turn the part on the print bed so that the layers run along the load; that helps more than thicker walls.' : r.kind === 'pull' ? 'At the weak point the material is pulled, there a crack would start. A larger radius or more thickness exactly there helps most.' : 'At the weak point the material is pressed together. More thickness or a rib there helps most.'))
    if (test.material.print && test.material.print.infill < 0.6 && r.kind !== 'layers') out.push(t('More walls bring more than more infill, because bending is carried by the skin.'))
    if (m.soft && (test.material.temperature ?? 23) > 30) out.push(say('The warmth counts: at {t} °C {m} has only {p} % of its strength.', { t: num(test.material.temperature!), m: t(m.name), p: num(((m.soft + 12 - test.material.temperature!) / (m.soft + 12 - 23)) * 100, 0) }))
    return out.join(' ')
  }

  const facts2 = (): void => {
    const { result: r } = test
    const k = base() ? kg / base() : 0
    const add = (a: string, b: string): void => void facts.append(el('dt', '', t(a)), el('dd', '', b))
    facts.replaceChildren()
    add('Highest stress', `${num(r.stress * k, 1)} MPa`)
    add('Strength there', `${num(r.strength, 1)} MPa`)
    add('Bends by', `${num(r.bend * k, r.bend * k < 1 ? 2 : 1)} mm`)
    add('Force', `${num(kg * 9.81 * (test.sudden ? 2 : 1), 0)} N`)
    if (test.sudden) add('Jerk', '× 2')
    add('Computed with', say('{n} cubes of {h} mm', { n: num(r.cubes), h: num(r.cube, 2) }))
    const notes = { thin: 'The walls are only one or two cubes thick, the values there are rough.', large: 'The part bends so far that the computation is no longer exact.', rough: 'The computation did not become as exact as usual.' }
    remarks.textContent = r.notes.map((x) => t(notes[x])).join(' ')
    remarks.hidden = !r.notes.length
  }

  const refresh = (): void => {
    const v = verdict()
    title.textContent = `${t('Safety factor')} ${v.safety > 99 ? '> 99' : one(v.safety)}`
    word.textContent = t(v.word)
    word.style.color = v.color
    head.style.setProperty('--tone', v.tone)
    formula.replaceChildren(el('span', '', t('Load at failure ÷ applied load')), el('span', '', `${t('Required')} ${one(requiredOf(test))}`))
    const pair = (label: string, x: string): HTMLElement => {
      const s = el('span', '', label)
      s.append(el('b', '', x))
      return s
    }
    figures.replaceChildren(pair(t('Applied load'), weight(kg)), pair(t('Load at failure'), weight(limit())))
    const x = (k: number): number => Math.max(0, Math.min(100, (k / span()) * 100))
    reserve.style.left = `${x(limit() / requiredOf(test))}%`
    reserve.style.width = `${x(limit()) - x(limit() / requiredOf(test))}%`
    spare.style.left = `${(x(limit() / requiredOf(test)) + x(limit())) / 2}%`
    end.style.left = `${x(limit())}%`
    fill.style.width = `${x(kg)}%`
    fill.style.background = `linear-gradient(90deg,${Array.from({ length: 9 }, (_, i) => css((i / 8) * (kg / limit()))).join()})`
    knob.style.left = `${x(kg)}%`
    scale.setAttribute('aria-valuemin', '0')
    scale.setAttribute('aria-valuemax', String(Math.round(span())))
    scale.setAttribute('aria-valuenow', String(Math.round(kg * 10) / 10))
    scale.setAttribute('aria-valuetext', weight(kg))
    row.hidden = zoom() === 1
    times.textContent = `×${num(large ? zoom() : 1)}`
    bendButton.setAttribute('aria-pressed', String(large))
    find.setAttribute('aria-pressed', String(weak))
    if (story.textContent) story.textContent = explain()
    story.hidden = !story.textContent
    why.setAttribute('aria-expanded', String(!story.hidden))
    facts2()
    if (current) {
      current.uniforms.use.value = base() ? kg / base() : 0
      ease()
    }
  }

  // The bending follows softly when it is switched or another load is chosen
  let easing = false
  const ease = (): void => {
    if (easing) return
    easing = true
    const step = (): void => {
      if (!current) return void (easing = false)
      const goal = (large ? zoom() : 1) * (base() ? kg / base() : 0)
      factor += (goal - factor) * 0.25
      if (Math.abs(goal - factor) < Math.abs(goal) * 0.004 + 1e-6) factor = goal
      current.uniforms.bend.value = factor
      h.draw()
      if (factor === goal) easing = false
      else requestAnimationFrame(step)
    }
    step()
  }

  const setLoad = (x: number): void => {
    // In steps that read well, the given load snaps
    const step = limit() > 60 ? 1 : limit() > 6 ? 0.1 : 0.01
    kg = Math.max(0, Math.min(span(), Math.abs(x - base()) < limit() * 0.012 ? base() : Math.round(x / step) * step))
    refresh()
  }
  const slide = (e: PointerEvent): void => {
    const r = scale.getBoundingClientRect()
    setLoad(((e.clientX - r.left) / r.width) * span())
  }
  scale.addEventListener('pointerdown', (e) => {
    scale.setPointerCapture(e.pointerId)
    slide(e)
  })
  scale.addEventListener('pointermove', (e) => scale.hasPointerCapture(e.pointerId) && slide(e))
  scale.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
    if (!d) return
    e.preventDefault()
    setLoad(kg + (d * limit()) / 50)
  })
  why.addEventListener('click', () => {
    story.textContent = story.textContent ? '' : explain()
    refresh()
  })
  bendButton.addEventListener('click', () => {
    large = !large
    refresh()
  })
  find.addEventListener('click', () => {
    weak = !weak
    refresh()
    if (weak) fly()
    else h.draw()
  })

  /** Turns the camera so that the weak point looks at the viewer */
  const fly = (): void => {
    const s = current!
    const n = new Vector3().fromBufferAttribute(s.mesh.geometry.getAttribute('normal') as BufferAttribute, s.top)
    const { camera, target } = h
    const from = camera.position.clone().sub(target)
    const r = from.length()
    const goal = from.clone().normalize().add(n.multiplyScalar(1.6)).normalize()
    // Never straight from above or below, there one does not see what bends
    if (Math.abs(goal.z) > 0.8) goal.set(from.x, from.y - 1e-6, 0).normalize().multiplyScalar(0.65).setZ(Math.sign(goal.z) * 0.76).normalize()
    const a = from.normalize()
    // Something else of the part may be in front: then the nearest direction from which the point is really seen
    const at = new Vector3().fromArray(s.position, s.top * 3)
    const seen = (d: Vector3): boolean => {
      const eye = target.clone().addScaledVector(d, r).sub(at)
      const far = eye.length()
      ray.set(at.clone().addScaledVector(eye.normalize(), h.diag * 0.004), eye)
      ray.far = far
      const free = !ray.intersectObject(s.mesh, false).length
      ray.far = Infinity
      return free
    }
    if (!seen(goal)) {
      const all: Vector3[] = []
      for (let up = -0.75; up < 0.8; up += 0.25) for (let k = 0; k < 24; k++) all.push(new Vector3(Math.cos((k * Math.PI) / 12), Math.sin((k * Math.PI) / 12), 0).multiplyScalar(Math.sqrt(1 - up * up)).setZ(up))
      const found = all.sort((x, y) => y.dot(goal) - x.dot(goal)).find(seen)
      if (found) goal.copy(found)
    }
    const begin = performance.now()
    const step = (now: number): void => {
      const k = Math.min(1, (now - begin) / 550)
      const w = k * k * (3 - 2 * k)
      const d = a.clone().lerp(goal, w)
      camera.position.copy(target).addScaledVector(d.lengthSq() > 1e-4 ? d.normalize() : goal, r)
      h.moved()
      if (k < 1 && current === s) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }

  // ---------- Arrows and labels ----------
  const place = (s: Shown, k: number): Vector3 => new Vector3().fromArray(s.position, k * 3).addScaledVector(new Vector3().fromArray(s.move, k * 3), s.uniforms.bend.value)
  const screen = (p: Vector3): { x: number; y: number } => {
    const v = p.clone().project(h.camera)
    return { x: ((v.x + 1) / 2) * node.clientWidth, y: ((1 - v.y) / 2) * node.clientHeight }
  }
  /** Width that the results leave free */
  const free = (): number => node.clientWidth - (panel.hidden || node.clientWidth <= 620 ? 0 : 330)
  interface Box { x: number; y: number; w: number; h: number }
  let taken: Box[] = []
  const hits = (a: Box, o: Box): boolean => a.x < o.x + o.w && o.x < a.x + a.w && a.y < o.y + o.h && o.y < a.y + a.h
  /** Lower end of what the results leave free */
  const bottom = (): number => (panel.hidden || node.clientWidth > 620 ? node.clientHeight : panel.offsetTop)
  /** Puts a label there, or as near as there is room for it; other: x on the other side of what it names */
  const put = (e: HTMLElement, x: number, y: number, other = x): void => {
    const [w, k] = [e.offsetWidth, e.offsetHeight]
    const at = (x: number, y: number): Box => ({ x: Math.max(6, Math.min(free() - w - 6, x)), y: Math.max(52, Math.min(bottom() - k - 6, y)), w, h: k })
    let [best, least] = [at(x, y - k / 2), Infinity]
    for (const [px, side] of [[x, 0], [other, 24]])
      for (let d = -120; d <= 120; d += 6) {
        const box = at(px, y - k / 2 + d)
        const cost = Math.abs(box.x - px) + Math.abs(box.y - y + k / 2) + side + (taken.some((o) => hits(box, o)) ? 1000 : 0)
        if (cost < least) [best, least] = [box, cost]
      }
    taken.push(best)
    e.style.transform = `translate(${best.x}px,${best.y}px)`
  }
  const shape = (name: string, a: Record<string, string | number>, into: Element = svg): SVGElement => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v))
    into.append(e)
    return e
  }
  /** Start and end of an arrow on the screen; it gets longer with the load */
  const arrow = (p: Shown['pulls'][0], s: Shown): { a: { x: number; y: number }; b: { x: number; y: number }; flat: boolean } => {
    const at = place(s, p.point)
    const a = screen(at)
    const far = screen(at.clone().addScaledVector(p.dir, h.diag * 0.2))
    const [dx, dy] = [far.x - a.x, far.y - a.y]
    const l = Math.hypot(dx, dy)
    const want = (46 + 74 * Math.min(1, kg / limit())) * Math.max(0.55, Math.min(1, bottom() / 560))
    // Seen exactly along the load there is no direction on the screen
    return l < 12 ? { a, b: { x: a.x, y: a.y + 40 }, flat: true } : { a, b: { x: a.x + (dx / l) * want, y: a.y + (dy / l) * want }, flat: false }
  }
  let labels: { hold: HTMLElement[]; pull: HTMLElement[] } = { hold: [], pull: [] }
  let dragging: { x: number; y: number; kg: number; dir: { x: number; y: number } } | null = null
  const drag = (e: Element, i: number): void => {
    e.addEventListener('pointerdown', ((ev: PointerEvent) => {
      if (!current) return
      ev.stopPropagation()
      const { a, b } = arrow(current.pulls[i], current)
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1
      dragging = { x: ev.clientX, y: ev.clientY, kg, dir: { x: (b.x - a.x) / l, y: (b.y - a.y) / l } }
      const go = (m: PointerEvent): void => {
        if (dragging) setLoad(dragging.kg + (((m.clientX - dragging.x) * dragging.dir.x + (m.clientY - dragging.y) * dragging.dir.y) / 190) * limit())
      }
      const stop = (): void => {
        dragging = null
        for (const [n, f] of [['pointermove', go], ['pointerup', stop], ['pointercancel', stop]] as const) window.removeEventListener(n, f as EventListener)
      }
      for (const [n, f] of [['pointermove', go], ['pointerup', stop], ['pointercancel', stop]] as const) window.addEventListener(n, f as EventListener)
    }) as EventListener)
  }

  let marks: { line: SVGElement[]; pulls: { back: SVGElement; front: SVGElement; head: SVGElement; knob: SVGElement; sign: SVGElement }[]; weak: SVGElement[] } = { line: [], pulls: [], weak: [] }
  const build = (s: Shown): void => {
    svg.replaceChildren()
    pills.replaceChildren()
    labels = { hold: s.holds.map((x) => el('div', 'm-pill', x.label)), pull: s.pulls.map(() => el('div', 'm-pill pull')) }
    pills.append(...labels.hold, ...labels.pull)
    marks = {
      line: s.holds.map(() => shape('line', { stroke: '#5f5f5c', 'stroke-width': 3 })),
      pulls: s.pulls.map((_, i) => {
        const back = shape('line', { stroke: '#fff', 'stroke-width': 10, 'stroke-linecap': 'round' })
        const head = shape('path', { fill: '#a3479f', stroke: '#fff', 'stroke-width': 2, 'stroke-linejoin': 'round' })
        const front = shape('line', { stroke: '#a3479f', 'stroke-width': 6 })
        const knob = shape('circle', { r: 11, fill: '#fff', stroke: '#a3479f', 'stroke-width': 3, class: 'grab' })
        const sign = shape('path', { fill: '#a3479f' })
        drag(knob, i)
        drag(labels.pull[i], i)
        return { back, front, head, knob, sign }
      }),
      weak: [shape('line', { stroke: '#1c1c1e', 'stroke-width': 2, 'stroke-dasharray': '2 4' }), shape('circle', { r: 5, fill: '#1c1c1e', stroke: '#fff', 'stroke-width': 2 })]
    }
  }
  const set = (e: Element, a: Record<string, string | number>): void => {
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v))
  }
  let pointer: { x: number; y: number } | null = null
  const frame = (): void => {
    const s = current
    if (!s || node.hidden) return
    // What labels must leave free: the button, the arrows and the weak point
    taken = [{ x: opener.offsetLeft - 4, y: opener.offsetTop - 4, w: opener.offsetWidth + 8, h: opener.offsetHeight + 8 }]
    for (const o of s.pulls) {
      const { a, b } = arrow(o, s)
      taken.push({ x: Math.min(a.x, b.x) - 13, y: Math.min(a.y, b.y) - 13, w: Math.abs(a.x - b.x) + 26, h: Math.abs(a.y - b.y) + 26 })
    }
    if (weak) {
      const q = screen(place(s, s.top))
      taken.push({ x: q.x - 12, y: q.y - 44, w: 24, h: 56 })
    }
    // The weak point shows through an arrow in front of it
    for (const m of marks.pulls) for (const e of Object.values(m)) set(e, { opacity: weak && !dragging ? 0.45 : 1 })
    s.holds.forEach((o, i) => {
      const p = screen(place(s, o.point))
      const e = labels.hold[i]
      put(e, p.x - e.offsetWidth - 26, p.y - 34, p.x + 26)
      const box = taken.at(-1)!
      set(marks.line[i], { x1: p.x, y1: p.y, x2: Math.max(box.x + 8, Math.min(box.x + box.w - 8, p.x)), y2: box.y + box.h / 2 })
    })
    s.pulls.forEach((o, i) => {
      const { a, b } = arrow(o, s)
      const m = marks.pulls[i]
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1
      const [ux, uy] = [(b.x - a.x) / l, (b.y - a.y) / l]
      const c = { x: b.x - ux * 13, y: b.y - uy * 13 }
      for (const e of [m.back, m.front]) set(e, { x1: a.x, y1: a.y, x2: c.x, y2: c.y })
      set(m.head, { d: `M${b.x} ${b.y}L${c.x - uy * 10 - ux * 4} ${c.y + ux * 10 - uy * 4}L${c.x + uy * 10 - ux * 4} ${c.y - ux * 10 - uy * 4}Z` })
      set(m.knob, { cx: a.x, cy: a.y })
      const tri = (d: number): string => `M${a.x + ux * d * 7} ${a.y + uy * d * 7}L${a.x + ux * d * 2 - uy * 4} ${a.y + uy * d * 2 + ux * 4}L${a.x + ux * d * 2 + uy * 4} ${a.y + uy * d * 2 - ux * 4}Z`
      set(m.sign, { d: tri(1) + tri(-1) })
      const e = labels.pull[i]
      e.textContent = `${o.label} ${weight(base() ? (kg * o.kg) / base() : 0)}`
      put(e, a.x - e.offsetWidth - 20, a.y, a.x + 20)
    })
    const share = (x: number): string => num(x * (base() ? kg / base() : 0) * 100, 1)
    const at = weak ? screen(place(s, s.top)) : null
    for (const m of marks.weak) set(m, { visibility: at ? 'visible' : 'hidden' })
    tip.hidden = !at && !pointer
    if (at) {
      tip.textContent = say('Peak load at {p} % of the strength', { p: share(test.result.peak) })
      put(tip, at.x - tip.offsetWidth / 2, at.y - 60)
      set(marks.weak[0], { x1: at.x, y1: at.y - 6, x2: at.x, y2: at.y - 44 })
      set(marks.weak[1], { cx: at.x, cy: at.y })
    } else if (pointer) {
      const hit = under(pointer)
      tip.hidden = hit === null
      if (hit !== null) {
        tip.textContent = say('{p} % of the strength', { p: share(hit) })
        put(tip, pointer.x + 16, pointer.y - 22)
      }
    }
  }
  const ray = new Raycaster()
  const under = (p: { x: number; y: number }): number | null => {
    const s = current!
    ray.setFromCamera(new Vector2((p.x / node.clientWidth) * 2 - 1, 1 - (p.y / node.clientHeight) * 2), h.camera)
    const hit = ray.intersectObject(s.mesh, false)[0]
    if (!hit?.face) return null
    const { a, b, c } = hit.face
    const w = [a, b, c].map((k) => 1 / (hit.point.distanceTo(new Vector3().fromArray(s.position, k * 3)) + 1e-6))
    return (s.share[a] * w[0] + s.share[b] * w[1] + s.share[c] * w[2]) / (w[0] + w[1] + w[2])
  }
  h.gl.domElement.addEventListener('pointermove', (e) => {
    if (!current) return
    const r = node.getBoundingClientRect()
    pointer = e.pointerType === 'touch' || e.buttons ? null : { x: e.clientX - r.left, y: e.clientY - r.top }
    frame()
  })
  h.gl.domElement.addEventListener('pointerleave', () => {
    pointer = null
    frame()
  })

  /** The part in the middle of what the results leave free, and small enough for it */
  const offset = (): void => {
    const { camera } = h
    const [w, k] = [node.clientWidth, node.clientHeight]
    camera.clearViewOffset()
    if (current && w && k) {
      camera.updateMatrixWorld()
      const [fw, top] = [free(), w > 620 ? 56 : 100]
      const fh = Math.max(60, bottom() - top)
      const box = current.mesh.geometry.boundingBox ?? (current.mesh.geometry.computeBoundingBox(), current.mesh.geometry.boundingBox!)
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
      for (let c = 0; c < 8; c++) {
        const q = screen(new Vector3(c & 1 ? box.max.x : box.min.x, c & 2 ? box.max.y : box.min.y, c & 4 ? box.max.z : box.min.z))
        ;[x0, y0, x1, y1] = [Math.min(x0, q.x), Math.min(y0, q.y), Math.max(x1, q.x), Math.max(y1, q.y)]
      }
      const s = Math.max(1, Math.min(4, Math.max((x1 - x0) / (fw * 0.84), (y1 - y0) / (fh * 0.84))))
      camera.setViewOffset(w, k, (x0 + x1) / 2 - (s * fw) / 2, (y0 + y1) / 2 - s * (top + fh / 2), w * s, k * s)
    }
    h.moved()
  }

  const show = (i: number | null): void => {
    if (current) h.scene.remove(current.mesh, current.lines)
    current = null
    node.hidden = i === null
    if (i === null) {
      h.only(null)
      h.camera.clearViewOffset()
      h.moved()
      return
    }
    test = cases[i]
    current = make(i)
    h.scene.add(current.mesh, current.lines)
    h.only(Math.max(0, info.parts.findIndex((p) => p.name === test.part)))
    kg = base()
    weak = false
    factor = 0
    story.textContent = ''
    // In a very narrow pane first the part, the results on request
    if (!asked) panel.hidden = node.clientWidth < 340
    const m = MATERIALS[test.material.id]
    const p = test.material.print
    const v = { part: test.part ?? info.parts[0].name, n: num(test.fixed.length), m: t(m.name), w: num(p?.walls ?? 0), i: num((p?.infill ?? 0) * 100, 0), t: num(test.material.temperature ?? 23) }
    basis.textContent = [
      info.parts.length > 1 ? say('Applies only to the part "{part}".', v) : t('Applies only to this part.'),
      say(test.fixed.length === 1 ? 'Fixed at 1 place.' : 'Fixed at {n} places.', v),
      `${say(p ? 'Printed in {m}, {w} walls, {i} % infill' : 'Solid {m}', v)}, ${t(test.material.lasting ? 'under load for months' : 'loaded for a short time')}${m.soft ? `, ${say('up to {t} °C', v)}` : ''}.`
    ].join(' ')
    build(current)
    refresh()
    offset()
  }

  return {
    node,
    show,
    resize: () => current && offset(),
    frame,
    picture: (i) => {
      const [W, H] = [560, 430]
      const was = panel.hidden
      show(i)
      const s = current!
      h.camera.clearViewOffset()
      s.uniforms.use.value = 1
      const out = el('canvas')
      out.width = W * 2
      out.height = H * 2
      const g = out.getContext('2d')!
      h.gl.setPixelRatio(1)
      h.gl.setSize(W, H, false)
      h.gl.setClearColor('#f3f3f1')
      const n = new Vector3().fromBufferAttribute(s.mesh.geometry.getAttribute('normal') as BufferAttribute, s.top).add(new Vector3(0.25, -0.35, 0.2)).toArray() as [number, number, number]
      const views: [string, [number, number, number], number][] = [['', [1, -1.25, 0.9], 1], ['from behind and below', [-1, 1.25, -0.9], 1], ['weak point', n, 1], [`bending ×${zoom()}`, [1, -0.35, 0.25], zoom()]]
      views.forEach(([name, dir, bend], k) => {
        s.uniforms.bend.value = bend
        h.look(dir, W / H)
        h.gl.render(h.scene, h.camera)
        const [x, y] = [(k % 2) * W, Math.floor(k / 2) * H]
        g.drawImage(h.gl.domElement, x, y)
        g.font = '600 15px system-ui, sans-serif'
        const label = (text: string, p: { x: number; y: number }, color: string): void => {
          const w = g.measureText(text).width + 14
          const [a, b] = [x + Math.max(4, Math.min(W - w - 4, p.x - w / 2)), y + Math.max(28, Math.min(H - 26, p.y - 12))]
          g.fillStyle = color
          g.fillRect(a, b, w, 23)
          g.fillStyle = '#fff'
          g.fillText(text, a + 7, b + 16)
        }
        const at = (v: Vector3): { x: number; y: number } => {
          const q = v.clone().project(h.camera)
          return { x: ((q.x + 1) / 2) * W, y: ((1 - q.y) / 2) * H }
        }
        if (k < 2) {
          for (const o of s.pulls) {
            const a = at(place(s, o.point))
            const b = at(place(s, o.point).addScaledVector(o.dir, h.diag * 0.18))
            g.strokeStyle = g.fillStyle = '#a3479f'
            g.lineWidth = 5
            g.beginPath()
            g.moveTo(x + a.x, y + a.y)
            g.lineTo(x + b.x, y + b.y)
            g.stroke()
            g.beginPath()
            g.arc(x + b.x, y + b.y, 8, 0, 7)
            g.fill()
            label(`${o.label} ${o.kg} kg`, { x: a.x, y: a.y - 24 }, '#a3479f')
          }
          for (const o of s.holds) label(o.label, at(place(s, o.point)), '#5f5f5c')
        }
        if (k > 1) {
          const p = at(place(s, s.top))
          g.strokeStyle = '#1c1c1e'
          g.lineWidth = 3
          g.beginPath()
          g.arc(x + p.x, y + p.y, 10, 0, 7)
          g.stroke()
        }
        if (name) label(name, { x: 0, y: 0 }, '#55555c')
        g.strokeStyle = '#c9c9c6'
        g.lineWidth = 1
        g.strokeRect(x + 0.5, y + 0.5, W - 1, H - 1)
      })
      const url = out.toDataURL('image/png')
      show(null)
      panel.hidden = was
      return url
    }
  }
}
