import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inlineLocalAssets, isLocalRef } from '../src/main/mcp/inline-assets'

function workdir(): string {
  const d = mkdtempSync(join(tmpdir(), 'inline-'))
  mkdirSync(join(d, 'dist', 'fonts'), { recursive: true })
  writeFileSync(join(d, 'dist', 'dyno.css'), '.hero{color:red;background:url(fonts/bg.png)}')
  writeFileSync(join(d, 'dist', 'fonts', 'bg.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(d, 'app.js'), 'window.x = 1')
  writeFileSync(join(d, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  mkdirSync(join(d, '.secret'))
  writeFileSync(join(d, '.secret', 'a.css'), 'x')
  writeFileSync(join(d, 'notes.txt'), 'geheim')
  return d
}

describe('Lokale Verweise in Artefakten einbetten', () => {
  it('erkennt lokale Verweise', () => {
    expect(isLocalRef('dist/a.css')).toBe(true)
    expect(isLocalRef('/abs/a.css')).toBe(true)
    expect(isLocalRef('file:///x.css')).toBe(true)
    for (const r of ['https://x/a.css', '//cdn/a.css', 'data:image/png;base64,AA', '#icon', 'mailto:a@b', 'boards/b1.html']) {
      expect(isLocalRef(r)).toBe(r === 'boards/b1.html')
    }
  })

  it('bettet Stylesheet (mit url()), Skript und Bild ein, relativ zum Arbeitsordner und absolut', () => {
    const d = workdir()
    const html = `<html><head><link rel="stylesheet" href="dist/dyno.css?v=2"><link rel="stylesheet" href="https://fonts.googleapis.com/x"><script src="${join(d, 'app.js')}"></script></head><body><img src="logo.svg" alt=""></body></html>`
    const r = inlineLocalAssets(html, d)
    expect(r.missing).toEqual([])
    expect(r.html).toContain('<style data-inlined-from="dist/dyno.css?v=2">')
    expect(r.html).toContain('.hero{color:red;background:url("data:image/png;base64,')
    expect(r.html).toContain('href="https://fonts.googleapis.com/x"')
    expect(r.html).toContain('window.x = 1')
    expect(r.html).not.toContain('src="logo.svg"')
    expect(r.html).toContain('src="data:image/svg+xml;base64,')
    expect(r.inlined).toHaveLength(4)
  })

  it('meldet fehlende, versteckte und Nicht-Asset-Dateien, statt sie einzulesen', () => {
    const d = workdir()
    const r = inlineLocalAssets('<link rel="stylesheet" href="gibtsnicht.css"><link rel="stylesheet" href=".secret/a.css"><img src="notes.txt">', d)
    expect(r.missing).toEqual(['gibtsnicht.css', '.secret/a.css', 'notes.txt'])
    expect(r.html).not.toContain('geheim')
  })

  it('lässt eigenständiges HTML unverändert', () => {
    const html = '<html><head><style>.a{color:red}</style></head><body><a href="boards/b2.html">weiter</a><svg width="16" height="16"><use href="#i"/></svg></body></html>'
    const r = inlineLocalAssets(html, null)
    expect(r).toEqual({ html, inlined: [], missing: [] })
  })
})
