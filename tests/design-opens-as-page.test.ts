import { describe, expect, it } from 'vitest'
import { designOpensAsPage, type DesignBoard, type DesignView } from '../src/shared/api/hub'

const board = (over: Partial<DesignBoard> = {}): DesignBoard => ({ id: 'b1', name: 'Board', group: null, width: 1440, height: 1024, ...over })
const view = (boards: DesignBoard[], over: Partial<DesignView> & { mode?: DesignView['manifest']['mode']; notes?: DesignView['manifest']['notes'] } = {}): DesignView => {
  const { mode, notes, ...rest } = over
  return { artifactId: 'a', title: 'T', version: 1, current: true, manifest: { format: 'leitstand-design', version: 1, title: 'T', mode, boards, notes }, ...rest }
}

describe('designOpensAsPage: Seite oder Leinwand je nach Dokumenttyp', () => {
  it('einfache HTML-Seite (Entwurf) öffnet als Seite', () => {
    expect(designOpensAsPage(view([board({ id: 'seite', fill: true })], { draft: true }))).toBe(true)
  })
  it('Design aus genau einer fensterfüllenden Seite öffnet als Seite', () => {
    expect(designOpensAsPage(view([board({ fill: true })]))).toBe(true)
  })
  it('Boards mit fester Größe, mehrere Boards, Folien und Whiteboards bleiben auf der Leinwand', () => {
    expect(designOpensAsPage(view([board()]))).toBe(false)
    expect(designOpensAsPage(view([board({ fill: true }), board({ id: 'b2', fill: true })]))).toBe(false)
    expect(designOpensAsPage(view([board({ fill: true })], { mode: 'slides' }))).toBe(false)
    expect(designOpensAsPage(view([], { mode: 'whiteboard' }))).toBe(false)
    expect(designOpensAsPage(view([board({ fill: true })], { notes: [{ id: 'n', kind: 'note', x: 0, y: 0, text: 'x' } as never] }))).toBe(false)
  })
})
