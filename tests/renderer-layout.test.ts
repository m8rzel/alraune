// Wurzel-Container dürfen nicht scrollbar sein: mit overflow:hidden verschiebt ein focus()/scrollIntoView auf ein
// Element unterhalb des Fensters die ganze Oberfläche nach oben, unten bleibt ein leerer Streifen.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Renderer-Grundlayout', () => {
  it('html, body und #root schneiden ab statt zu scrollen (overflow: clip)', () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', 'styles.css'), 'utf8')
    const rule = css.match(/html,\s*body,\s*#root\s*\{([^}]*)\}/)
    expect(rule?.[1]).toMatch(/overflow:\s*clip/)
    expect(rule?.[1]).toMatch(/height:\s*100%/)
  })
})
