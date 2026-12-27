import { describe, expect, it } from 'vitest'
import { keepHeldOrder } from '../src/renderer/src/lib/heldOrder'

describe('order of entries working at the same time', () => {
  it('two working entries do not swap places when the other one gets a message', () => {
    expect(keepHeldOrder(['b', 'a', 'c'], ['a', 'b', 'c'], new Set(['a', 'b']))).toEqual(['a', 'b', 'c'])
  })

  it('an entry with new activity still moves above the working ones', () => {
    expect(keepHeldOrder(['c', 'b', 'a'], ['a', 'b', 'c'], new Set(['a', 'b']))).toEqual(['c', 'a', 'b'])
  })

  it('working entries move above idle ones and keep their order', () => {
    expect(keepHeldOrder(['b', 'a', 'x'], ['x', 'a', 'b'], new Set(['a', 'b']))).toEqual(['a', 'b', 'x'])
  })

  it('new and vanished entries do not get lost or duplicated', () => {
    expect(keepHeldOrder(['new', 'b', 'a'], ['gone', 'a', 'b'], new Set(['a', 'b', 'gone', 'new']))).toEqual(['new', 'a', 'b'])
    expect(keepHeldOrder(['a', 'b'], [], new Set(['a', 'b']))).toEqual(['a', 'b'])
  })
})
