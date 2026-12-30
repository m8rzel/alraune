// Project icons for the desk buddy: same rules and shapes as in the window, finished pixels of a limited size.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PROJECT_SYMBOLS } from '../src/renderer/src/components/project-symbols'
import { type Bitmap, drawIcon, ICON_MAX, lookOf, pathSegments } from '../src/main/buddy/look'
import { MAX_LINE } from '../src/main/buddy/protocol'
import { SYMBOL_SHAPES } from '../src/main/buddy/symbol-shapes'

const source = (o: Partial<Parameters<typeof lookOf>[0]> = {}): Parameters<typeof lookOf>[0] => ({ symbol: undefined, image: undefined, color: '#3e63ff', ...o })
/** One colour (r, g, b, alpha) as Electron hands it out; the outer quarter is see-through. */
const picture = (r: number, g: number, b: number) => (edge: number): Bitmap => {
  const data = Buffer.alloc(edge * edge * 4)
  for (let y = 0; y < edge; y++)
    for (let x = 0; x < edge; x++) if (Math.min(x, y, edge - 1 - x, edge - 1 - y) >= edge / 4) data.set([b, g, r, 255], (y * edge + x) * 4)
  return { width: edge, height: edge, data }
}
const pixel = (icon: Buffer, edge: number, x: number, y: number): number[] => {
  const v = icon.readUInt16LE((y * edge + x) * 2)
  return [(v >> 11) * 8, ((v >> 5) & 63) * 4, (v & 31) * 8]
}

describe('Project icons for the display', () => {
  it('knows every symbol of the window, with the same shapes', () => {
    expect(Object.keys(SYMBOL_SHAPES).sort()).toEqual(Object.keys(PROJECT_SYMBOLS).sort())
    for (const [name, Icon] of Object.entries(PROJECT_SYMBOLS)) {
      const svg = renderToStaticMarkup(createElement(Icon))
      const shapes = [...svg.slice(svg.indexOf('>') + 1).matchAll(/<(\w+) ([^>]*?)\/?>/g)].map(([, tag, attrs]) => [tag, Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))])
      expect(SYMBOL_SHAPES[name], name).toEqual(shapes)
    }
  })

  it('symbol before image before initials; initials hide the image', () => {
    const icon = (o: Parameters<typeof source>[0]) => lookOf(source(o), 32).icon
    expect(icon({})).toBeNull()
    expect(icon({ image: 'v1' })).toMatch(/^[0-9a-f]{16}$/)
    expect(icon({ symbol: 'leaf', image: 'v1' })).toBe(icon({ symbol: 'leaf' }))
    expect(icon({ symbol: 'initials', image: 'v1' })).toBeNull()
    expect(icon({ symbol: 'constructor', image: 'v1' })).toBeNull()
  })

  it('has a new name exactly when it looks different', () => {
    const names = [source({ image: 'v1' }), source({ image: 'v2' }), source({ symbol: 'leaf' }), source({ symbol: 'leaf', color: '#ff0000' })].map((s) => lookOf(s, 32).icon)
    expect(new Set([...names, lookOf(source({ image: 'v1' }), 42).icon]).size).toBe(5)
    // The colour does not show in an image of its own
    expect(lookOf(source({ image: 'v1', color: '#ff0000' }), 32).icon).toBe(names[0])
  })

  it('even the largest icon fits into one line', () => {
    const icon = drawIcon(source({ symbol: 'leaf' }), ICON_MAX, () => null)!
    expect(icon).toHaveLength(ICON_MAX * ICON_MAX * 2)
    expect(icon.toString('base64').length + 200).toBeLessThan(MAX_LINE)
  })

  it('almost black see-through logos get a white tile, others stay on the dark ground', () => {
    const dark = drawIcon(source({ image: 'v' }), 40, picture(10, 10, 10))!
    const light = drawIcon(source({ image: 'v' }), 40, picture(250, 250, 250))!
    expect(Math.min(...pixel(dark, 40, 20, 3))).toBeGreaterThan(240)
    expect(Math.max(...pixel(dark, 40, 20, 20))).toBeLessThan(20)
    expect(Math.max(...pixel(light, 40, 20, 3))).toBeLessThan(40)
    expect(Math.min(...pixel(light, 40, 20, 20))).toBeGreaterThan(240)
    // Round corners
    expect(Math.max(...pixel(dark, 40, 0, 0))).toBeLessThan(40)
  })

  it('without a readable image there is no icon', () => {
    expect(drawIcon(source({ image: 'v' }), 32, () => null)).toBeNull()
  })

  it('reads paths with sticking flags and signs', () => {
    expect(pathSegments('M1 1h2v2H1z')).toEqual([[1, 1, 3, 1], [3, 1, 3, 3], [3, 3, 1, 3], [1, 3, 1, 1]])
    expect(pathSegments('M0 0a1 1 0 012 0').at(-1)!.slice(2)).toEqual([2, 0])
    expect(pathSegments('m5 5-1.5-.5').at(-1)!.slice(2)).toEqual([3.5, 4.5])
  })
})
