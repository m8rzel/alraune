import { describe, expect, it } from 'vitest'
import { asScenes, scenesIn } from '../src/main/mcp/scene-schema'
import { modelPage, readModelInfo, withExtras, type ModelInfo } from '../src/shared/model3d'

const info: ModelInfo = { format: 1, unit: 'mm', title: 'Haken', source: 'return box(1, 1, 1)', size: [1, 1, 1], min: [0, 0, 0], volume: 1, area: 6, parts: [], warnings: [] }
const scene = { name: 'Flur', room: 'hallway', model: { at: [0, 0, 1500] } }
const errors = (v: unknown): string => scenesIn.safeParse(v).error?.issues.map((i) => i.message).join('\n') ?? ''

describe('scenes of a model', () => {
  it('go into the page and out again without touching mesh and source', () => {
    const scenes = asScenes(scenesIn.parse([{ ...scene, name: 'Mit </script> drin' }]))
    const page = withExtras(modelPage(info, 'MESH', 'OLD'), { scenes }, 'NEW')!
    expect(readModelInfo(page.html)).toEqual({ ...info, scenes })
    expect(page.html).toContain('>MESH<')
    expect(page.html).toContain('>NEW<')
    expect(readModelInfo(withExtras(page.html, { scenes: [] }, 'NEW')!.html)).toEqual(info)
    expect(withExtras('<h1>x</h1>', { scenes }, 'NEW')).toBeNull()
  })

  it('wrong input is refused with a reason', () => {
    expect(errors([scene, scene])).toContain('Two scenes are called "Flur"')
    const object = (o: object): string => errors([{ ...scene, objects: [{ name: 'X', at: [0, 0, 0], ...o }] }])
    expect(object({ prop: 'mug', size: [3] })).toContain('the size of mug is fixed')
    expect(object({ prop: 'rod', size: [3] })).toContain('rod needs 2 number(s)')
    expect(object({ prop: 'custom' })).toContain('shapes belong to prop "custom"')
    expect(object({ prop: 'custom', shapes: [{ type: 'box', size: [1, 2] }] })).toContain('box needs 3 number(s)')
    expect(object({ prop: 'custom', shapes: [{ type: 'ring', size: [30, 4] }] })).toBe('')
    expect(errors([{ ...scene, actions: [{ type: 'push', label: 'x', target: 'X', direction: [0, 0, 0] }] }])).toContain('must not be 0, 0, 0')
  })

  it('parts named in "with" get the same movement as the target', () => {
    const turn = { axis: [0, 0, 1], at: [0, 0, 0], angle: 60 }
    const [s] = asScenes(scenesIn.parse([{ ...scene, actions: [{ type: 'move', label: 'Turn', target: 'Head', ...turn, with: ['Display', 'Gear', 'Head', 'Display'], also: [{ target: 'Gear', ...turn, angle: -120 }] }] }]))
    expect(s.actions![0]).toEqual({ type: 'move', label: 'Turn', target: 'Head', ...turn, also: [{ target: 'Gear', ...turn, angle: -120 }, { target: 'Display', ...turn }] })
  })

  it('a move needs a way, or an axis with point and angle', () => {
    const move = (m: object): string => errors([{ ...scene, actions: [{ type: 'move', label: 'Open', target: 'Lid', ...m }] }])
    expect(move({ by: [0, -100, 0] })).toBe('')
    expect(move({ axis: [1, 0, 0], at: [0, 0, 50], angle: -100 })).toBe('')
    expect(move({})).toMatch(/A move needs/)
    expect(move({ axis: [1, 0, 0], angle: 90 })).toMatch(/A move needs/)
    expect(move({ by: [1, 0, 0], also: [{ target: 'Gear' }] })).toMatch(/A move needs/)
  })
})
