// Dateien geteilter Seiten im Rahmen (web/frame-vfs.js): Umschreiben von Modulen, CSS und srcset, Auflösen relativer
// Adressen und das Dateisystem aus blob:-Adressen. Das Umschreiben des HTML und der Laufzeit-Vermittler brauchen einen
// Browser: tests/link-scripts-e2e.test.ts legt den Link an, die Prüfung im Browser steht in docs/TEILEN.md.
import { describe, expect, it } from 'vitest'
// @ts-expect-error – reines JavaScript der Web-Ansicht ohne Typen
import { VFS_BASE, createVfs, resolveVirtual, rewriteCss, rewriteModule, rewriteSrcset, shimSource, vfsPath } from '../web/frame-vfs.js'

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
const doc = VFS_BASE + 'boards/start.html'

describe('frame-vfs', () => {
  it('löst relative Adressen gegen die gedachte Adresse der Seite auf, Fremdes bleibt', () => {
    expect(resolveVirtual('tex/a.png', doc)).toBe(VFS_BASE + 'boards/tex/a.png')
    expect(resolveVirtual('../assets/a.png', doc)).toBe(VFS_BASE + 'assets/a.png')
    expect(resolveVirtual('/assets/a.png', doc)).toBe(VFS_BASE + 'assets/a.png')
    expect(resolveVirtual('https://cdn.jsdelivr.net/npm/three', doc)).toBeNull()
    expect(resolveVirtual('data:image/png;base64,xx', doc)).toBeNull()
    expect(resolveVirtual('#x', doc)).toBeNull()
    expect(vfsPath(VFS_BASE + 'assets/mein%20bild.png?v=2#a')).toBe('assets/mein bild.png')
    // ../ über die Wurzel hinaus bleibt in der Wurzel (wie im Artefakt-Schema der App)
    expect(vfsPath(resolveVirtual('../../../x.js', doc))).toBe('x.js')
  })

  it('schreibt relative Modul-Bezeichner um, nackte Namen bleiben für die Import-Map', () => {
    const code = `import * as THREE from 'three'
import { a } from "./a.js"
export { b } from '../lib/b.js'
import './side.js'
const m = await import('./lazy.js')
const u = new URL('./tex.png', import.meta.url)`
    const out = rewriteModule(code, VFS_BASE + 'boards/main.js', (s: string) => `blob:${s}`)
    expect(out).toContain("from 'three'")
    expect(out).toContain('from "blob:./a.js"')
    expect(out).toContain("from 'blob:../lib/b.js'")
    expect(out).toContain("import 'blob:./side.js'")
    expect(out).toContain("import('blob:./lazy.js')")
    expect(out).toContain(`new URL('./tex.png', "${VFS_BASE}boards/main.js")`)
  })

  it('schreibt url() und @import in CSS sowie srcset um', () => {
    const map = (r: string) => (r.startsWith('http') ? null : `blob:${r}`)
    expect(rewriteCss(`@import "base.css"; body{background:url(img/a.png)} @font-face{src:url('f.woff2')} .x{background:url(https://x.org/a.png)}`, map)).toBe(
      `@import "blob:base.css"; body{background:url("blob:img/a.png")} @font-face{src:url("blob:f.woff2")} .x{background:url(https://x.org/a.png)}`
    )
    expect(rewriteSrcset('a.png 1x, https://x.org/b.png 2x', map)).toBe('blob:a.png 1x, https://x.org/b.png 2x')
  })

  it('legt blob:-Adressen an und verknüpft Module und Stylesheets untereinander', async () => {
    const files = {
      'boards/main.js': { t: 'text/javascript', d: b64("import { add } from './lib/math.js'\nexport default add(1, 2)") },
      'boards/lib/math.js': { t: 'text/javascript', d: b64('export const add = (a, b) => a + b') },
      'boards/style.css': { t: 'text/css', d: b64('body{background:url(../assets/tex.png)}') },
      'assets/tex.png': { t: 'image/png', d: 'iVBORw0KGgo=' },
    }
    const vfs = createVfs(files)
    const main = vfs.blobOf('boards/main.js') as string
    const math = vfs.blobOf('boards/lib/math.js') as string
    expect(main).toMatch(/^blob:/)
    expect(await (await fetch(main)).text()).toContain(`from '${math}'`)
    const css = await (await fetch(vfs.blobOf('boards/style.css') as string)).text()
    expect(css).toBe(`body{background:url("${vfs.blobOf('assets/tex.png')}")}`)
    expect(new Uint8Array(await (await fetch(vfs.blobOf('assets/tex.png') as string)).arrayBuffer())).toEqual(new Uint8Array(Buffer.from('iVBORw0KGgo=', 'base64')))
    expect(vfs.urlFor(VFS_BASE + 'assets/tex.png#frag')).toBe(`${vfs.blobOf('assets/tex.png')}#frag`)
    expect(vfs.urlFor(VFS_BASE + 'fehlt.png')).toBeNull()
  })

  it('Vermittler ist gültiges JavaScript und kennt nur die Tabelle', () => {
    const src = shimSource({ 'a.png': 'blob:x' }, doc)
    expect(() => new Function(src)).not.toThrow()
    expect(src).toContain('"a.png":"blob:x"')
  })
})
