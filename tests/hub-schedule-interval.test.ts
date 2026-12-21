// Geplante Aufgaben „alle N Minuten“ und als Nachricht an einen bestehenden Thread (aus einem Chat angelegt),
// die Werkzeuge schedule_create/list/delete und die Sperre von Claude Codes eigenem CronCreate.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Thread } from '@shared/types'
import { getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { computeNextRun, getSchedule, listSchedules, saveSchedule, tickSchedules, validateSchedule } from '../src/main/hub/scheduler'
import { coordinatorScheduleToolDefs, threadScheduleToolDefs } from '../src/main/hub/schedule-tools'
import { buildClaudeArgs, buildClaudeCoordinatorArgs } from '../src/main/harness/claude-code'
import { COORDINATOR_MCP_TOOL_NAMES, MCP_UPFRONT_TOOLS } from '../src/main/mcp/endpoint'

const sent: { threadId: string; text: string; from?: string }[] = []
let projectId: string
let thread: Thread
const at = (d: number, h: number, m = 0, s = 0) => new Date(2026, 11, d, h, m, s)

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-hub-interval-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  thread = getRepo().createThread({ projectId, title: 'Erreichbarkeit', harness: 'claude-code', status: 'done' }) as Thread
  setDispatcherForTests({
    sendToThread: async (threadId, text, opts) => void sent.push({ threadId, text, from: opts?.from }),
    sendChat: async () => undefined,
    startThread: async () => {
      throw new Error('nicht erwartet')
    }
  })
})
afterAll(() => setDispatcherForTests())
beforeEach(() => {
  sent.length = 0
  getRepo().db.prepare('DELETE FROM hub_schedules').run()
})

const toolText = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('')

describe('alle N Minuten', () => {
  it('rechnet auf volle Minuten weiter', () => {
    const r = { frequency: 'interval' as const, time: '00:00', weekdays: [], intervalMinutes: 10 }
    expect(computeNextRun(r, at(21, 14, 51, 20))).toEqual(at(21, 15, 1))
    expect(computeNextRun(r, at(21, 23, 55))).toEqual(at(22, 0, 5))
    expect(computeNextRun({ ...r, intervalMinutes: null }, at(21, 14))).toBeNull()
  })
  it('prüft Abstand und Ziel-Thread', () => {
    const base = { projectId: 'p', title: 'T', frequency: 'interval' as const, time: '', weekdays: [], intervalMinutes: 10, mode: 'coordinator' as const, prompt: 'x' }
    expect(() => validateSchedule(base)).not.toThrow()
    expect(() => validateSchedule({ ...base, intervalMinutes: 1 })).toThrow(/mindestens 5/)
    expect(() => validateSchedule({ ...base, intervalMinutes: 2.5 })).toThrow(/ganzen Minuten/)
    expect(() => validateSchedule({ ...base, mode: 'followup' })).toThrow(/Thread/)
  })
  it('schickt den Auftrag als Nachricht an den Thread, ohne Koordinator-Hinweis', async () => {
    const t = saveSchedule(
      { projectId, title: 'heydyno.de erreichbar?', frequency: 'interval', time: '', weekdays: [], intervalMinutes: 10, mode: 'followup', targetThreadId: thread.id, prompt: 'Prüfe heydyno.de' },
      at(21, 14, 51)
    )
    expect(t.nextRunAt).toBe(at(21, 15, 1).toISOString())
    expect(t.targetThreadTitle).toBe('Erreichbarkeit')
    expect(await tickSchedules(at(21, 15, 0))).toEqual([])
    expect(await tickSchedules(at(21, 15, 1, 10))).toEqual([t.id])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ threadId: thread.id, from: 'schedule' })
    expect(sent[0].text).toContain('Prüfe heydyno.de')
    const after = getSchedule(t.id)
    expect(after.nextRunAt).toBe(at(21, 15, 11).toISOString())
    expect(after.lastThreadId).toBe(thread.id)
    expect(after.lastStatus).toBe('ok')
  })
  it('hält an, wenn der Ziel-Thread gelöscht ist', async () => {
    const gone = getRepo().createThread({ projectId, title: 'Weg', harness: 'claude-code', status: 'done' }) as Thread
    const t = saveSchedule({ projectId, title: 'X', frequency: 'interval', time: '', weekdays: [], intervalMinutes: 5, mode: 'followup', targetThreadId: gone.id, prompt: 'y' }, at(21, 10))
    getRepo().db.prepare('DELETE FROM threads WHERE id = ?').run(gone.id)
    setDispatcherForTests({
      sendToThread: async () => {
        throw new Error('Thread nicht gefunden')
      },
      sendChat: async () => undefined,
      startThread: async () => {
        throw new Error('nicht erwartet')
      }
    })
    try {
      await tickSchedules(at(21, 10, 6))
    } finally {
      setDispatcherForTests({ sendToThread: async (threadId, text, opts) => void sent.push({ threadId, text, from: opts?.from }), sendChat: async () => undefined, startThread: async () => { throw new Error('x') } })
    }
    const after = getSchedule(t.id)
    expect(after.lastStatus).toBe('error')
    expect(after.enabled).toBe(false)
    expect(after.nextRunAt).toBeNull()
  })
})

describe('Werkzeuge', () => {
  it('schedule_create im Thread: Standard ist „dieser Thread“ alle N Minuten, sichtbar in der Liste', async () => {
    const defs = threadScheduleToolDefs(projectId, thread.id)
    const create = defs.find((d) => d.name === 'schedule_create')!
    const r = await create.handler({ title: 'heydyno.de erreichbar?', prompt: 'Prüfe, ob https://heydyno.de erreichbar ist; melde nur Ausfälle.', every_minutes: 10 } as never)
    expect(r.isError).toBeFalsy()
    expect(toolText(r)).toMatch(/Bibliothek › Geplante Aufgaben/)
    const [t] = listSchedules(projectId)
    expect(t).toMatchObject({ frequency: 'interval', intervalMinutes: 10, mode: 'followup', targetThreadId: thread.id, createdBy: `thread:${thread.id}`, enabled: true })
    const list = await defs.find((d) => d.name === 'schedule_list')!.handler({} as never)
    expect(toolText(list)).toContain('alle 10 Minuten')
    const del = await defs.find((d) => d.name === 'schedule_delete')!.handler({ id: t.id } as never)
    expect(del.isError).toBeFalsy()
    expect(listSchedules(projectId)).toHaveLength(0)
  })
  it('Uhrzeit mit Wochentagen wird wöchentlich, ohne Tage täglich; beides zugleich geht nicht', async () => {
    const create = threadScheduleToolDefs(projectId, thread.id).find((d) => d.name === 'schedule_create')!
    await create.handler({ title: 'A', prompt: 'a', time: '08:00', weekdays: [5], target: 'new_thread' } as never)
    await create.handler({ title: 'B', prompt: 'b', time: '08:00', target: 'coordinator' } as never)
    const bad = await create.handler({ title: 'C', prompt: 'c', time: '08:00', every_minutes: 10 } as never)
    expect(bad.isError).toBe(true)
    const none = await create.handler({ title: 'D', prompt: 'd' } as never)
    expect(none.isError).toBe(true)
    const byTitle = Object.fromEntries(listSchedules(projectId).map((t) => [t.title, t]))
    expect(byTitle.A).toMatchObject({ frequency: 'weekly', weekdays: [5], mode: 'thread' })
    expect(byTitle.B).toMatchObject({ frequency: 'daily', mode: 'coordinator' })
  })
  it('Koordinator: Ziel ist standardmäßig der Projekt-Chat; fremde Aufgaben lassen sich nicht löschen', async () => {
    const defs = coordinatorScheduleToolDefs(projectId)
    await defs.find((d) => d.name === 'schedule_create')!.handler({ title: 'K', prompt: 'k', every_minutes: 30 } as never)
    expect(listSchedules(projectId)[0]).toMatchObject({ mode: 'coordinator', intervalMinutes: 30, createdBy: 'coordinator' })
    const other = getRepo().createProject({ name: 'Anders', path: '/tmp/x' }).id
    const r = await coordinatorScheduleToolDefs(other).find((d) => d.name === 'schedule_delete')!.handler({ id: listSchedules(projectId)[0].id } as never)
    expect(r.isError).toBe(true)
    expect(listSchedules(projectId)).toHaveLength(1)
  })
  it('stehen im Koordinator-Bezug und schedule_create ist sofort geladen', () => {
    expect(COORDINATOR_MCP_TOOL_NAMES).toEqual(expect.arrayContaining(['schedule_create', 'schedule_list', 'schedule_delete']))
    expect(MCP_UPFRONT_TOOLS.has('schedule_create')).toBe(true)
  })
})

describe('Claude Codes eigener Zeitplan ist gesperrt', () => {
  const input = {
    threadId: 'thr_1',
    projectId: 'p',
    location: { kind: 'local', path: '/tmp' },
    prompt: 'x',
    systemContext: '',
    mcp: { url: 'http://127.0.0.1:1/mcp', token: 't' }
  } as never
  const disallowed = (args: string[]) => args.flatMap((a, i) => (a === '--disallowedTools' ? args[i + 1].split(',') : []))
  it('in Threads mit Leitstand-MCP', () => {
    const args = buildClaudeArgs(input, [], '/tmp/mcp.json')
    expect(disallowed(args)).toEqual(expect.arrayContaining(['CronCreate', 'CronList', 'CronDelete']))
    expect(args.join(' ')).toContain('mcp__leitstand__schedule_create')
  })
  it('beim Koordinator', () => {
    expect(disallowed(buildClaudeCoordinatorArgs(input, '/tmp/mcp.json'))).toEqual(expect.arrayContaining(['CronCreate']))
  })
})
