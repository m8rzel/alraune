// Projects of the user's other computers (handoff/peers.ts) against a real peer server with the real remote control bridge.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { createPeerPins, type SettingsStore } from '../src/main/handoff/peer-pins'
import { createScheduleCache } from '../src/main/handoff/peer-schedules'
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

const ARTIFACT_FILES: Record<string, [string, string]> = {
  '': ['text/html', '<p>page</p>'],
  '@v2/': ['application/pdf', '%PDF-1.4'],
  '@v3/': ['image/svg+xml', '<svg/>'],
  '@v4/design.json': ['application/json', JSON.stringify({ format: 'leitstand-design', title: 'Storyboard', boards: [{ id: 'seite-1', name: 'Seite 1', width: 1280, height: 860 }, { id: 'seite-2', name: 'Seite 2' }] })],
  '@v4/boards/seite-1.html': ['text/html', '<h1>Seite 1</h1>']
}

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
async function setup(over: Record<string, (...a: unknown[]) => unknown> = {}, login = 'test@example.com') {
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
    artifactFile: async (id, rel) => {
      const file = id === 'art_1' ? ARTIFACT_FILES[rel] : undefined
      return file ? { body: Buffer.from(file[1]), contentType: file[0], csp: "default-src 'self'" } : null
    }
  })
  const verifier = async () => ({ loginName: login, nodeId: 'n-mini', nodeName: 'mini' })
  const server: PeerServer = await startPeerServer({ host: '127.0.0.1', port: 0, repo: dev.repo, dataDir: dev.dataDir, home: dev.home, deviceName: 'MacBook', verifier, remote: bridge })
  cleanup.push(() => server.close(), () => bridge.close())

  const here = { projects: new Map<string, { lockedByDevice: string | null; pinned?: boolean; archived?: boolean }>(), threads: new Map<string, { lockedByDevice: string | null }>() }
  const seen: UiEvent[] = []
  // Settings of the Mac mini: they outlive the hub, like a restart
  const settings = new Map<string, unknown>()
  const store = { getSetting: (k: string, fallback: unknown) => settings.get(k) ?? fallback, setSetting: (k: string, v: unknown) => void settings.set(k, structuredClone(v)), deleteSetting: (k: string) => void settings.delete(k) } as SettingsStore
  const start = (): PeerHub => createPeerHub({
    pins: createPeerPins(store),
    schedules: createScheduleCache(store),
    pinOwn: (id) => here.projects.set(id, { ...here.projects.get(id)!, pinned: true }),
    localProject: (id) => here.projects.get(id) ?? null,
    localThread: (id) => here.threads.get(id) ?? null,
    emit: (e) => seen.push(e),
    url: () => `http://127.0.0.1:${server.port}`,
    retryMs: 50,
    offMs: 100,
    graceMs: 100
  })
  const hub = start()
  cleanup.push(() => hub.close())
  const device = { id: 'n-book', name: 'MacBook', isSelf: false, online: true, leitstandRunning: true, tailscaleIp: '127.0.0.1' } as Device
  const connect = async () => {
    hub.sync([device])
    await until(() => hub.projects().length)
  }
  return { hub, start, settings, dev, here, seen, calls, state, device, connect, server, root, emit: (e: UiEvent) => sinks.forEach((s) => s(e)) }
}

describe('projects of other computers (peers.ts)', () => {
  it('lists what runs over there, without archived projects and locked copies', async () => {
    const x = await setup()
    x.here.projects.set('p-both', { lockedByDevice: null })
    await x.connect()
    // Projects and chats load side by side, reported once both are there
    await until(() => x.seen.some((e) => e.type === 'peers.updated'))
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

  it('shows designs, PDFs and images from there read-only, editing stays over there', async () => {
    const x = await setup()
    await x.connect()
    await x.hub.route('threads.get', ['t-book']) // the artifact is known from a message
    const design = (await x.hub.route('hub.design.get', ['art_1', 4])) as { title: string; version: number; current: boolean; manifest: { boards: { id: string }[] } }
    expect(design).toMatchObject({ title: 'Storyboard', version: 4, current: false })
    expect(design.manifest.boards.map((b) => b.id)).toEqual(['seite-1', 'seite-2'])
    expect(await x.hub.route('hub.design.boardHtml', ['art_1', 'seite-1', 4])).toBe('<h1>Seite 1</h1>')
    await expect(x.hub.route('hub.design.boardHtml', ['art_1', '../design', 4])).rejects.toThrow()
    expect(await x.hub.route('hub.design.get', ['art_1', 2])).toBeNull()
    expect(Buffer.from((await x.hub.route('hub.artifacts.pdfData', ['art_1', 2])) as Uint8Array).toString()).toBe('%PDF-1.4')
    await expect(x.hub.route('hub.artifacts.pdfData', ['art_1', 3])).rejects.toThrow()
    expect(await x.hub.route('hub.artifacts.versionPreview', ['art_1', 3])).toEqual({ kind: 'image', dataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` })
    await expect(x.hub.route('hub.design.change', ['art_1', {}])).rejects.toThrow(/MacBook/)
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

describe('pinning projects of other computers here', () => {
  const pinned = (hub: PeerHub) => hub.projects().filter((p) => p.pinned).map((p) => [p.id, p.device.name, !!p.device.offline])
  const inRepo = (x: Awaited<ReturnType<typeof setup>>, id: string) => x.dev.repo.createProject({ id, name: id, path: x.root })

  it('counts only the pin of this computer and changes nothing over there', async () => {
    const x = await setup()
    x.state.projects = [project('p-book', 'Shop'), project('p-there', 'Pinned there', { pinned: true })]
    await x.connect()
    expect(pinned(x.hub)).toEqual([])
    const before = x.calls.length
    x.hub.pin('p-book', true)
    expect(pinned(x.hub)).toEqual([['p-book', 'MacBook', false]])
    expect(x.hub.projects()).toHaveLength(2)
    expect(x.calls.slice(before).filter((c) => !['projects.list', 'projects.icons', 'threads.list'].includes(c.channel))).toEqual([])
    x.hub.pin('p-book', false)
    expect(pinned(x.hub)).toEqual([])
    expect(x.settings.get('peers.pins')).toEqual({})
    expect(() => x.hub.pin('p-unknown', true)).toThrow()
  })

  it('stays with name and logo while the other computer is gone, also after a restart', async () => {
    const x = await setup()
    await x.connect()
    x.hub.pin('p-book', true)
    x.state.on = false
    x.emit({ type: 'projects.changed' })
    await until(() => pinned(x.hub)[0]?.[2])
    // Only the pinned one, once
    expect(x.hub.projects().map((p) => [p.id, p.name])).toEqual([['p-book', 'Shop']])
    x.hub.close()
    const again = x.start()
    cleanup.push(() => again.close())
    expect(pinned(again)).toEqual([['p-book', 'MacBook', true]])
    expect(again.icons()).toEqual({ 'p-book': 'data:image/png;base64,AA' })
    await expect(again.route('threads.list', ['p-book'])).rejects.toThrow('MacBook')
    x.state.on = true
    again.sync([x.device])
    await until(() => pinned(again)[0]?.[2] === false)
    expect(again.projects().filter((p) => p.id === 'p-book')).toHaveLength(1)
  })

  it('disappears when the project is deleted there, hides while it is archived', async () => {
    const x = await setup()
    inRepo(x, 'p-book')
    await x.connect()
    x.hub.pin('p-book', true)
    const list = x.state.projects
    x.state.projects = list.filter((p) => p.id !== 'p-book')
    x.emit({ type: 'projects.changed' })
    await until(() => !x.hub.projects().some((p) => p.id === 'p-book'))
    expect(Object.keys(x.settings.get('peers.pins') as object)).toEqual(['p-book'])
    x.state.projects = list
    x.emit({ type: 'projects.changed' })
    await until(() => pinned(x.hub).length)
    x.dev.repo.db.prepare('DELETE FROM projects WHERE id = ?').run('p-book')
    x.state.projects = list.filter((p) => p.id !== 'p-book')
    x.emit({ type: 'projects.changed' })
    await until(() => Object.keys(x.settings.get('peers.pins') as object).length === 0)
    expect(pinned(x.hub)).toEqual([])
    expect(x.settings.has('peers.pinIcon.p-book')).toBe(false)
  })

  it('does not bring back a pin removed while asking about another one', async () => {
    const x = await setup()
    inRepo(x, 'p-book')
    await x.connect()
    x.hub.pin('p-book', true)
    x.hub.pin('p-both', true)
    x.state.projects = x.state.projects.filter((p) => p.id !== 'p-book')
    const getProject = x.dev.repo.getProject.bind(x.dev.repo)
    // The question about p-book arrives over there: at this moment p-both is unpinned here
    x.dev.repo.getProject = (id) => (x.hub.pin('p-both', false), getProject(id))
    x.emit({ type: 'projects.changed' })
    await until(() => !x.hub.projects().some((p) => p.id === 'p-book') && !(x.settings.get('peers.pins') as Record<string, unknown>)['p-both'])
    await new Promise((r) => setTimeout(r, 200))
    expect(Object.keys(x.settings.get('peers.pins') as object)).toEqual(['p-book'])
  })

  it('keeps the logo when the images could not be loaded after a restart', async () => {
    let broken = false
    const x = await setup({
      'projects.icons': () => {
        if (broken) throw new Error('broken')
        return { 'p-book': 'data:image/png;base64,AA' }
      }
    })
    await x.connect()
    x.hub.pin('p-book', true)
    x.hub.close()
    broken = true
    const again = x.start()
    cleanup.push(() => again.close())
    again.sync([x.device])
    await until(() => pinned(again)[0]?.[2] === false)
    await new Promise((r) => setTimeout(r, 100))
    expect(x.settings.get('peers.pinIcon.p-book')).toBe('data:image/png;base64,AA')
    expect(again.icons()['p-book']).toBe('data:image/png;base64,AA')
  })

  it('is online again after a gap in which nothing happened over there', async () => {
    const x = await setup()
    await x.connect()
    x.hub.pin('p-book', true)
    x.state.on = false
    x.emit({ type: 'harness.updated' } as UiEvent)
    await until(() => pinned(x.hub)[0]?.[2])
    x.state.on = true
    await until(() => pinned(x.hub)[0]?.[2] === false)
  })

  it('names the next computer when the project has moved on there', async () => {
    const x = await setup()
    inRepo(x, 'p-book')
    x.dev.repo.updateProject('p-book', { lockedByDevice: 'Studio' })
    await x.connect()
    x.hub.pin('p-book', true)
    x.state.projects = [project('p-both', 'Both')]
    x.emit({ type: 'projects.changed' })
    await until(() => pinned(x.hub)[0]?.[1] === 'Studio')
    expect(pinned(x.hub)).toEqual([['p-book', 'Studio', true]])
  })

  it('hands its pin over to the own row once the project is here', async () => {
    const x = await setup()
    await x.connect()
    x.hub.pin('p-book', true)
    x.here.projects.set('p-book', { lockedByDevice: null, pinned: false })
    expect(x.hub.projects().map((p) => p.id)).toEqual(['p-both'])
    expect(x.here.projects.get('p-book')?.pinned).toBe(true)
    expect(x.settings.get('peers.pins')).toEqual({})
  })

  it('goes by the own row for a project handed off from here', async () => {
    const x = await setup()
    x.here.projects.set('p-both', { lockedByDevice: 'MacBook', pinned: true })
    await x.connect()
    expect(pinned(x.hub)).toEqual([['p-both', 'MacBook', false]])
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

  describe('scheduled tasks', () => {
    const host = (title: string) => ({ timeZone: 'Europe/London', projects: [{ id: 'p-book', name: 'Shop' }], tasks: [{ id: 'sch_1', projectId: 'p-book', title }] })

    it('shows those over there, follows changes and sends changes there', async () => {
      let title = 'Bericht'
      const x = await setup({ 'hub.schedules.host': () => host(title), 'hub.schedules.setEnabled': () => ((title = 'Pausiert'), { id: 'sch_1' }) })
      await x.connect()
      await until(() => x.hub.schedules()[0]?.state === 'ready')
      expect(x.hub.schedules()).toMatchObject([{ id: 'n-book', name: 'MacBook', timeZone: 'Europe/London', tasks: [{ title: 'Bericht' }] }])
      title = 'Neu'
      x.emit({ type: 'schedules.updated', projectId: 'p-book' })
      await until(() => x.hub.schedules()[0].tasks[0].title === 'Neu')
      await x.hub.schedule('n-book', 'hub.schedules.setEnabled', ['sch_1', false])
      expect(x.calls.some((c) => c.channel === 'hub.schedules.setEnabled' && c.args[1] === false)).toBe(true)
      // The list is up to date as soon as the change is through
      expect(x.hub.schedules()[0].tasks[0].title).toBe('Pausiert')
    })

    it('keeps the last known state over a restart while the computer is off', async () => {
      const x = await setup({ 'hub.schedules.host': () => host('Bericht') })
      await x.connect()
      await until(() => x.hub.schedules()[0]?.state === 'ready')
      await x.server.close()
      await until(() => x.hub.schedules()[0].state === 'offline')
      await expect(x.hub.schedule('n-book', 'hub.schedules.delete', ['sch_1'])).rejects.toThrow('MacBook')
      x.hub.close()
      const again = x.start()
      cleanup.push(() => again.close())
      expect(again.schedules()).toMatchObject([{ id: 'n-book', name: 'MacBook', state: 'offline', tasks: [{ title: 'Bericht' }] }])
    })

    it('a computer that left the tailnet goes, an unreachable one stays', async () => {
      const x = await setup({ 'hub.schedules.host': () => host('Bericht') })
      await x.connect()
      await until(() => x.hub.schedules()[0]?.state === 'ready')
      x.hub.close()
      const again = x.start()
      cleanup.push(() => again.close())
      again.keepSchedulesOf(['n-book', 'n-other'])
      expect(again.schedules()).toHaveLength(1)
      again.keepSchedulesOf(['n-other'])
      expect(again.schedules()).toEqual([])
    })

    it('an older version there: says update, projects and chats still show', async () => {
      const x = await setup({ 'hub.schedules.host': () => { throw Object.assign(new Error('Not allowed'), { status: 403 }) } })
      await x.connect()
      await until(() => x.hub.schedules()[0]?.state === 'outdated')
      expect(x.hub.projects().length).toBeGreaterThan(0)
      await expect(x.hub.schedule('n-book', 'hub.schedules.save', [{}])).rejects.toThrow(/aktualisieren|update/)
    })

    it('turned off over there: no change possible, last known state stays', async () => {
      const x = await setup({ 'hub.schedules.host': () => host('Bericht') })
      await x.connect()
      await until(() => x.hub.schedules()[0]?.state === 'ready')
      x.state.on = false
      x.emit({ type: 'projects.changed' })
      await until(() => x.hub.schedules()[0].state === 'off')
      expect(x.hub.schedules()[0].tasks).toHaveLength(1)
      await expect(x.hub.schedule('n-book', 'hub.schedules.delete', ['sch_1'])).rejects.toThrow()
      expect(x.calls.some((c) => c.channel === 'hub.schedules.delete')).toBe(false)
    })
  })
})

describe('accounts of the other computer', () => {
  /** The MacBook with two accounts for Claude Code, as its own handlers would answer */
  const withAccounts = () => {
    const pins: Record<string, string> = {}
    const chosen: Record<string, string> = {}
    return {
      pins,
      chosen,
      handlers: {
        'harness.list': () => [{ id: 'claude-code', accounts: [{ id: 'main', status: 'connected' }, { id: 'work', status: 'connected' }, { id: 'old', status: 'not_logged_in' }] }],
        'accounts.project': () => ({ ...pins }),
        'accounts.setProject': (_p: unknown, h: unknown, id: unknown) => void (id === null ? delete pins[h as string] : (pins[h as string] = id as string)),
        'accounts.setThread': (id: unknown, _h: unknown, account: unknown) => void (chosen[id as string] = account as string)
      }
    }
  }

  it('lists them all, switches over there and goes back to the default', async () => {
    const a = withAccounts()
    const x = await setup(a.handlers)
    await x.connect()
    const [info] = (await x.hub.route('harness.list', ['p-book'])) as { accounts: { id: string }[] }[]
    expect(info.accounts.map((y) => y.id)).toEqual(['main', 'work', 'old'])
    await x.hub.route('accounts.setProject', ['p-book', 'claude-code', 'work'])
    expect(await x.hub.route('accounts.project', ['p-book'])).toEqual({ 'claude-code': 'work' })
    await x.hub.route('accounts.setProject', ['p-book', 'claude-code', null])
    expect(a.pins).toEqual({})
    await x.hub.route('threads.list', ['p-book'])
    await x.hub.route('accounts.setThread', ['t-book', 'claude-code', 'work'])
    expect(a.chosen).toEqual({ 't-book': 'work' })
    // A project of this computer stays here
    expect(x.hub.route('accounts.setProject', ['p-mine', 'claude-code', 'work'])).toBeNull()
  })

  it('signing in, adding and the default of that computer stay over there', async () => {
    const x = await setup({ ...withAccounts().handlers, 'accounts.login': () => undefined, 'accounts.add': () => undefined, 'accounts.setDefault': () => undefined })
    await x.connect()
    for (const channel of ['accounts.login', 'accounts.add', 'accounts.setDefault', 'accounts.remove']) {
      const res = await fetch(`http://127.0.0.1:${x.server.port}/leitstand/remote/call`, { method: 'POST', headers: { 'x-leitstand': '1', 'content-type': 'application/json' }, body: JSON.stringify({ channel, args: ['claude-code', 'old'] }) })
      expect(res.status).toBe(403)
    }
    expect(x.calls.some((c) => /^accounts\.(login|add|setDefault|remove)$/.test(c.channel))).toBe(false)
  })

  it('unreachable: says so and changes nothing', async () => {
    const a = withAccounts()
    const x = await setup(a.handlers)
    await x.connect()
    await x.server.close()
    await expect(x.hub.route('accounts.setProject', ['p-book', 'claude-code', 'work'])).rejects.toThrow('MacBook ist gerade nicht erreichbar')
    await until(() => (x.hub.sync([{ ...x.device, online: false }]), !x.hub.projects().length))
    await expect(x.hub.route('accounts.setProject', ['p-book', 'claude-code', 'work'])).rejects.toThrow('MacBook ist gerade nicht erreichbar')
    expect(a.pins).toEqual({})
  })

  it('an older version there: says that it has to be updated', async () => {
    const a = withAccounts()
    const x = await setup(a.handlers)
    await x.connect()
    const real = globalThis.fetch
    cleanup.push(() => void (globalThis.fetch = real))
    // It answers calls it doesn't know with 403
    globalThis.fetch = (async (url: string, init?: RequestInit) => (String(init?.body ?? '').includes('accounts.setProject') ? new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403 }) : real(url, init))) as typeof fetch
    await expect(x.hub.route('accounts.setProject', ['p-book', 'claude-code', 'work'])).rejects.toThrow(/auf MacBook ist dafür zu alt/)
    expect(a.pins).toEqual({})
  })

  it('devices with a Tailscale tag may not switch: the login says nothing about whose they are', async () => {
    const a = withAccounts()
    const x = await setup(a.handlers, 'tagged-devices')
    await x.connect()
    await x.hub.route('threads.list', ['p-book'])
    await expect(x.hub.route('accounts.setProject', ['p-book', 'claude-code', 'work'])).rejects.toThrow(/Tag/)
    await expect(x.hub.route('accounts.setThread', ['t-book', 'claude-code', 'work'])).rejects.toThrow(/Tag/)
    expect([a.pins, a.chosen]).toEqual([{}, {}])
  })
})
