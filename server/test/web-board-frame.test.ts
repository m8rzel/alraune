// Board frame of the link view (server/web/board-frame.js) and CSP of the page: board HTML from a link must never
// execute scripts in the server's origin. Behavior in real Chromium: tests/link-docs-e2e.test.ts (with counter-check).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOARD_SANDBOX, SCRIPT_FRAME_SRC, SCRIPT_SANDBOX, boardFrame, scriptFrame, withPlayLinks } from '../web/board-frame.js'
import { cleanNotes } from '../web/design-view.js'
import { FRAME_CSP, LINK_CSP } from '../src/share-routes'

/** Smallest mock of document: remembers attributes and order */
function fakeDoc() {
  const order: string[] = []
  const doc = {
    createElement(tag: string) {
      const attrs = new Map<string, string>()
      return {
        tag,
        attrs,
        order,
        setAttribute(k: string, v: string) {
          order.push(k)
          attrs.set(k, v)
        },
        set srcdoc(_v: string) {
          throw new Error('srcdoc nur über setAttribute (nach sandbox)')
        },
        set src(_v: string) {
          throw new Error('src darf nie gesetzt werden')
        }
      }
    }
  }
  return doc as unknown as Document
}

const directives = (csp: string) => new Map(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))

describe('Board frame of the link view', () => {
  it('sandbox is empty (no scripts, no same origin), set before the content, content only via srcdoc', () => {
    expect(BOARD_SANDBOX).toBe('')
    const f = boardFrame(fakeDoc(), '<script>alert(1)</script><h1>Board</h1>', 'Startseite') as unknown as { tag: string; attrs: Map<string, string>; order: string[] }
    expect(f.tag).toBe('iframe')
    expect(f.attrs.get('sandbox')).toBe('')
    expect(f.attrs.get('srcdoc')).toBe('<script>alert(1)</script><h1>Board</h1>')
    expect(f.attrs.has('src')).toBe(false)
    expect(f.attrs.has('allow')).toBe(false)
    expect(f.attrs.get('referrerpolicy')).toBe('no-referrer')
    expect(f.order.indexOf('sandbox')).toBeLessThan(f.order.indexOf('srcdoc'))
  })

  it('the web view builds frames only via boardFrame and nowhere allows scripts or same origin', () => {
    // without comments (they explain the forbidden switches)
    const code = (f: string) => readFileSync(join(import.meta.dirname, '..', 'web', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const src = code('link.js')
    const frame = code('board-frame.js')
    const design = code('design-view.js')
    for (const s of [src, frame, design]) {
      expect(s).not.toMatch(/allow-same-origin|allow-popups|allow-top-navigation|allow-forms|allow-modals/)
      expect(s).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
    }
    // allow-scripts exactly once: as the list of the isolated frame (scriptFrame), nowhere else
    expect(src + design).not.toMatch(/allow-scripts/)
    expect(frame.match(/allow-scripts/g)).toHaveLength(1)
    expect(frame).toContain("SCRIPT_SANDBOX = 'allow-scripts'")
    // iframes are only created in board-frame.js
    expect(src).not.toMatch(/createElement\(['"]iframe/)
    expect(design).not.toMatch(/iframe/)
    expect(src).toMatch(/\? scriptFrame\(document, [^\n]*\) : boardFrame\(/)
  })

  it('frame for pages with scripts: only allow-scripts, own frame page without key in the address, content only to this frame', () => {
    expect(SCRIPT_SANDBOX).toBe('allow-scripts')
    expect(SCRIPT_FRAME_SRC).toBe('/l/assets/frame.html?v=2')
    const listeners: ((e: unknown) => void)[] = []
    const posted: unknown[] = []
    const content = { postMessage: (m: unknown, o: string) => posted.push([m, o]) }
    const doc = {
      defaultView: { addEventListener: (_t: string, f: (e: unknown) => void) => listeners.push(f), removeEventListener: () => listeners.splice(0) },
      createElement(tag: string) {
        const attrs = new Map<string, string>()
        const order: string[] = []
        return { tag, attrs, order, contentWindow: content, setAttribute: (k: string, v: string) => (order.push(k), attrs.set(k, v)) }
      }
    } as unknown as Document
    const f = scriptFrame(doc, '<h1>Rechner</h1>', 'Rechner') as unknown as { attrs: Map<string, string>; order: string[] }
    expect(f.attrs.get('sandbox')).toBe('allow-scripts')
    expect(f.attrs.get('src')).toBe('/l/assets/frame.html?v=2')
    expect(f.attrs.get('referrerpolicy')).toBe('no-referrer')
    expect(f.attrs.has('srcdoc')).toBe(false)
    expect(f.order.indexOf('sandbox')).toBeLessThan(f.order.indexOf('src'))
    // foreign senders get nothing; the own frame exactly once
    listeners[0]({ source: {}, data: { type: 'alraune-frame-ready' } })
    expect(posted).toEqual([])
    listeners[0]?.({ source: content, data: { type: 'alraune-frame-ready' } })
    expect(posted).toEqual([[{ type: 'alraune-page', html: '<h1>Rechner</h1>' }, '*']])
    expect(listeners).toEqual([])
  })

  it('playing: script for links between boards goes before </body>, elements of the canvas are checked', () => {
    expect(withPlayLinks('<body><p>x</p></BODY>')).toMatch(/^<body><p>x<\/p><script>[\s\S]+play-go[\s\S]+<\/script><\/BODY>$/)
    expect(withPlayLinks('<p>x</p>')).toMatch(/^<p>x<\/p><script>/)
    const ok = { id: 'n1', group: null, kind: 'note', text: 'Hallo', x: 1, y: 2, width: 240, color: 'blue' }
    expect(cleanNotes([ok])).toEqual([ok])
    expect(cleanNotes([{ ...ok, color: 'url(https://x)', stroke: 'url(#a)', onclick: 'x' }])).toEqual([{ id: 'n1', group: null, kind: 'note', text: 'Hallo', x: 1, y: 2, width: 240 }])
    expect(cleanNotes([null, 5, { ...ok, kind: 'script' }, { ...ok, x: 'auto' }, { ...ok, width: NaN }, { ...ok, id: 7 }])).toEqual([])
    expect(cleanNotes('nix')).toEqual([])
  })

  it('CSP of the frame page: inline scripts and libraries over the network, no forms, embeddable only here', () => {
    const d = directives(FRAME_CSP)
    expect(d.get('default-src')).toEqual(["'none'"])
    // designs with libraries (three.js, GSAP …) and fonts from CDNs run as in the app
    for (const k of ['script-src', 'style-src', 'img-src', 'font-src', 'connect-src']) expect(d.get(k)).toContain('https:')
    expect(d.get('form-action')).toEqual(["'none'"])
    expect(d.get('base-uri')).toEqual(["'none'"])
    expect(d.get('frame-src')).toEqual(["'none'"])
    expect(d.get('frame-ancestors')).toEqual(["'self'"])
    // only https, never unencrypted or everything
    for (const [, v] of d) expect(v.join(' ')).not.toMatch(/(^|\s)http:|\*/)
    const page = readFileSync(join(import.meta.dirname, '..', 'web', 'frame.html'), 'utf8')
    // accepts only from the embedding window, exactly once
    expect(page).toContain('e.source !== window.parent')
    expect(page).toContain("removeEventListener('message', take)")
  })

  it('CSP of the page: no inline scripts, nothing from outside, no embedded pages', () => {
    const d = directives(LINK_CSP)
    expect(d.get('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"])
    expect(d.get('default-src')).toEqual(["'self'"])
    // blob: frames (shared PDF) and the own frame page for pages with scripts, no foreign pages
    expect(d.get('frame-src')).toEqual(["'self'", 'blob:'])
    expect(d.get('object-src')).toEqual(['blob:'])
    expect(d.get('base-uri')).toEqual(["'none'"])
    expect(d.get('form-action')).toEqual(["'none'"])
    expect(d.get('frame-ancestors')).toEqual(["'none'"])
    // boards inherit the CSP: inline styles and data: images yes, but no foreign addresses
    expect(d.get('img-src')).toEqual(["'self'", 'data:'])
    for (const [k, v] of d) {
      if (k === 'style-src') continue
      expect(v.join(' ')).not.toMatch(/unsafe-inline|(^|\s)'unsafe-eval'|https?:|\*/)
    }
  })
})
