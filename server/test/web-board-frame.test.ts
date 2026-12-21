// Board-Rahmen der Link-Ansicht (server/web/board-frame.js) und CSP der Seite: Board-HTML aus einem Link darf im Origin
// des Servers nie Skripte ausführen. Verhalten im echten Chromium: tests/link-docs-e2e.test.ts (mit Gegenprobe).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOARD_SANDBOX, boardFrame } from '../web/board-frame.js'
import { LINK_CSP } from '../src/share-routes'

/** Kleinste Attrappe von document: merkt sich Attribute und Reihenfolge */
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

describe('Board-Rahmen der Link-Ansicht', () => {
  it('sandbox ist leer (keine Skripte, kein gleicher Origin), gesetzt vor dem Inhalt, Inhalt nur per srcdoc', () => {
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

  it('die Web-Ansicht baut Rahmen nur über boardFrame und erlaubt nirgends Skripte oder gleichen Origin', () => {
    // ohne Kommentare (die erklären die verbotenen Schalter)
    const code = (f: string) => readFileSync(join(import.meta.dirname, '..', 'web', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const src = code('link.js')
    const frame = code('board-frame.js')
    for (const s of [src, frame]) {
      expect(s).not.toMatch(/allow-scripts|allow-same-origin|allow-popups|allow-top-navigation|allow-forms/)
      expect(s).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
    }
    // iframes entstehen nur in board-frame.js
    expect(src).not.toMatch(/createElement\(['"]iframe/)
    expect(src).toContain('boardFrame(')
  })

  it('CSP der Seite: keine Inline-Skripte, nichts von außen, keine eingebetteten Seiten', () => {
    const d = directives(LINK_CSP)
    expect(d.get('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"])
    expect(d.get('default-src')).toEqual(["'self'"])
    // nur blob:-Rahmen (geteiltes PDF, von der Web-Ansicht selbst erzeugt), keine fremden Seiten
    expect(d.get('frame-src')).toEqual(['blob:'])
    expect(d.get('object-src')).toEqual(['blob:'])
    expect(d.get('base-uri')).toEqual(["'none'"])
    expect(d.get('form-action')).toEqual(["'none'"])
    expect(d.get('frame-ancestors')).toEqual(["'none'"])
    // Boards erben die CSP: Inline-Stile und data:-Bilder ja, aber keine fremden Adressen
    expect(d.get('img-src')).toEqual(["'self'", 'data:'])
    for (const [k, v] of d) {
      if (k === 'style-src') continue
      expect(v.join(' ')).not.toMatch(/unsafe-inline|(^|\s)'unsafe-eval'|https?:|\*/)
    }
  })
})
