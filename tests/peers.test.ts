// Projects of the user's other computers (handoff/peers.ts) against a real peer server with the real remote control bridge.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { createPeerHub, type PeerHub } from '../src/main/handoff/peers'
import { createRemoteBridge, sanitizeArgs, type RemoteBridge, type RemoteStatus } from '../src/main/handoff/remote'
import { NOT_THERE } from '../src/main/ipc/handle'
import { peerInboxId } from '../src/shared/api/peers'
import { INBOX_PROJECT_ID, type Device, type Message, type Project, type Thread, type UiEvent } from '../src/shared/types'
import { makeDevice, tempRoot } from './handoff-fixture'

const status: RemoteStatus = { deviceName: 'MacBook', appVersion: '0.1.0', platform: 'darwin', cpuPercent: 1, memUsedGb: 1, memTotalGb: 8, runningThreads: 0, activeThreads: [], harnessSwitch: true }
const INBOX = peerInboxId('n-book')

const project = (id: string, name: string, more: Partial<Project> = {}): Project => ({ id, name, lockedByDevice: null, archived: false, updatedAt: '2026-01-01T00:00:00Z', ...more }) as Project
const thread = (id: string, projectId: string): Thread => ({ id, projectId, title: id, lockedByDevice: null, updatedAt: '2026-01-01T00:00:00Z' }) as Thread
const message = (id: string, projectId: string, threadId: string | null, more: Partial<Message> = {}): Message =>
  ({ id, projectId, threadId, role: 'assistant', kind: 'text', content: 'Hi', meta: {}, createdAt: '2026-01-01T00:00:00Z', ...more }) as Message

const cleanup: (() => unknown)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})

async function until(what: () => unknown, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!what()) {
    if (Date.now() > end) throw new Error('waited in vain: ' + what.toString())
    await new Promise((r) => setTimeout(r, 15))
  }
}

/** The MacBook with its handlers, and a hub as it runs on the Mac mini */
async function setup(over: Record<string, (...a: unknown[]) => unknown> = {}) {
  const root = tempRoot()
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const dev = makeDevice(root, 'macbook')
  const calls: { channel: string; args: unknown[] }[] = []
  const state = { on: true, projects: [project('p-book', 'Shop'), project('p-both', 'Both'), project('p-old', 'Old', { archived: true }), project('p-gone', 'Gone', { lockedByDevice: 'Mac mini' })] }
  const handlers: Record<string, (...a: unknown[]) => unknown> = {
    'projects.list': () => state.projects,
    'projects.icons': () => ({ 'p-book': 'data:image/png;base64,AA', 'p-both': 'data:image/png;base64,BB' }),
    'threads.list': (pid) => (pid === INBOX_PROJECT_ID ? [thread('t-loose', INBOX_PROJECT_ID)] : [thread('t-book', String(pid))]),
    'threads.get': (id) => id === 't-none' ? null : ({
      thread: thread(String(id), id === 't-loose' ? INBOX_PROJECT_ID : 'p-book'),
      messages: [message('m1', id === 't-loose' ? INBOX_PROJECT_ID : 'p-book', String(id), { meta: { files: [{ path: join(root, 'clip.mp4') }], artifactId: 'art_1' } as never })],
      decisions: []
    }),
    'threads.send': () => undefined,
    'chat.send': () => undefined,
    'messages.delete': () => undefined,
    'harness.list': () => [{ id: 'codex' }],
    'files.info': (paths) => (paths as string[]).map((path) => ({ path, exists: true })),
    ...over
  }
  const sinks = new Set<(e: UiEvent) => void>()
  const bridge: RemoteBridge = createRemoteBridge({
    handler: (ch) => {
      const fn = handlers[ch]
      return fn ? (...args: unknown[]) => (calls.push({ channel: ch, args }), fn(...args)) : null
    },
    subscribe: (s) => (sinks.add(s), () => sinks.delete(s)),
    status: () => status,
    enabled: () => state.on,
    artifactFile: async (id, rel) => (id === 'art_1' && rel === '' ? { body: Buffer.from('<p>page</p>'), contentType: 'text/html', csp: "default-src 'self'" } : null)
  })
  const verifier = async () => ({ loginName: 'test@example.com', nodeId: 'n-mini', nodeName: 'mini' })
  const server: PeerServer = await startPeerServer({ host: '127.0.0.1', port: 0, repo: dev.repo, dataDir: dev.dataDir, home: dev.home, deviceName: 'MacBook', verifier, remote: bridge })
  cleanup.push(() => server.close(), () => bridge.close())

  const here = { projects: new Map<string, { lockedByDevice: string | null }>(), threads: new Map<string, { lockedByDevice: string | null }>() }
  const seen: UiEvent[] = []
  const hub: PeerHub = createPeerHub({
    localProject: (id) => here.projects.get(id) ?? null,
    localThread: (id) => here.threads.get(id) ?? null,
    emit: (e) => seen.push(e),
    url: () => `http://127.0.0.1:${server.port}`,
    retryMs: 50,
    offMs: 100,
    graceMs: 100
  })
  cleanup.push(() => hub.close())
  const device = { id: 'n-book', name: 'MacBook', isSelf: false, online: true, leitstandRunning: true, tailscaleIp: '127.0.0.1' } as Device
  const connect = async () => {
    hub.sync([device])
    await until(() => hub.projects().length)
  }
  return { hub, here, seen, calls, state, device, connect, server, root, emit: (e: UiEvent) => sinks.forEach((s) => s(e)) }
}

describe('projects of other computers (peers.ts)', () => {
  it('lists what runs over there, without archived projects and locked copies', async () => {
    const x = await setup()
    x.here.projects.set('p-both', { lockedByDevice: null })
    await x.connect()
    expect(x.hub.projects().map((p) => [p.id, p.device.name])).toEqual([['p-book', 'MacBook']])
    expect(x.hub.icons()).toEqual({ 'p-book': 'data:image/png;base64,AA' })
    expect(x.hub.chats().map((c) => [c.id, c.projectId, c.device.id])).toEqual([['t-loose', INBOX, 'n-book']])
    expect(x.seen).toContainEqual({ type: 'peers.updated' })
  })

  it('shows a project handed off from here as it runs over there, but never one active here', async () => {
    const x = await setup()
    x.here.projects.set('p-both', { lockedByDevice: 'MacBook' })
    await x.connect()
    expect(x.hub.projects().map((p) => p.id)).toEqual(['p-book', 'p-both'])
    expect(await x.hub.route('threads.list', ['p-both'])).toHaveLength(1)
    // Taken back: from now on this computer answers again
    x.here.projects.set('p-both', { lockedByDevice: null })
    expect(x.hub.route('threads.list', ['p-both'])).toBeNull()
  })

  it('sends calls about its projects there and leaves everything else alone', async () => {
    const x = await setup()
    await x.connect()
    expect(x.hub.route('threads.list', ['p-mine'])).toBeNull()
    expect(x.hub.route('threads.list', [INBOX_PROJECT_ID])).toBeNull()
    expect(x.hub.route('projects.list', [])).toBeNull()
    expect(x.hub.route('harness.list', [])).toBeNull()
    expect(await x.hub.route('harness.list', ['p-book'])).toEqual([{ id: 'codex' }])
    await x.hub.route('chat.send', ['p-book', 'Hello'])
    expect(x.calls.at(-1)).toEqual({ channel: 'chat.send', args: ['p-book', 'Hello'] })
    // The thread is known from the list, its message from the answer
    await x.hub.route('threads.list', ['p-book'])
    await x.hub.route('threads.get', ['t-book'])
    await x.hub.route('threads.send', ['t-book', 'Go on'])
    expect(x.calls.at(-1)).toEqual({ channel: 'threads.send', args: ['t-book', 'Go on'] })
  })

  it('finds a thread opened before its list has arrived', async () => {
    const x = await setup()
    await x.connect()
    const d = (await x.hub.route('threads.get', ['t-book'])) as { thread: Thread }
    expect(d.thread.projectId).toBe('p-book')
    expect(await x.hub.route('threads.costs', ['t-none'])).toBe(NOT_THERE)
  })

  it('keeps its chats without a project apart from the own ones', async () => {
    const x = await setup()
    await x.connect()
    const d = (await x.hub.route('threads.get', ['t-loose'])) as { thread: Thread; messages: Message[] }
    expect(d.thread.projectId).toBe(INBOX)
    expect(d.messages[0].projectId).toBe(INBOX)
    await x.hub.route('threads.list', [INBOX])
    expect(x.calls.at(-1)).toEqual({ channel: 'threads.list', args: [INBOX_PROJECT_ID] })
  })

  it('refuses what only works over there instead of touching something here', async () => {
    const x = await setup()
    await x.connect()
    await x.hub.route('threads.list', ['p-book'])
    await expect(x.hub.route('threads.delete', ['t-book'])).rejects.toThrow('MacBook')
    await expect(x.hub.route('pty.open', ['t-book'])).rejects.toThrow('MacBook')
    await expect(x.hub.route('threads.send', ['t-book', 'x', { harness: 'codex' }])).rejects.toThrow('MacBook')
    expect(await x.hub.route('threads.prewarm', ['t-book'])).toBeNull()
    expect(x.calls.some((c) => c.channel === 'threads.delete' || c.channel === 'pty.open')).toBe(false)
  })

  it('passes on live events of its projects, not of those active here', async () => {
    const x = await setup()
    x.here.projects.set('p-both', { lockedByDevice: null })
    await x.connect()
    await new Promise((r) => setTimeout(r, 60))
    x.seen.length = 0
    x.emit({ type: 'thread.updated', projectId: 'p-both', threadId: 't-x' })
    x.emit({ type: 'thread.updated', projectId: INBOX_PROJECT_ID, threadId: 't-loose' })
    x.emit({ type: 'message.created', projectId: 'p-book', threadId: null, message: message('m9', 'p-book', null) })
    await until(() => x.seen.some((e) => e.type === 'message.created'))
    expect(x.seen).toContainEqual({ type: 'thread.updated', projectId: INBOX, threadId: 't-loose' })
    expect(x.seen.some((e) => 'projectId' in e && e.projectId === 'p-both')).toBe(false)
    // A message heard live belongs there as well
    await x.hub.route('messages.delete', ['m9'])
    expect(x.calls.at(-1)?.channel).toBe('messages.delete')
    // New project over there
    x.state.projects.push(project('p-new', 'New'))
    x.emit({ type: 'projects.changed' })
    await until(() => x.hub.projects().some((p) => p.id === 'p-new'))
  })

  it('asks there for files only while a chat from there is open', async () => {
    const x = await setup()
    await x.connect()
    const path = join(x.root, 'clip.mp4')
    writeFileSync(path, 'video')
    expect(x.hub.route('files.info', [[path], null])).toBeNull()
    await x.hub.route('threads.get', ['t-loose'])
    expect(await x.hub.route('files.info', [[path], null])).toEqual([{ path, exists: true }])
    // Own chat with the same path
    x.here.threads.set('t-mine', { lockedByDevice: null })
    expect(x.hub.route('threads.get', ['t-mine'])).toBeNull()
    expect(x.hub.route('files.info', [[path], null])).toBeNull()
    expect(x.hub.media(path, null)).toBeNull()
  })

  it('delivers artifacts from there', async () => {
    const x = await setup()
    await x.connect()
    expect(x.hub.artifact('art_1', '')).toBeNull()
    await x.hub.route('threads.get', ['t-book'])
    expect(await (await x.hub.artifact('art_1', '')!).text()).toBe('<p>page</p>')
    expect(await x.hub.route('artifacts.url', ['art_1'])).toBe('leitstand-artifact://art_1/')
  })

  it('uploads an attachment in pieces', async () => {
    const parts: string[] = []
    const x = await setup({
      'attachments.dataStart': () => ({ id: 'up1' }),
      'attachments.dataAppend': (_id, chunk) => (parts.push(Buffer.from(chunk as Uint8Array).toString()), true),
      'attachments.dataFinish': () => ({ source: '', name: 'note.txt', path: '/there/note.txt' })
    })
    await x.connect()
    const file = join(x.root, 'note.txt')
    writeFileSync(file, 'a'.repeat(200_000))
    const r = (await x.hub.route('attachments.import', [[file], 'p-book'])) as { path: string; source: string }[]
    expect(r[0]).toMatchObject({ path: '/there/note.txt', source: file })
    expect(parts.length).toBe(2)
    expect(parts.join('').length).toBe(200_000)
  })

  it('lets go when remote control is turned off there and says so on calls', async () => {
    const x = await setup()
    await x.connect()
    x.state.on = false
    x.emit({ type: 'projects.changed' })
    await until(() => !x.hub.projects().length)
    expect(x.hub.chats()).toEqual([])
    x.state.on = true
    await until(() => x.hub.projects().length)
    await x.server.close()
    await until(() => (x.hub.sync([{ ...x.device, online: false }]), !x.hub.projects().length))
    await expect(x.hub.route('threads.list', ['p-book'])).rejects.toThrow('MacBook')
  })
})

describe('arguments from other computers (remote.ts)', () => {
  it('checks and trims them', () => {
    expect(sanitizeArgs('coordinator.set', ['p1', { harness: 'codex', model: 'gpt-5', effort: null, cwd: '/etc' }])).toEqual(['p1', { harness: 'codex', model: 'gpt-5', effort: null }])
    expect(() => sanitizeArgs('coordinator.set', ['p1', { harness: 'rm' }])).toThrow()
    expect(sanitizeArgs('threads.merge', ['t1', 'squash', 'Fix'])).toEqual(['t1', 'squash', 'Fix'])
    expect(() => sanitizeArgs('threads.merge', ['t1', 'force'])).toThrow()
    expect(() => sanitizeArgs('threads.setStatus', ['t1', 'hacked'])).toThrow()
    expect(() => sanitizeArgs('threads.setReminder', ['t1', 'soon'])).toThrow()
    expect(sanitizeArgs('memory.save', ['d1', ''])).toEqual(['d1', ''])
    expect(() => sanitizeArgs('files.info', ['/etc/passwd'])).toThrow()
  })
})
