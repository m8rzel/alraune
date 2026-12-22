import { beforeEach, describe, expect, it } from 'vitest'

// localStorage substitute for the prefs (Node environment)
const store = new Map<string, string>()
;(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k)
}
;(globalThis as any).window = globalThis

const ct = await import('../src/renderer/src/lib/contentTabs')
const att = { kind: 'file', path: '/x/a.pdf', name: 'a.pdf' } as any

describe('Content tabs per project', () => {
  beforeEach(() => {
    ct.closeAllContent('p1')
    ct.closeAllContent('p2')
  })
  it('open, same target only once, active follows', () => {
    ct.openContent('p1', { kind: 'artifact', artifactId: 'a1', title: 'Eins' })
    ct.openContent('p1', { kind: 'attachment', path: '/x/a.pdf', title: 'a.pdf', attachment: att })
    ct.openContent('p1', { kind: 'artifact', artifactId: 'a1', title: 'Eins (neu)' })
    const s = ct.getContent('p1')
    expect(s.tabs.map((t) => t.id)).toEqual(['artifact:a1', 'attachment:/x/a.pdf'])
    expect(s.active).toBe('artifact:a1')
    expect(s.tabs[0].title).toBe('Eins (neu)')
    expect(ct.getContent('p2').tabs).toEqual([])
  })
  it('simulator: one tab per thread, next to the changes', () => {
    ct.openContent('p1', { kind: 'changes', threadId: 't1', title: 'Änderungen' })
    ct.openContent('p1', { kind: 'simulator', threadId: 't1', title: 'Simulator' })
    ct.openContent('p1', { kind: 'simulator', threadId: 't1', title: 'Simulator' })
    expect(ct.getContent('p1').tabs.map((t) => t.id)).toEqual(['changes:t1', 'simulator:t1'])
  })
  it('closing selects the right neighbor, last tab closes the panel including expanded/hidden', () => {
    for (const id of ['a', 'b', 'c']) ct.openContent('p1', { kind: 'artifact', artifactId: id, title: id })
    ct.selectContent('p1', 'artifact:b')
    ct.closeContent('p1', 'artifact:b')
    expect(ct.getContent('p1').active).toBe('artifact:c')
    ct.closeContent('p1', 'artifact:c')
    expect(ct.getContent('p1').active).toBe('artifact:a')
    ct.setContentExpanded('p1', true)
    ct.closeContent('p1', 'artifact:a')
    expect(ct.getContent('p1')).toMatchObject({ tabs: [], active: null, expanded: false, hidden: false })
  })
  it('hiding keeps tabs, opening again shows the panel again', () => {
    ct.openContent('p1', { kind: 'changes', threadId: 't1', title: 'Änderungen' })
    ct.setContentExpanded('p1', true)
    ct.setContentHidden('p1', true)
    expect(ct.contentVisible(ct.getContent('p1'))).toBe(false)
    expect(ct.getContent('p1')).toMatchObject({ expanded: false, hidden: true })
    expect(ct.getContent('p1').tabs).toHaveLength(1)
    ct.openContent('p1', { kind: 'artifact', artifactId: 'z', title: 'z' })
    expect(ct.contentVisible(ct.getContent('p1'))).toBe(true)
  })
  it('move', () => {
    for (const id of ['a', 'b', 'c']) ct.openContent('p1', { kind: 'artifact', artifactId: id, title: id })
    ct.moveContent('p1', 'artifact:c', 0)
    expect(ct.getContent('p1').tabs.map((t) => t.title)).toEqual(['c', 'a', 'b'])
  })
})
