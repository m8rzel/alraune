// Technical drawing of a model: front, top and left view in first-angle projection (ISO), plus an isometric view. Visible
// edges solid, hidden ones dashed. Dimensions: overall sizes, steps and wall thicknesses, positions of the holes, diameters, radii.
import type * as Brep from 'brepjs'
import type { ModelCircle, Vec3 } from '@shared/model3d'
import { equalSteps, pitchCircle, placeLabels, stepsOf, type Mark } from './dimensions'

type Pt = [number, number]
interface View {
  visible: Pt[][]
  hidden: Pt[][]
  min: Pt
  max: Pt
}

const fmt = (n: number): string => String(Math.round(n * 100) / 100)
/** Numbers people read: ISO 129 uses the decimal comma, whatever the language */
const label = (n: number): string => fmt(n).replace('.', ',')
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

function project(B: typeof Brep, shape: Brep.AnyShape, toViewer: Vec3, right: Vec3, hiddenLines: boolean): View {
  const cam = B.unwrap(B.createCamera([0, 0, 0], toViewer, right))
  const r = B.projectEdges(shape, cam, hiddenLines)
  const line = (e: Brep.Edge): Pt[] => {
    const n = B.getCurveType(e) === 'LINE' ? 1 : B.curveIsClosed(e) ? 72 : 32
    return Array.from({ length: n + 1 }, (_, i) => {
      const p = B.curvePointAt(e, i / n)
      return [p[0], p[1]]
    })
  }
  const v: View = { visible: r.visible.map(line), hidden: r.hidden.map(line), min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
  for (const l of [...v.visible, ...v.hidden])
    for (const p of l)
      for (const k of [0, 1] as const) {
        v.min[k] = Math.min(v.min[k], p[k])
        v.max[k] = Math.max(v.max[k], p[k])
      }
  if (!Number.isFinite(v.min[0])) throw new Error('Nothing to draw')
  return v
}

/** Circles or arcs facing the view, one label per size: "4× Ø6", "2× R5" */
export function roundLabels(circles: ModelCircle[], sign: 'Ø' | 'R', toViewer: Vec3, right: Vec3, up: Vec3): { at: Pt; r: number; text: string }[] {
  const groups = new Map<string, { at: Pt; r: number; spots: Set<string> }>()
  for (const c of circles) {
    if (Math.abs(dot(c.n, toViewer)) < 0.999) continue
    const at: Pt = [dot(c.c, right), dot(c.c, up)]
    const key = label(sign === 'Ø' ? c.r * 2 : c.r)
    const g = groups.get(key) ?? { at, r: c.r, spots: new Set<string>() }
    g.spots.add(`${fmt(at[0])}/${fmt(at[1])}`)
    // Label at the top right one: there the leader line leaves the view fastest
    if (at[0] + at[1] > g.at[0] + g.at[1]) g.at = at
    groups.set(key, g)
  }
  return [...groups.entries()].map(([d, g]) => ({ at: g.at, r: g.r, text: `${g.spots.size > 1 ? `${g.spots.size}× ` : ''}${sign}${d}` }))
}

/** Roundings: arcs that are not a whole circle; c is the center */
function arcsOf(B: typeof Brep, shape: Brep.AnyShape): (ModelCircle & { mid: Vec3 })[] {
  const out = new Map<string, ModelCircle & { mid: Vec3 }>()
  for (const e of B.getEdges(shape)) {
    if (B.getCurveType(e) !== 'CIRCLE' || B.curveIsClosed(e)) continue
    const a = B.curveAxis(e)
    if (!a) continue
    const v = (p: readonly number[]): Vec3 => [p[0], p[1], p[2]]
    const [c, p, mid] = [v(a.origin), v(B.curvePointAt(e, 0)), v(B.curvePointAt(e, 0.5))]
    const r = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])
    // Of several arcs around the same center the one at the top right, where the label stands
    const key = [...c, r].map(fmt).join('/')
    const old = out.get(key)
    if (!old || mid[0] + mid[1] + mid[2] > old.mid[0] + old.mid[1] + old.mid[2]) out.set(key, { c, n: v(a.direction), r, mid })
  }
  return [...out.values()]
}

/** Scale from the usual series (ISO 5455) that still fits, with 3 and 4 in between so that small parts of a sheet do not stay empty */
export function drawingScale(fit: number): { k: number; text: string } {
  for (const s of [50, 20, 10, 5, 4, 3, 2]) if (fit >= s) return { k: s, text: `${s}:1` }
  for (const s of [1, 2, 3, 4, 5, 10, 20, 50, 100, 200, 500, 1000]) if (fit >= 1 / s) return { k: 1 / s, text: `1:${s}` }
  return { k: fit, text: '–' }
}

const W = 420
const H = 297

/** One of the three views with everything that gets a dimension there; u runs to the right, v up */
interface Sheet {
  v: View
  toViewer: Vec3
  right: Vec3
  up: Vec3
  /** World axis of u and v; the left view shows Y mirrored */
  axes: [0 | 1 | 2, 0 | 1 | 2]
  mirrored: boolean
  round: { at: Pt; r: number; text: string; arc?: Pt }[]
  centers: { at: Pt; r: number }[]
  pitch: { at: Pt; r: number } | null
  /** Rows of dimensions along u (below) and v (left), from the inside out */
  rows: [Row[], Row[]]
}
interface Row {
  marks: Mark[]
  /** Do not close the chain: the last piece follows from the overall size */
  open: boolean
}
const ROW = 10
/** Two places closer together than this share of the part are one for the drawing */
const CLOSE = 0.007

/** Places per axis that get no dimension: screws and other small things in a larger one */
export type Places = [number[], number[], number[]]

export function drawingSvg(B: typeof Brep, shape: Brep.AnyShape, title: string, circles: ModelCircle[], small: Places = [[], [], []]): string {
  const X: Vec3 = [1, 0, 0]
  const Y: Vec3 = [0, 1, 0]
  const Z: Vec3 = [0, 0, 1]
  const arcs = arcsOf(B, shape)
  const sheet = (toViewer: Vec3, right: Vec3, up: Vec3, axes: Sheet['axes'], mirrored: boolean): Sheet => {
    const v = project(B, shape, toViewer, right, true)
    const facing = (c: ModelCircle): boolean => Math.abs(dot(c.n, toViewer)) > 0.999
    const flat = (p: Vec3): Pt => [dot(p, right), dot(p, up)]
    const centers: { at: Pt; r: number }[] = []
    for (const c of circles.filter(facing)) {
      const at = flat(c.c)
      const same = centers.find((x) => Math.hypot(x.at[0] - at[0], x.at[1] - at[1]) < 0.01)
      if (same) same.r = Math.max(same.r, c.r)
      else centers.push({ at, r: c.r })
    }
    const round = [
      ...roundLabels(circles, 'Ø', toViewer, right, up),
      ...roundLabels(arcs, 'R', toViewer, right, up).map((l) => {
        const a = arcs.find((x) => facing(x) && fmt(x.r) === fmt(l.r) && Math.hypot(flat(x.c)[0] - l.at[0], flat(x.c)[1] - l.at[1]) < 0.01)
        return { ...l, arc: a && flat(a.mid) }
      })
    ]
    return { v, toViewer, right, up, axes, mirrored, round, centers, pitch: null, rows: [[], []] }
  }
  const front = sheet([0, -1, 0], X, Z, [0, 2], false)
  const top = sheet(Z, X, Y, [0, 1], false)
  const left = sheet([-1, 0, 0], [0, -1, 0], Z, [1, 2], true)
  const sheets = [front, top, left]
  const s = Math.SQRT1_2
  const iso = project(B, shape, [0.612, -0.612, 0.5], [s, s, 0], false)
  const w = (v: View): number => v.max[0] - v.min[0]
  const h = (v: View): number => v.max[1] - v.min[1]

  // ---------- What gets a dimension, each size only once ----------
  const done: [number[], number[], number[]] = [[], [], []]
  const world = (q: Sheet, k: 0 | 1, x: number): number => (k === 0 && q.mirrored ? -x : x)
  for (const q of sheets) {
    const { at, r } = pitchCircle(q.centers) ?? {}
    if (at && r) q.pitch = { at, r }
    // On a pitch circle only its center counts. A round part needs no position for its own axis.
    const spots = q.centers.filter((c) => !(q.pitch && Math.abs(Math.hypot(c.at[0] - q.pitch.at[0], c.at[1] - q.pitch.at[1]) - q.pitch.r) < 0.01) && c.r * 2 < Math.min(w(q.v), h(q.v)) * 0.98)
    for (const k of [0, 1] as const) {
      const marks: Mark[] = []
      for (const c of spots) {
        const m = marks.find((x) => Math.abs(x.at - c.at[k]) < (q.v.max[k] - q.v.min[k]) * CLOSE)
        if (m) m.near = Math.min(m.near, c.at[1 - k])
        else marks.push({ at: c.at[k], near: c.at[1 - k] })
      }
      if (!marks.length || marks.length > 10) continue
      done[q.axes[k]].push(...marks.map((m) => world(q, k, m.at)))
      q.rows[k].push({ marks: [{ at: q.v.min[k], near: q.v.min[1 - k] }, ...marks.sort((a, b) => a.at - b.at), { at: q.v.max[k], near: q.v.min[1 - k] }], open: true })
    }
  }
  // Edges of holes and ends of roundings are no steps
  const ignored: Places = [[...small[0]], [...small[1]], [...small[2]]]
  for (const c of circles) for (const k of [0, 1, 2]) if (Math.abs(c.n[k]) < 0.999) ignored[k].push(c.c[k] - c.r, c.c[k] + c.r)
  for (const a of arcs) for (const k of [0, 1, 2]) if (Math.abs(a.n[k]) < 0.999) ignored[k].push(a.c[k])
  for (const lines of ['visible', 'hidden'] as const)
    for (const q of sheets)
      for (const k of [0, 1] as const) {
        const old = q.rows[k].find((r) => !r.open)
        const room = (lines === 'visible' ? 6 : 4) - (old ? old.marks.length - 2 : 0)
        const close = (q.v.max[k] - q.v.min[k]) * CLOSE
        const marks: Mark[] = []
        for (const m of stepsOf(q.v[lines], q.v.min, q.v.max, k)) {
          const x = world(q, k, m.at)
          if (marks.length >= room || ignored[q.axes[k]].some((y) => Math.abs(y - x) < 0.01) || done[q.axes[k]].some((y) => Math.abs(y - x) < close)) continue
          marks.push(m)
          done[q.axes[k]].push(x)
        }
        if (!marks.length) continue
        const ends = [{ at: q.v.min[k], near: q.v.min[1 - k] }, { at: q.v.max[k], near: q.v.min[1 - k] }]
        const all = [...(old?.marks.slice(1, -1) ?? []), ...marks].sort((a, b) => a.at - b.at)
        q.rows[k] = [...q.rows[k].filter((r) => r.open), { marks: [ends[0], ...all, ends[1]], open: false }]
      }

  // ---------- Layout: A3 sheet in mm; margins leave room for dimensions, labels and the title block ----------
  /** Space the dimension rows need; the front view has both overall sizes, the top view the depth */
  const need = (q: Sheet, k: 0 | 1): number => 6 + ROW * (q.rows[k].length + (q === front || (q === top && k === 1) ? 1 : 0))
  const labels = (q: Sheet): number => (q.round.length ? 9 + Math.max(...q.round.map((l) => l.text.length)) * 2.3 : 4)
  const area = { x: 12 + Math.max(need(front, 1), need(top, 1)), y: 22 }
  const gapX = Math.max(labels(front), labels(top)) + Math.max(8, need(left, 1))
  const gapY = Math.max(need(front, 0), need(left, 0)) + 12
  const roomW = W - 12 - area.x - gapX - labels(left)
  const roomH = H - 34 - area.y - gapY - need(top, 0) + (need(top, 0) > 6 ? 14 : 0)
  const sc = drawingScale(Math.min(roomW / (w(front.v) + Math.max(w(left.v), w(iso) * 0.45)), roomH / (h(front.v) + Math.max(h(top.v), h(iso) * 0.45))))
  const k = sc.k
  const out: string[] = []
  // Numbers last: they stand on top of the lines, which leave a small gap around them
  const words: string[] = []
  const path = (l: Pt[], f: (p: Pt) => Pt): string => l.map((p, i) => `${i ? 'L' : 'M'}${f(p).map((n) => Math.round(n * 1000) / 1000).join(' ')}`).join('')
  /** Puts a view with its top left corner at x/y; returns the mapping into the sheet */
  const place = (v: View, x: number, y: number, scale = k): ((p: Pt) => Pt) => {
    const f = (p: Pt): Pt => [x + (p[0] - v.min[0]) * scale, y + (v.max[1] - p[1]) * scale]
    if (v.hidden.length) out.push(`<path class="h" d="${v.hidden.map((l) => path(l, f)).join('')}"/>`)
    out.push(`<path class="v" d="${v.visible.map((l) => path(l, f)).join('')}"/>`)
    return f
  }
  const text = (x: number, y: number, t: string, cls = '', extra = ''): number => words.push(`<text x="${fmt(x)}" y="${fmt(y)}"${cls ? ` class="${cls}"` : ''}${extra}>${esc(t)}</text>`)
  const arrow = (x: number, y: number, dx: number, dy: number): string => `M${fmt(x)} ${fmt(y)}l${fmt(dx * 3 - dy * 0.7)} ${fmt(dy * 3 + dx * 0.7)}l${fmt(dy * 1.4)} ${fmt(-dx * 1.4)}z`

  /** A chain of dimensions; `line`: its place on the sheet (y below the view, x left of it) */
  const chain = (row: Row, dir: 0 | 1, f: (p: Pt) => Pt, line: number): void => {
    // Along the chain (a) and across it (b): the vertical chain is the horizontal one, turned by 90 degrees
    const spot = (m: Mark): { a: number; from: number } => {
      const p = f(dir === 0 ? [m.at, m.near] : [m.near, m.at])
      return dir === 0 ? { a: p[0], from: p[1] + 1 } : { a: p[1], from: p[0] - 1 }
    }
    const P = (a: number, b: number): string => (dir === 0 ? `${fmt(a)} ${fmt(b)}` : `${fmt(b)} ${fmt(a)}`)
    const out1 = dir === 0 ? 1.5 : -1.5
    const pieces = equalSteps(row.marks, row.open)
    const used = new Set(pieces.flatMap((p) => [p.from, p.to]))
    const lines = [...used].map((m) => `M${P(spot(m).a, spot(m).from)}L${P(spot(m).a, line + out1)}`)
    const heads: string[] = []
    const texts = pieces.map((p) => {
      const [a, b] = [spot(p.from).a, spot(p.to).a].sort((x, y) => x - y)
      lines.push(`M${P(a, line)}L${P(b, line)}`)
      if (b - a > 8) heads.push(dir === 0 ? arrow(a, line, 1, 0) + arrow(b, line, -1, 0) : arrow(line, a, 0, 1) + arrow(line, b, 0, -1))
      else for (const x of [a, b]) lines.push(dir === 0 ? `M${fmt(x - 0.8)} ${fmt(line + 0.8)}l1.6 -1.6` : `M${fmt(line - 0.8)} ${fmt(x + 0.8)}l1.6 -1.6`)
      return { a, b, text: p.times > 1 ? `${p.times}× ${label(p.size)} (= ${label(p.size * p.times)})` : label(p.size) }
    })
    for (const t of placeLabels(texts)) {
      // Above the line, or below it where two would collide
      const across = line + (t.below ? 4 : -1.2)
      if (dir === 0) text(t.at, across, t.text, 'm')
      else text(across, t.at, t.text, 'm', ` transform="rotate(-90 ${fmt(across)} ${fmt(t.at)})"`)
    }
    out.push(`<path class="d" d="${lines.join('')}"/>`)
    if (heads.length) out.push(`<path class="a" d="${heads.join('')}"/>`)
  }
  const total = (q: Sheet, d: 0 | 1): Row => ({ marks: [{ at: q.v.min[d], near: q.v.min[1 - d] }, { at: q.v.max[d], near: q.v.min[1 - d] }], open: false })
  const dimension = (q: Sheet, f: (p: Pt) => Pt): void => {
    const [x, y] = f(q.v.min)
    for (const d of [0, 1] as const) {
      const rows = [...q.rows[d], ...(q === front || (q === top && d === 1) ? [total(q, d)] : [])]
      rows.forEach((r, i) => chain(r, d, f, d === 0 ? y + ROW * (i + 1) : x - ROW * (i + 1)))
    }
    // Center lines
    const cross = q.centers.map((c) => {
      const [cx, cy] = f(c.at)
      const l = c.r * k + 1.5
      return `M${fmt(cx - l)} ${fmt(cy)}h${fmt(l * 2)}M${fmt(cx)} ${fmt(cy - l)}v${fmt(l * 2)}`
    })
    const round = [...q.round]
    if (q.pitch) {
      const [cx, cy] = f(q.pitch.at)
      out.push(`<circle class="c" cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(q.pitch.r * k)}"/>`)
      round.push({ at: q.pitch.at, r: q.pitch.r, text: `Ø${label(q.pitch.r * 2)}` })
    }
    if (cross.length) out.push(`<path class="c" d="${cross.join('')}"/>`)
    const edge = f(q.v.max)
    round.sort((a, b) => (b.arc ?? b.at)[1] - (a.arc ?? a.at)[1]).slice(0, 9).forEach((l, i) => {
      const [cx, cy] = f(l.at)
      const tx = edge[0] + 5
      const ty = edge[1] - 4 + i * 5
      const len = Math.hypot(tx - cx, ty - cy) || 1
      const [px, py] = l.arc ? f(l.arc) : [cx + ((tx - cx) / len) * l.r * k, cy + ((ty - cy) / len) * l.r * k]
      out.push(`<path class="d" d="M${fmt(px)} ${fmt(py)}L${fmt(tx)} ${fmt(ty)}h2"/>`)
      out.push(`<circle class="a" cx="${fmt(px)}" cy="${fmt(py)}" r=".5"/>`)
      text(tx + 3.4, ty + 1.3, l.text)
    })
  }

  const col2 = area.x + w(front.v) * k + gapX
  const row2 = area.y + h(front.v) * k + gapY
  const ff = place(front.v, area.x, area.y)
  const ft = place(top.v, area.x, row2)
  const fl = place(left.v, col2, area.y)
  // The isometric view only has to fit the free corner
  const isoScale = Math.min(k, (W - 24 - col2) / w(iso), (H - 36 - row2) / h(iso))
  if (isoScale > 0) place(iso, col2, row2, isoScale)
  dimension(front, ff)
  dimension(top, ft)
  dimension(left, fl)
  // Title block with the symbol for first-angle projection
  const bx = W - 160
  const by = H - 26
  out.push(`<path class="f" d="M8 8H${W - 8}V${H - 8}H8zM${bx} ${H - 8}V${by}H${W - 8}M${bx + 92} ${by}V${H - 8}M${bx + 122} ${by}V${H - 8}"/>`)
  text(bx + 4, by + 7, title.length > 40 ? `${title.slice(0, 39)}…` : title, 't')
  text(bx + 4, by + 14, `${label(w(front.v))} × ${label(h(top.v))} × ${label(h(front.v))} mm`)
  text(bx + 96, by + 7, 'mm')
  text(bx + 96, by + 14, sc.text)
  out.push(`<g class="s" transform="translate(${bx + 126} ${by + 9})"><path d="M0 -2.2L8 -4V4L0 2.2z"/><circle cx="15" cy="0" r="4"/><circle cx="15" cy="0" r="2.2"/></g>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><style>svg{background:#fff}path,circle{fill:none;stroke:#1d1d21;stroke-linecap:round;stroke-linejoin:round}.v{stroke-width:.5}.h{stroke-width:.25;stroke-dasharray:2 1;stroke:#6b6b73}.d{stroke-width:.18}.a{fill:#1d1d21;stroke:none}.c{stroke-width:.18;stroke-dasharray:4 1 .6 1}.f{stroke-width:.35}.s *{stroke-width:.3}text{font:4px system-ui,sans-serif;fill:#1d1d21;stroke:#fff;stroke-width:1.1;stroke-linejoin:round;paint-order:stroke}.m{text-anchor:middle}.t{font-weight:600;font-size:4.6px}</style><rect width="${W}" height="${H}" fill="#fff"/>${out.join('')}${words.join('')}</svg>`
}
