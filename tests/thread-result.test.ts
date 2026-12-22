import { describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/types'
import { latestThreadNotices, threadResultState } from '../src/shared/thread-result'

const file = { path: 'a.ts', oldPath: null, status: 'modified' as const, additions: 1, deletions: 0, binary: false }
const at = '2026-12-22T09:00:00.000Z'
const outcome = (when: string) => ({ kind: 'merged' as const, at: when, detail: 'main' })

describe('Fertig-Meldung im Projekt-Chat', () => {
  it('fragt nur bei offenen Änderungen eines fertigen Threads', () => {
    expect(threadResultState('review', { available: true, files: [file], outcome: null }, at)).toBe('ask')
    expect(threadResultState('review', { available: true, files: [], outcome: null }, at)).toBeNull()
    expect(threadResultState('review', { available: false, files: [], outcome: null }, at)).toBeNull()
    expect(threadResultState('running', { available: true, files: [file], outcome: null }, at)).toBeNull()
    expect(threadResultState('review', undefined, at)).toBeNull()
  })

  it('fragt nach einer neuen Runde wieder, ein Ergebnis danach beendet die Frage', () => {
    expect(threadResultState('review', { available: true, files: [file], outcome: outcome('2026-12-22T08:00:00.000Z') }, at)).toBe('ask')
    expect(threadResultState('done', { available: true, files: [file], outcome: outcome('2026-12-22T10:00:00.000Z') }, at)).toBe('settled')
  })

  it('nur die jüngste Meldung je Thread', () => {
    const m = (id: string, threadId: string, role = 'thread') => ({ id, role, kind: 'text', threadId: null, meta: { threadId } }) as unknown as Message
    expect([...latestThreadNotices([m('1', 'a'), m('2', 'b'), m('3', 'a'), m('4', 'b', 'coordinator')])].sort()).toEqual(['2', '3'])
  })
})
