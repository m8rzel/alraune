// Fernsteuerung der iPhone-App: Kanal-Whitelist, Argumentprüfung, Long-Poll und Einhängen in den Peer-Server.
import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { createRemoteBridge, sanitizeArgs, type RemoteBridge, type RemoteStatus } from '../src/main/handoff/remote'
import type { PeerVerifier } from '../src/main/handoff/types'
import { THREAD_STATUS_LABELS, type HarnessId, type ThreadStatus, type UiEvent } from '../src/shared/types'
import { DEFAULT_PEER_PORT } from '../src/main/handoff/types'
import type { RemoteChannel } from '../src/main/handoff/remote'
import * as mobile from '../mobile/src/api/contract'
import { makeDevice, tempRoot } from './handoff-fixture'

const status: RemoteStatus = { deviceName: 'Mac mini', appVersion: '0.1.0', platform: 'darwin', cpuPercent: 12, memUsedGb: 8, memTotalGb: 32, runningThreads: 0, activeThreads: [] }

const who = { loginName: 'test@example.com', nodeId: 'n1', nodeName: 'iphone' }

function setup(handlers: Record<string, (...a: unknown[]) => unknown> = {}, bufferSize?: number, enabled?: () => boolean) {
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
    bufferSize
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

describe('Fernsteuerung (remote.ts)', () => {
  it('ruft nur freigegebene Kanäle auf', async () => {
    const t = setup({ 'projects.list': () => [{ id: 'p1' }], 'pty.open': () => 'nie' })
    bridges.push(t.bridge)
    expect(await t.call('projects.list')).toEqual({ status: 200, body: { result: [{ id: 'p1' }] } })
    const denied = await t.call('pty.open', ['t1'])
    expect(denied.status).toBe(403)
    expect(t.calls.map((c) => c.channel)).toEqual(['projects.list'])
  })

  it('liefert remote.status ohne IPC-Handler', async () => {
    const t = setup()
    bridges.push(t.bridge)
    expect(await t.call('remote.status')).toEqual({ status: 200, body: { result: status } })
  })

  it('meldet 503, wenn ein erlaubter Kanal noch nicht registriert ist', async () => {
    const t = setup()
    bridges.push(t.bridge)
    expect((await t.call('threads.list', ['p1'])).status).toBe(503)
  })

  it('beschneidet Argumente auf das, was die App setzen darf', () => {
    expect(sanitizeArgs('threads.send', ['t1', 'Hallo', { harness: 'codex', switchMode: 'rule' }])).toEqual(['t1', 'Hallo'])
    expect(sanitizeArgs('handoff.start', ['p1', 'd1', { threadIds: ['x'] }])).toEqual(['p1', 'd1'])
    expect(sanitizeArgs('threads.start', [{ projectId: 'p1', title: 'T', prompt: 'Mach was', harness: 'codex', fromDraft: true, worktreePath: '/etc' }])).toEqual([
      { projectId: 'p1', title: 'T', prompt: 'Mach was', harness: 'codex' }
    ])
    expect(() => sanitizeArgs('chat.send', ['p1', '   '])).toThrow('Text fehlt')
    expect(() => sanitizeArgs('threads.get', [42])).toThrow('Ungültiger Wert')
  })

  it('gibt Fehler der Handler als 400 mit Meldung zurück', async () => {
    const t = setup({
      'threads.stop': () => {
        throw new Error('Thread läuft nicht')
      }
    })
    bridges.push(t.bridge)
    expect(await t.call('threads.stop', ['t1'])).toEqual({ status: 400, body: { error: 'Thread läuft nicht' } })
  })

  it('puffert nur weitergegebene Events und liefert sie ab einer Folgenummer', async () => {
    const t = setup()
    bridges.push(t.bridge)
    t.emit({ type: 'thread.updated', projectId: 'p', threadId: 't' })
    t.emit({ type: 'app.settings' })
    t.emit({ type: 'devices.updated' })
    const all = await t.poll(0)
    expect(all.body).toMatchObject({ seq: 2, reset: false, events: [{ type: 'thread.updated', projectId: 'p', threadId: 't' }, { type: 'devices.updated' }] })
    expect((await t.poll(2)).body).toMatchObject({ seq: 2, reset: false, events: [] })
  })

  it('wartet beim Long-Poll auf das nächste Event', async () => {
    const t = setup()
    bridges.push(t.bridge)
    const pending = t.poll(0, 5)
    setTimeout(() => t.emit({ type: 'projects.changed' }), 20)
    const r = await pending
    expect(r.body).toMatchObject({ seq: 1, events: [{ type: 'projects.changed' }] })
  })

  it('verlangt einen Neuladen, wenn der Puffer übergelaufen ist oder der Mac neu gestartet wurde', async () => {
    const t = setup({}, 2)
    bridges.push(t.bridge)
    for (let i = 0; i < 5; i++) t.emit({ type: 'projects.changed' })
    expect((await t.poll(1)).body).toMatchObject({ reset: true })
    expect((await t.poll(99)).body).toMatchObject({ reset: true })
    expect((await t.poll(3)).body).toMatchObject({ reset: false, events: [{ type: 'projects.changed' }, { type: 'projects.changed' }] })
  })

  it('fasst Text-Deltas einer Nachricht zusammen, solange sie keiner abgeholt hat', async () => {
    const t = setup({}, 5)
    bridges.push(t.bridge)
    const delta = (text: string, messageId = 'm1'): UiEvent => ({ type: 'message.delta', projectId: 'p', threadId: 't', messageId, text })
    for (let i = 0; i < 1000; i++) t.emit(delta('x'))
    const first = (await t.poll(0)).body as { seq: number; reset: boolean; events: { text: string }[] }
    expect(first.reset).toBe(false)
    expect(first.seq).toBe(1)
    expect(first.events[0].text).toBe('x'.repeat(1000))
    // Schon abgeholt: neuer Eintrag statt Anhängen, damit die App nichts doppelt bekommt
    t.emit(delta('y'))
    t.emit(delta('z'))
    expect((await t.poll(1)).body).toMatchObject({ seq: 2, events: [{ text: 'yz' }] })
  })

  it('verlangt Neuladen bei fremder bootId', async () => {
    const t = setup()
    bridges.push(t.bridge)
    const own = ((await t.poll(0)).body as { bootId: string }).bootId
    expect((await t.poll(0, 0, own)).body).toMatchObject({ reset: false })
    expect((await t.poll(0, 0, 'alter-start')).body).toMatchObject({ reset: true })
  })

  it('prüft Harness, Modell und Aufwand beim Thread-Start', () => {
    const base = { projectId: 'p1', title: 'T', prompt: 'P' }
    expect(() => sanitizeArgs('threads.start', [{ ...base, harness: 'bash' }])).toThrow('Unbekannte Harness')
    expect(() => sanitizeArgs('threads.start', [{ ...base, model: '--dangerously-skip-permissions' }])).toThrow('Ungültiger Wert für model')
    expect(sanitizeArgs('threads.start', [{ ...base, model: 'claude-opus-4-1[1m]', effort: 'high' }])).toEqual([{ ...base, model: 'claude-opus-4-1[1m]', effort: 'high' }])
  })

  it('protokolliert nur schreibende Aufrufe', async () => {
    const t = setup({ 'threads.stop': () => undefined, 'projects.list': () => [] })
    bridges.push(t.bridge)
    await t.call('projects.list')
    await t.call('threads.stop', ['t1'])
    expect(t.audited).toEqual(['threads.stop@iphone'])
  })

  it('meldet sich beim Schließen vom Bus ab', () => {
    const t = setup()
    expect(t.sinks.size).toBe(1)
    t.bridge.close()
    expect(t.sinks.size).toBe(0)
  })
})

describe('Vertrag App ↔ Mac (mobile/src/api/contract.ts)', () => {
  type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
  // Schlägt schon im Typecheck fehl, wenn eine Seite einen Kanal, eine Harness oder einen Status mehr kennt
  const channels: Same<keyof mobile.RemoteApi, RemoteChannel> = true
  const harnesses: Same<mobile.HarnessId, HarnessId> = true
  const statuses: Same<mobile.ThreadStatus, ThreadStatus> = true
  const events: mobile.RemoteEvent['type'] extends UiEvent['type'] ? true : false = true

  it('stimmt mit den Typen und Werten des Desktops überein', () => {
    expect([channels, harnesses, statuses, events]).toEqual([true, true, true, true])
    expect(mobile.THREAD_STATUS_LABELS).toEqual(THREAD_STATUS_LABELS)
    expect(mobile.DEFAULT_PEER_PORT).toBe(DEFAULT_PEER_PORT)
  })
})

describe('Schalter und Fehlerbilder', () => {
  it('weist alles ab, wenn die Fernsteuerung ausgeschaltet ist', async () => {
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

  it('übernimmt den Status von Fehlern, die einen mitbringen', async () => {
    const t = setup()
    bridges.push(t.bridge)
    const tooBig = Object.assign(new Error('Anfrage zu groß'), { status: 413 })
    const r = await t.bridge.handle('POST', '/leitstand/remote/call', new URLSearchParams(), async () => {
      throw tooBig
    }, who)
    expect(r).toEqual({ status: 413, body: { error: 'Anfrage zu groß' } })
  })
})

describe('Fernsteuerung am Peer-Server', () => {
  const verifier: PeerVerifier = async (ip) => (ip.replace(/^::ffff:/, '') === '127.0.0.1' ? { loginName: 'test@example.com', nodeId: 'n', nodeName: 'iphone' } : null)

  async function serve(withRemote: boolean) {
    const root = tempRoot()
    roots.push(root)
    const dev = makeDevice(root, 'mac')
    const t = setup({ 'projects.list': () => dev.repo.listProjects() })
    bridges.push(t.bridge)
    const s = await startPeerServer({ host: '127.0.0.1', port: 0, repo: dev.repo, dataDir: dev.dataDir, home: dev.home, deviceName: 'mac', verifier, remote: withRemote ? t.bridge : undefined })
    servers.push(s)
    return `http://127.0.0.1:${s.port}`
  }

  it('beantwortet Aufrufe der App mit x-leitstand-Header', async () => {
    const url = await serve(true)
    const r = await fetch(`${url}/leitstand/remote/call`, { method: 'POST', headers: { 'x-leitstand': '1', 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'projects.list', args: [] }) })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ result: [] })
  })

  it('weist Anfragen ohne Header oder mit Origin ab', async () => {
    const url = await serve(true)
    const noHeader = await fetch(`${url}/leitstand/remote/events`)
    expect(noHeader.status).toBe(403)
    const withOrigin = await fetch(`${url}/leitstand/remote/events`, { headers: { 'x-leitstand': '1', origin: 'http://evil.example' } })
    expect(withOrigin.status).toBe(403)
  })

  it('antwortet 404, wenn die Fernsteuerung nicht eingehängt ist', async () => {
    const url = await serve(false)
    const r = await fetch(`${url}/leitstand/remote/events`, { headers: { 'x-leitstand': '1' } })
    expect(r.status).toBe(404)
  })
})
