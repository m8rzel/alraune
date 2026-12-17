// Fortsetzen nach dem Einspielen: fehlende/abgemeldete Harness → Thread wartet sichtbar statt „Fehlgeschlagen“.
import { describe, expect, it } from 'vitest'
import { resumeAfterHandoff } from '../src/main/handoff/resume'
import { makeDevice, setupSource, tempRoot } from './handoff-fixture'

describe('resumeAfterHandoff', () => {
  it('setzt fort, wenn die Harness bereit ist', async () => {
    const A = makeDevice(tempRoot(), 'Mac-mini')
    const src = setupSource(A)
    const resumed: string[] = []
    const r = await resumeAfterHandoff(
      { repo: A.repo, harnessReady: async () => ({ ready: true, reason: '' }), resume: async (id) => void resumed.push(id) },
      [src.threadId, 'thr_gibtsnicht'],
      'MacBook'
    )
    expect(r).toEqual({ resumed: [src.threadId], waiting: [] })
    expect(resumed).toEqual([src.threadId])
  })

  it('nicht angemeldet: kein Start, Thread bleibt gestoppt mit Hinweis und Sitzung', async () => {
    const A = makeDevice(tempRoot(), 'Mac-mini')
    const src = setupSource(A)
    const before = A.repo.getThread(src.threadId)!
    const resumed: string[] = []
    let checks = 0
    const r = await resumeAfterHandoff(
      {
        repo: A.repo,
        harnessReady: async () => {
          checks++
          return { ready: false, reason: 'nicht angemeldet' }
        },
        resume: async (id) => void resumed.push(id)
      },
      [src.threadId],
      'MacBook'
    )
    expect(r.waiting).toEqual([src.threadId])
    expect(resumed).toEqual([])
    expect(checks).toBe(1)
    const t = A.repo.getThread(src.threadId)!
    expect(t.status).toBe('stopped')
    expect(t.stepText).toMatch(/^Wartet auf .* \(hier nicht angemeldet\)$/)
    expect(t.sessionId).toBe(before.sessionId)
    const msgs = A.repo.db.prepare("SELECT content FROM messages WHERE thread_id = ? AND kind = 'status'").all(src.threadId) as { content: string }[]
    expect(msgs.at(-1)!.content).toMatch(/Von MacBook übernommen, aber noch nicht fortgesetzt.*Fortsetzen/)
  })

  it('Prüfung wirft → wartet ebenfalls', async () => {
    const A = makeDevice(tempRoot(), 'Mac-mini')
    const src = setupSource(A)
    const r = await resumeAfterHandoff(
      { repo: A.repo, harnessReady: async () => { throw new Error('kaputt') }, resume: async () => undefined },
      [src.threadId],
      'MacBook'
    )
    expect(r.waiting).toEqual([src.threadId])
    expect(A.repo.getThread(src.threadId)!.stepText).toContain('nicht prüfbar (kaputt)')
  })
})
