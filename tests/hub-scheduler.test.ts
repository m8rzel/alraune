// Scheduled tasks: computing the next run, tick, catching up missed runs exactly once, never twice.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { StartThreadInput } from '@shared/ipc'
import type { Thread } from '@shared/types'
import { getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import {
  computeNextRun,
  getSchedule,
  runScheduleNow,
  saveSchedule,
  setScheduleEnabled,
  tickSchedules,
  validateSchedule
} from '../src/main/hub/scheduler'

const chats: { projectId: string; text: string }[] = []
const starts: StartThreadInput[] = []
let failStart = false
let projectId: string
// Local time: Wednesday, 16.12.2026
const at = (d: number, h: number, m = 0, s = 0) => new Date(2026, 11, d, h, m, s)

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-hub-sched-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  setDispatcherForTests({
    sendToThread: async () => undefined,
    sendChat: async (p, text) => void chats.push({ projectId: p, text }),
    startThread: async (input) => {
      if (failStart) throw new Error('Harness nicht installiert')
      starts.push(input)
      return getRepo().createThread({ projectId: input.projectId, title: input.title, harness: input.harness ?? 'claude-code', status: 'running' }) as Thread
    }
  })
})
afterAll(() => setDispatcherForTests())
beforeEach(() => {
  chats.length = 0
  starts.length = 0
  failStart = false
  getRepo().db.prepare('DELETE FROM hub_schedules').run()
})

describe('computeNextRun', () => {
  it('daily: later today or tomorrow; the same minute does not count', () => {
    const r = { frequency: 'daily' as const, time: '07:30', weekdays: [] }
    expect(computeNextRun(r, at(16, 6))).toEqual(at(16, 7, 30))
    expect(computeNextRun(r, at(16, 7, 30))).toEqual(at(17, 7, 30))
    expect(computeNextRun(r, at(31, 23, 59))).toEqual(new Date(2027, 0, 1, 7, 30))
  })
  it('weekly on chosen days', () => {
    const r = { frequency: 'weekly' as const, time: '09:00', weekdays: [1, 5] } // Mon, Fri
    expect(computeNextRun(r, at(16, 10))).toEqual(at(18, 9)) // Wed → Fri
    expect(computeNextRun(r, at(18, 9, 0, 1))).toEqual(at(21, 9)) // Fri after 9 → Mon
    expect(computeNextRun({ ...r, weekdays: [3] }, at(16, 9, 30))).toEqual(at(23, 9)) // Wed after the slot → next Wed
    expect(computeNextRun({ ...r, weekdays: [] }, at(16, 9))).toBeNull()
  })
  it('validates inputs', () => {
    const base = { projectId: 'p', title: 'T', frequency: 'daily' as const, time: '07:00', weekdays: [], mode: 'coordinator' as const, prompt: 'x' }
    expect(() => validateSchedule(base)).not.toThrow()
    expect(() => validateSchedule({ ...base, time: '7 Uhr' })).toThrow(/HH:MM/)
    expect(() => validateSchedule({ ...base, time: '24:00' })).toThrow()
    expect(() => validateSchedule({ ...base, frequency: 'weekly' })).toThrow(/Wochentag/)
    expect(() => validateSchedule({ ...base, frequency: 'weekly', weekdays: [7] })).toThrow()
    expect(() => validateSchedule({ ...base, prompt: ' ' })).toThrow(/Auftrag/)
    expect(() => validateSchedule({ ...base, harness: 'foo' as never })).toThrow(/Harness/)
  })
})

describe('Tick', () => {
  const daily = (extra: Partial<Parameters<typeof saveSchedule>[0]> = {}) =>
    saveSchedule({ projectId, title: 'Morgenbericht', frequency: 'daily', time: '07:00', weekdays: [], mode: 'coordinator', prompt: 'Fasse den Stand zusammen', ...extra }, at(16, 6))

  it('runs due tasks exactly once and advances', async () => {
    const t = daily()
    expect(t.nextRunAt).toBe(at(16, 7).toISOString())
    expect(await tickSchedules(at(16, 6, 59))).toEqual([])
    expect(await tickSchedules(at(16, 7, 0, 10))).toEqual([t.id])
    expect(await tickSchedules(at(16, 7, 0, 40))).toEqual([])
    expect(chats).toEqual([{ projectId, text: 'Geplante Aufgabe „Morgenbericht“: Fasse den Stand zusammen' }])
    const after = getSchedule(t.id)
    expect(after.nextRunAt).toBe(at(17, 7).toISOString())
    expect(after.lastRunAt).toBe(at(16, 7, 0, 10).toISOString())
    expect(after.lastStatus).toBe('ok')
  })

  it('after app start catches up several missed slots only once', async () => {
    const t = daily()
    // App was off for three days
    expect(await tickSchedules(at(19, 12))).toEqual([t.id])
    expect(chats).toHaveLength(1)
    expect(getSchedule(t.id).nextRunAt).toBe(at(20, 7).toISOString())
    expect(await tickSchedules(at(19, 12, 1))).toEqual([])
  })

  it('does not run twice on simultaneous ticks', async () => {
    const t = daily()
    const [a, b] = await Promise.all([tickSchedules(at(16, 8)), tickSchedules(at(16, 8))])
    expect([...a, ...b]).toEqual([t.id])
    expect(chats).toHaveLength(1)
  })

  it('with mode=thread starts a thread and remembers it', async () => {
    const t = daily({ mode: 'thread', harness: 'codex', model: 'gpt-5', title: 'Abhängigkeiten' })
    await tickSchedules(at(16, 7, 1))
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({ projectId, prompt: 'Fasse den Stand zusammen', harness: 'codex', model: 'gpt-5', title: 'Abhängigkeiten · 16.12.' })
    const after = getSchedule(t.id)
    expect(after.lastThreadId).toBeTruthy()
    expect(getRepo().getThread(after.lastThreadId!)?.title).toBe('Abhängigkeiten · 16.12.')
  })

  it('notes errors and still does not run twice', async () => {
    failStart = true
    const t = daily({ mode: 'thread' })
    expect(await tickSchedules(at(16, 7, 1))).toEqual([t.id])
    const after = getSchedule(t.id)
    expect(after.lastStatus).toBe('error')
    expect(after.lastError).toMatch(/nicht installiert/)
    expect(await tickSchedules(at(16, 7, 2))).toEqual([])
  })

  it('off = no run; enabling does not catch up the time in between', async () => {
    const t = daily()
    setScheduleEnabled(t.id, false, at(16, 6, 30))
    expect(getSchedule(t.id).nextRunAt).toBeNull()
    expect(await tickSchedules(at(16, 7, 1))).toEqual([])
    const on = setScheduleEnabled(t.id, true, at(16, 9))
    expect(on.nextRunAt).toBe(at(17, 7).toISOString())
    expect(await tickSchedules(at(16, 9, 1))).toEqual([])
  })

  it('"Run now" does not shift the regular slot', async () => {
    const t = daily()
    const r = await runScheduleNow(t.id, at(16, 6, 10))
    expect(chats).toHaveLength(1)
    expect(r.nextRunAt).toBe(at(16, 7).toISOString())
    expect(r.lastRunAt).toBe(at(16, 6, 10).toISOString())
  })
})

describe('Device switch', () => {
  const lock = (device: string | null) => getRepo().updateProject(projectId, { lockedByDevice: device, lockedAt: device ? at(16, 6).toISOString() : null })
  afterAll(() => lock(null))

  it('does not fire while the project is running on another device, and does not catch up afterwards', async () => {
    const t = saveSchedule({ projectId, title: 'Morgenbericht', frequency: 'daily', time: '07:00', weekdays: [], mode: 'coordinator', prompt: 'x' }, at(16, 6))
    lock('MacBook')
    expect(await tickSchedules(at(16, 7, 1))).toEqual([])
    expect(await tickSchedules(at(18, 12))).toEqual([])
    expect(chats).toHaveLength(0)
    expect(getSchedule(t.id).nextRunAt).toBeNull() // resting
    // Brought back on the 19th at 12 o'clock: no catch-up run, next slot from now
    lock(null)
    expect(await tickSchedules(at(19, 12))).toEqual([])
    expect(chats).toHaveLength(0)
    expect(getSchedule(t.id).nextRunAt).toBe(at(20, 7).toISOString())
    expect(await tickSchedules(at(20, 7, 0, 5))).toEqual([t.id])
    expect(chats).toHaveLength(1)
  })
})
