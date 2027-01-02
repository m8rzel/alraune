// Scheduled tasks on several computers: every task belongs to exactly one, moves only when asked for, and never runs twice,
// wherever a move breaks off. Two real data folders; calls to the other computer run there with the real code.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEDULE_HERE, type ScheduleDevice, type ScheduleHost, type ScheduleInput } from '../src/shared/api/hub'
import { getCtx, initContext, type AppContext } from '../src/main/context'
import { COMPUTER_CHANNELS, sanitizeArgs } from '../src/main/handoff/remote'
import { setPeers, type PeerHub, type ScheduleChannel } from '../src/main/handoff/peers'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { deleteScheduleOn, moveProjectSchedules, moveSchedule, runScheduleOn, saveScheduleOn, scheduleDevices, scheduleHost, setScheduleEnabledOn } from '../src/main/hub/schedule-devices'
import { deleteSchedule, listSchedules, runScheduleNow, saveSchedule, setScheduleEnabled, tickSchedules } from '../src/main/hub/scheduler'
import { coordinatorScheduleToolDefs, threadScheduleToolDefs } from '../src/main/hub/schedule-tools'

let mini: AppContext
let book: AppContext
let state: ScheduleDevice['state']
let lastSeen: ScheduleHost
/** The change over there hasn't been reported here yet */
let stale = false
/** The connection just broke off: still counts as reachable, but doesn't answer */
let silent = false
/** Lose the connection at a call: before it arrives, or only its answer */
let lose: { channel: ScheduleChannel; when: 'before' | 'after' | 'silent'; nth?: number } | null
const runs: string[] = []

/** The context is one per process: point it at the other computer for the time of a call */
async function onAsync<T>(ctx: AppContext, fn: () => T | Promise<T>): Promise<T> {
  const cur = getCtx()
  const saved = { ...cur }
  Object.assign(cur, ctx)
  try {
    return await fn()
  } finally {
    Object.assign(cur, saved)
  }
}
function on<T>(ctx: AppContext, fn: () => T): T {
  const cur = getCtx()
  const saved = { ...cur }
  Object.assign(cur, ctx)
  try {
    return fn()
  } finally {
    Object.assign(cur, saved)
  }
}
const there: Record<string, (...a: never[]) => unknown> = {
  'hub.schedules.save': (i: ScheduleInput) => saveSchedule(i),
  'hub.schedules.setEnabled': setScheduleEnabled,
  'hub.schedules.delete': deleteSchedule,
  'hub.schedules.runNow': runScheduleNow
}

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-sched-dev-'))
  book = { ...initContext({ dataDir: join(dir, 'book'), deviceName: 'MacBook' }) }
  mini = { ...initContext({ dataDir: join(dir, 'mini'), deviceName: 'Mac mini' }) }
  Object.assign(getCtx(), book)
  book.repo.createProject({ id: 'p-shop', name: 'Shop', path: '/tmp' })
  mini.repo.createProject({ id: 'p-home', name: 'Haus', path: '/tmp' })
  for (const c of [book, mini]) c.repo.createProject({ id: 'p-both', name: 'Beide', path: '/tmp' })
  for (const [id, name, isSelf] of [['n-book', 'MacBook', true], ['n-mini', 'Mac mini', false]] as const)
    book.repo.upsertDevice({ id, name, hostname: name, tailscaleIp: '127.0.0.1', os: 'macOS', isSelf, online: true, leitstandRunning: true })
  state = 'ready'
  stale = false
  silent = false
  lose = null
  runs.length = 0
  day = 0
  lastSeen = on(mini, scheduleHost)
  setPeers({
    schedules: () => {
      if (state === 'ready' && !stale) lastSeen = on(mini, scheduleHost)
      return [{ ...lastSeen, id: 'n-mini', name: 'Mac mini', state }]
    },
    reloadSchedules: async () => !silent && state === 'ready' && !(stale = false),
    schedule: async (_id: string, channel: ScheduleChannel, args: unknown[]) => {
      if (state !== 'ready') throw new Error('offline')
      const hit = lose?.channel === channel && (lose.nth = (lose.nth ?? 1) - 1) === 0 ? lose.when : null
      const drop = () => {
        state = 'offline'
        throw new Error('offline')
      }
      if (hit === 'before') drop()
      const r = await onAsync(mini, () => there[channel](...(sanitizeArgs(channel, JSON.parse(JSON.stringify(args))) as never[])))
      if (hit === 'after') drop()
      if (hit === 'silent') silent = true
      return r
    }
  } as unknown as PeerHub)
  const ran = async (projectId: string) => void runs.push(`${getCtx().deviceName}:${projectId}`)
  setDispatcherForTests({ sendChat: ran, sendToThread: async () => undefined, startThread: async () => { throw new Error('unexpected') } })
})
afterEach(() => {
  setPeers(null)
  setDispatcherForTests()
})

const input = (more: Partial<ScheduleInput> = {}): ScheduleInput => ({ projectId: 'p-both', title: 'Bericht', frequency: 'daily', time: '08:00', weekdays: [], mode: 'coordinator', prompt: 'Stand?', ...more })
const listOn = (c: AppContext) => on(c, () => listSchedules())
let day = 0
/** Both computers pass eight o'clock on the next day */
async function morning(): Promise<string[]> {
  const at = new Date()
  at.setDate(at.getDate() + ++day)
  at.setHours(8, 0, 20, 0)
  runs.length = 0
  for (const c of [book, mini]) await onAsync(c, () => tickSchedules(at))
  return [...runs]
}

describe('tasks on another computer', () => {
  it('is stored there, runs only there, and shows here with its computer', async () => {
    await saveScheduleOn('n-mini', input())
    expect(listOn(book)).toEqual([])
    expect(listOn(mini)).toHaveLength(1)
    expect(scheduleDevices().map((d) => [d.id, d.name, d.tasks.map((x) => x.projectName)])).toEqual([[SCHEDULE_HERE, 'MacBook', []], ['n-mini', 'Mac mini', ['Beide']]])
    expect(await morning()).toEqual(['Mac mini:p-both'])
  })

  it('changes, pauses and deletes it from here', async () => {
    const task = await saveScheduleOn('n-mini', input())
    await saveScheduleOn('n-mini', { ...task, title: 'Neu' })
    await setScheduleEnabledOn('n-mini', task.id, false)
    expect(listOn(mini)[0]).toMatchObject({ title: 'Neu', enabled: false })
    await runScheduleOn('n-mini', task.id)
    expect(runs).toHaveLength(1)
    await deleteScheduleOn('n-mini', task.id)
    expect(listOn(mini)).toEqual([])
  })

  it('saving again after a lost answer does not create a second task', async () => {
    const i = input({ newId: 'sch_aaaaaaaaaaaaaaaa' })
    lose = { channel: 'hub.schedules.save', when: 'after' }
    await expect(saveScheduleOn('n-mini', i)).rejects.toThrow()
    state = 'ready'
    lose = null
    await saveScheduleOn('n-mini', i)
    expect(listOn(mini)).toHaveLength(1)
  })

  it('says where the project is instead of moving it', async () => {
    await expect(saveScheduleOn('n-mini', input({ projectId: 'p-shop' }))).rejects.toThrow(/Shop.*Mac mini.*MacBook/)
    await expect(saveScheduleOn(undefined, input({ projectId: 'p-home' }))).rejects.toThrow(/Haus.*MacBook.*Mac mini/)
    expect([...listOn(book), ...listOn(mini)]).toEqual([])
  })

  it('keeps the last known state while the computer is off, without changes', async () => {
    const task = await saveScheduleOn('n-mini', input())
    scheduleDevices()
    state = 'offline'
    expect(scheduleDevices()[1]).toMatchObject({ state: 'offline', tasks: [{ id: task.id }] })
    await expect(setScheduleEnabledOn('n-mini', task.id, false)).rejects.toThrow()
    expect(listOn(mini)[0].enabled).toBe(true)
  })
})

describe('changing the computer of a task', () => {
  it.each([[SCHEDULE_HERE, 'n-mini', 'Mac mini'], ['n-mini', SCHEDULE_HERE, 'MacBook']])('%s → %s', async (from, to, name) => {
    const task = await saveScheduleOn(from, input())
    await moveSchedule({ ...task, title: 'Umgezogen' }, from, to)
    expect([...listOn(book), ...listOn(mini)]).toMatchObject([{ id: task.id, title: 'Umgezogen', enabled: true }])
    expect(await morning()).toEqual([`${name}:p-both`])
  })

  it('a paused task stays paused', async () => {
    const task = await saveScheduleOn(undefined, input({ enabled: false }))
    await moveSchedule(task, SCHEDULE_HERE, 'n-mini')
    expect(listOn(mini)[0].enabled).toBe(false)
    expect(await morning()).toEqual([])
  })

  // Every call to the other computer can break off, before it arrives or before its answer
  const steps = [
    [SCHEDULE_HERE, 'n-mini', 'hub.schedules.save'],
    [SCHEDULE_HERE, 'n-mini', 'hub.schedules.setEnabled'],
    ['n-mini', SCHEDULE_HERE, 'hub.schedules.setEnabled'],
    ['n-mini', SCHEDULE_HERE, 'hub.schedules.delete']
  ] as const
  it.each(steps.flatMap((s) => [[...s, 'before'], [...s, 'after']] as const))('%s → %s breaks off at %s (%s): nothing lost, never twice, and a second attempt works', async (from, to, channel, when) => {
    const task = await saveScheduleOn(from, input())
    lose = { channel, when }
    await expect(moveSchedule(task, from, to)).rejects.toThrow()
    expect([...listOn(book), ...listOn(mini)].map((x) => x.id)).toContain(task.id)
    expect((await morning()).length).toBeLessThanOrEqual(1)

    state = 'ready'
    lose = null
    if (scheduleDevices().find((d) => d.id === from)!.tasks.length) await moveSchedule(task, from, to)
    expect([...listOn(book), ...listOn(mini)]).toHaveLength(1)
    expect(await morning()).toEqual([`${to === SCHEDULE_HERE ? 'MacBook' : 'Mac mini'}:p-both`])
  })

  it('the paused rest of an interrupted move cannot be turned on next to the running task', async () => {
    const task = await saveScheduleOn(undefined, input())
    lose = { channel: 'hub.schedules.setEnabled', when: 'after' }
    await expect(moveSchedule(task, SCHEDULE_HERE, 'n-mini')).rejects.toThrow()
    state = 'ready'
    await expect(setScheduleEnabledOn(undefined, task.id, true)).rejects.toThrow(/Mac mini/)
    expect(await morning()).toEqual(['Mac mini:p-both'])
  })
})

describe('after a move whose last answer got lost, it runs over there', () => {
  const interrupted = async () => {
    const task = await saveScheduleOn(undefined, input())
    lose = { channel: 'hub.schedules.setEnabled', when: 'after' }
    await expect(moveSchedule(task, SCHEDULE_HERE, 'n-mini')).rejects.toThrow()
    lose = null
    return task
  }

  it('saving the still open form here does not turn it on a second time', async () => {
    const task = await interrupted()
    state = 'ready'
    await expect(saveScheduleOn(SCHEDULE_HERE, { ...task, enabled: true })).rejects.toThrow(/Mac mini/)
    expect(await morning()).toEqual(['Mac mini:p-both'])
  })

  it('while the other computer is off, it can’t be turned on here by switch or form', async () => {
    const task = await interrupted()
    await expect(setScheduleEnabledOn(SCHEDULE_HERE, task.id, true)).rejects.toThrow(/Mac mini/)
    await expect(saveScheduleOn(SCHEDULE_HERE, { ...task, enabled: true })).rejects.toThrow(/Mac mini/)
    expect(await morning()).toEqual(['Mac mini:p-both'])
    // Changing it without turning it on stays possible
    expect((await saveScheduleOn(SCHEDULE_HERE, { ...task, title: 'Neu', enabled: false })).title).toBe('Neu')
  })
})

describe('the connection just broke off and the other computer still counts as reachable', () => {
  beforeEach(() => void (silent = true))

  it('what is known here does not count as checked', async () => {
    const task = await saveScheduleOn(undefined, input())
    on(mini, () => saveSchedule({ ...input({ enabled: false }), newId: task.id }))
    await setScheduleEnabledOn(SCHEDULE_HERE, task.id, false)
    scheduleDevices()
    stale = true
    on(mini, () => setScheduleEnabled(task.id, true))
    await expect(saveScheduleOn(SCHEDULE_HERE, { ...task, enabled: true })).rejects.toThrow(/Mac mini/)
    await expect(setScheduleEnabledOn(SCHEDULE_HERE, task.id, true)).rejects.toThrow(/Mac mini/)
    expect(await morning()).toEqual(['Mac mini:p-both'])
  })

  it('a move stops before pausing the task here if the new copy can’t be confirmed', async () => {
    silent = false
    const task = await saveScheduleOn(undefined, input())
    lose = { channel: 'hub.schedules.save', when: 'silent' }
    await expect(moveSchedule(task, SCHEDULE_HERE, 'n-mini')).rejects.toThrow(/Mac mini/)
    expect(listOn(mini)).toMatchObject([{ id: task.id, enabled: false }])
    expect(await morning()).toEqual(['MacBook:p-both'])
  })

  it('a move changes nothing, so the task here keeps running', async () => {
    const task = await saveScheduleOn(undefined, input())
    on(mini, () => saveSchedule({ ...input({ enabled: false }), newId: task.id }))
    await expect(moveSchedule(task, 'n-mini', SCHEDULE_HERE)).rejects.toThrow(/Mac mini/)
    expect(await morning()).toEqual(['MacBook:p-both'])
  })
})

describe('a moved task', () => {
  it('says whether it is on over there, and takes a model with a slash along', async () => {
    const on = await saveScheduleOn(undefined, input({ mode: 'thread', harness: 'opencode', model: 'ollama/qwen' }))
    expect(await moveSchedule(on, SCHEDULE_HERE, 'n-mini')).toBe(true)
    expect(listOn(mini)[0].model).toBe('ollama/qwen')
    const off = await saveScheduleOn(undefined, input({ enabled: false }))
    expect(await moveSchedule(off, SCHEDULE_HERE, 'n-mini')).toBe(false)
    expect(() => sanitizeArgs('hub.schedules.save', [{ ...input(), model: '--flag/x' }])).toThrow()
  })
})

describe('turning on what the other computer has just paused', () => {
  it('asks there again instead of trusting an old state', async () => {
    const task = await saveScheduleOn('n-mini', input())
    on(book, () => saveSchedule({ ...input({ enabled: false }), newId: task.id }))
    scheduleDevices()
    stale = true
    on(mini, () => setScheduleEnabled(task.id, false))
    await setScheduleEnabledOn(undefined, task.id, true)
    expect(await morning()).toEqual(['MacBook:p-both'])
  })
})

describe('the project changes its computer', () => {
  /** Shop is handed off to the Mac mini */
  const handOff = () => {
    mini.repo.createProject({ id: 'p-shop', name: 'Shop', path: '/tmp' })
    book.repo.updateProject('p-shop', { lockedByDevice: 'Mac mini' })
  }

  it('the task keeps its computer, pauses visibly and continues once the project is back', async () => {
    const task = await saveScheduleOn(undefined, input({ projectId: 'p-shop' }))
    handOff()
    expect(await morning()).toEqual([])
    expect(listOn(mini)).toEqual([])
    expect(scheduleDevices()[0].tasks).toMatchObject([{ id: task.id, waitsFor: 'Mac mini', enabled: true }])
    await expect(runScheduleOn(undefined, task.id)).rejects.toThrow(/Mac mini/)
    book.repo.updateProject('p-shop', { lockedByDevice: null })
    const later = new Date(Date.now() + 3 * 86_400_000)
    expect(await tickSchedules(later)).toEqual([]) // nothing is caught up
    expect(listOn(book)[0].nextRunAt).toBeTruthy()
  })

  it('moves along when asked for and then runs only there', async () => {
    const task = await saveScheduleOn(undefined, input({ projectId: 'p-shop' }))
    await saveScheduleOn(undefined, input({ title: 'bleibt' }))
    handOff()
    expect(await moveProjectSchedules('p-shop', SCHEDULE_HERE, 'n-mini')).toBe(0)
    expect(listOn(mini).map((x) => x.id)).toEqual([task.id])
    expect(listOn(book).map((x) => x.title)).toEqual(['bleibt'])
    expect((await morning()).sort()).toEqual(['Mac mini:p-shop', 'MacBook:p-both'])
  })

  it('stays here, paused, if the other computer cannot take it', async () => {
    await saveScheduleOn(undefined, input({ projectId: 'p-shop' }))
    handOff()
    state = 'outdated'
    expect(await moveProjectSchedules('p-shop', SCHEDULE_HERE, 'n-mini')).toBe(1)
    expect(listOn(book)).toHaveLength(1)
    expect(await morning()).toEqual([])
  })

  it('a resting copy left by an older version goes, otherwise it would wake up with the project', async () => {
    const task = await saveScheduleOn(undefined, input({ projectId: 'p-shop' }))
    handOff()
    on(mini, () => saveSchedule({ ...input({ projectId: 'p-shop' }), newId: task.id }))
    scheduleDevices()
    expect(listOn(book)).toEqual([])
    expect(await morning()).toEqual(['Mac mini:p-shop'])
  })
})

describe('remote call and tools', () => {
  it('only for computers, and a device ID from outside is dropped', () => {
    expect(COMPUTER_CHANNELS).toContain('hub.schedules.save')
    expect(sanitizeArgs('hub.schedules.setEnabled', ['sch_1', false, 'n-third'])).toEqual(['sch_1', false])
    expect(sanitizeArgs('hub.schedules.save', [{ ...input(), evil: 1 }, 'n-third'])).toHaveLength(1)
    expect(sanitizeArgs('hub.schedules.save', [{ ...input(), evil: 1 }])[0]).not.toHaveProperty('evil')
    expect(() => sanitizeArgs('hub.schedules.save', [{ ...input(), model: '--flag' }])).toThrow()
  })

  const call = async (defs: ReturnType<typeof coordinatorScheduleToolDefs>, name: string, args: object) => {
    const r = await defs.find((d) => d.name === name)!.handler(args as never)
    return { error: !!r.isError, text: r.content.map((c) => ('text' in c ? c.text : '')).join('') }
  }
  const daily = { title: 'Bericht', prompt: 'Stand?', time: '08:00' }

  it('"on the Mac mini" from the chat; list and delete know it too', async () => {
    const defs = coordinatorScheduleToolDefs('p-both')
    expect(await call(defs, 'schedule_create', { ...daily, device: 'mac mini' })).toMatchObject({ error: false, text: expect.stringContaining('Mac mini') })
    expect(listOn(book)).toEqual([])
    const [task] = listOn(mini)
    expect((await call(defs, 'schedule_list', {})).text).toContain('runs on Mac mini')
    expect((await call(defs, 'schedule_delete', { id: task.id })).error).toBe(false)
    expect(listOn(mini)).toEqual([])
    await call(defs, 'schedule_create', { ...daily, device: 'MacBook' })
    expect(listOn(book)).toHaveLength(1)
  })

  it('refuses clearly: project not there, thread not there, computer off or too old', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await call(coordinatorScheduleToolDefs('p-shop'), 'schedule_create', { ...daily, device: 'Mac mini' })).toMatchObject({ error: true, text: expect.stringMatching(/Shop.*Mac mini/) })
    expect(await call(threadScheduleToolDefs('p-both', 't1'), 'schedule_create', { ...daily, device: 'Mac mini' })).toMatchObject({ error: true, text: expect.stringContaining('new_thread') })
    state = 'outdated'
    expect((await call(coordinatorScheduleToolDefs('p-both'), 'schedule_create', { ...daily, device: 'Mac mini' })).text).toContain('update')
    state = 'offline'
    expect((await call(coordinatorScheduleToolDefs('p-both'), 'schedule_create', { ...daily, device: 'Mac mini' })).error).toBe(true)
    expect([...listOn(book), ...listOn(mini)]).toEqual([])
  })
})
