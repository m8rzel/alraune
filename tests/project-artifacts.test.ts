import { describe, expect, it } from 'vitest'
import { isNewArtifact, listArtifacts } from '../src/renderer/src/lib/projectArtifacts'

const now = Date.parse('2026-12-23T12:00:00Z')
const items = [
  { id: 'a', title: 'Beta plan', kind: 'markdown' as const, createdAt: '2026-12-20T10:00:00Z' },
  { id: 'b', title: 'Alpha design', kind: 'html' as const, createdAt: '2026-12-22T10:00:00Z' },
  { id: 'c', title: 'Gamma plan', kind: 'html' as const, createdAt: '2026-12-01T10:00:00Z' }
]
const ids = (l: { id: string }[]) => l.map((x) => x.id).join('')

describe('artifacts of a project', () => {
  it('sorts without changing the source', () => {
    expect(ids(listArtifacts(items))).toBe('bac')
    expect(ids(listArtifacts(items, { sort: 'oldest' }))).toBe('cab')
    expect(ids(listArtifacts(items, { sort: 'title' }))).toBe('bac')
    expect(ids(items)).toBe('abc')
  })

  it('searches and filters by type', () => {
    expect(ids(listArtifacts(items, { q: ' PLAN ' }))).toBe('ac')
    expect(ids(listArtifacts(items, { q: 'plan', kind: 'html' }))).toBe('c')
  })

  it('marks recent artifacts as new until they are opened', () => {
    expect(isNewArtifact(items[0], [], now)).toBe(true)
    expect(isNewArtifact(items[0], [{ key: 'a' }], now)).toBe(false)
    expect(isNewArtifact(items[2], [], now)).toBe(false)
  })
})
