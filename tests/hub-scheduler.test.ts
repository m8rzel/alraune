// Geplante Aufgaben: Berechnung des nächsten Laufs, Takt, Nachholen verpasster Läufe genau einmal, nie doppelt.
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
// Lokale Zeit: Mittwoch, 16.12.2026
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
  it('täglich: heute später oder morgen; gleiche Minute zählt nicht', () => {
    const r = { frequency: 'daily' as const, time: '07:30', weekdays: [] }
    expect(computeNextRun(r, at(16, 6))).toEqual(at(16, 7, 30))
    expect(computeNextRun(r, at(16, 7, 30))).toEqual(at(17, 7, 30))
    expect(computeNextRun(r, at(31, 23, 59))).toEqual(new Date(2027, 0, 1, 7, 30))
  })
  it('wöchentlich an gewählten Tagen', () => {
    const r = { frequency: 'weekly' as const, time: '09:00', weekdays: [1, 5] } // Mo, Fr
    expect(computeNextRun(r, at(16, 10))).toEqual(at(18, 9)) // Mi → Fr
    expect(computeNextRun(r, at(18, 9, 0, 1))).toEqual(at(21, 9)) // Fr nach 9 → Mo
    expect(computeNextRun({ ...r, weekdays: [3] }, at(16, 9, 30))).toEqual(at(23, 9)) // Mi nach dem Termin → nächster Mi
    expect(computeNextRun({ ...r, weekdays: [] }, at(16, 9))).toBeNull()
  })
  it('prüft Eingaben', () => {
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

describe('Takt', () => {
  const daily = (extra: Partial<Parameters<typeof saveSchedule>[0]> = {}) =>
    saveSchedule({ projectId, title: 'Morgenbericht', frequency: 'daily', time: '07:00', weekdays: [], mode: 'coordinator', prompt: 'Fasse den Stand zusammen', ...extra }, at(16, 6))

  it('führt fällige Aufgaben genau einmal aus und rechnet weiter', async () => {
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

  it('holt nach App-Start mehrere verpasste Termine nur einmal nach', async () => {
    const t = daily()
    // App war drei Tage aus
    expect(await tickSchedules(at(19, 12))).toEqual([t.id])
    expect(chats).toHaveLength(1)
    expect(getSchedule(t.id).nextRunAt).toBe(at(20, 7).toISOString())
    expect(await tickSchedules(at(19, 12, 1))).toEqual([])
  })

  it('läuft bei gleichzeitigen Takten nicht doppelt', async () => {
    const t = daily()
    const [a, b] = await Promise.all([tickSchedules(at(16, 8)), tickSchedules(at(16, 8))])
    expect([...a, ...b]).toEqual([t.id])
    expect(chats).toHaveLength(1)
  })

  it('startet bei mode=thread einen Thread und merkt ihn', async () => {
    const t = daily({ mode: 'thread', harness: 'codex', model: 'gpt-5', title: 'Abhängigkeiten' })
    await tickSchedules(at(16, 7, 1))
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({ projectId, prompt: 'Fasse den Stand zusammen', harness: 'codex', model: 'gpt-5', title: 'Abhängigkeiten · 16.12.' })
    const after = getSchedule(t.id)
    expect(after.lastThreadId).toBeTruthy()
    expect(getRepo().getThread(after.lastThreadId!)?.title).toBe('Abhängigkeiten · 16.12.')
  })

  it('vermerkt Fehler und läuft trotzdem nicht doppelt', async () => {
    failStart = true
    const t = daily({ mode: 'thread' })
    expect(await tickSchedules(at(16, 7, 1))).toEqual([t.id])
    const after = getSchedule(t.id)
    expect(after.lastStatus).toBe('error')
    expect(after.lastError).toMatch(/nicht installiert/)
    expect(await tickSchedules(at(16, 7, 2))).toEqual([])
  })

  it('aus = kein Lauf; Einschalten holt die Zeit dazwischen nicht nach', async () => {
    const t = daily()
    setScheduleEnabled(t.id, false, at(16, 6, 30))
    expect(getSchedule(t.id).nextRunAt).toBeNull()
    expect(await tickSchedules(at(16, 7, 1))).toEqual([])
    const on = setScheduleEnabled(t.id, true, at(16, 9))
    expect(on.nextRunAt).toBe(at(17, 7).toISOString())
    expect(await tickSchedules(at(16, 9, 1))).toEqual([])
  })

  it('„Jetzt ausführen“ verschiebt den regulären Termin nicht', async () => {
    const t = daily()
    const r = await runScheduleNow(t.id, at(16, 6, 10))
    expect(chats).toHaveLength(1)
    expect(r.nextRunAt).toBe(at(16, 7).toISOString())
    expect(r.lastRunAt).toBe(at(16, 6, 10).toISOString())
  })
})

describe('Gerätewechsel', () => {
  const lock = (device: string | null) => getRepo().updateProject(projectId, { lockedByDevice: device, lockedAt: device ? at(16, 6).toISOString() : null })
  afterAll(() => lock(null))

  it('feuert nicht, solange das Projekt auf einem anderen Gerät läuft, und holt danach nicht nach', async () => {
    const t = saveSchedule({ projectId, title: 'Morgenbericht', frequency: 'daily', time: '07:00', weekdays: [], mode: 'coordinator', prompt: 'x' }, at(16, 6))
    lock('MacBook')
    expect(await tickSchedules(at(16, 7, 1))).toEqual([])
    expect(await tickSchedules(at(18, 12))).toEqual([])
    expect(chats).toHaveLength(0)
    expect(getSchedule(t.id).nextRunAt).toBeNull() // ruht
    // Zurückgeholt am 19. um 12 Uhr: kein Nachhol-Lauf, nächster Termin ab jetzt
    lock(null)
    expect(await tickSchedules(at(19, 12))).toEqual([])
    expect(chats).toHaveLength(0)
    expect(getSchedule(t.id).nextRunAt).toBe(at(20, 7).toISOString())
    expect(await tickSchedules(at(20, 7, 0, 5))).toEqual([t.id])
    expect(chats).toHaveLength(1)
  })
})
