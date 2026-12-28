import { describe, expect, it } from 'vitest'
import { dropIndex, moveEntry } from '../src/renderer/src/lib/dragOrder'
import { arrangePins, type LibraryRef } from '../src/renderer/src/lib/library'

const rows = [0, 34, 68, 102].map((top) => ({ top, height: 33 }))

describe('sorting by dragging', () => {
  it('stays put until the row passes the middle of its neighbor', () => {
    expect(dropIndex(rows, 1, 0)).toBe(1)
    expect(dropIndex(rows, 1, 16)).toBe(1)
    expect(dropIndex(rows, 1, 19)).toBe(2)
    expect(dropIndex(rows, 1, -16)).toBe(1)
    expect(dropIndex(rows, 1, -19)).toBe(0)
  })

  it('reaches both ends and never leaves the list', () => {
    expect(dropIndex(rows, 0, 102)).toBe(3)
    expect(dropIndex(rows, 3, -102)).toBe(0)
    expect(dropIndex(rows, 1, 9999)).toBe(3)
    expect(dropIndex(rows, 2, -9999)).toBe(0)
  })

  it('moves one entry and keeps the others in order', () => {
    expect(moveEntry(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveEntry(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c'])
  })
})

describe('order of pinned artifacts', () => {
  const pin = (key: string, at: string): LibraryRef => ({ key, title: key, projectId: 'p', type: 'page' as LibraryRef['type'], at })
  const byTime = (pins: LibraryRef[]) => [...pins].sort((a, b) => a.at.localeCompare(b.at)).map((p) => p.key)

  it('survives sorting by time, also with equal or missing times', () => {
    const same = '2026-12-01T10:00:00.000Z'
    const next = arrangePins([pin('a', ''), pin('b', same), pin('c', same)], ['c', 'a', 'b'])
    expect(next.map((p) => p.key)).toEqual(['c', 'a', 'b'])
    expect(byTime(next)).toEqual(['c', 'a', 'b'])
  })

  it('entries that are not visible keep their place', () => {
    const next = arrangePins([pin('a', '2026-12-01T10:00:00.000Z'), pin('hidden', '2026-12-02T10:00:00.000Z'), pin('b', '2026-12-03T10:00:00.000Z')], ['b', 'a'])
    expect(byTime(next)).toEqual(['b', 'hidden', 'a'])
  })
})
