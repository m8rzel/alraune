// Remote control of the iPhone app: channel whitelist, argument check, long poll and hooking into the peer server.
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { ATTACHMENT_CHUNK_BYTES, createRemoteBridge, sanitizeArgs, type RemoteBridge, type RemoteStatus } from '../src/main/handoff/remote'
import { RUNA_INTERVALS, RUNA_RIGHTS, RUNA_ROLES, RUNA_TONES } from '../src/shared/api/runa'
import type { SimInput, SimRemoteState } from '../src/shared/api/simulator'
import type { PictureSink, SimulatorRemote } from '../src/main/simulator/remote'
import type { PeerVerifier } from '../src/main/handoff/types'
import { INBOX_NAME, INBOX_PROJECT_ID, THREAD_STATUS_LABELS, type HarnessId, type ThreadStatus, type UiEvent } from '../src/shared/types'
import { DEFAULT_PEER_PORT } from '../src/main/handoff/types'
import type { RemoteChannel } from '../src/main/handoff/remote'
import * as mobile from '../mobile/src/api/contract'
import { ATTACHMENTS_HEADER } from '../src/shared/attachments'
import type { PermissionLevel, SensitiveId } from '../src/shared/api/phase2'
import { makeDevice, tempRoot } from './handoff-fixture'

const status: RemoteStatus = { deviceName: 'Mac mini', appVersion: '0.1.0', platform: 'darwin', cpuPercent: 12, memUsedGb: 8, memTotalGb: 32, runningThreads: 0, activeThreads: [], harnessSwitch: true }

const who = { loginName: 'test@example.com', nodeId: 'n1', nodeName: 'iphone' }

function setup(
  handlers: Record<string, (...a: unknown[]) => unknown> = {},
  bufferSize?: number,
  enabled?: () => boolean,
  artifactFile?: (id: string, rel: string) => Promise<{ body: Buffer; contentType: string; csp: string } | null>
) {
  const audited: string[] = []
  const sinks = new Set<(e: UiEvent) => void>()
  const calls: { channel: string; args: unknown[] }[] = []
  const bridge = createRemoteBridge({
    handler: (ch) => {
      const fn = handlers[ch]
      return fn
        ? (...args: unknown[]) => {
            calls.push({ channel: ch, args })
            return fn(...args)
          }
        : null
    },
    subscribe: (s) => {
      sinks.add(s)
      return () => sinks.delete(s)
    },
    status: () => status,
    audit: (channel, w) => audited.push(`${channel}@${w.nodeName}`),
    enabled,
    bufferSize,
    artifactFile
  })
  const emit = (e: UiEvent) => sinks.forEach((s) => s(e))
  const call = (channel: string, args: unknown[] = []) => bridge.handle('POST', '/leitstand/remote/call', new URLSearchParams(), async () => ({ channel, args }), who)
  const poll = (after: number, wait = 0, boot?: string) =>
    bridge.handle('GET', '/leitstand/remote/events', new URLSearchParams({ after: String(after), wait: String(wait), ...(boot ? { boot } : {}) }), async () => ({}), who)
  return { bridge, emit, call, poll, calls, sinks, audited }
}

const bridges: RemoteBridge[] = []
const servers: PeerServer[] = []
const roots: string[] = []
afterEach(async () => {
  while (bridges.length) bridges.pop()!.close()
  while (servers.length) await servers.pop()!.close()
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('remote control (remote.ts)', () => {
  it('only calls approved channels', async () => {
    const t = setup({ 'projects.list': () => [{ id: 'p1' }], 'pty.open': () => 'nie' })
    bridges.push(t.bridge)
    expect(await t.call('projects.list')).toEqual({ status: 200, body: { result: [{ id: 'p1' }] } })
    const denied = await t.call('pty.open', ['t1'])
    expect(denied.status).toBe(403)
    expect(t.calls.map((c) => c.channel)).toEqual(['projects.list'])
  })

  it('returns remote.status without an IPC handler', async () => {
    const t = setup()
    bridges.push(t.bridge)
    expect(await t.call('remote.status')).toEqual({ status: 200, body: { result: status } })
  })

  it('reports 503 when an allowed channel is not registered yet', async () => {
    const t = setup()
    bridges.push(t.bridge)
    expect((await t.call('threads.list', ['p1'])).status).toBe(503)
  })

  it('trims arguments to what the app may set', () => {
    expect(sanitizeArgs('threads.send', ['t1', 'Hallo', { harness: 'codex', switchMode: 'rule' }])).toEqual(['t1', 'Hallo', { harness: 'codex', switchMode: 'rule' }])
    expect(sanitizeArgs('threads.send', ['t1', 'Hallo', { harness: 'codex', accountId: 'a1', from: 'coordinator' }])).toEqual(['t1', 'Hallo', { harness: 'codex', switchMode: 'once' }])
    expect(sanitizeArgs('threads.send', ['t1', 'Hallo', { accountId: 'a1' }])).toEqual(['t1', 'Hallo'])
    expect(() => sanitizeArgs('threads.send', ['t1', 'Hallo', { harness: 'bash' }])).toThrow()
    expect(() => sanitizeArgs('threads.send', ['t1', 'Hallo', { harness: 'codex', switchMode: 'always' }])).toThrow()
    expect(sanitizeArgs('handoff.start', ['p1', 'd1', { threadIds: ['x'] }])).toEqual(['p1', 'd1'])
    expect(sanitizeArgs('threads.start', [{ projectId: 'p1', title: 'T', prompt: 'Mach was', harness: 'codex', fromDraft: true, worktreePath: '/etc' }])).toEqual([
      { projectId: 'p1', title: 'T', prompt: 'Mach was', harness: 'codex' }
    ])
    expect(sanitizeArgs('projects.folders', [])).toEqual([null])
    expect(sanitizeArgs('projects.addFolder', [{ path: '/a', name: 'A', id: 'x', instructions: 'y' }])).toEqual([{ path: '/a', name: 'A' }])
    expect(() => sanitizeArgs('projects.addFolder', [null])).toThrow('Ungültiger Wert')
    expect(() => sanitizeArgs('chat.send', ['p1', '   '])).toThrow('Text fehlt')
    expect(sanitizeArgs('chat.list', ['p1', 1_000_000])).toEqual(['p1', 500])
    expect(() => sanitizeArgs('threads.get', [42])).toThrow('Ungültiger Wert')
  })

  it('returns handler errors as 400 with a message', async () => {
    const t = setup({
      'threads.stop': () => {
        throw new Error('Thread läuft nicht')
      }
    })
    bridges.push(t.bridge)
    expect(await t.call('threads.stop', ['t1'])).toEqual({ status: 400, body: { error: 'Thread läuft nicht' } })
  })

  it('buffers only passed-on events and delivers them from a sequence number', async () => {
    const t = setup()
    bridges.push(t.bridge)
    t.emit({ type: 'thread.updated', projectId: 'p', threadId: 't' })
    t.emit({ type: 'app.settings' })
    t.emit({ type: 'devices.updated' })
    const all = await t.poll(0)
    expect(all.body).toMatchObject({ seq: 2, reset: false, events: [{ type: 'thread.updated', projectId: 'p', threadId: 't' }, { type: 'devices.updated' }] })
    expect((await t.poll(2)).body).toMatchObject({ seq: 2, reset: false, events: [] })
  })

  it('waits during long poll for the next event', async () => {
    const t = setup()
    bridges.push(t.bridge)
    const pending = t.poll(0, 5)
    setTimeout(() => t.emit({ type: 'projects.changed' }), 20)
    const r = await pending
    expect(r.body).toMatchObject({ seq: 1, events: [{ type: 'projects.changed' }] })
  })

  it('requires a reload when the buffer overflowed or the Mac was restarted', async () => {
    const t = setup({}, 2)
    bridges.push(t.bridge)
    for (let i = 0; i < 5; i++) t.emit({ type: 'projects.changed' })
    expect((await t.poll(1)).body).toMatchObject({ reset: true })
    expect((await t.poll(99)).body).toMatchObject({ reset: true })
    expect((await t.poll(3)).body).toMatchObject({ reset: false, events: [{ type: 'projects.changed' }, { type: 'projects.changed' }] })
  })

  it('merges text deltas of a message as long as nobody has fetched them', async () => {
    const t = setup({}, 5)
    bridges.push(t.bridge)
    const delta = (text: string, messageId = 'm1'): UiEvent => ({ type: 'message.delta', projectId: 'p', threadId: 't', messageId, text })
    for (let i = 0; i < 1000; i++) t.emit(delta('x'))
    const first = (await t.poll(0)).body as { seq: number; reset: boolean; events: { text: string }[] }
    expect(first.reset).toBe(false)
    expect(first.seq).toBe(1)
    expect(first.events[0].text).toBe('x'.repeat(1000))
    // Already fetched: new entry instead of appending, so the app gets nothing twice
    t.emit(delta('y'))
    t.emit(delta('z'))
    expect((await t.poll(1)).body).toMatchObject({ seq: 2, events: [{ text: 'yz' }] })
  })

  it('requires a reload with a foreign bootId', async () => {
    const t = setup()
    bridges.push(t.bridge)
    const own = ((await t.poll(0)).body as { bootId: string }).bootId
    expect((await t.poll(0, 0, own)).body).toMatchObject({ reset: false })
    expect((await t.poll(0, 0, 'alter-start')).body).toMatchObject({ reset: true })
  })

  it('checks harness, model and effort on thread start', () => {
    const base = { projectId: 'p1', title: 'T', prompt: 'P' }
    expect(() => sanitizeArgs('threads.start', [{ ...base, harness: 'bash' }])).toThrow('Unbekannte Harness')
    expect(() => sanitizeArgs('threads.start', [{ ...base, model: '--dangerously-skip-permissions' }])).toThrow('Ungültiger Wert für model')
    expect(sanitizeArgs('threads.start', [{ ...base, model: 'claude-opus-4-1[1m]', effort: 'high' }])).toEqual([{ ...base, model: 'claude-opus-4-1[1m]', effort: 'high' }])
  })

  it('hands out the sidebar read only and never takes an empty list for "all"', () => {
    expect(sanitizeArgs('sidebar.view', ['anything'])).toEqual([])
    expect(sanitizeArgs('sidebar.images', [['p1', 'p2']])).toEqual([['p1', 'p2']])
    for (const bad of [[], 'p1', Array.from({ length: 201 }, (_, i) => `p${i}`), [1]]) expect(() => sanitizeArgs('sidebar.images', [bad])).toThrow()
    expect(sanitizeArgs('threads.resumeInterrupted', [])).toEqual([])
    expect(sanitizeArgs('threads.dismissInterrupted', [['t1']])).toEqual([['t1']])
    expect(() => sanitizeArgs('threads.dismissInterrupted', [[]])).toThrow('Ungültiger Wert')
  })

  it('does not let a phone overwrite the reported sidebar', async () => {
    const t = setup({ 'sidebar.report': () => undefined })
    bridges.push(t.bridge)
    expect((await t.call('sidebar.report' as never)).status).toBe(403)
    expect(t.calls).toEqual([])
  })

  it('logs only writing calls', async () => {
    const t = setup({ 'threads.stop': () => undefined, 'projects.list': () => [] })
    bridges.push(t.bridge)
    await t.call('projects.list')
    await t.call('threads.stop', ['t1'])
    expect(t.audited).toEqual(['threads.stop@iphone'])
  })

  it('unsubscribes from the bus on close', () => {
    const t = setup()
    expect(t.sinks.size).toBe(1)
    t.bridge.close()
    expect(t.sinks.size).toBe(0)
  })
})

describe('contract app ↔ Mac (mobile/src/api/contract.ts)', () => {
  type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
  // Already fails in the typecheck if one side knows one more channel, harness or status
  const channels: Same<keyof mobile.RemoteApi, RemoteChannel> = true
  const harnesses: Same<mobile.HarnessId, HarnessId> = true
  const statuses: Same<mobile.ThreadStatus, ThreadStatus> = true
  const events: mobile.RemoteEvent['type'] extends UiEvent['type'] ? true : false = true
  const levels: Same<mobile.PermissionLevel, PermissionLevel> = true
  const sensitive: Same<mobile.SensitiveId, SensitiveId> = true
  const simState: Same<mobile.SimRemoteState, SimRemoteState> = true
  // Every kind of input on its own: Omit on the whole union would only compare the fields they share
  type Bare<T> = T extends unknown ? Omit<T, 'modifiers'> : never
  const simInput: mobile.SimInput extends Bare<SimInput> ? true : false = true

  it('matches the desktop\'s types and values', () => {
    expect([channels, harnesses, statuses, events, levels, sensitive, simState, simInput]).toEqual(Array(8).fill(true))
    expect(mobile.ATTACHMENTS_HEADER).toBe(ATTACHMENTS_HEADER)
    expect(mobile.ATTACHMENT_CHUNK_BYTES).toBe(ATTACHMENT_CHUNK_BYTES)
    expect(mobile.THREAD_STATUS_LABELS).toEqual(THREAD_STATUS_LABELS)
    expect(mobile.DEFAULT_PEER_PORT).toBe(DEFAULT_PEER_PORT)
    expect([mobile.INBOX_PROJECT_ID, mobile.INBOX_NAME]).toEqual([INBOX_PROJECT_ID, INBOX_NAME])
  })
})

describe('switch and error cases', () => {
  it('rejects everything when remote control is switched off', async () => {
    let on = false
    const t = setup({ 'projects.list': () => [] }, undefined, () => on)
    bridges.push(t.bridge)
    const off = await t.call('projects.list')
    expect(off.status).toBe(404)
    expect((off.body as { error: string }).error).toContain('ausgeschaltet')
    expect((await t.poll(0)).status).toBe(404)
    expect(t.calls).toEqual([])
    on = true
    expect((await t.call('projects.list')).status).toBe(200)
  })

  it('takes over the status of errors that bring one', async () => {
    const t = setup()
    bridges.push(t.bridge)
    const tooBig = Object.assign(new Error('Anfrage zu groß'), { status: 413 })
    const r = await t.bridge.handle('POST', '/leitstand/remote/call', new URLSearchParams(), async () => {
      throw tooBig
    }, who)
    expect(r).toEqual({ status: 413, body: { error: 'Anfrage zu groß' } })
  })
})

describe('remote control on the peer server', () => {
  const verifier: PeerVerifier = async (ip) => (ip.replace(/^::ffff:/, '') === '127.0.0.1' ? { loginName: 'test@example.com', nodeId: 'n', nodeName: 'iphone' } : null)

  async function serve(withRemote: boolean) {
    const root = tempRoot()
    roots.push(root)
    const dev = makeDevice(root, 'mac')
    const t = setup({ 'projects.list': () => dev.repo.listProjects() }, undefined, undefined, async (id, rel) =>
      id === 'art_1' && rel === '' ? { body: Buffer.from('<p>hi</p>'), contentType: 'text/html; charset=utf-8', csp: "default-src 'self'" } : null
    )
    bridges.push(t.bridge)
    const s = await startPeerServer({ host: '127.0.0.1', port: 0, repo: dev.repo, dataDir: dev.dataDir, home: dev.home, deviceName: 'mac', verifier, remote: withRemote ? t.bridge : undefined })
    servers.push(s)
    return `http://127.0.0.1:${s.port}`
  }

  it('answers calls from the app with x-leitstand header', async () => {
    const url = await serve(true)
    const r = await fetch(`${url}/leitstand/remote/call`, { method: 'POST', headers: { 'x-leitstand': '1', 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'projects.list', args: [] }) })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ result: [] })
  })

  it('rejects requests without header or with Origin', async () => {
    const url = await serve(true)
    const noHeader = await fetch(`${url}/leitstand/remote/events`)
    expect(noHeader.status).toBe(403)
    const withOrigin = await fetch(`${url}/leitstand/remote/events`, { headers: { 'x-leitstand': '1', origin: 'http://evil.example' } })
    expect(withOrigin.status).toBe(403)
  })

  it('hands out the simulator live image without header only with a one-time token', async () => {
    const root = tempRoot()
    roots.push(root)
    const dev = makeDevice(root, 'mac')
    let inputs = 0
    const simulator = {
      input: async () => void inputs++,
      stream: async (path: string, node: string, out: PictureSink) => void (out.writeHead(200, { 'content-type': 'text/plain' }), out.end(`${path} ${node}`)),
      shutdown: () => undefined
    } as unknown as SimulatorRemote
    let on = true
    let known = true
    const guard: PeerVerifier = async (ip) => (known ? verifier(ip) : null)
    const bridge = createRemoteBridge({ handler: () => null, subscribe: () => () => undefined, status: () => status, enabled: () => on, simulator })
    bridges.push(bridge)
    const s = await startPeerServer({ host: '127.0.0.1', port: 0, repo: dev.repo, dataDir: dev.dataDir, home: dev.home, deviceName: 'mac', verifier: guard, remote: bridge })
    servers.push(s)
    const get = () => fetch(`http://127.0.0.1:${s.port}/leitstand/sim/abc/`)
    expect(await (await get()).text()).toBe('/leitstand/sim/abc/ n')
    const input = () => fetch(`http://127.0.0.1:${s.port}/leitstand/remote/call`, { method: 'POST', headers: { 'x-leitstand': '1', 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'remote.sim.input', args: ['t1', [{ type: 'button', name: 'home' }]] }) })
    expect((await input()).status).toBe(200)
    // Device without permission: neither image nor input
    known = false
    expect((await get()).status).toBe(403)
    expect((await input()).status).toBe(403)
    expect(inputs).toBe(1)
    known = true
    // Remote control off: likewise
    on = false
    expect((await get()).status).toBe(404)
    expect((await input()).status).toBe(404)
    expect(inputs).toBe(1)
  })

  it('answers 404 when remote control is not mounted', async () => {
    const url = await serve(false)
    const r = await fetch(`${url}/leitstand/remote/events`, { headers: { 'x-leitstand': '1' } })
    expect(r.status).toBe(404)
  })

  it('serves the artifact preview without header, but only with a valid token', async () => {
    const url = await serve(true)
    const tok = await fetch(`${url}/leitstand/remote/artifact-token`, { method: 'POST', headers: { 'x-leitstand': '1', 'content-type': 'application/json' }, body: JSON.stringify({ artifactId: 'art_1' }) })
    expect(tok.status).toBe(200)
    const { result } = (await tok.json()) as { result: { token: string; path: string } }
    const page = await fetch(`${url}${result.path}`)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe('<p>hi</p>')
    expect((await fetch(`${url}/leitstand/artifact/falsch/`)).status).toBe(403)
    expect((await fetch(`${url}${result.path}fehlt.css`)).status).toBe(404)
    expect(page.headers.get('content-security-policy')).toBe("default-src 'self'; form-action 'none'; frame-ancestors 'self'; base-uri 'none'")
    // other paths still need the header, also via detours behind the preview prefix
    expect((await fetch(`${url}/leitstand/remote/events`)).status).toBe(403)
    const sneaky = await fetch(`${url}/leitstand/artifact/${result.token}/../../remote/call`, { method: 'GET' })
    expect([403, 404]).toContain(sneaky.status)
    expect(await sneaky.text()).not.toContain('result')
  })
})

describe('Runa and deleting threads from the app', () => {
  const task = { projectId: 'p1', role: 'review', persona: '', tone: 'clear', goal: 'Die Kasse läuft', done: ['Bestellung klappt'], maxRounds: 6 }

  it('trims a task and leaves the rights to her settings', () => {
    expect(sanitizeArgs('runa.mandate.save', [{ ...task, rights: 'lead', status: 'reached', round: 5 }])).toEqual([task])
    expect(() => sanitizeArgs('runa.mandate.save', [{ ...task, goal: ' ' }])).toThrow('Text fehlt')
    expect(() => sanitizeArgs('runa.mandate.save', [{ ...task, role: 'admin' }])).toThrow('role')
    expect(() => sanitizeArgs('runa.mandate.save', [{ ...task, done: [1] }])).toThrow('done')
    expect(() => sanitizeArgs('runa.mandate.save', [null])).toThrow()
  })

  it('only passes on the settings that were sent', () => {
    expect(sanitizeArgs('runa.settings.save', [{ rights: 'watch', extra: 1 }])).toEqual([{ rights: 'watch' }])
    expect(sanitizeArgs('runa.settings.save', [{ harness: null, toHour: 21 }])).toEqual([{ harness: null, toHour: 21 }])
    expect(sanitizeArgs('runa.settings.save', [{ harness: 'codex', model: 'gpt-5.5', effort: '' }])).toEqual([{ harness: 'codex', model: 'gpt-5.5', effort: null }])
    expect(() => sanitizeArgs('runa.settings.save', [{ model: '--dangerous' }])).toThrow()
    expect(() => sanitizeArgs('runa.settings.save', [{ harness: 'bash' }])).toThrow()
    expect(() => sanitizeArgs('runa.settings.save', [{ intervalMinutes: '15' }])).toThrow()
  })

  it('calls her with or without a question', () => {
    expect(sanitizeArgs('runa.ask', ['p1'])).toEqual(['p1'])
    expect(sanitizeArgs('runa.ask', ['p1', 'Reicht das?'])).toEqual(['p1', 'Reicht das?'])
    expect(sanitizeArgs('runa.overview', ['x'])).toEqual([])
    expect(() => sanitizeArgs('runa.mandate.setActive', ['p1', 'ja'])).toThrow()
  })

  it('deleting loses only what was confirmed', () => {
    expect(sanitizeArgs('threads.delete', ['t1'])).toEqual(['t1', { stop: false, discardChanges: false }])
    expect(sanitizeArgs('threads.delete', ['t1', { stop: true, discardChanges: 'yes', trash: true }])).toEqual(['t1', { stop: true, discardChanges: false }])
  })

  it('forwards her event and logs writing calls', async () => {
    const t = setup({ 'runa.overview': () => ({}), 'runa.tell': () => null })
    bridges.push(t.bridge)
    t.emit({ type: 'runa.updated', projectId: null })
    const r = await t.poll(0)
    expect((r.body as { events: UiEvent[] }).events).toEqual([{ type: 'runa.updated', projectId: null }])
    await t.call('runa.overview')
    await t.call('runa.tell', ['Wie steht es?'])
    expect(t.audited).toEqual(['runa.tell@iphone'])
  })

  it('the app knows the same roles, tones and rights', () => {
    expect([mobile.RUNA_ROLES, mobile.RUNA_TONES, mobile.RUNA_RIGHTS, mobile.RUNA_INTERVALS]).toEqual([RUNA_ROLES, RUNA_TONES, RUNA_RIGHTS, RUNA_INTERVALS])
  })
})

describe('extended channels of the app', () => {
  it('uses the desktop project-account channel, validates it and audits changes', async () => {
    const pins: Record<string, string> = {}
    const t = setup({
      'accounts.project': () => ({ ...pins }),
      'accounts.setProject': (_p, h, id) => {
        if (id === 'missing') throw new Error('This account no longer exists')
        if (id === null) delete pins[h as string]
        else pins[h as string] = id as string
      }
    })
    bridges.push(t.bridge)
    expect((await t.call('accounts.setProject', ['p1', 'codex', 'team'])).status).toBe(200)
    expect((await t.call('accounts.project', ['p1'])).body).toEqual({ result: { codex: 'team' } })
    expect((await t.call('accounts.setProject', ['p1', 'bash', 'team'])).status).toBe(400)
    expect((await t.call('accounts.setProject', ['p1', 'codex', 'missing'])).status).toBe(400)
    expect(pins.codex).toBe('team')
    expect((await t.call('accounts.setProject', ['p1', 'codex', null])).status).toBe(200)
    expect(pins).toEqual({})
    expect(t.audited).toContain('accounts.setProject@iphone')
    expect(sanitizeArgs('accounts.setProject', ['p1', 'codex', 'team', 'ignored'])).toEqual(['p1', 'codex', 'team'])
    expect(() => sanitizeArgs('accounts.setProject', ['p1', 'codex'])).toThrow()
  })

  it('checks and trims the new arguments', () => {
    expect(sanitizeArgs('threads.setModel', ['t1', 'opus', 'high', 'codex'])).toEqual(['t1', 'opus', 'high', 'codex'])
    expect(() => sanitizeArgs('threads.setModel', ['t1', 'opus', 'high', 'bash'])).toThrow()
    expect(sanitizeArgs('accounts.setThread', ['t1', 'codex', 'acc1', 'x'])).toEqual(['t1', 'codex', 'acc1'])
    expect(() => sanitizeArgs('accounts.setThread', ['t1', 'bash', 'acc1'])).toThrow()
    expect(sanitizeArgs('threads.setModel', ['t1', null, null])).toEqual(['t1', null, null])
    expect(() => sanitizeArgs('threads.setModel', ['t1', '--dangerous', null])).toThrow()
    expect(() => sanitizeArgs('hub.skills.setEnabled', ['s', 'ja'])).toThrow()
    expect(sanitizeArgs('hub.plugins.setEnabled', ['p', false])).toEqual(['p', false])
    expect(sanitizeArgs('hub.artifacts.comment', ['a', 'Bitte blau', { x: 1 }, { draft: true }])).toEqual(['a', 'Bitte blau'])
    expect(() => sanitizeArgs('attachments.dataStart', ['../x.png', null])).toThrow()
    expect(() => sanitizeArgs('attachments.dataStart', ['.env', null])).toThrow()
    expect(sanitizeArgs('attachments.dataStart', ['foto.jpg', 'p1'])).toEqual(['foto.jpg', 'p1'])
    const [, bytes] = sanitizeArgs('attachments.dataAppend', ['u1', Buffer.from('hallo').toString('base64')])
    expect(Buffer.from(bytes as Uint8Array).toString()).toBe('hallo')
    expect(() => sanitizeArgs('attachments.dataAppend', ['u1', 'kein base64!'])).toThrow()
    // a full chunk including JSON envelope fits under the server's body limit (256 KiB)
    const full = Buffer.alloc(ATTACHMENT_CHUNK_BYTES, 7).toString('base64')
    expect(sanitizeArgs('attachments.dataAppend', ['u1', full])).toHaveLength(2)
    expect(JSON.stringify({ channel: 'attachments.dataAppend', args: ['upl_0123456789abcdef', full] }).length).toBeLessThan(256 * 1024)
    expect(() => sanitizeArgs('attachments.dataAppend', ['u1', full + 'AAAA'])).toThrow()
    expect(sanitizeArgs('routing.rules', [])).toEqual([])
    expect(() => sanitizeArgs('attachments.dataStart', ['rechnung\u202Efdp.exe', null])).toThrow()
    expect(() => sanitizeArgs('attachments.dataAppend', ['u1', 'abc'])).toThrow()
  })

  it('sends connectors and permissions without commands, environment and folders', async () => {
    const t = setup({
      'hub.connectors.list': () => [{ id: 'c1', name: 'GitHub', enabled: true, status: 'ok', statusDetail: 'fetch https://api.x/y?key=geheim failed', tools: ['a', 'b'], command: 'npx secret', env: [{ key: 'TOKEN' }], url: 'https://x' }],
      'permissions.global.get': () => ({ level: 'workspace', sensitive: { sudo: false }, allowedDirs: ['/Users/x'], allowTools: ['Bash'], autoAllow: [], updatedAt: null })
    })
    bridges.push(t.bridge)
    expect((await t.call('hub.connectors.list')).body).toEqual({ result: [{ id: 'c1', name: 'GitHub', enabled: true, status: 'ok', statusDetail: 'fetch <URL> failed', toolCount: 2 }] })
    expect((await t.call('permissions.global.get')).body).toEqual({ result: { level: 'workspace', sensitive: { sudo: false }, updatedAt: null } })
  })

  it('does not release this Mac\'s simulator remotely', async () => {
    const t = setup({ 'sim.input': () => 'nie', 'sim.attach': () => 'nie', 'sim.photo': () => 'nie' })
    bridges.push(t.bridge)
    for (const c of ['sim.input', 'sim.attach', 'sim.photo']) expect((await t.call(c, ['t1'])).status).toBe(403)
    expect(t.calls).toEqual([])
  })

  it('checks inputs for the simulator and only lets known ones through', () => {
    const input = (...i: unknown[]) => sanitizeArgs('remote.sim.input', ['t1', i])[1]
    expect(input({ type: 'down', x: 1, y: 2, edge: 'left', cmd: 'x' }, { type: 'button', name: 'home', seconds: 9 }, { type: 'key', code: 'Enter', modifiers: ['command'] })).toEqual([
      { type: 'down', x: 1, y: 2, edge: 'left' },
      { type: 'button', name: 'home' },
      { type: 'key', code: 'Enter', modifiers: [] }
    ])
    for (const bad of [{ type: 'down', x: '1', y: 2 }, { type: 'move', x: NaN, y: 2 }, { type: 'button', name: 'lock' }, { type: 'key', code: 'KeyV' }, { type: 'swipe' }, null]) expect(() => input(bad)).toThrow()
    expect(() => sanitizeArgs('remote.sim.input', ['t1', []])).toThrow()
    // Without text the Mac would take its own clipboard
    for (const bad of [null, '', undefined, 5]) expect(() => sanitizeArgs('remote.sim.text', ['t1', bad])).toThrow()
    expect(() => sanitizeArgs('remote.sim.rotate', ['t1', 'schräg'])).toThrow()
  })

  it('knows the simulator only with a counterpart and only for recognized devices', async () => {
    const t = setup()
    bridges.push(t.bridge)
    expect((await t.call('remote.sim.state', ['t1'])).status).toBe(503)
    const asked: unknown[] = []
    const simulator = { state: async (id: string) => (asked.push(id), { available: true }), shutdown: () => asked.push('zu') } as unknown as SimulatorRemote
    const b = createRemoteBridge({ handler: () => null, subscribe: () => () => undefined, status: () => status, simulator })
    const ask = (w: typeof who | { loginName: string }) => b.handle('POST', '/leitstand/remote/call', new URLSearchParams(), async () => ({ channel: 'remote.sim.state', args: ['t1'] }), w as typeof who)
    expect((await ask({ loginName: 'x' })).status).toBe(403)
    expect((await ask(who)).body).toEqual({ result: { available: true } })
    b.close()
    expect(asked).toEqual(['t1', 'zu'])
  })

  it('only switches off plugins that run commands from the iPhone', async () => {
    const comps = (hooks: boolean) => ({ skills: 1, commands: 0, agents: 0, hooks, mcp: false, lsp: false })
    const t = setup({
      'hub.plugins.list': () => [{ id: 'safe', components: comps(false) }, { id: 'hooky', components: comps(true) }],
      'hub.plugins.setEnabled': (id, on) => ({ id, enabled: on })
    })
    bridges.push(t.bridge)
    expect((await t.call('hub.plugins.setEnabled', ['safe', true])).status).toBe(200)
    expect((await t.call('hub.plugins.setEnabled', ['hooky', true])).status).toBe(403)
    expect((await t.call('hub.plugins.setEnabled', ['hooky', false])).status).toBe(200)
    expect((await t.call('hub.plugins.setEnabled', ['fehlt', true])).status).toBe(403)
  })

  it('issues no preview token without a node ID', async () => {
    const t = setup({}, undefined, undefined, async () => null)
    bridges.push(t.bridge)
    const r = await t.bridge.handle('POST', '/leitstand/remote/artifact-token', new URLSearchParams(), async () => ({ artifactId: 'a1' }), { ...who, nodeId: null })
    expect(r.status).toBe(403)
  })

  it('binds the preview token to the node that fetched it', async () => {
    const t = setup({}, undefined, undefined, async () => ({ body: Buffer.from('x'), contentType: 'text/plain', csp: "default-src 'none'" }))
    bridges.push(t.bridge)
    const r = await t.bridge.handle('POST', '/leitstand/remote/artifact-token', new URLSearchParams(), async () => ({ artifactId: 'a1' }), who)
    const path = (r.body as { result: { path: string } }).result.path
    expect((await t.bridge.artifact(path, who)).status).toBe(200)
    expect((await t.bridge.artifact(path, { ...who, nodeId: 'anderer' })).status).toBe(403)
  })

  it('live page: token with version, requests only with a token of the same device, runtime script only then', async () => {
    const seen: { rel: string; runtime: number | null | undefined; call?: unknown }[] = []
    const bridge = createRemoteBridge({
      handler: () => null,
      subscribe: () => () => undefined,
      status: () => status,
      artifactFile: async (_id, rel, runtime) => {
        seen.push({ rel, runtime })
        return { body: Buffer.from('<html></html>'), contentType: 'text/html', csp: "default-src 'none'" }
      },
      artifactRuntime: {
        open: (id) => (id === 'live' ? { version: 3, capabilities: ['mcp'], userId: 'u1' } : null),
        call: async (id, version, req) => ({ ok: true, result: { id, version, req } })
      }
    })
    bridges.push(bridge)
    const tokenFor = async (artifactId: string) =>
      (await bridge.handle('POST', '/leitstand/remote/artifact-token', new URLSearchParams(), async () => ({ artifactId }), who)).body as {
        result: { token: string; path: string; runtime: unknown }
      }
    const live = await tokenFor('live')
    expect(live.result.runtime).toEqual({ capabilities: ['mcp'], userId: 'u1' })
    await bridge.artifact(live.result.path, who)
    const plain = await tokenFor('statisch')
    expect(plain.result.runtime).toBeNull()
    await bridge.artifact(plain.result.path, who)
    expect(seen.map((x) => x.runtime)).toEqual([3, null])
    const call = (token: string, w = who) => bridge.handle('POST', '/leitstand/remote/artifact-call', new URLSearchParams(), async () => ({ token, req: { op: 'listTools' } }), w)
    expect((await call(live.result.token)).body).toEqual({ result: { ok: true, result: { id: 'live', version: 3, req: { op: 'listTools' } } } })
    expect((await call(live.result.token, { ...who, nodeId: 'anderer' })).status).toBe(403)
    expect((await call(plain.result.token)).status).toBe(403)
    expect((await call('erfunden')).status).toBe(403)
  })
})
