// Back/forward in the title bar: history like in the browser.
import { describe, expect, it } from 'vitest'
import { canBack, canForward, emptyHistory, prune, step, visit, type NavPlace } from '../src/renderer/src/lib/navHistory'

const at = (view: string, projectId: string | null = null, threadId: string | null = null): NavPlace => ({ view, projectId, threadId, focus: null })

describe('Navigation history', () => {
  it('back and forward, same places not twice', () => {
    let h = emptyHistory()
    h = visit(h, at('home'))
    h = visit(h, at('home'))
    h = visit(h, at('project', 'p1'))
    h = visit(h, at('project', 'p1', 't1'))
    expect(h.entries).toHaveLength(3)
    expect(canForward(h)).toBe(false)
    const b = step(h, -1)!
    expect(b.place).toEqual(at('project', 'p1'))
    h = b.history
    expect(canBack(h) && canForward(h)).toBe(true)
    h = step(h, 1)!.history
    expect(h.entries[h.index]).toEqual(at('project', 'p1', 't1'))
    expect(step(h, 1)).toBeNull()
  })

  it('a new place after going back cuts off the forward part', () => {
    let h = emptyHistory()
    for (const v of ['home', 'library', 'harness']) h = visit(h, at(v))
    h = step(h, -1)!.history
    h = step(h, -1)!.history
    h = visit(h, at('settings'))
    expect(h.entries.map((e) => e.view)).toEqual(['home', 'settings'])
    expect(canForward(h)).toBe(false)
    expect(step(emptyHistory(), -1)).toBeNull()
  })

  it('deleted projects drop out, duplicates are merged', () => {
    let h = emptyHistory()
    for (const p of [at('home'), at('project', 'weg'), at('home'), at('library')]) h = visit(h, p)
    h = prune(h, (p) => p.projectId !== 'weg')
    expect(h.entries.map((e) => e.view)).toEqual(['home', 'library'])
    expect(h.index).toBe(1)
  })
})
