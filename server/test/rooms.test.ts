// Räume von Live-Seiten (Stufe 4): Weiterreichen über den Live-Kanal mit echten WebSockets – nur an andere
// Verbindungen im selben Raum, nur für Mitglieder (keine Gäste), nichts gespeichert, Absender vom Server gestempelt.
import { SERVER_FEATURE_ROOM_RELAY, type MemberGrant } from '@alraune/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { harness, PG_URL, type Harness } from './helpers'
import { grantFor, person, requester, sharedSpace, target, type Person } from './share-helpers'
import { RoomHub, ROOM_LIMITS } from '../src/live-rooms'

const TAG = 'A'.repeat(22)
const TAG2 = 'B'.repeat(22)

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  let port = 0
  const open: WebSocket[] = []
  beforeEach(async () => {
    h = await harness(kind)
    await h.app.listen({ host: '127.0.0.1', port: 0 })
    const addr = h.app.server.address()
    port = typeof addr === 'object' && addr ? addr.port : 0
  })
  afterEach(async () => {
    for (const ws of open.splice(0)) ws.close()
    await h.close()
  })
  const req = requester(() => h)

  /** Angemeldeter Live-Kanal; messages sammelt alles nach hello */
  async function live(p: Person) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
    open.push(ws)
    const messages: Record<string, unknown>[] = []
    let hello: Record<string, unknown> | null = null
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as Record<string, unknown>
      if (m.type === 'hello') hello = m
      else if (String(m.type).startsWith('room.')) messages.push(m) // Feed-/Teilen-Meldungen gehören nicht zum Test
    })
    await new Promise((r) => ws.on('open', r))
    ws.send(JSON.stringify({ type: 'auth', token: p.s.token }))
    for (let i = 0; i < 200 && !hello; i++) await new Promise((r) => setTimeout(r, 10))
    return { ws, messages, hello: hello as Record<string, unknown> | null, send: (m: object) => ws.send(JSON.stringify(m)) }
  }
  const settle = () => new Promise((r) => setTimeout(r, 120))

  async function team(role: MemberGrant['role']) {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const sp = await sharedSpace(req, anna)
    expect((await req(anna.s, 'POST', `/v1/spaces/${sp.space}/members`, await grantFor(anna.id, sp.space, target(ben), role, 1, sp.key))).statusCode).toBe(201)
    return { anna, ben, ...sp }
  }

  it('meldet die Fähigkeit und reicht an andere im selben Raum weiter, Absender gestempelt', async () => {
    const { anna, ben, object } = await team('viewer')
    expect((await req(anna.s, 'GET', '/v1/info')).json().features).toContain(SERVER_FEATURE_ROOM_RELAY)
    const a = await live(anna)
    const b = await live(ben)
    const b2 = await live(ben) // zweites Gerät von ben, anderer Raum
    expect(a.hello?.features).toEqual([SERVER_FEATURE_ROOM_RELAY])
    a.send({ type: 'room.join', object, tag: TAG })
    b.send({ type: 'room.join', object, tag: TAG })
    b2.send({ type: 'room.join', object, tag: TAG2 })
    await settle()
    a.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.verschlossen' })
    await settle()
    expect(b.messages).toEqual([{ type: 'room.msg', object, tag: TAG, kv: 1, body: 'a1.verschlossen', from: { account: anna.s.accountId, conn: expect.any(String) } }])
    expect(a.messages).toEqual([]) // nicht an sich selbst
    expect(b2.messages).toEqual([]) // anderer Raum
    // Lesende dürfen im Raum senden (Anwesenheit); was sie senden dürfen, prüfen die Apps
    b.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.von-ben' })
    await settle()
    expect(a.messages.map((m) => m.body)).toEqual(['a1.von-ben'])
    // nichts gespeichert: das Log des Objekts bleibt leer
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries).toEqual([])
    // Verbindung zu: die anderen im Raum erfahren es
    const conn = (b.messages[0].from as { conn: string }).conn
    a.ws.close()
    await settle()
    expect(b.messages.at(-1)).toEqual({ type: 'room.left', conn })
    expect(b2.messages).toEqual([])
  })

  it('kein Raum für Fremde, Gäste, unbekannte Objekte, falsche Marken; ohne Betreten kein Senden', async () => {
    const { anna, ben, object, space, key } = await team('editor')
    const cleo = await person(h, 'cleo@example.org')
    const a = await live(anna)
    const c = await live(cleo)
    a.send({ type: 'room.join', object, tag: TAG })
    c.send({ type: 'room.join', object, tag: TAG }) // kein Mitglied
    c.send({ type: 'room.join', object: 'gibt-es-nicht', tag: TAG })
    await settle()
    c.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.fremd' })
    await settle()
    expect(a.messages).toEqual([])
    // Gast
    const dora = await person(h, 'dora@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'guest', 1, key))).statusCode).toBe(201)
    const d = await live(dora)
    d.send({ type: 'room.join', object, tag: TAG })
    await settle()
    d.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.gast' })
    // kaputte Marke, kaputtes JSON, zu groß
    const b = await live(ben)
    b.send({ type: 'room.join', object, tag: 'kurz' })
    b.ws.send('{kaputt')
    b.send({ type: 'room.join', object, tag: TAG })
    await settle()
    b.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'x'.repeat(25 * 1024) })
    b.send({ type: 'room.send', object, tag: TAG, kv: 'eins', body: 'a1.x' })
    await settle()
    expect(a.messages).toEqual([])
    // Verbindung bleibt brauchbar
    b.send({ type: 'room.send', object, tag: TAG, kv: 2, body: 'a1.ok' })
    await settle()
    expect(a.messages.map((m) => m.body)).toEqual(['a1.ok'])
    expect(b.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('der Reihe nach: Senden direkt nach dem Betreten kommt an', async () => {
    const { anna, ben, object } = await team('editor')
    const a = await live(anna)
    a.send({ type: 'room.join', object, tag: TAG })
    await settle()
    const b = await live(ben)
    b.send({ type: 'room.join', object, tag: TAG })
    b.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.sofort' })
    await settle()
    expect(a.messages.map((m) => m.body)).toEqual(['a1.sofort'])
  })

  it('vor der Anmeldung: große Nachricht schließt die Verbindung', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
    open.push(ws)
    await new Promise((r) => ws.on('open', r))
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)))
    ws.send(JSON.stringify({ type: 'auth', token: 'x'.repeat(5000) }))
    expect(await closed).toBe(4401)
  })
}

describe('Räume (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Räume (Postgres)', () => suite('postgres'))

describe('RoomHub', () => {
  const sock = () => {
    const sent: string[] = []
    return { sent, socket: { send: (d: string) => sent.push(d), readyState: 1 } }
  }
  it('Grenzen: Takt, Räume je Verbindung, Größe; erneute Prüfung nach 60 s', () => {
    const hub = new RoomHub()
    const x = sock()
    const y = sock()
    const cx = hub.conn(x.socket, 'acc-x', 0)
    const cy = hub.conn(y.socket, 'acc-y', 0)
    expect(hub.join(cx, 'o', TAG, 0)).toBe(true)
    expect(hub.join(cy, 'o', TAG, 0)).toBe(true)
    let ok = 0
    for (let i = 0; i < ROOM_LIMITS.burst + 20; i++) if (hub.send(cx, 'o', TAG, 1, 'b', 0)) ok++
    expect(ok).toBe(ROOM_LIMITS.burst)
    expect(hub.send(cx, 'o', TAG, 1, 'b', 1000)).toBe(true) // Eimer füllt sich wieder
    expect(hub.send(cx, 'o', TAG, 1, 'x'.repeat(24 * 1024 + 1), 5000)).toBe(false)
    expect(hub.needsRecheck(cx, 'o', TAG, 30_000)).toBe(false)
    expect(hub.needsRecheck(cx, 'o', TAG, 61_000)).toBe(true)
    expect(hub.needsRecheck(cx, 'o', TAG2, 0)).toBeNull()
    for (let i = 0; i < ROOM_LIMITS.roomsPerConn + 5; i++) hub.join(cx, 'o', String(i).padStart(22, 'r'), 0)
    expect(cx.rooms.size).toBe(ROOM_LIMITS.roomsPerConn)
    hub.drop(cx)
    expect(cx.rooms.size).toBe(0)
    expect(JSON.parse(y.sent.at(-1)!)).toEqual({ type: 'room.left', conn: cx.id })
  })
  it('Zuhörer: regelmäßig neu zu prüfen, ungeprüft nach 3 Minuten taub; geschlossene Verbindung betritt nichts mehr', () => {
    const hub = new RoomHub()
    const x = sock()
    const y = sock()
    const cx = hub.conn(x.socket, 'acc-x', 0)
    const cy = hub.conn(y.socket, 'acc-y', 0)
    hub.join(cx, 'o', TAG, 0)
    hub.join(cy, 'o', TAG, 0)
    expect(hub.stale(30_000)).toEqual([])
    expect(hub.stale(61_000).map((s) => s.conn.id).sort()).toEqual([cx.id, cy.id].sort())
    // x sendet weiter (und wird dabei neu geprüft), y wird nie neu geprüft
    hub.join(cx, 'o', TAG, 170_000)
    expect(hub.send(cx, 'o', TAG, 1, 'b', 170_000)).toBe(true)
    expect(y.sent.length).toBe(1)
    hub.join(cx, 'o', TAG, 200_000)
    expect(hub.send(cx, 'o', TAG, 1, 'b', 200_000)).toBe(true)
    expect(y.sent.length).toBe(1)
    hub.drop(cy)
    expect(hub.join(cy, 'o', TAG, 200_000)).toBe(false)
    // Auffrischen holt einen verlassenen Raum nicht zurück
    hub.leave(cx, 'o', TAG)
    hub.refresh(cx, 'o', TAG, 210_000)
    expect(cx.rooms.size).toBe(0)
    hub.join(cx, 'o', TAG, 210_000)
    hub.refresh(cx, 'o', TAG, 300_000)
    expect(hub.needsRecheck(cx, 'o', TAG, 300_000)).toBe(false)
  })
})
