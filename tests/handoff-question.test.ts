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
