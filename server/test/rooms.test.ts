// Rooms of live pages (stage 4): relaying over the live channel with real WebSockets – only to other
// connections in the same room, only for members (no guests), nothing stored, sender stamped by the server.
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

  /** Authenticated live channel; messages collects everything after hello */
  async function live(p: Person) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
    open.push(ws)
    const messages: Record<string, unknown>[] = []
    let hello: Record<string, unknown> | null = null
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as Record<string, unknown>
      if (m.type === 'hello') hello = m
      else if (String(m.type).startsWith('room.')) messages.push(m) // feed/sharing notifications are not part of the test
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

  it('reports the capability and relays to others in the same room, sender stamped', async () => {
    const { anna, ben, object } = await team('viewer')
    expect((await req(anna.s, 'GET', '/v1/info')).json().features).toContain(SERVER_FEATURE_ROOM_RELAY)
    const a = await live(anna)
    const b = await live(ben)
    const b2 = await live(ben) // second device of ben, different room
    expect(a.hello?.features).toEqual([SERVER_FEATURE_ROOM_RELAY])
    a.send({ type: 'room.join', object, tag: TAG })
    b.send({ type: 'room.join', object, tag: TAG })
    b2.send({ type: 'room.join', object, tag: TAG2 })
    await settle()
    a.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.verschlossen' })
    await settle()
    expect(b.messages).toEqual([{ type: 'room.msg', object, tag: TAG, kv: 1, body: 'a1.verschlossen', from: { account: anna.s.accountId, conn: expect.any(String) } }])
    expect(a.messages).toEqual([]) // not to itself
    expect(b2.messages).toEqual([]) // different room
    // readers may send in the room (presence); what they may send is checked by the apps
    b.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.von-ben' })
    await settle()
    expect(a.messages.map((m) => m.body)).toEqual(['a1.von-ben'])
    // nothing stored: the object's log stays empty
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries).toEqual([])
    // connection closed: the others in the room are notified
    const conn = (b.messages[0].from as { conn: string }).conn
    a.ws.close()
    await settle()
    expect(b.messages.at(-1)).toEqual({ type: 'room.left', conn })
    expect(b2.messages).toEqual([])
  })

  it('no room for strangers, guests, unknown objects, wrong tags; no sending without entering', async () => {
    const { anna, ben, object, space, key } = await team('editor')
    const cleo = await person(h, 'cleo@example.org')
    const a = await live(anna)
    const c = await live(cleo)
    a.send({ type: 'room.join', object, tag: TAG })
    c.send({ type: 'room.join', object, tag: TAG }) // not a member
    c.send({ type: 'room.join', object: 'gibt-es-nicht', tag: TAG })
    await settle()
    c.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.fremd' })
    await settle()
    expect(a.messages).toEqual([])
    // guest
    const dora = await person(h, 'dora@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'guest', 1, key))).statusCode).toBe(201)
    const d = await live(dora)
    d.send({ type: 'room.join', object, tag: TAG })
    await settle()
    d.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'a1.gast' })
    // broken tag, broken JSON, too large
    const b = await live(ben)
    b.send({ type: 'room.join', object, tag: 'kurz' })
    b.ws.send('{kaputt')
    b.send({ type: 'room.join', object, tag: TAG })
    await settle()
    b.send({ type: 'room.send', object, tag: TAG, kv: 1, body: 'x'.repeat(25 * 1024) })
    b.send({ type: 'room.send', object, tag: TAG, kv: 'eins', body: 'a1.x' })
    await settle()
    expect(a.messages).toEqual([])
    // connection stays usable
    b.send({ type: 'room.send', object, tag: TAG, kv: 2, body: 'a1.ok' })
    await settle()
    expect(a.messages.map((m) => m.body)).toEqual(['a1.ok'])
    expect(b.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('in order: sending directly after entering arrives', async () => {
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

  it('before authentication: a large message closes the connection', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
    open.push(ws)
    await new Promise((r) => ws.on('open', r))
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)))
    ws.send(JSON.stringify({ type: 'auth', token: 'x'.repeat(5000) }))
    expect(await closed).toBe(4401)
  })
}

describe('Rooms (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Rooms (Postgres)', () => suite('postgres'))

describe('RoomHub', () => {
  const sock = () => {
    const sent: string[] = []
    return { sent, socket: { send: (d: string) => sent.push(d), readyState: 1 } }
  }
  it('limits: rate, rooms per connection, size; recheck after 60 s', () => {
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
    expect(hub.send(cx, 'o', TAG, 1, 'b', 1000)).toBe(true) // bucket refills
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
  it('listeners: to be rechecked regularly, deaf after 3 minutes unchecked; a closed connection enters nothing anymore', () => {
    const hub = new RoomHub()
    const x = sock()
    const y = sock()
    const cx = hub.conn(x.socket, 'acc-x', 0)
    const cy = hub.conn(y.socket, 'acc-y', 0)
    hub.join(cx, 'o', TAG, 0)
    hub.join(cy, 'o', TAG, 0)
    expect(hub.stale(30_000)).toEqual([])
    expect(hub.stale(61_000).map((s) => s.conn.id).sort()).toEqual([cx.id, cy.id].sort())
    // x keeps sending (and is rechecked in the process), y is never rechecked
    hub.join(cx, 'o', TAG, 170_000)
    expect(hub.send(cx, 'o', TAG, 1, 'b', 170_000)).toBe(true)
    expect(y.sent.length).toBe(1)
    hub.join(cx, 'o', TAG, 200_000)
    expect(hub.send(cx, 'o', TAG, 1, 'b', 200_000)).toBe(true)
    expect(y.sent.length).toBe(1)
    hub.drop(cy)
    expect(hub.join(cy, 'o', TAG, 200_000)).toBe(false)
    // refreshing does not bring back a left room
    hub.leave(cx, 'o', TAG)
    hub.refresh(cx, 'o', TAG, 210_000)
    expect(cx.rooms.size).toBe(0)
    hub.join(cx, 'o', TAG, 210_000)
    hub.refresh(cx, 'o', TAG, 300_000)
    expect(hub.needsRecheck(cx, 'o', TAG, 300_000)).toBe(false)
  })
})
