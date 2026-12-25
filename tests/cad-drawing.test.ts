// Dimensions of the drawing: which places count and where the numbers stand
import { describe, expect, it } from 'vitest'
import { equalSteps, pitchCircle, placeLabels, stepsOf } from '../src/cad/dimensions'

const marks = (...at: number[]) => at.map((x) => ({ at: x, near: 0 }))
const said = (at: number[], open: boolean) => equalSteps(marks(...at), open).map((p) => `${p.times}x${p.size}`)

describe('dimensions', () => {
  it('finds steps, also rims seen from the side, but not the outline', () => {
    const lines: [number, number][][] = [[[0, 0], [0, 40]], [[5, 5], [5, 40]], [[60, 0], [60, 5]], [[10, 20], [12, 25]], [[30, 0], [30, 7], [30, 15], [30, 1]], [[45, 0], [45, 2], [45, 4]]]
    expect(stepsOf(lines, [0, 0], [60, 40], 0)).toEqual([{ at: 5, near: 5 }, { at: 30, near: 0 }])
  })
  it('leaves a pattern of many edges alone', () => {
    const teeth = Array.from({ length: 30 }, (_, i): [number, number][] => [[i + 1, 0], [i + 1, 10]])
    expect(stepsOf(teeth, [0, 0], [40, 10], 0)).toEqual([])
  })
  it('sums up equal distances and leaves out what follows from the overall size', () => {
    expect(said([0, 20, 40, 60, 80, 90], true)).toEqual(['4x20'])
    expect(said([0, 25, 45, 60], true)).toEqual(['1x25', '1x20'])
    expect(said([0, 5, 60], false)).toEqual(['1x5'])
    expect(said([0, 3, 117, 120], false)).toEqual(['1x3', '1x114', '1x3'])
  })
  it('gives holes around a center a pitch circle, a rectangle not', () => {
    const ring = Array.from({ length: 6 }, (_, i) => ({ at: [10 + 34 * Math.cos((i * Math.PI) / 3), 34 * Math.sin((i * Math.PI) / 3)] as [number, number], r: 3 }))
    expect(pitchCircle([{ at: [10, 0], r: 14 }, ...ring])?.r).toBeCloseTo(34)
    expect(pitchCircle(([[0, 0], [50, 0], [0, 30], [50, 30]] as [number, number][]).map((at) => ({ at, r: 3 })))).toBeNull()
  })
  it('never lets two numbers touch', () => {
    const out = placeLabels([{ a: 0, b: 2, text: '1,25' }, { a: 2, b: 4, text: '1,25' }, { a: 4, b: 6, text: '1,25' }, { a: 6, b: 90, text: '84' }])
    for (const [i, x] of out.entries()) for (const y of out.slice(i + 1)) expect(x.below !== y.below || Math.abs(x.at - y.at) >= 5).toBe(true)
  })
})
