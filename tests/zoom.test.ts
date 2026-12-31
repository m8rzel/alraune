import { afterEach, describe, expect, it } from 'vitest'
import { withPageZoom } from '../src/main/hub/page-zoom'
import { MAX_ZOOM, MIN_ZOOM, camOf, clampZoom, fitFrame, forgetZoom, frameLayout, keepCam, keepZoom, stepZoom, wheelFactor, zoomKeyOf, zoomOf } from '../src/renderer/src/lib/zoom'

describe('zoom of open content', () => {
  afterEach(() => forgetZoom('art_1'))

  it('steps pass through 100 % and stay within the limits', () => {
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(1.25, -1)).toBe(1)
    expect(stepZoom(0.9, 1)).toBe(1)
    expect(stepZoom(1.1, -1)).toBe(1)
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM)
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM)
    expect(clampZoom(NaN)).toBe(1)
  })
  it('a mouse wheel does not jump, a trackpad stays fine-grained', () => {
    expect(wheelFactor(-2)).toBeCloseTo(1.02, 2)
    expect(wheelFactor(-600)).toBe(wheelFactor(-50))
    expect(wheelFactor(Infinity)).toBe(1)
  })
  it('knows ⌘+, ⌘− and ⌘0 only with the key held', () => {
    const key = (k: string, more = {}) => zoomKeyOf({ key: k, metaKey: true, ctrlKey: false, altKey: false, ...more })
    expect([key('+'), key('='), key('-'), key('0'), key('1')]).toEqual(['in', 'in', 'out', 'reset', null])
    expect(key('+', { metaKey: false })).toBeNull()
    expect(key('0', { altKey: true })).toBeNull()
  })
  it('a page keeps its width when zooming, so pins stay on their spot; text wraps to the area', () => {
    expect(frameLayout({ w: 1000, h: 600, z: 2, natural: 1000 })).toEqual({ width: 1000, height: 300, left: 0, wide: true })
    expect(frameLayout({ w: 1000, h: 600, z: 0.5, natural: 1000 })).toEqual({ width: 1000, height: 1200, left: 250, wide: false })
    expect(frameLayout({ w: 1000, h: 600, z: 2, natural: 1000, reflow: true })).toMatchObject({ width: 500, wide: false })
  })
  it('fits a page wider than the area', () => {
    const z = fitFrame(1000, 2000)
    expect(z).toBe(0.5)
    expect(frameLayout({ w: 1000, h: 600, z, natural: 2000 })).toMatchObject({ width: 2000, left: 0, wide: false })
    expect(fitFrame(1000, 800)).toBe(1)
  })
  it('remembers level and canvas position per artifact until it is closed', () => {
    keepZoom('art_1', 1.5)
    keepZoom('art_10', 2)
    keepCam('art_1', 'A', { x: 1, y: 2, z: 3 })
    expect([zoomOf('art_1'), camOf('art_1', 'A')?.z, camOf('art_1', 'B')]).toEqual([1.5, 3, undefined])
    forgetZoom('art_1')
    expect([zoomOf('art_1'), camOf('art_1', 'A'), zoomOf('art_10')]).toEqual([undefined, undefined, 2])
    forgetZoom('art_10')
  })
})

describe('zoom script in a page (page-zoom.ts)', () => {
  /** Runs the script with a minimal stand-in for the page */
  function page() {
    const listeners: { type: string; fn: (e: never) => void; capture: boolean }[] = []
    const posted: Record<string, unknown>[] = []
    const scrolled: number[] = []
    let timer: (() => void) | null = null
    const el = { nodeType: 1, scrollLeft: 0, clientWidth: 500, scrollWidth: 500, scrollHeight: 0, clientHeight: 0, parentElement: null, isConnected: true, getBoundingClientRect: () => ({ top: 0, height: 100 }) }
    const parent = { postMessage: (m: Record<string, unknown>) => posted.push(m) }
    const win: Record<string, unknown> = { parent, scrollBy: (o: { top: number }) => scrolled.push(o.top) }
    const add = (type: string, fn: never, o?: boolean | { capture?: boolean }) => void listeners.push({ type, fn, capture: o === true || (typeof o === 'object' && !!o.capture) })
    const remove = (type: string, fn: never) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn && !l.capture)
      if (i >= 0) listeners.splice(i, 1)
    }
    const document = { documentElement: el, body: {}, readyState: 'complete', elementFromPoint: () => el, addEventListener: add }
    const code = /<script[^>]*>([\s\S]*)<\/script>/.exec(withPageZoom('<body></body>'))![1]
    new Function('window', 'document', 'addEventListener', 'removeEventListener', 'getComputedStyle', 'innerWidth', 'innerHeight', 'setTimeout', 'clearTimeout', code)(win, document, add, remove, () => ({ position: 'static', overflowX: 'visible', overflowY: 'visible' }), 500, 400, (fn: () => void) => ((timer = fn), 1), () => (timer = null))
    const fire = (type: string, e: Record<string, unknown>) => {
      const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, timeStamp: 1000, target: el, ...e }
      for (const capture of [true, false]) for (const l of listeners.filter((x) => x.type === type && x.capture === capture)) l.fn(ev as never)
      return ev
    }
    posted.length = 0
    return { fire, posted, add, parent, el, scrolled, wait: () => timer?.() }
  }

  it('sits before the end of the page', () => {
    expect(withPageZoom('<html><body><p>x</p></body></html>')).toMatch(/<p>x<\/p><script[^>]*>[\s\S]+<\/script><\/body><\/html>$/)
  })
  it('passes on pinch and keys, normal scrolling stays with the page', () => {
    const p = page()
    expect(p.fire('wheel', { ctrlKey: true, deltaY: -4, clientX: 30, clientY: 40 }).defaultPrevented).toBe(true)
    expect(p.fire('keydown', { metaKey: true, key: '+' }).defaultPrevented).toBe(true)
    expect(p.posted).toMatchObject([{ type: 'zoomWheel', delta: -4, x: 30 }, { type: 'zoomKey', key: '+' }])
    p.posted.length = 0
    expect(p.fire('wheel', { deltaX: 5, deltaY: 20 }).defaultPrevented).toBe(false)
    expect(p.posted).toEqual([])
  })
  it('leaves zoom gestures the page handles itself alone, even when its handler was added later', () => {
    const p = page()
    p.add('wheel', ((e: { preventDefault: () => void }) => e.preventDefault()) as never)
    p.fire('wheel', { ctrlKey: true, deltaY: -4, clientX: 1, clientY: 1 })
    expect(p.posted).toEqual([])
  })
  it('lets go of the spot when the level does not change, so a later resize does not jump back', () => {
    const p = page()
    p.fire('message', { source: p.parent, data: { __ls: 1, cmd: 'zoomHold' } })
    p.el.getBoundingClientRect = () => ({ top: -300, height: 100 })
    p.wait()
    p.fire('resize', {})
    expect(p.scrolled).toEqual([])
  })
  it('answers whether it is there', () => {
    const p = page()
    p.fire('message', { source: p.parent, data: { __ls: 1, cmd: 'zoomPing' } })
    expect(p.posted).toEqual([{ type: 'zoomReady', __ls: 1 }])
  })
  it('moves sideways only while the page is wider than the area', () => {
    const p = page()
    p.fire('message', { source: p.parent, data: { __ls: 1, cmd: 'zoomed', z: 2, wide: true } })
    p.fire('wheel', { deltaX: 5, deltaY: 0 })
    expect(p.posted).toMatchObject([{ type: 'zoomPan', dx: 10 }])
  })
})
