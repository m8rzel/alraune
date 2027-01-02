// Handoffs started on the phone or by the coordinator: changes at the target become a question card in the project chat.
// Only the user's "Replace anyway" on it starts the handoff; without it nothing is paused and nothing is moved.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision, UiEvent } from '@shared/types'
import { addUiSink } from '../src/main/bus'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { listenForHandoffAnswers } from '../src/main/handoff/question'
import { registerHandoffIpc } from '../src/main/handoff/ipc'
import { createRemoteBridge, type RemoteBridge } from '../src/main/handoff/remote'
import { performHandoff } from '../src/main/handoff/runner'
import { closeOpenQuestions } from '../src/main/handoff/service'
import { peerUrl } from '../src/main/handoff/transfer'
import { registerCoreIpc } from '../src/main/ipc/core'
import { localHandler } from '../src/main/ipc/handle'
import { recheckOpenPermissionCards } from '../src/main/mcp/tools'
import { setPeers, type PeerHub } from '../src/main/handoff/peers'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { scheduleHost } from '../src/main/hub/schedule-devices'
import { deleteSchedule, listSchedules, saveSchedule, setScheduleEnabled, tickSchedules } from '../src/main/hub/scheduler'
import { makeDevice, tempRoot, threadStub, type Device } from './handoff-fixture'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, app: { getVersion: () => '1', getPath: () => '/tmp' }, dialog: {}, shell: {}, BrowserWindow: class {}, nativeImage: {}, net: {}, session: {}, safeStorage: {} }))

const NO = 'Abbrechen'
const YES = 'Trotzdem ersetzen'
const PHONE = { loginName: 't', nodeId: 'phone', nodeName: 'iPhone' }
const SELF = { loginName: 't', nodeId: 'book', nodeName: 'MacBook' }
let servers: PeerServer[] = []
let bridge: RemoteBridge
let mini: Device
let projectId: string
let there: string
let events: UiEvent[]
let unsubscribe: () => void

beforeAll(() => {
  registerCoreIpc()
  registerHandoffIpc()
  listenForHandoffAnswers()
})

/** Runs on the MacBook (this process), was on the Mac mini before; there is a file only on the mini. */
beforeEach(async () => {
  const root = tempRoot()
  const { dataDir, repo } = initContext({ dataDir: join(root, 'book-data'), deviceName: 'MacBook' })
  const home = join(root, 'book-home')
  const path = join(home, 'Projekte', 'Shop')
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'a.ts'), 'a\n')
  projectId = repo.createProject({ name: 'Shop', path }).id
  mini = makeDevice(root, 'Mac mini')
  const serve = async (d: Pick<Device, 'repo' | 'dataDir' | 'home' | 'name'>) => {
    const s = await startPeerServer({ host: '127.0.0.1', port: 0, repo: d.repo, dataDir: d.dataDir, home: d.home, deviceName: d.name, verifier: async () => PHONE })
    servers.push(s)
    return s.port
  }
  const book = { repo, dataDir, home, name: 'MacBook' }
  const [toMini, toBook] = [await serve(mini), await serve(book)]
  const move = (from: Device, port: number, name: string) =>
    performHandoff({ repo: from.repo, dataDir: from.dataDir, home: from.home, deviceName: from.name, threads: threadStub().control }, projectId, { baseUrl: peerUrl('127.0.0.1', port), name })
  await move(book, toMini, 'Mac mini')
  await move(mini, toBook, 'MacBook')
  there = mini.repo.getProject(projectId)!.path
  writeFileSync(join(there, 'angebot.md'), 'nur auf dem Mac mini\n')

  process.env.LEITSTAND_PEER_PORT = String(toMini)
  process.env.LEITSTAND_TAILSCALE_CLI = '/usr/bin/false'
  const base = { os: 'macOS', online: true, leitstandRunning: true, lastSeen: null }
  repo.upsertDevice({ ...base, id: 'book', name: 'MacBook', hostname: 'book', tailscaleIp: null, isSelf: true })
  repo.upsertDevice({ ...base, id: 'mini', name: 'Mac mini', hostname: 'mini', tailscaleIp: '127.0.0.1', isSelf: false })
  bridge = createRemoteBridge({ handler: localHandler, subscribe: addUiSink, status: () => ({}) as never, isSelf: (who) => who.nodeId === 'book' })
  events = []
  unsubscribe = addUiSink((e) => events.push(e))
})

afterEach(async () => {
  unsubscribe()
  bridge.close()
  for (const s of servers) await s.close()
  servers = []
  delete process.env.LEITSTAND_PEER_PORT
  delete process.env.LEITSTAND_TAILSCALE_CLI
})

const call = (channel: string, args: unknown[], who = PHONE) => bridge.handle('POST', '/leitstand/remote/call', new URLSearchParams(), async () => ({ channel, args }), who)
const cards = () => getRepo().listDecisions(projectId).filter((d) => d.meta?.handoff)
const openCard = (): Decision => {
  const open = cards().filter((d) => d.status === 'open')
  expect(open).toHaveLength(1)
  return open[0]
}
const label = (d: Decision, text: string) => d.options.find((o) => o.label === text)!.id
const untouched = () => {
  expect(getRepo().getProject(projectId)!.lockedByDevice).toBeNull()
  expect(existsSync(join(there, 'angebot.md'))).toBe(true)
  expect(events.filter((e) => e.type === 'handoff.progress' && e.phase !== 'idle')).toEqual([])
}
const byCoordinator = async () => {
  const tool = coordinatorToolDefs(projectId, () => undefined).find((x) => x.name === 'handoff_start')!
  return (await tool.handler({ device: 'Mac mini', replace: ['x'], ask: true, confirm: true } as never, {})) as { content: { text: string }[]; isError?: boolean }
}
const settled = () => new Promise((r) => setTimeout(r, 400))

describe('Question before a handoff started without a window', () => {
  it('phone: card in the project chat, "Cancel" recommended; "Replace anyway" on the phone moves the project', async () => {
    // Older apps cannot confirm on the way: more arguments are dropped
    expect((await call('handoff.start', [projectId, 'mini', { ask: true, replace: ['x'] }])).status).toBe(200)
    untouched()
    const d = openCard()
    expect(d.options.map((o) => [o.label, !!o.recommended])).toEqual([[NO, true], [YES, false]])
    expect(d.question).toMatch(/Auf Mac mini gibt es Änderungen[\s\S]*angebot\.md/)
    expect(getRepo().listMessages(projectId, null, 50).some((m) => m.kind === 'decision_card' && m.meta.decisionId === d.id)).toBe(true)
    // The phone shows "Starting" after the call: this takes it away again
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'handoff.progress', projectId, phase: 'idle', percent: 100 }), 4000)

    expect((await call('decisions.answer', [d.id, label(d, YES)])).status).toBe(200)
    await vi.waitFor(() => expect(getRepo().getProject(projectId)!.lockedByDevice).toBe('Mac mini'), 10000)
    expect(existsSync(join(there, 'angebot.md'))).toBe(false)
    expect(existsSync(join(mini.dataDir, 'handoff', 'replaced', projectId, 'project', 'angebot.md'))).toBe(true)
  })

  it('coordinator: gets no yes and cannot give one itself, the card asks the user', async () => {
    const res = await byCoordinator()
    expect(res.content[0].text).toMatch(/Nothing has been moved yet/)
    untouched()
    // Asking again only replaces the card
    const first = openCard()
    await byCoordinator()
    expect(getRepo().getDecision(first.id)!.status).toBe('cancelled')
    // Neither relaxed permissions nor a program on this computer answers it
    recheckOpenPermissionCards()
    const d = openCard()
    expect((await call('decisions.answer', [d.id, label(d, YES)], SELF)).status).toBe(403)
    await settled()
    expect(openCard().id).toBe(d.id)
    untouched()
    await localHandler('decisions.answer')!(d.id, label(d, YES))
    await vi.waitFor(() => expect(getRepo().getProject(projectId)!.lockedByDevice).toBe('Mac mini'), 10000)
  })

  it('canceled, closed or answered in own words: nothing happens', async () => {
    for (const answer of [NO, `ja, ${YES}`, 'ok']) {
      await call('handoff.start', [projectId, 'mini'])
      const d = openCard()
      await call('decisions.answer', [d.id, answer === NO ? label(d, answer) : answer])
      await settled()
      expect(cards().some((x) => x.status === 'open')).toBe(false)
      untouched()
    }
    await call('handoff.start', [projectId, 'mini'])
    closeOpenQuestions(projectId)
    await settled()
    untouched()
  })

  it('more changed there before the answer: asks again and replaces nothing', async () => {
    await call('handoff.start', [projectId, 'mini'])
    const first = openCard()
    writeFileSync(join(there, 'neu.md'), 'inzwischen\n')
    await call('decisions.answer', [first.id, label(first, YES)])
    await vi.waitFor(() => expect(openCard().id).not.toBe(first.id), 10000)
    expect(openCard().question).toMatch(/neu\.md/)
    untouched()
  })

  it('changes there during the transfer: asks again instead of only failing', async () => {
    await call('handoff.start', [projectId, 'mini'])
    const first = openCard()
    const stop = addUiSink((e) => {
      if (e.type === 'handoff.progress' && e.phase === 'transferring') writeFileSync(join(there, 'neu.md'), 'mittendrin\n')
    })
    await call('decisions.answer', [first.id, label(first, YES)])
    await vi.waitFor(() => expect(openCard().question).toMatch(/neu\.md/), 10000)
    stop()
    expect(getRepo().getProject(projectId)!.lockedByDevice).toBeNull()
    expect(existsSync(join(there, 'angebot.md'))).toBe(true)
  })

  it('two starts at the same moment: only one runs', async () => {
    const start = localHandler('handoff.start')!
    const both = await Promise.allSettled([start(projectId, 'mini', { ask: true }), start(projectId, 'mini', { ask: true })])
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  })

  it('window: gets the changes back, no card; an open card does not move along', async () => {
    const start = localHandler('handoff.start')!
    await call('handoff.start', [projectId, 'mini'])
    const d = openCard()
    const changes = (await start(projectId, 'mini', { ask: true })) as { states: string[] }
    expect(openCard().id).toBe(d.id)
    untouched()
    expect(await start(projectId, 'mini', { ask: true, replace: changes.states })).toBeNull()
    expect(getRepo().getDecision(d.id)!.status).toBe('cancelled')
    expect(mini.repo.listDecisions(projectId, true)).toEqual([])
  })

  it('target unreachable after the yes: the chat says so', async () => {
    await call('handoff.start', [projectId, 'mini'])
    const d = openCard()
    await servers.shift()!.close()
    await call('decisions.answer', [d.id, label(d, YES)])
    await vi.waitFor(() => expect(getRepo().listMessages(projectId, null, 50).some((m) => m.kind === 'error' && /Wechsel hat nicht geklappt/.test(m.content))).toBe(true), 15000)
    expect(getCtx().repo.getProject(projectId)!.lockedByDevice).toBeNull()
  })
})

describe('Project with a scheduled task and changes at the target', () => {
  const MOVE = 'Mit umziehen'
  const LEAVE = 'Hier lassen'
  const runs: string[] = []
  let day = 0
  let state: 'ready' | 'outdated'

  /** The context is one per process: point it at the Mac mini for the time of a call */
  async function onMini<T>(fn: () => T | Promise<T>): Promise<T> {
    const cur = getCtx()
    const saved = { ...cur }
    Object.assign(cur, { repo: mini.repo, dataDir: mini.dataDir, deviceName: 'Mac mini' })
    try {
      return await fn()
    } finally {
      Object.assign(cur, saved)
    }
  }
  const change: Record<string, (...a: never[]) => unknown> = { 'hub.schedules.save': saveSchedule, 'hub.schedules.setEnabled': setScheduleEnabled, 'hub.schedules.delete': deleteSchedule }

  beforeEach(async () => {
    day = 0
    saveSchedule({ projectId, title: 'Bericht', frequency: 'daily', time: '08:00', weekdays: [], mode: 'coordinator', prompt: 'Stand?' })
    let seen = await onMini(scheduleHost)
    const reload = async () => !!(seen = await onMini(scheduleHost))
    state = 'ready'
    setPeers({
      schedules: () => [{ ...seen, id: 'mini', name: 'Mac mini', state }],
      reloadSchedules: reload,
      schedule: async (_id: string, channel: string, args: unknown[]) => {
        const r = await onMini(() => change[channel](...(args as never[])))
        await reload()
        return r
      },
      sync: () => undefined,
      keepSchedulesOf: () => undefined
    } as unknown as PeerHub)
    setDispatcherForTests({ sendChat: async () => void runs.push(getCtx().deviceName), sendToThread: async () => undefined, startThread: async () => { throw new Error('unexpected') } })
  })
  afterEach(() => {
    setPeers(null)
    setDispatcherForTests()
  })

  /** Which computers run the task when both pass eight o'clock on the next day */
  async function morning(): Promise<string[]> {
    const at = new Date()
    at.setDate(at.getDate() + ++day)
    at.setHours(8, 0, 20, 0)
    runs.length = 0
    await tickSchedules(at)
    await onMini(() => tickSchedules(at))
    return [...runs]
  }
  const answer = async (d: Decision, text: string) => void (await call('decisions.answer', [d.id, label(d, text)]))
  const next = async (before: Decision): Promise<Decision> => {
    await vi.waitFor(() => expect(openCard().id).not.toBe(before.id), 10000)
    return openCard()
  }
  const moved = () => vi.waitFor(() => expect(getRepo().getProject(projectId)!.lockedByDevice).toBe('Mac mini'), 10000)
  const starts = { phone: () => call('handoff.start', [projectId, 'mini']), coordinator: byCoordinator }

  for (const from of ['phone', 'coordinator'] as const) {
    it(`${from}: first the tasks, then the changes, and only then everything moves; it runs once`, async () => {
      await starts[from]()
      const tasks = openCard()
      expect(tasks.options.map((o) => o.label)).toEqual([MOVE, LEAVE, NO])
      untouched()
      await answer(tasks, MOVE)
      const changes = await next(tasks)
      expect(changes.question).toMatch(/angebot\.md/)
      untouched()
      expect(await morning()).toEqual(['MacBook'])
      await answer(changes, YES)
      await moved()
      await vi.waitFor(() => expect(listSchedules()).toEqual([]), 5000)
      expect(await morning()).toEqual(['Mac mini'])
    })

    it(`${from}: canceled at either question, nothing has moved`, async () => {
      for (const at of ['tasks', 'changes']) {
        await starts[from]()
        let d = openCard()
        if (at === 'changes') {
          await answer(d, MOVE)
          d = await next(d)
        }
        await answer(d, NO)
        await settled()
        expect(cards().some((x) => x.status === 'open')).toBe(false)
        untouched()
        expect(await onMini(() => listSchedules())).toEqual([])
        expect(await morning()).toEqual(['MacBook'])
      }
    })
  }

  it('left here: the task pauses, nobody runs it, and own words are no answer', async () => {
    await starts.phone()
    await call('decisions.answer', [openCard().id, 'ja, mit umziehen'])
    await settled()
    untouched()
    await starts.phone()
    const tasks = openCard()
    await answer(tasks, LEAVE)
    await answer(await next(tasks), YES)
    await moved()
    await settled()
    expect(listSchedules()).toHaveLength(1)
    expect(await onMini(() => listSchedules())).toEqual([])
    expect(await morning()).toEqual([])
  })

  it('more changed there after the answers: asks about that again, not about the tasks', async () => {
    await starts.phone()
    const tasks = openCard()
    await answer(tasks, MOVE)
    const first = await next(tasks)
    writeFileSync(join(there, 'neu.md'), 'inzwischen\n')
    await answer(first, YES)
    const second = await next(first)
    expect(second.question).toMatch(/neu\.md/)
    untouched()
    await answer(second, YES)
    await moved()
    await vi.waitFor(async () => expect(await morning()).toEqual(['Mac mini']), 5000)
  })

  it('window: the changes come back before anything moves, and the wish is kept', async () => {
    const start = localHandler('handoff.start')!
    const changes = (await start(projectId, 'mini', { ask: true, moveSchedules: true })) as { states: string[] }
    untouched()
    expect(await morning()).toEqual(['MacBook'])
    expect(await start(projectId, 'mini', { ask: true, moveSchedules: true, replace: changes.states })).toBeNull()
    expect(await morning()).toEqual(['Mac mini'])
  })

  it('the other computer can’t take tasks: only the changes are asked about, and the chat says that the task pauses', async () => {
    state = 'outdated'
    await starts.phone()
    await answer(openCard(), YES)
    await moved()
    await vi.waitFor(() => expect(getRepo().listMessages(projectId, null, 50).some((m) => /1 geplante Aufgabe konnte nicht mit umziehen/.test(m.content))).toBe(true), 5000)
    expect(await morning()).toEqual([])
  })

  it('target unreachable: says so right away instead of asking first', async () => {
    await servers.shift()!.close()
    expect((await starts.phone()).status).not.toBe(200)
    expect(cards()).toEqual([])
  })
})
