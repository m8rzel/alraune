// Root containers must not be scrollable: with overflow:hidden a focus()/scrollIntoView on an
// element below the window shifts the whole UI upwards, leaving an empty strip at the bottom.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('renderer base layout', () => {
  it('html, body and #root clip instead of scrolling (overflow: clip)', () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', 'styles.css'), 'utf8')
    const rule = css.match(/html,\s*body,\s*#root\s*\{([^}]*)\}/)
    expect(rule?.[1]).toMatch(/overflow:\s*clip/)
    expect(rule?.[1]).toMatch(/height:\s*100%/)
  })
})
