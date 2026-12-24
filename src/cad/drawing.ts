// Technical drawing of a model: front, top and left view in first-angle projection (ISO), plus an isometric view. Visible
// edges solid, hidden ones dashed, overall dimensions and the diameters of the circles that face the view.
import type * as Brep from 'brepjs'
import type { ModelCircle, Vec3 } from '@shared/model3d'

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
    const n = B.getCurveType(e) === 'LINE' ? 1 : 32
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

/** Diameters of the circles facing the view, one label per diameter: "4× Ø6" */
export function diameterLabels(circles: ModelCircle[], toViewer: Vec3, right: Vec3, up: Vec3): { at: Pt; r: number; text: string }[] {
  const groups = new Map<string, { at: Pt; r: number; spots: Set<string> }>()
  for (const c of circles) {
    if (Math.abs(dot(c.n, toViewer)) < 0.999) continue
    const at: Pt = [dot(c.c, right), dot(c.c, up)]
    const key = label(c.r * 2)
    const g = groups.get(key) ?? { at, r: c.r, spots: new Set<string>() }
    g.spots.add(`${fmt(at[0])}/${fmt(at[1])}`)
    // Label at the top right circle: there the leader line leaves the view fastest
    if (at[0] + at[1] > g.at[0] + g.at[1]) g.at = at
    groups.set(key, g)
  }
  return [...groups.entries()].map(([d, g]) => ({ at: g.at, r: g.r, text: `${g.spots.size > 1 ? `${g.spots.size}× ` : ''}Ø${d}` }))
}

/** Scale from the usual series (ISO 5455) that still fits */
export function drawingScale(fit: number): { k: number; text: string } {
  for (const s of [50, 20, 10, 5, 2]) if (fit >= s) return { k: s, text: `${s}:1` }
  for (const s of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) if (fit >= 1 / s) return { k: 1 / s, text: `1:${s}` }
  return { k: fit, text: '–' }
}

const W = 420
const H = 297

export function drawingSvg(B: typeof Brep, shape: Brep.AnyShape, title: string, circles: ModelCircle[]): string {
  const X: Vec3 = [1, 0, 0]
  const Y: Vec3 = [0, 1, 0]
  const Z: Vec3 = [0, 0, 1]
  const front = project(B, shape, [0, -1, 0], X, true)
  const top = project(B, shape, Z, X, true)
  const left = project(B, shape, [-1, 0, 0], [0, -1, 0], true)
  const s = Math.SQRT1_2
  const iso = project(B, shape, [0.612, -0.612, 0.5], [s, s, 0], false)
  const w = (v: View): number => v.max[0] - v.min[0]
  const h = (v: View): number => v.max[1] - v.min[1]
  // A3 sheet in mm; margins leave room for dimensions, labels and the title block
  const gap = 34
  const area = { x: 34, y: 30, w: W - 34 - 24, h: H - 30 - 40 }
  const sc = drawingScale(Math.min((area.w - gap) / (w(front) + Math.max(w(left), w(iso) * 0.45)), (area.h - gap) / (h(front) + Math.max(h(top), h(iso) * 0.45))))
  const k = sc.k
  const out: string[] = []
  const path = (l: Pt[], f: (p: Pt) => Pt): string => l.map((p, i) => `${i ? 'L' : 'M'}${f(p).map((n) => Math.round(n * 1000) / 1000).join(' ')}`).join('')
  /** Puts a view with its top left corner at x/y; returns the mapping into the sheet */
  const place = (v: View, x: number, y: number, scale = k): ((p: Pt) => Pt) => {
    const f = (p: Pt): Pt => [x + (p[0] - v.min[0]) * scale, y + (v.max[1] - p[1]) * scale]
    if (v.hidden.length) out.push(`<path class="h" d="${v.hidden.map((l) => path(l, f)).join('')}"/>`)
    out.push(`<path class="v" d="${v.visible.map((l) => path(l, f)).join('')}"/>`)
    return f
  }
  const text = (x: number, y: number, t: string, cls = '', extra = ''): number => out.push(`<text x="${fmt(x)}" y="${fmt(y)}"${cls ? ` class="${cls}"` : ''}${extra}>${esc(t)}</text>`)
  const arrow = (x: number, y: number, dx: number, dy: number): string => `M${fmt(x)} ${fmt(y)}l${fmt(dx * 3 - dy * 0.7)} ${fmt(dy * 3 + dx * 0.7)}l${fmt(dy * 1.4)} ${fmt(-dx * 1.4)}z`
  const dimH = (x1: number, x2: number, from: number, y: number, value: number): void => {
    out.push(`<path class="d" d="M${fmt(x1)} ${fmt(from + 1)}V${fmt(y + 1.5)}M${fmt(x2)} ${fmt(from + 1)}V${fmt(y + 1.5)}M${fmt(x1)} ${fmt(y)}H${fmt(x2)}"/>`)
    if (x2 - x1 > 8) out.push(`<path class="a" d="${arrow(x1, y, 1, 0)}${arrow(x2, y, -1, 0)}"/>`)
    text((x1 + x2) / 2, y - 1.2, label(value), 'm')
  }
  const dimV = (y1: number, y2: number, from: number, x: number, value: number): void => {
    out.push(`<path class="d" d="M${fmt(from - 1)} ${fmt(y1)}H${fmt(x - 1.5)}M${fmt(from - 1)} ${fmt(y2)}H${fmt(x - 1.5)}M${fmt(x)} ${fmt(y1)}V${fmt(y2)}"/>`)
    if (y2 - y1 > 8) out.push(`<path class="a" d="${arrow(x, y1, 0, 1)}${arrow(x, y2, 0, -1)}"/>`)
    const my = (y1 + y2) / 2
    text(x - 1.2, my, label(value), 'm', ` transform="rotate(-90 ${fmt(x - 1.2)} ${fmt(my)})"`)
  }
  const diameters = (v: View, f: (p: Pt) => Pt, toViewer: Vec3, right: Vec3, up: Vec3): void => {
    const edge = f([v.max[0], v.max[1]])
    const labels = diameterLabels(circles, toViewer, right, up).sort((a, b) => b.at[1] - a.at[1]).slice(0, 6)
    labels.forEach((l, i) => {
      const [cx, cy] = f(l.at)
      const tx = edge[0] + 5
      const ty = edge[1] - 4 + i * 5
      const len = Math.hypot(tx - cx, ty - cy) || 1
      const r = l.r * k
      out.push(`<path class="d" d="M${fmt(cx + ((tx - cx) / len) * r)} ${fmt(cy + ((ty - cy) / len) * r)}L${fmt(tx)} ${fmt(ty)}h2"/>`)
      text(tx + 3.4, ty + 1.3, l.text)
    })
  }
  const col2 = area.x + w(front) * k + gap
  const row2 = area.y + h(front) * k + gap
  const ff = place(front, area.x, area.y)
  const ft = place(top, area.x, row2)
  const fl = place(left, col2, area.y)
  // The isometric view only has to fit the free corner
  const isoScale = Math.min(k, (W - 24 - col2) / w(iso), (H - 36 - row2) / h(iso))
  if (isoScale > 0) place(iso, col2, row2, isoScale)
  dimH(ff(front.min)[0], ff(front.max)[0], ff(front.min)[1], ff(front.min)[1] + 10, w(front))
  dimV(ff(front.max)[1], ff(front.min)[1], ff(front.min)[0], ff(front.min)[0] - 10, h(front))
  dimV(ft(top.max)[1], ft(top.min)[1], ft(top.min)[0], ft(top.min)[0] - 10, h(top))
  diameters(front, ff, [0, -1, 0], X, Z)
  diameters(top, ft, Z, X, Y)
  diameters(left, fl, [-1, 0, 0], [0, -1, 0], Z)
  // Title block with the symbol for first-angle projection
  const bx = W - 160
  const by = H - 26
  out.push(`<path class="f" d="M8 8H${W - 8}V${H - 8}H8zM${bx} ${H - 8}V${by}H${W - 8}M${bx + 92} ${by}V${H - 8}M${bx + 122} ${by}V${H - 8}"/>`)
  text(bx + 4, by + 7, title.length > 40 ? `${title.slice(0, 39)}…` : title, 't')
  text(bx + 4, by + 14, `${label(w(front))} × ${label(h(top))} × ${label(h(front))} mm`)
  text(bx + 96, by + 7, 'mm')
  text(bx + 96, by + 14, sc.text)
  out.push(`<g class="s" transform="translate(${bx + 126} ${by + 9})"><path d="M0 -2.2L8 -4V4L0 2.2z"/><circle cx="15" cy="0" r="4"/><circle cx="15" cy="0" r="2.2"/></g>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}"><style>svg{background:#fff}path,circle{fill:none;stroke:#1d1d21;stroke-linecap:round;stroke-linejoin:round}.v{stroke-width:.5}.h{stroke-width:.25;stroke-dasharray:2 1;stroke:#6b6b73}.d{stroke-width:.18}.a{fill:#1d1d21;stroke:none}.f{stroke-width:.35}.s *{stroke-width:.3}text{font:4px system-ui,sans-serif;fill:#1d1d21}.m{text-anchor:middle}.t{font-weight:600;font-size:4.6px}</style><rect width="${W}" height="${H}" fill="#fff"/>${out.join('')}</svg>`
}
