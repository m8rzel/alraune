// Project icons for the desk buddy, by the same rules as in the window (ProjectIcon in renderer/src/components/ui.tsx): the
// chosen symbol, otherwise the project's own image, otherwise initials in the project colour. Finished pixels for its display
// (RGB565, little-endian): the device decodes nothing. Without Electron; ipc.ts passes in how a PNG is read.
import { createHash } from 'node:crypto'
import { SYMBOL_SHAPES, type SymbolShape } from './symbol-shapes'

/** Dark background of the display (kBg in buddy/firmware/lib/buddy/palette.h); the corners of the icons end in it. */
const BACKGROUND: Rgb = [0x1b, 0x1b, 0x1e]
const DEFAULT_COLOR: Rgb = [0xb8, 0x43, 0x3a]
/** Raise it when icons are drawn differently: devices keep icons by their key. */
const STYLE = 1
/** Edge lengths a device may ask for; the largest still fits into one line of the protocol. */
export const ICON_MIN = 16
export const ICON_MAX = 44

type Rgb = [number, number, number]

/** Pixels as Electron hands them out: BGRA, colours already multiplied with alpha. */
export interface Bitmap {
  width: number
  height: number
  data: Buffer
}

export interface LookSource {
  symbol: string | undefined
  /** Version of the project's own image, changes with it. */
  image: string | undefined
  color: string | null
}

export interface Look {
  /** Colours for the initials. */
  bg: string
  fg: string
  /** Name of the finished icon by its content; null = initials. */
  icon: string | null
}

function rgb(hex: string | null): Rgb {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex ?? '')
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : (hex ?? ''))
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : DEFAULT_COLOR
}
const mix = (a: Rgb, part: number, b: Rgb): Rgb => a.map((v, i) => Math.round(v * part + b[i] * (1 - part))) as Rgb
const text = (c: Rgb): string => c.map((v) => v.toString(16).padStart(2, '0')).join('')

/** Like projectTint in renderer/src/lib/format.ts in dark mode. */
function tint(color: string | null): { bg: Rgb; fg: Rgb } {
  const c = rgb(color)
  return { bg: mix(c, 0.16, BACKGROUND), fg: mix(c, 0.55, [255, 255, 255]) }
}

const shapesOf = (symbol: string | undefined): SymbolShape[] | undefined => (symbol && Object.hasOwn(SYMBOL_SHAPES, symbol) ? SYMBOL_SHAPES[symbol] : undefined)

export function lookOf(s: LookSource, edge: number): Look {
  const { bg, fg } = tint(s.color)
  // A symbol this version does not know, or explicitly initials, hides the image as in the window
  const what = shapesOf(s.symbol) ? `symbol|${s.symbol}|${text(bg)}|${text(fg)}` : !s.symbol && s.image ? `image|${s.image}` : null
  return { bg: text(bg), fg: text(fg), icon: what && createHash('sha256').update(`${STYLE}|${edge}|${what}`).digest('hex').slice(0, 16) }
}

/** The finished icon; null if the image cannot be read. `read` scales it to fit into a square of this edge length. */
export function drawIcon(s: LookSource, edge: number, read: (edge: number) => Bitmap | null): Buffer | null {
  const shapes = shapesOf(s.symbol)
  if (shapes) {
    const { bg, fg } = tint(s.color)
    const ink = strokes(shapes, edge)
    return finish(edge, (x, y) => mix(fg, ink(x, y), bg))
  }
  const first = read(edge)
  if (!first) return null
  // Almost black and see-through: gone on the dark display, so it gets a white tile (the window does the same when saving)
  const tile: Rgb | null = isDarkLogo(first) ? [255, 255, 255] : null
  const img = tile ? read(Math.round(edge * 0.8)) : first
  if (!img) return null
  const left = Math.floor((edge - img.width) / 2)
  const top = Math.floor((edge - img.height) / 2)
  const under = tile ?? BACKGROUND
  return finish(edge, (x, y) => {
    const [ix, iy] = [x - left, y - top]
    if (ix < 0 || iy < 0 || ix >= img.width || iy >= img.height) return under
    const o = (iy * img.width + ix) * 4
    const rest = 1 - img.data[o + 3] / 255
    return [2, 1, 0].map((c, i) => Math.min(255, Math.round(img.data[o + c] + under[i] * rest))) as Rgb
  })
}

function isDarkLogo(b: Bitmap): boolean {
  let alpha = 0
  let light = 0
  for (let i = 0; i < b.data.length; i += 4) {
    alpha += b.data[i + 3]
    light += (0.114 * b.data[i] + 0.587 * b.data[i + 1] + 0.299 * b.data[i + 2]) * 255
  }
  return alpha > 0 && alpha < (b.data.length / 4) * 255 * 0.95 && light / alpha < 70
}

/** Round corners as in the window (a quarter of the edge), then two bytes per pixel. */
function finish(edge: number, at: (x: number, y: number) => Rgb): Buffer {
  const out = Buffer.alloc(edge * edge * 2)
  const r = edge / 4
  for (let y = 0; y < edge; y++)
    for (let x = 0; x < edge; x++) {
      const dx = Math.max(Math.abs(x + 0.5 - edge / 2) - edge / 2 + r, 0)
      const dy = Math.max(Math.abs(y + 0.5 - edge / 2) - edge / 2 + r, 0)
      const cover = Math.max(0, Math.min(1, r - Math.hypot(dx, dy) + 0.5))
      const c = mix(at(x, y), cover, BACKGROUND)
      out.writeUInt16LE(((c[0] >> 3) << 11) | ((c[1] >> 2) << 5) | (c[2] >> 3), (y * edge + x) * 2)
    }
  return out
}

// ---------- Symbols: lines of the 24-unit grid of lucide, 2 units thick ----------

type Segment = [x0: number, y0: number, x1: number, y1: number]

/** How much of a pixel the lines of the symbol cover (0 … 1); it takes up 60 % of the icon as in the window. */
function strokes(shapes: SymbolShape[], edge: number): (x: number, y: number) => number {
  const scale = (edge * 0.6) / 24
  const offset = edge * 0.2
  const segments = shapes.flatMap(([tag, a]) => segmentsOf(tag, a))
  return (px, py) => {
    const x = (px + 0.5 - offset) / scale
    const y = (py + 0.5 - offset) / scale
    let d = Infinity
    for (const [x0, y0, x1, y1] of segments) {
      const [dx, dy] = [x1 - x0, y1 - y0]
      const len = dx * dx + dy * dy
      const h = len ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len)) : 0
      d = Math.min(d, Math.hypot(x - x0 - h * dx, y - y0 - h * dy))
    }
    return Math.max(0, Math.min(1, (1 - d) * scale + 0.5))
  }
}

function segmentsOf(tag: string, a: Record<string, string>): Segment[] {
  const n = (k: string): number => Number(a[k] ?? 0)
  if (tag === 'path') return pathSegments(a.d)
  if (tag === 'line') return [[n('x1'), n('y1'), n('x2'), n('y2')]]
  if (tag === 'circle' || tag === 'ellipse') {
    const [rx, ry] = tag === 'circle' ? [n('r'), n('r')] : [n('rx'), n('ry')]
    return pathSegments(`M${n('cx') - rx} ${n('cy')}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`)
  }
  if (tag === 'rect') {
    const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')]
    const r = Math.min(Number(a.rx ?? a.ry ?? 0), w / 2, h / 2)
    const corner = (dx: number, dy: number): string => `a${r} ${r} 0 0 1 ${dx} ${dy}`
    return pathSegments(`M${x + r} ${y}h${w - 2 * r}${corner(r, r)}v${h - 2 * r}${corner(-r, r)}h${2 * r - w}${corner(-r, -r)}v${2 * r - h}${corner(r, -r)}z`)
  }
  return []
}

const ARGS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }

export function pathSegments(d: string): Segment[] {
  const out: Segment[] = []
  let [x, y, startX, startY, ctrlX, ctrlY] = [0, 0, 0, 0, 0, 0]
  let before = ''
  const to = (nx: number, ny: number): void => {
    out.push([x, y, nx, ny])
    x = nx
    y = ny
  }
  const curve = (points: number[]): void => {
    const [x0, y0] = [x, y]
    const [x1, y1, x2, y2, x3, y3] = points
    for (let i = 1; i <= 12; i++) {
      const t = i / 12
      const u = 1 - t
      const [a, b, c, e] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
      to(a * x0 + b * x1 + c * x2 + e * x3, a * y0 + b * y1 + c * y2 + e * y3)
    }
  }
  for (const [, letter, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const kind = letter.toLowerCase()
    const relative = letter === kind
    const count = ARGS[kind]
    const numbers = kind === 'a' ? arcNumbers(rest) : (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number)
    for (let i = 0; count === undefined ? false : i === 0 || i < numbers.length; i += Math.max(1, count)) {
      const v = numbers.slice(i, i + count)
      if (v.length < count) break
      const [ox, oy] = relative ? [x, y] : [0, 0]
      const abs = v.map((n, k) => n + (k % 2 ? oy : ox))
      if (kind === 'm' && i === 0) [x, y, startX, startY] = [abs[0], abs[1], abs[0], abs[1]]
      else if (kind === 'm' || kind === 'l') to(abs[0], abs[1])
      else if (kind === 'h') to(v[0] + ox, y)
      else if (kind === 'v') to(x, v[0] + oy)
      else if (kind === 'z') to(startX, startY)
      else if (kind === 'a') arc(x, y, v, v[5] + ox, v[6] + oy, to)
      else if (kind === 'c' || kind === 's') {
        const c = kind === 'c' ? abs : [...(/[cs]/.test(before) ? [2 * x - ctrlX, 2 * y - ctrlY] : [x, y]), ...abs]
        ;[ctrlX, ctrlY] = [c[2], c[3]]
        curve(c)
      } else if (kind === 'q' || kind === 't') {
        const [qx, qy] = kind === 'q' ? abs : /[qt]/.test(before) ? [2 * x - ctrlX, 2 * y - ctrlY] : [x, y]
        const [ex, ey] = abs.slice(-2)
        ;[ctrlX, ctrlY] = [qx, qy]
        curve([x + ((qx - x) * 2) / 3, y + ((qy - y) * 2) / 3, ex + ((qx - ex) * 2) / 3, ey + ((qy - ey) * 2) / 3, ex, ey])
      }
      before = kind
    }
  }
  return out
}

/** The two flags of an arc are single digits and may stick to what follows ("0 01-2 2"). */
function arcNumbers(rest: string): number[] {
  const out: number[] = []
  let s = rest
  while ((s = s.replace(/^[\s,]+/, ''))) {
    const flag = out.length % 7 === 3 || out.length % 7 === 4
    const m = (flag ? /^[01]/ : /^-?(?:\d+\.?\d*|\.\d+)/).exec(s)
    if (!m) break
    out.push(Number(m[0]))
    s = s.slice(m[0].length)
  }
  return out
}

/** Elliptical arc as short lines (SVG specification, appendix B.2.4). */
function arc(x0: number, y0: number, [rx0, ry0, turn, large, sweep]: number[], x1: number, y1: number, to: (x: number, y: number) => void): void {
  if (!rx0 || !ry0 || (x0 === x1 && y0 === y1)) return to(x1, y1)
  const phi = (turn * Math.PI) / 180
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)]
  const [dx, dy] = [(x0 - x1) / 2, (y0 - y1) / 2]
  const [ax, ay] = [cos * dx + sin * dy, cos * dy - sin * dx]
  const grow = Math.max(1, Math.sqrt((ax / rx0) ** 2 + (ay / ry0) ** 2))
  const [rx, ry] = [Math.abs(rx0) * grow, Math.abs(ry0) * grow]
  const under = (rx * ay) ** 2 + (ry * ax) ** 2
  const f = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - under) / under))
  const [cx, cy] = [(f * rx * ay) / ry, (-f * ry * ax) / rx]
  const from = Math.atan2((ay - cy) / ry, (ax - cx) / rx)
  let sweepBy = Math.atan2((-ay - cy) / ry, (-ax - cx) / rx) - from
  if (sweep && sweepBy < 0) sweepBy += 2 * Math.PI
  if (!sweep && sweepBy > 0) sweepBy -= 2 * Math.PI
  const steps = Math.max(2, Math.ceil(Math.abs(sweepBy) / 0.2))
  for (let i = 1; i <= steps; i++) {
    const a = from + (sweepBy * i) / steps
    const [ex, ey] = [rx * Math.cos(a) + cx, ry * Math.sin(a) + cy]
    if (i === steps) to(x1, y1)
    else to(cos * ex - sin * ey + (x0 + x1) / 2, sin * ex + cos * ey + (y0 + y1) / 2)
  }
}
