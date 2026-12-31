import { describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/types'
import { briefResult, latestThreadNotices, threadResultState } from '../src/shared/thread-result'

const file = { path: 'a.ts', oldPath: null, status: 'modified' as const, additions: 1, deletions: 0, binary: false }
const at = '2026-12-22T09:00:00.000Z'
const outcome = (when: string) => ({ kind: 'merged' as const, at: when, detail: 'main' })

describe('done message in the project chat', () => {
  it('only asks for open changes of a finished thread', () => {
    expect(threadResultState('review', { available: true, files: [file], outcome: null }, at)).toBe('ask')
    expect(threadResultState('review', { available: true, files: [], outcome: null }, at)).toBeNull()
    expect(threadResultState('review', { available: false, files: [], outcome: null }, at)).toBeNull()
    expect(threadResultState('running', { available: true, files: [file], outcome: null }, at)).toBeNull()
    expect(threadResultState('review', undefined, at)).toBeNull()
  })

  it('asks again after a new round, a result afterwards ends the question', () => {
    expect(threadResultState('review', { available: true, files: [file], outcome: outcome('2026-12-22T08:00:00.000Z') }, at)).toBe('ask')
    expect(threadResultState('done', { available: true, files: [file], outcome: outcome('2026-12-22T10:00:00.000Z') }, at)).toBe('settled')
  })

  it('only the latest message per thread', () => {
    const m = (id: string, threadId: string, role = 'thread') => ({ id, role, kind: 'text', threadId: null, meta: { threadId, status: 'review' } }) as unknown as Message
    expect([...latestThreadNotices([m('1', 'a'), m('2', 'b'), m('3', 'a'), m('4', 'b', 'coordinator')])].sort()).toEqual(['2', '3'])
  })
})

describe('briefResult', () => {
  it('first paragraph only, headings skipped', () => {
    expect(briefResult('## Ergebnis\n\nDie Startseite ist überarbeitet und steht zur Ansicht bereit.\n\nGeändert: a.ts, b.ts')).toBe('Die Startseite ist überarbeitet und steht zur Ansicht bereit.')
  })
  it('an opening that says nothing takes the next paragraph along', () => {
    expect(briefResult('Fertig.\n\nDas Logo liegt in der Bibliothek.\n\nMehr.')).toBe('Fertig.\n\nDas Logo liegt in der Bibliothek.')
  })
  it('cuts long text at a sentence end, otherwise at a word', () => {
    const s = 'Das ist ein Satz mit ungefähr sechzig Zeichen, also recht normal lang.'
    expect(briefResult(Array(8).fill(s).join(' '))).toBe(Array(3).fill(s).join(' '))
    expect(briefResult('wort '.repeat(100))).toMatch(/^(wort )+…$/)
    expect(briefResult('')).toBe('')
  })
})
