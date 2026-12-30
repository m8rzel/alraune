import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { HarnessQuota } from '../src/shared/api/phase2'
import { limitRows, resetText, threadOverview } from '../src/main/buddy/state'
import { getRepo, initContext } from '../src/main/context'

const NOW = new Date(2026, 11, 30, 12, 0).getTime()
const at = (hours: number): string => new Date(NOW + hours * 3_600_000).toISOString()
const quota = (o: Partial<HarnessQuota> = {}): HarnessQuota => ({ harness: 'claude-code', status: 'ok', limitedUntil: null, lastLimit: null, windows: [], source: null, observedAt: null, plan: null, week: {} as HarnessQuota['week'], ...o })

beforeEach(() => void initContext({ dataDir: mkdtempSync(join(tmpdir(), 'buddy-state-')), deviceName: 'Test' }))

describe('Limits on the display', () => {
  it('shows what is left and when it resets', () => {
    const rows = limitRows([quota({ windows: [{ label: '5 Stunden', usedPercent: 38, resetsAt: at(2.5) }, { label: '7 Tage', usedPercent: 71.6, resetsAt: at(48) }] })], NOW)
    expect(rows).toHaveLength(1)
    expect(rows[0].w[0]).toEqual({ l: '5 h', left: 62, at: '14:30' })
    expect(rows[0].w[1]).toMatchObject({ l: '7 d', left: 28 })
  })

  it('a window that has reset in the meantime is unknown, not used up', () => {
    expect(limitRows([quota({ windows: [{ label: '5 Stunden', usedPercent: 100, resetsAt: at(-1) }] })], NOW)[0].w[0]).toEqual({ l: '5 h', left: null, at: '' })
  })

  it('shows one row per account and never an address', () => {
    const a = { ...quota(), accountId: 'main' }
    const rows = limitRows([quota({ accounts: [a, { ...a, accountId: 'acc_2' }] }), quota({ harness: 'gemini' })], NOW)
    expect(rows).toHaveLength(2)
    expect(JSON.stringify(rows)).not.toContain('@')
  })

  it('at the limit there is nothing left, also without fill levels', () => {
    expect(limitRows([quota({ harness: 'codex', status: 'limited', limitedUntil: at(1) })], NOW)[0].w).toEqual([expect.objectContaining({ left: 0, at: '13:00' })])
  })

  it('says when a level was read, once it is no longer fresh', () => {
    const windows = [{ label: '7 Tage', usedPercent: 1, resetsAt: at(48) }]
    expect(limitRows([quota({ windows, observedAt: at(-0.5) })], NOW)[0]).not.toHaveProperty('o')
    expect(limitRows([quota({ windows, observedAt: at(-2) })], NOW)[0].o).toBe('10:00')
    expect(limitRows([quota({ windows, observedAt: at(-25) })], NOW)[0].o).toMatch(/^\S+ 11:00$/)
  })

  it('writes times today, this week and later', () => {
    expect(resetText(at(1), NOW)).toBe('13:00')
    expect(resetText(at(24), NOW)).toMatch(/^\S+ 12:00$/)
    expect(resetText(at(24 * 9), NOW)).toMatch(/\d/)
    expect(resetText(null, NOW)).toBe('')
  })
})

it('threads: waiting first, finished ones only while unread, none of locked projects', () => {
  const repo = getRepo()
  const p = repo.createProject({ name: 'A', path: '/tmp/a' }).id
  const add = (title: string, status: 'running' | 'needs_you' | 'done', unread = false): void => {
    const th = repo.createThread({ projectId: p, title, harness: 'claude-code' })
    repo.updateThread(th.id, { status, unread })
  }
  add('läuft', 'running')
  add('gelesen', 'done')
  add('neu fertig', 'done', true)
  add('fragt', 'needs_you')
  expect(threadOverview()).toEqual({ run: 1, wait: 1, done: 1, threads: [{ m: 'wait', t: 'fragt' }, { m: 'run', t: 'läuft' }, { m: 'done', t: 'neu fertig' }] })
  repo.updateProject(p, { archived: true })
  expect(threadOverview().threads).toEqual([])
})
