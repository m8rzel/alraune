// Zoom on the phone: what the page scripts ask for is checked in the app, and boards are fitted to the screen.
import { describe, expect, it } from 'vitest'
import { boardFit, deckPage, parseDeckMessage } from '../mobile/src/lib/boardDeck'
import { parsePdfMessage, pdfViewer } from '../mobile/src/lib/pdfPage'
import { parseZoomMessage, unlockScript, zoomScript } from '../mobile/src/lib/webZoom'

const scriptOf = (html: string) => /<script>([\s\S]*)<\/script>/.exec(html)![1]
const boards = [
  { src: 'boards/a.html', title: 'A', width: 390, height: 844 },
  { src: 'boards/b.html', title: '</script>', width: 1920, height: 1080 }
]
const prefix = 'http://mac:1/leitstand/artifact/tok/'
const area = { width: 402, height: 700 }

describe('messages of the pages', () => {
  it('takes a zoom request only with sane numbers', () => {
    expect(parseZoomMessage({ __lsZoom: 1, factor: 2.5, x: 0.2, y: 1.4 })).toEqual({ factor: 2.5, x: 0.2, y: 1 })
    for (const bad of [null, 'x', { factor: 2, x: 0, y: 0 }, { __lsZoom: 1, factor: 0, x: 0, y: 0 }, { __lsZoom: 1, factor: Infinity, x: 0, y: 0 }, { __lsZoom: 1, factor: 2, x: '1', y: 0 }]) expect(parseZoomMessage(bad)).toBeNull()
  })

  it('takes only boards and pages that exist', () => {
    expect(parseDeckMessage({ __lsDeck: 1, type: 'index', index: 1 }, 2)).toEqual({ type: 'index', index: 1 })
    for (const bad of [{ __lsDeck: 1, type: 'index', index: 2 }, { __lsDeck: 1, type: 'open', index: 0 }, { __lsDeck: 1, type: 'index', index: 0.5 }, null]) expect(parseDeckMessage(bad, 2)).toBeNull()
    expect(parsePdfMessage({ __lsPdf: 1, page: 2 }, 3)).toBe(2)
    expect(parsePdfMessage({ __lsPdf: 1, page: 3 }, 3)).toBeNull()
  })
})

describe('boards', () => {
  it('fits a board into the area and centers it', () => {
    const slide = boardFit(boards[1], area)
    expect(slide.width).toBeCloseTo(378)
    expect(slide.left).toBeCloseTo(12)
    expect(slide.top).toBeCloseTo((700 - slide.height) / 2)
    const phone = boardFit(boards[0], area)
    expect(phone.height).toBeCloseTo(676)
    expect(phone.width).toBeLessThan(402 - 24)
  })

  it('reaches nothing but the preview', () => {
    const html = deckPage(boards, 0, prefix, area, { bg: '#fff', line: '#ddd' })
    const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)![1]
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain(`connect-src ${prefix};`)
    expect(csp.match(/https?:\/\/[^ ;]+/g)!.every((u) => u === prefix)).toBe(true)
    expect(html.match(/<\/script>/g)).toHaveLength(1)
  })
})

it('builds scripts that parse', () => {
  for (const code of [unlockScript, zoomScript, scriptOf(deckPage(boards, 0, prefix, area, { bg: '#fff', line: '#ddd' })), scriptOf(pdfViewer([{ width: 612, height: 792 }], { bg: '#fff', top: 8, bottom: 8 }))]) expect(() => new Function(code)).not.toThrow()
})

/** Just enough of a page to run the script in, not only to parse it. */
function runZoomScript(viewport: string): { viewport: string; ready: boolean } {
  const meta = { content: viewport }
  const node = { appendChild: () => {} }
  const document = { readyState: 'complete', head: node, defaultView: null as unknown, querySelector: () => meta, createElement: () => ({}), addEventListener: () => {} }
  const window: Record<string, unknown> = { addEventListener: () => {}, MutationObserver: class {} }
  window.top = window
  document.defaultView = window
  new Function('window', 'document', 'MutationObserver', zoomScript)(window, document, class {})
  return { viewport: meta.content, ready: window.__lsZoomReady === true }
}

describe('viewport', () => {
  it('says explicitly that zooming is allowed where the page forbids it', () => {
    expect(runZoomScript('width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')).toEqual({
      viewport: 'width=device-width, initial-scale=1, maximum-scale=5, user-scalable=yes',
      ready: true
    })
  })

  it('leaves pages alone that can be zoomed', () => {
    for (const v of ['width=device-width, initial-scale=1', 'width=1200, maximum-scale=8, user-scalable=yes']) expect(runZoomScript(v).viewport).toBe(v)
  })
})
