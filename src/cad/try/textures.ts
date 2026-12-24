// Surfaces drawn on a canvas at run time: nothing to load, nothing to license, and the page stays small.
import { CanvasTexture, Color, RepeatWrapping, SRGBColorSpace, type Texture } from 'three'

/** Repeatable random numbers, so a scene looks the same every time */
export function random(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Draw = (g: CanvasRenderingContext2D, w: number, h: number, rnd: () => number) => void

export interface Surface {
  map: Texture
  bump: Texture
}

function texture(w: number, h: number, draw: Draw, color: boolean, seed: number): Texture {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  draw(c.getContext('2d')!, w, h, random(seed))
  const t = new CanvasTexture(c)
  t.wrapS = t.wrapT = RepeatWrapping
  t.anisotropy = 8
  if (color) t.colorSpace = SRGBColorSpace
  return t
}

const shade = (c: string, k: number): string => {
  const a = new Color(c)
  return `#${(k < 0 ? a.lerp(new Color('#000'), -k) : a.lerp(new Color('#fff'), k)).getHexString()}`
}

/** Soft spots that repeat without a seam */
function clouds(g: CanvasRenderingContext2D, w: number, h: number, rnd: () => number, n: number, r: number, color: (k: number) => string): void {
  for (let i = 0; i < n; i++) {
    const [x, y, s] = [rnd() * w, rnd() * h, r * (0.4 + rnd())]
    const c = color(rnd())
    for (const dx of [-w, 0, w])
      for (const dy of [-h, 0, h]) {
        if (x + dx + s < 0 || x + dx - s > w || y + dy + s < 0 || y + dy - s > h) continue
        const f = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, s)
        f.addColorStop(0, c)
        f.addColorStop(1, 'transparent')
        g.fillStyle = f
        g.fillRect(x + dx - s, y + dy - s, 2 * s, 2 * s)
      }
  }
}

const both = (w: number, h: number, seed: number, map: Draw, bump: Draw): Surface => ({ map: texture(w, h, map, true, seed), bump: texture(w, h, bump, false, seed) })

/** Painted brick, 8 × 16 bricks; one tile = 1920 × 1200 mm */
export function brick(paint = '#e4dfd4'): Surface {
  const [cols, rows] = [8, 16]
  const each = (g: CanvasRenderingContext2D, w: number, h: number, f: (x: number, y: number, bw: number, bh: number) => void): void => {
    const [bw, bh] = [w / cols, h / rows]
    for (let j = 0; j < rows; j++) for (let i = -1; i <= cols; i++) f((i + (j % 2) / 2) * bw, j * bh, bw, bh)
  }
  const outline = (g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, e: number[]): void => {
    g.beginPath()
    g.moveTo(x + 5 + e[0], y + 4 + e[1])
    g.quadraticCurveTo(x + w / 2, y + 4 + e[2], x + w - 5 - e[3], y + 5 + e[4])
    g.quadraticCurveTo(x + w - 4 + e[5], y + h / 2, x + w - 5 - e[6], y + h - 5 - e[7])
    g.quadraticCurveTo(x + w / 2, y + h - 4 - e[0], x + 5 + e[2], y + h - 5 - e[1])
    g.closePath()
    g.fill()
  }
  const jitter = (rnd: () => number): number[] => Array.from({ length: 8 }, () => rnd() * 3)
  // The same row of random numbers per brick in both pictures; the half brick at the edge repeats its partner
  const looks = (rnd: () => number): (() => { e: number[]; k: number }) => {
    const list = Array.from({ length: rows * cols }, () => ({ e: jitter(rnd), k: rnd() }))
    let n = 0
    return () => {
      const row = Math.floor(n / (cols + 2))
      const col = ((n % (cols + 2)) - 1 + cols) % cols
      n++
      return list[row * cols + col]
    }
  }
  return both(1024, 1024, 11, (g, w, h, rnd) => {
    g.fillStyle = shade(paint, -0.13)
    g.fillRect(0, 0, w, h)
    const next = looks(rnd)
    each(g, w, h, (x, y, bw, bh) => {
      const b = next()
      g.fillStyle = shade(paint, (b.k - 0.55) * 0.09)
      outline(g, x, y, bw, bh, b.e)
    })
    clouds(g, w, h, rnd, 90, 60, (k) => (k > 0.5 ? '#ffffff16' : '#6b5c4412'))
  }, (g, w, h, rnd) => {
    g.fillStyle = '#404040'
    g.fillRect(0, 0, w, h)
    const next = looks(rnd)
    g.filter = 'blur(1.6px)'
    each(g, w, h, (x, y, bw, bh) => {
      const b = next()
      const v = Math.round(170 + b.k * 50)
      g.fillStyle = `rgb(${v},${v},${v})`
      outline(g, x, y, bw, bh, b.e)
    })
    g.filter = 'none'
    clouds(g, w, h, rnd, 500, 9, (k) => (k > 0.5 ? '#ffffff22' : '#00000026'))
  })
}

/** Wood with grain along the picture's x axis, in planks */
export function wood(base: string, planks = 4, seed = 5): Surface {
  const grain = (g: CanvasRenderingContext2D, w: number, h: number, rnd: () => number, dark: (a: number) => string, fill: (k: number) => string): void => {
    const ph = h / planks
    for (let p = 0; p < planks; p++) {
      g.save()
      g.beginPath()
      g.rect(0, p * ph, w, ph)
      g.clip()
      g.fillStyle = fill(rnd())
      g.fillRect(0, p * ph, w, ph)
      const lines = Math.round(ph / 3.2)
      const [f1, f2, a1] = [1 + Math.floor(rnd() * 2), 2 + Math.floor(rnd() * 3), 2 + rnd() * 6]
      const [o1, o2] = [rnd() * 6.28, rnd() * 6.28]
      for (let i = 0; i < lines; i++) {
        const y0 = p * ph + (i + rnd()) * (ph / lines)
        g.strokeStyle = dark(0.05 + rnd() * 0.16)
        g.lineWidth = 0.6 + rnd() * 1.6
        g.beginPath()
        for (let x = 0; x <= w; x += 16) {
          const u = (x / w) * 2 * Math.PI
          const y = y0 + Math.sin(u * f1 + o1 + i * 0.05) * a1 + Math.sin(u * f2 + o2 + i * 0.11) * a1 * 0.35
          if (x) g.lineTo(x, y)
          else g.moveTo(x, y)
        }
        g.stroke()
      }
      for (let i = 0; i < 160; i++) {
        g.fillStyle = dark(0.1 + rnd() * 0.12)
        g.fillRect(rnd() * w, p * ph + rnd() * ph, 6 + rnd() * 26, 0.8)
      }
      g.restore()
      if (planks > 1) {
        g.fillStyle = dark(0.5)
        g.fillRect(0, p * ph, w, 1.6)
      }
    }
  }
  const c = new Color(shade(base, -0.62))
  const rgb = `${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)}`
  return both(1024, 512, seed, (g, w, h, rnd) => grain(g, w, h, rnd, (a) => `rgba(${rgb},${a})`, (k) => shade(base, (k - 0.5) * 0.16)), (g, w, h, rnd) => grain(g, w, h, rnd, (a) => `rgba(0,0,0,${a * 1.6})`, () => '#bbb'))
}

/** Plaster, paint, plastic, leather: a base color with fine unevenness */
export function rough(base: string, amount = 0.06, seed = 3): Surface {
  return both(512, 512, seed, (g, w, h, rnd) => {
    g.fillStyle = base
    g.fillRect(0, 0, w, h)
    clouds(g, w, h, rnd, 70, 70, (k) => `rgba(${k > 0.5 ? '255,255,255' : '0,0,0'},${amount})`)
  }, (g, w, h, rnd) => {
    g.fillStyle = '#888'
    g.fillRect(0, 0, w, h)
    clouds(g, w, h, rnd, 1600, 7, (k) => (k > 0.5 ? '#ffffff30' : '#00000030'))
  })
}

/** Woven cloth */
export function cloth(base: string): Surface {
  const weave = (hi: string, lo: string, fill: string, size: number): Draw => (g, w, h, rnd) => {
    g.fillStyle = fill
    g.fillRect(0, 0, w, h)
    for (let y = 0; y < h; y += size)
      for (let x = 0; x < w; x += size) {
        g.globalAlpha = 0.5 + rnd() * 0.5
        g.fillStyle = (x + y) % (2 * size) ? hi : lo
        g.fillRect(x, y, size, size)
      }
    g.globalAlpha = 1
  }
  return both(256, 256, 9, weave(shade(base, 0.045), shade(base, -0.09), base, 4), weave('#aaa', '#555', '#888', 4))
}

/** Tiles with joints, cols × rows per picture */
export function tiles(base: string, joint: string, cols = 4, rows = 8): Surface {
  const draw = (fill: (k: number) => string, gap: string, blur: number): Draw => (g, w, h, rnd) => {
    g.fillStyle = gap
    g.fillRect(0, 0, w, h)
    if (blur) g.filter = `blur(${blur}px)`
    const [tw, th] = [w / cols, h / rows]
    const k = Array.from({ length: cols * rows }, rnd)
    for (let j = 0; j < rows; j++)
      for (let i = -1; i <= cols; i++) {
        g.fillStyle = fill(k[j * cols + ((i + cols) % cols)])
        g.fillRect((i + (j % 2) / 2) * tw + 3, j * th + 3, tw - 6, th - 6)
      }
    g.filter = 'none'
  }
  return both(1024, 1024, 21, draw((k) => shade(base, (k - 0.5) * 0.07), joint, 0), draw(() => '#ccc', '#333', 2))
}

/** Stone worktop */
export function stone(base: string): Surface {
  return both(512, 512, 31, (g, w, h, rnd) => {
    g.fillStyle = base
    g.fillRect(0, 0, w, h)
    clouds(g, w, h, rnd, 60, 90, (k) => (k > 0.5 ? '#ffffff14' : '#00000018'))
    for (let i = 0; i < 2600; i++) {
      g.fillStyle = rnd() > 0.5 ? '#ffffff30' : '#00000038'
      g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2)
    }
  }, (g, w, h) => {
    g.fillStyle = '#888'
    g.fillRect(0, 0, w, h)
  })
}

/** Text on a label */
export function label(text: string, ink = '#fff', paper = '#2b2b30'): Texture {
  return texture(256, 128, (g, w, h) => {
    g.fillStyle = paper
    g.fillRect(0, 0, w, h)
    g.fillStyle = ink
    g.font = '600 64px system-ui, sans-serif'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(text, w / 2, h / 2 + 4, w - 20)
  }, true, 1)
}
