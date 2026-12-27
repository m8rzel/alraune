import { describe, expect, it } from 'vitest'
import { instructionPages } from '../src/main/cad/instructions'
import { stepsIn } from '../src/main/mcp/steps-schema'
import { checkSteps, fillSizes, otherSizes, partList, writtenFor, type ModelSteps } from '../src/shared/model-steps'
import { modelPage, readModelInfo, withExtras, type ModelInfo, type ModelPartInfo, type Vec3 } from '../src/shared/model3d'

const part = (name: string, size: Vec3): ModelPartInfo => ({ name, size, color: '#aabbcc', volume: 1, area: 1, solids: 1, valid: true })
const info: ModelInfo = {
  format: 1, unit: 'mm', title: 'Regal <1>', source: 'return 1', size: [1, 1, 1], min: [0, 0, 0], volume: 1, area: 1, warnings: [],
  parts: [part('Seite 1', [18, 200, 300]), part('Seite 2', [18, 200, 300]), part('Boden', [400, 200, 18])],
  sizes: [{ label: 'Breite', value: 436.5, min: 300, max: 600, step: 0.5, unit: 'mm' }]
}
const steps: ModelSteps = { materials: [{ name: 'Schraube 4 × 40', amount: '8' }], steps: [{ title: 'Boden', text: 'Auf {Breite} sägen.', parts: ['Boden'] }, { title: 'Seiten', text: 'Anschrauben', parts: ['Seite 1', 'Seite 2'], from: [0, 0, 50], warning: 'Vorbohren & prüfen' }] }

describe('building instructions', () => {
  it('names unknown, repeated and forgotten parts and sliders', () => {
    expect(checkSteps(steps, info)).toEqual({ errors: [], hints: [] })
    const { errors, hints } = checkSteps({ steps: [{ title: 'A', text: '{Höhe}', parts: ['Deckel', 'Boden'] }, { title: 'B', text: 'x', parts: ['Boden'] }] }, info)
    expect(errors).toHaveLength(3)
    expect(hints).toEqual(['Not added in any step: Seite 1, Seite 2'])
  })
  it('puts equal parts together, even turned', () => {
    expect(partList(info).map((p) => [p.count, p.name])).toEqual([[2, 'Seite'], [1, 'Boden']])
    expect(partList({ parts: [part('Teil 1', [1, 2, 3]), part('Teil 2', [3, 2, 1]), part('Teil 3', [9, 9, 9])] }).map((p) => [p.count, p.name])).toEqual([[2, 'Teil'], [1, 'Teil 3']])
  })
  it('writes current slider values into the text', () => {
    expect(fillSizes('{Breite} breit, {x}', info.sizes)).toBe('436.5 mm breit, {x}')
    expect(fillSizes('{Breite - 36}, {(Breite - 2 * 18) / 2 + 1}, {Breite / 0}, {alert(1)}, {5 + 5}', info.sizes)).toBe('400.5 mm, 201.3 mm, {Breite / 0}, {alert(1)}, {5 + 5}')
  })
  it('notices sizes that do not follow the sliders', () => {
    expect(fillSizes('{Breite - 36} mm lang, {Breite} breit', info.sizes)).toBe('400.5 mm lang, 436.5 mm breit')
    const before = { ...info, sizes: [{ ...info.sizes![0], value: 400 }] }
    const plain: ModelSteps = { materials: [{ name: 'Brett', amount: '1200 mm' }], steps: [{ title: 'Sägen', text: 'Boden 400 mm, Seite {Breite - 36}', shows: ['Boden'] }, { title: 'Bauen', text: 'Mit 4 mm vorbohren, 40 mm Radius, 400 g, 30 % Füllung', uses: ['8× Schraube 4 × 200'], parts: ['Boden', 'Seite 1', 'Seite 2'] }] }
    expect(checkSteps(plain, before).hints.join()).toContain('"Sägen": 400 will be wrong')
    const saved = writtenFor(plain, before)
    expect(saved.fixed).toEqual([-1, 0])
    expect(otherSizes(saved, before.sizes)).toBeNull()
    expect(otherSizes(saved, info.sizes)).toEqual([{ label: 'Breite', value: 400, unit: 'mm' }])
    expect(instructionPages({ ...info, steps: saved }, [], 'de').match(/Geschrieben für Breite 400 mm/g)).toHaveLength(2)
  })
  it('stays in the page when something else changes, and can be removed', () => {
    const html = modelPage({ ...info, steps }, 'AAAA', 'BBBB')
    expect(withExtras(html, { scenes: [] }, 'C')!.info.steps).toEqual(steps)
    expect(readModelInfo(withExtras(html, { steps: { steps: [] } }, 'C')!.html)!.steps).toBeUndefined()
  })
  it('makes pages for the PDF with escaped texts', () => {
    const html = instructionPages({ ...info, steps }, ['QUJD', 'QUJD'], 'de')
    expect(html).toContain('Regal &lt;1&gt;')
    expect(html).toContain('Auf 436,5 mm sägen.')
    expect(html).toContain('Vorbohren &amp; prüfen')
    expect(html).toContain('2 Schritte')
    expect(html.match(/<img/g)).toHaveLength(2)
  })
  it('refuses too long or empty input', () => {
    expect(stepsIn.safeParse(steps).success).toBe(true)
    expect(stepsIn.safeParse({ steps: [{ title: '', text: 'x' }] }).success).toBe(false)
  })
})
