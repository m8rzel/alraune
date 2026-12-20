// Live-Artefakte (Stufe 4): Raum (room) lokal und über den Transport, kurze Antworten (ask) mit Fake-Harness – nie ein
// echter Lauf –, Claude-kompatible Seiten-API (db, sample, room, user) und Import von Claude-Fähigkeiten.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {}, app: { on: () => undefined } }))

const { getRepo, initContext } = await import('../src/main/context')
const { internal } = await import('../src/main/bus')
const { declareArtifactForTool, publishArtifact } = await import('../src/main/mcp/tools')
const { ManifestError, validateManifest } = await import('../src/main/runtime/manifest')
const { closeRuntimeInstance, resetRuntimeLimits, runtimeCall, runtimeInfo, saveRuntimeConsent } = await import('../src/main/runtime/broker')
const room = await import('../src/main/runtime/room')
const { ASK_LIMITS, cancelAsk, resetAskLimits, runAsk } = await import('../src/main/runtime/ask')
const { RUNTIME_SCRIPT } = await import('../src/main/runtime/page-script')
const { manifestFromClaude } = await import('../src/main/runtime/claude-import')
const { setAdapterForTests } = await import('../src/main/harness/registry')
const { AsyncQueue } = await import('../src/main/harness/util')
const { buildClaudeSampleArgs } = await import('../src/main/harness/claude-code')
const { HARNESS_POLICY_KEY } = await import('../src/main/sync/harness-policy')
const { startRoomRelay, ROOM_RELAY_FEATURE } = await import('../src/main/sync/room-relay')
const { newKey, sealJson, openJson } = await import('@protocol')
import type { HarnessEvent, HarnessRun, SampleInput } from '../src/main/harness/types'
import type { RuntimePush } from '../src/shared/api/runtime'

// ---------- Fake-Harness: antwortet mit festem Text in Stücken, zählt Läufe, lässt sich anhalten ----------
const runs: SampleInput[] = []
let answer = (p: string) => `Antwort auf: ${p}`
let hold: Promise<void> | null = null
let stops = 0
const fake = {
  id: 'claude-code' as const,
  detect: async () => ({}) as never,
  start: () => {
    throw new Error('kein echter Lauf')
  },
  sample(input: SampleInput): HarnessRun {
    runs.push(input)
    const q = new AsyncQueue<HarnessEvent>()
    let stopped = false
    void (async () => {
      const text = answer(input.prompt)
      if (hold) await hold
      for (let i = 0; i < text.length && !stopped; i += 1000) {
        q.push({ type: 'text', text: text.slice(i, i + 1000), partial: true })
        await new Promise((r) => setTimeout(r, 0))
      }
      if (!stopped) q.push({ type: 'result', text })
      q.push({ type: 'exit', code: stopped ? null : 0 })
      q.close()
    })()
    return {
      events: q,
      stop: async () => {
        stopped = true
        stops++
      }
    }
  }
}

let projectId: string
let artifactId: string
const v = () => getRepo().getArtifact(artifactId)!.version
const pushes: { instance: string; push: RuntimePush }[] = []

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-room-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Raum', path: '/tmp' }).id
  artifactId = publishArtifact({ projectId, threadId: null }, { title: 'Brett', html: '<!doctype html><html><head></head><body></body></html>' }).id
  declareArtifactForTool({ projectId, threadId: null }, artifactId, { capabilities: { room: { topics: { chef: 'admin' } }, ask: {}, store: {} } })
  setAdapterForTests('claude-code', fake as never)
  internal.on('ui', (e: { type: string; instance?: string; push?: RuntimePush }) => {
    if (e.type === 'artifact.push') pushes.push({ instance: e.instance!, push: e.push! })
  })
})
afterAll(() => setAdapterForTests('claude-code', null))
beforeEach(() => {
  room.resetRooms()
  room.setRoomTransport(null)
  resetAskLimits()
  resetRuntimeLimits()
  pushes.length = 0
  runs.length = 0
  answer = (p) => `Antwort auf: ${p}`
  hold = null
})

const I1 = 'inst-aaaa-1111'
const I2 = 'inst-bbbb-2222'
const call = (body: Record<string, unknown>) => runtimeCall(artifactId, v(), body)

describe('Manifest: room und ask', () => {
  it('nimmt room mit Themen und ask, lehnt falsche Angaben ab', () => {
    const m = validateManifest({ runtime: 1, capabilities: { room: { topics: { move: 'interact' } }, ask: true } })
    expect(m.capabilities).toEqual({ room: { topics: { move: 'interact' } }, ask: {} })
    for (const bad of [{ room: { topics: { move: 'view' } } }, { room: { other: 1 } }, { ask: { images: true } }, { room: { topics: { 'a b': 'interact' } } }])
      expect(() => validateManifest({ runtime: 1, capabilities: bad }), JSON.stringify(bad)).toThrow(ManifestError)
  })
  it('Info meldet Raum und womit geantwortet würde', () => {
    const i = runtimeInfo(artifactId, v())!
    expect(i.room).toEqual({ topics: { chef: 'admin' } })
    expect(i.ask).toEqual({ harness: 'claude-code', reason: null })
  })
})

describe('Raum auf diesem Gerät', () => {
  it('Anwesenheit und Ereignisse zwischen zwei offenen Seiten, Absender hört sich nicht selbst', async () => {
    expect(await call({ op: 'room.join', instance: I1, room: '' })).toMatchObject({ ok: true })
    expect(await call({ op: 'room.join', instance: I2, room: '' })).toMatchObject({ ok: true })
    expect(await call({ op: 'room.presence', instance: I1, room: '', state: { cursor: [1, 2] } })).toMatchObject({ ok: true })
    const lastPeers = (inst: string) => pushes.filter((p) => p.instance === inst && p.push.topic === 'room.peers').at(-1)!.push as Extract<RuntimePush, { topic: 'room.peers' }>
    expect(lastPeers(I2).peers.map((p) => ({ id: p.id, you: p.you, state: p.state }))).toEqual([
      { id: I1, you: false, state: { cursor: [1, 2] } },
      { id: I2, you: true, state: {} }
    ])
    pushes.length = 0
    expect(await call({ op: 'room.emit', instance: I1, room: '', event: 'move', data: { x: 1 } })).toMatchObject({ ok: true })
    expect(pushes.map((p) => [p.instance, p.push.topic])).toEqual([[I2, 'room.event']])
    expect(pushes[0].push).toMatchObject({ event: 'move', data: { x: 1 }, from: { id: I1 } })
    // anderer Raum (join(name)) hört nichts davon
    await call({ op: 'room.join', instance: I2, room: 'gruppe-1' })
    pushes.length = 0
    await call({ op: 'room.emit', instance: I1, room: '', event: 'move', data: 2 })
    expect(pushes.every((p) => p.push.topic !== 'room.event' || (p.push as { room: string }).room === '')).toBe(true)
    // Seite zu: verschwindet bei den anderen
    pushes.length = 0
    closeRuntimeInstance(I1)
    expect(lastPeers(I2).peers.map((p) => p.id)).toEqual([I2])
  })
  it('Grenzen: Größe, Takt, Raumname, erst betreten', async () => {
    expect(await call({ op: 'room.emit', instance: I1, room: '', event: 'x', data: 1 })).toMatchObject({ code: 'invalid_request' })
    await call({ op: 'room.join', instance: I1, room: '' })
    expect(await call({ op: 'room.emit', instance: I1, room: '', event: 'x', data: 'y'.repeat(17 * 1024) })).toMatchObject({ code: 'too_large' })
    expect(await call({ op: 'room.presence', instance: I1, room: '', state: { s: 'y'.repeat(5000) } })).toMatchObject({ code: 'too_large' })
    expect(await call({ op: 'room.join', instance: I1, room: 'kein platz!' })).toMatchObject({ code: 'invalid_request' })
    let limited = false
    for (let i = 0; i < 60 && !limited; i++) limited = (await call({ op: 'room.emit', instance: I1, room: '', event: 'x', data: i })).ok === false
    expect(limited).toBe(true)
  })
  it('Stufen: Lesende senden keine Ereignisse, Admin-Themen nur Admins (Absender und Empfänger)', () => {
    const push = () => undefined
    const a = { projectId, artifactId, room: 'stufen' }
    room.joinRoom({ ...a, instance: 'viewer-111', user: 'v', level: 'view', topics: { chef: 'admin' }, push })
    room.joinRoom({ ...a, instance: 'editor-222', user: 'e', level: 'interact', topics: { chef: 'admin' }, push })
    expect(() => room.emitRoom(a, 'viewer-111', 'move', 1, Date.now())).toThrow(/nur ansieht/)
    expect(() => room.emitRoom(a, 'editor-222', 'chef', 1, Date.now())).toThrow(/Besitzer und Admins/)
    expect(() => room.emitRoom(a, 'editor-222', 'move', 1, Date.now())).not.toThrow()
    // Presence dürfen alle
    expect(() => room.setPresence(a, 'viewer-111', { hier: true }, Date.now())).not.toThrow()
  })
})

describe('Raum über den Transport', () => {
  it('Eingang: Stufe des Absenders prüft der Empfänger, Herzschlag, Verbindung weg', async () => {
    const sent: unknown[] = []
    room.setRoomTransport({ join: (x) => sent.push(['join', x.room]), leave: (x) => sent.push(['leave', x.room]), send: (_x, m) => sent.push(m) })
    await call({ op: 'room.join', instance: I1, room: '' })
    expect(sent).toEqual([['join', ''], { k: 'hello', inst: I1 }])
    const a = { artifactId, room: '' }
    pushes.length = 0
    const t0 = Date.now()
    room.roomIncoming(a, { conn: 'c9', user: 'lea', level: 'view' }, { k: 'event', inst: 'x', event: 'move', data: 1 }, t0)
    room.roomIncoming(a, { conn: 'c9', user: 'lea', level: 'interact' }, { k: 'event', inst: 'x', event: 'chef', data: 1 }, t0)
    expect(pushes).toEqual([])
    room.roomIncoming(a, { conn: 'c9', user: 'lea', level: 'interact' }, { k: 'event', inst: 'x', event: 'move', data: 7 }, t0)
    expect(pushes[0].push).toMatchObject({ topic: 'room.event', data: 7, from: { id: 'c9:x', user: 'lea' } })
    // Neuling meldet sich: wir schicken unsere Anwesenheit, er erscheint in den Teilnehmern
    sent.length = 0
    room.roomIncoming(a, { conn: 'c9', user: 'lea', level: 'interact' }, { k: 'hello', inst: 'x' }, t0)
    expect(sent).toEqual([{ k: 'presence', inst: I1, state: {} }])
    const peers = () => (pushes.filter((p) => p.push.topic === 'room.peers').at(-1)!.push as { peers: { id: string }[] }).peers.map((p) => p.id)
    expect(peers()).toEqual([I1, 'c9:x'])
    // verstummt: nach 45 s weg; Herzschlag schickt die eigene Anwesenheit erneut
    sent.length = 0
    room.roomTick(t0 + 46_000)
    expect(peers()).toEqual([I1])
    expect(sent).toEqual([{ k: 'presence', inst: I1, state: {} }])
    // Verbindung weg
    room.roomIncoming(a, { conn: 'c8', user: 'max', level: 'view' }, { k: 'presence', inst: 'y', state: { a: 1 } }, t0 + 46_000)
    expect(peers()).toContain('c8:y')
    room.roomConnGone('c8')
    expect(peers()).toEqual([I1])
    // Müll fällt still weg
    expect(() => room.roomIncoming(a, { conn: 'c1', user: 'x', level: 'admin' }, 'kaputt')).not.toThrow()
  })

  it('room-relay: verschlossen über den Live-Kanal, nur mit Feature, Empfang geöffnet', async () => {
    const key = await newKey()
    const out: Record<string, unknown>[] = []
    const listeners: ((m: Record<string, unknown>) => void)[] = []
    let feature = false
    startRoomRelay({
      onLiveRoom: (fn) => listeners.push(fn),
      liveHas: (f) => feature && f === ROOM_RELAY_FEATURE,
      liveSend: (m) => (out.push(m as Record<string, unknown>), true),
      roomContext: async () => ({ objectId: 'obj1', key, version: 3 }),
      roomKey: async (_o, kv) => (kv === 3 ? key : null),
      roomLevelOf: async (_o, account) => (account === 'lea' ? 'interact' : 'view')
    })
    const settle = () => new Promise((r) => setTimeout(r, 30))
    // ohne Feature: nichts geht über den Kanal
    await call({ op: 'room.join', instance: I1, room: '' })
    await settle()
    expect(out).toEqual([])
    // Server meldet es (hello): offene Räume werden betreten, Anwesenheit erfragt
    feature = true
    for (const fn of listeners) fn({ type: 'hello', features: [ROOM_RELAY_FEATURE] })
    await settle()
    expect(out[0]).toMatchObject({ type: 'room.join', object: 'obj1' })
    const tag = out[0].tag as string
    expect(tag).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(out[1]).toMatchObject({ type: 'room.send', object: 'obj1', tag, kv: 3 })
    const aad = `alraune-room-v1\nobj1\n${tag}`
    expect(await openJson(key, out[1].body as string, aad)).toEqual({ k: 'hello', inst: I1 })
    expect(JSON.stringify(out[1])).not.toContain(I1)
    // Empfang: Ereignis von lea (Bearbeiterin) kommt an, von max (nur lesend) nicht
    pushes.length = 0
    const msg = async (account: string, payload: unknown) => ({ type: 'room.msg', object: 'obj1', tag, kv: 3, from: { account, conn: 'k1' }, body: await sealJson(key, payload, aad) })
    for (const fn of listeners) fn(await msg('max', { k: 'event', inst: 'z', event: 'move', data: 1 }))
    for (const fn of listeners) fn(await msg('lea', { k: 'event', inst: 'z', event: 'move', data: 2 }))
    // falsch verschlossen: verworfen
    for (const fn of listeners) fn({ type: 'room.msg', object: 'obj1', tag, kv: 3, from: { account: 'lea', conn: 'k1' }, body: await sealJson(key, { k: 'event', inst: 'z', event: 'move', data: 3 }, 'falsch') })
    await settle()
    expect(pushes.filter((p) => p.push.topic === 'room.event').map((p) => (p.push as { data: unknown }).data)).toEqual([2])
    // Kanal zu: entfernte Teilnehmer weg
    for (const fn of listeners) fn(await msg('lea', { k: 'presence', inst: 'z', state: {} }))
    await settle()
    for (const fn of listeners) fn({ type: 'room.reset' })
    const last = pushes.filter((p) => p.push.topic === 'room.peers').at(-1)!.push as { peers: { id: string }[] }
    expect(last.peers.map((p) => p.id)).toEqual([I1])
    room.setRoomTransport(null)
  })
})

describe('Antworten (ask) mit Fake-Harness', () => {
  it('erst Zustimmung, dann Antwort mit Zwischenständen; ohne Häkchen not_granted', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], ask: false })
    expect(await call({ op: 'ask', instance: I1, askId: 'q1', messages: 'Hallo' })).toMatchObject({ code: 'not_granted' })
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], ask: true })
    answer = () => 'x'.repeat(2500)
    const r = await call({ op: 'ask', instance: I1, askId: 'q2', messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }] })
    expect(r).toMatchObject({ ok: true, result: { text: 'x'.repeat(2500), truncated: false } })
    const texts = pushes.filter((p) => p.instance === I1 && p.push.topic === 'ask.text').map((p) => (p.push as { text: string }).text.length)
    expect(texts).toEqual([1000, 2000, 2500])
    // Verlauf wird zu einem Auftrag, Systemanweisung fest davor
    expect(runs.at(-1)!.prompt).toContain('Bisheriger Verlauf')
    expect(runs.at(-1)!.system).toMatch(/keine Werkzeuge/)
  })
  it('Grenzen: Eingabe, Ausgabe (truncated), eine zugleich, pro Minute', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], ask: true })
    expect(await call({ op: 'ask', instance: I1, askId: 'g1', messages: 'y'.repeat(ASK_LIMITS.inputChars + 1) })).toMatchObject({ code: 'too_large' })
    answer = () => 'z'.repeat(ASK_LIMITS.outputChars + 5000)
    expect(await call({ op: 'ask', instance: I1, askId: 'g2', messages: 'lang' })).toMatchObject({ ok: true, result: { truncated: true } })
    answer = (p) => p
    let release!: () => void
    hold = new Promise((r) => (release = r))
    const first = call({ op: 'ask', instance: I1, askId: 'g3', messages: 'eins' })
    await new Promise((r) => setTimeout(r, 10))
    expect(await call({ op: 'ask', instance: I2, askId: 'g4', messages: 'zwei' })).toMatchObject({ code: 'rate_limited' })
    release()
    expect(await first).toMatchObject({ ok: true })
    hold = null
    let limited = false
    for (let i = 0; i < 8 && !limited; i++) limited = ((await call({ op: 'ask', instance: I1, askId: `m${i}`, messages: 'x' })) as { code?: string }).code === 'rate_limited'
    expect(limited).toBe(true)
  })
  it('Abbruch über die Seite und beim Schließen der Seite', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], ask: true })
    let release!: () => void
    hold = new Promise((r) => (release = r))
    const before = stops
    const p = call({ op: 'ask', instance: I1, askId: 'c1', messages: 'warte' })
    await new Promise((r) => setTimeout(r, 10))
    expect(await call({ op: 'ask.cancel', instance: I1, askId: 'c1' })).toMatchObject({ ok: true })
    release()
    expect(await p).toMatchObject({ code: 'cancelled' })
    expect(stops).toBe(before + 1)
    hold = new Promise((r) => (release = r))
    const q = call({ op: 'ask', instance: I2, askId: 'c2', messages: 'warte' })
    await new Promise((r) => setTimeout(r, 10))
    closeRuntimeInstance(I2)
    release()
    expect(await q).toMatchObject({ code: 'cancelled' })
    expect(cancelAsk(artifactId, 'gibt-es-nicht')).toBe(false)
  })
  it('Organisation sperrt die Harness: not_granted, Seite sieht ask nicht', async () => {
    getRepo().setSetting(HARNESS_POLICY_KEY, { orgs: { o1: ['codex'] }, projects: { [projectId]: 'o1' } })
    try {
      expect(runtimeInfo(artifactId, v())!.ask).toMatchObject({ harness: null })
      expect(await call({ op: 'ask', instance: I1, askId: 'p1', messages: 'x' })).toMatchObject({ code: 'not_granted' })
    } finally {
      getRepo().setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: {} })
    }
  })
  it('Tageszähler bleibt über einen Neustart (in den Einstellungen)', async () => {
    const now = Date.now()
    getRepo().setSetting('runtime.askHistory', { [artifactId]: Array.from({ length: ASK_LIMITS.perDay }, (_, i) => now - 3_600_000 - i) })
    const r = await runAsk({ artifactId, projectId, key: 'k:d1', askId: 'd1', messages: [{ role: 'user', content: 'x' }], now }, () => undefined)
    expect(r).toMatchObject({ ok: false, code: 'rate_limited', message: expect.stringMatching(/pro Tag/) })
  })
  it('Claude Code: ohne Werkzeuge, ohne MCP, ohne Sitzung, ohne Nutzer-Einstellungen', () => {
    const args = buildClaudeSampleArgs({ prompt: 'x', system: 'S' })
    const at = (flag: string) => args[args.indexOf(flag) + 1]
    expect(at('--tools')).toBe('')
    expect(args).toContain('--strict-mcp-config')
    expect(args).not.toContain('--mcp-config')
    expect(args).toContain('--no-session-persistence')
    expect(args).toContain('--disable-slash-commands')
    expect(at('--setting-sources')).toBe('project')
    expect(at('--system-prompt')).toBe('S')
    expect(args).not.toContain('--resume')
  })
})

describe('Seiten-API wie bei Claude (window.claude.use)', () => {
  function page(capabilities: string[]) {
    const opened: MessagePort[] = []
    const inst = 'page-inst-0001'
    const win: Record<string, unknown> = {
      parent: {
        postMessage(msg: { __ls?: number; type?: string }, _origin: string, transfer?: MessagePort[]) {
          const port = transfer?.[0]
          if (!port || msg.__ls !== 1) return
          opened.push(port)
          port.postMessage({ type: 'hello', capabilities, userId: 'local' })
          // wie die Oberfläche: Instanz setzen, Pushes weiterreichen
          internal.on('ui', (e: { type: string; instance?: string; push?: RuntimePush }) => {
            if (e.type === 'artifact.push' && e.instance === inst) port.postMessage({ type: 'push', push: e.push })
          })
          port.onmessage = async (ev: MessageEvent) => {
            const m = ev.data as { type: string; id: number; body: Record<string, unknown> }
            if (m.type !== 'request') return
            const body = ['room.join', 'room.leave', 'room.emit', 'room.presence', 'ask', 'ask.cancel'].includes(String(m.body.op)) ? { ...m.body, instance: inst } : m.body
            port.postMessage({ type: 'reply', id: m.id, reply: await runtimeCall(artifactId, v(), body) })
          }
        }
      }
    }
    new Function('window', 'MessageChannel', RUNTIME_SCRIPT)(win, MessageChannel)
    return { claude: (win as { claude: { use: (n: string) => Promise<any> } }).claude, close: () => opened.forEach((p) => p.close()) }
  }

  it('db: Momentaufnahmen mit exists/data(), private Pfade data/users/<id>', async () => {
    const { claude, close } = page(['store', 'room', 'ask'])
    try {
      const db = await claude.use('db')
      expect(db).not.toBeNull()
      const ref = await db.collection('aufgaben').add({ titel: 'A', n: 1 })
      expect(ref.path).toMatch(/^aufgaben\//)
      const snap = await ref.get()
      expect(snap.exists).toBe(true)
      expect(snap.data()).toEqual({ titel: 'A', n: 1 })
      expect(Object.isFrozen(snap.data())).toBe(true)
      expect((await db.doc('aufgaben/fehlt').get()).exists).toBe(false)
      await db.doc('aufgaben/t2').set({ titel: 'B', n: 2 })
      const q = await db.collection('aufgaben').orderBy('n', 'desc').get()
      expect(q.size).toBe(2)
      expect(q.docs.map((d: { data: () => { titel: string } }) => d.data().titel)).toEqual(['B', 'A'])
      const user = await claude.use('user')
      const me = await user.id()
      await db.collection(`data/users/${me}`).doc('notiz').set({ text: 'privat' })
      const mine = await db.collection(`data/users/${me}`).get()
      expect(mine.docs.map((d: { ref: { path: string } }) => d.ref.path)).toEqual([`data/users/${me}/notiz`])
      // dahinter liegt es im privaten Bereich users/<ich>/data
      const store = await claude.use('store')
      expect((await store.doc(`users/${me}/data/notiz`).get()).data).toEqual({ text: 'privat' })
    } finally {
      close()
    }
  })

  it('sample und sample.json, room mit onPeers; unbekannte Namen null', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], ask: true })
    const { claude, close } = page(['store', 'room', 'ask'])
    try {
      const sample = await claude.use('sample')
      const seen: string[] = []
      answer = () => 'Hallo Welt'
      expect(await sample('Sag hallo', { onText: ({ text }: { text: string }) => seen.push(text) })).toEqual({ text: 'Hallo Welt', truncated: false })
      expect(seen.at(-1)).toBe('Hallo Welt')
      answer = () => '```json\n{"a": [1, 2]}\n```'
      expect(await sample.json('Gib JSON')).toEqual({ a: [1, 2] })
      answer = () => 'kein json'
      await expect(sample.json('Gib JSON')).rejects.toMatchObject({ code: 'invalid_json' })
      expect(await sample.limits()).toMatchObject({ available: true, images: false })
      const ac = new AbortController()
      ac.abort()
      await expect(sample('x', { signal: ac.signal })).rejects.toMatchObject({ code: 'cancelled' })
      const r = await claude.use('room')
      const peers = await new Promise<{ you: boolean; state: Record<string, unknown> }[]>((resolve) => {
        r.onPeers((p: { you: boolean; state: Record<string, unknown> }[]) => p.some((x) => x.state.name === 'Ich') && resolve(p))
        void r.presence({ name: 'Ich' })
      })
      expect(peers).toEqual([expect.objectContaining({ you: true, state: { name: 'Ich' } })])
      expect(Object.isFrozen(r)).toBe(true)
      expect(await claude.use('assets')).toBeNull()
      expect(await claude.use('artifact')).toBeNull()
    } finally {
      close()
    }
  })

  it('ohne ask-Fähigkeit: sample null', async () => {
    const { claude, close } = page(['store'])
    try {
      expect(await claude.use('sample')).toBeNull()
      expect(await claude.use('room')).toBeNull()
      expect(await claude.use('db')).not.toBeNull()
    } finally {
      close()
    }
  })
})

describe('Import von Claude-Fähigkeiten', () => {
  it('bildet db, room, sample, downloads und mcp ab und warnt bei allem, was nicht passt', () => {
    const r = manifestFromClaude(
      {
        db: { rules: [{ path: 'votes', read: 'view', write: 'self' }, { path: 'votes/{self}', write: 'interact' }, { path: 'raeume/{id}/nachrichten', read: 'view', write: 'owner' }, { path: 'data/users/{self}' }] },
        room: { topics: { move: 'interact', boss: 'view' } },
        sample: { webSearch: true },
        downloads: true,
        user: {},
        assets: {},
        mcp: { servers: [{ server: 'Linear', tools: ['list_issues', 'create_issue'] }, { server: 'host:files', tools: ['read'] }] }
      },
      (server) => (server === 'linear' ? { list_issues: true, create_issue: false } : null)
    )
    expect(r.manifest.capabilities).toEqual({
      store: { rules: { votes: { read: 'view', write: 'owner' }, 'raeume/*/nachrichten': { read: 'view', write: 'owner' } } },
      room: { topics: { move: 'interact' } },
      ask: {},
      downloads: {},
      mcp: { servers: [{ server: 'linear', tools: ['list_issues'], write: ['create_issue'] }, { server: 'files', tools: ['read'] }] }
    })
    const w = r.warnings.join('\n')
    expect(w).toMatch(/self/)
    expect(w).toMatch(/boss/)
    expect(w).toMatch(/Websuche/)
    expect(w).toMatch(/assets/)
    expect(w).toMatch(/create_issue/)
    expect(w).toMatch(/lokaler Server/)
    expect(w).not.toMatch(/user/)
  })
  it('false heißt nicht erklärt', () => {
    const r = manifestFromClaude({ db: {}, downloads: false, sample: false, room: false, assets: false })
    expect(r.manifest.capabilities).toEqual({ store: { rules: {} } })
    expect(r.warnings).toEqual([])
  })
  it('artifact_declare nimmt claude_capabilities, aber nicht zusammen mit capabilities', () => {
    const s = { projectId, threadId: null }
    const { summary } = declareArtifactForTool(s, artifactId, { claude_capabilities: { db: {}, room: {}, sample: {} } })
    expect(summary).toMatch(/Raum/)
    expect(summary).toMatch(/Hinweise zur Übernahme/)
    expect(runtimeInfo(artifactId, v())!.store).toEqual({ rules: {} })
    expect(() => declareArtifactForTool(s, artifactId, { capabilities: { store: {} }, claude_capabilities: { db: {} } })).toThrow(/nicht beides/)
    // zurück auf das Test-Manifest
    declareArtifactForTool(s, artifactId, { capabilities: { room: { topics: { chef: 'admin' } }, ask: {}, store: {} } })
  })
})
