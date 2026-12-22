// Rooms of live pages across devices and people (level 4): transport for runtime/room.ts via the live channel.
// Only if the server relays rooms (hello.features contains ROOM_RELAY_FEATURE), otherwise it stays on this device.
// Per room the server only sees object and tag (artifactTag(object, 'room:<artifact>/<room>')) and forwards to the
// connections that have joined it – nothing is stored. Contents are sealed with the project's content key;
// the server stamps the sender (account, connection), the recipient determines the sender's level on the page
// itself (role in the space, restriction on the artifact).
// Honestly: topic permissions are enforced by the apps, not the server – whoever can read the project can also listen in.
import { artifactTag, openJson, sealJson } from '@protocol'
import type { DocKey } from './collab-local'
import { openRooms, roomConnGone, roomIncoming, setRoomTransport, type RoomAddress, type RoomWire } from '../runtime/room'

export const ROOM_RELAY_FEATURE = 'room-relay'
/** Maximum sealed content (the server rejects larger ones) */
export const ROOM_BODY_MAX = 24 * 1024
/** waiting received messages; above this they are discarded (presence comes back with the heartbeat) */
const INBOX_MAX = 500

export interface RoomRelayEngine {
  onLiveRoom(fn: (m: Record<string, unknown>) => void): void
  liveHas(feature: string): boolean
  liveSend(m: object): boolean
  roomContext(projectId: string): Promise<{ objectId: string; key: Uint8Array; version: number } | null>
  roomKey(objectId: string, version: number): Promise<Uint8Array | null>
  roomLevelOf(objectId: string, account: string, designDoc: DocKey): Promise<'view' | 'interact' | 'admin'>
}

const aad = (objectId: string, tag: string) => `alraune-room-v1\n${objectId}\n${tag}`

interface Joined {
  addr: RoomAddress
  objectId: string
}

export function startRoomRelay(engine: RoomRelayEngine): void {
  /** Tag → room (joined ones only) */
  const byTag = new Map<string, Joined>()
  const keyOf = (a: RoomAddress) => `${a.artifactId}\n${a.room}`
  const tagOf = new Map<string, string>()

  async function join(a: RoomAddress): Promise<void> {
    if (!engine.liveHas(ROOM_RELAY_FEATURE)) return
    const ctx = await engine.roomContext(a.projectId).catch(() => null)
    if (!ctx) return
    const tag = await artifactTag(ctx.objectId, `room:${a.artifactId}/${a.room}`)
    byTag.set(tag, { addr: a, objectId: ctx.objectId })
    tagOf.set(keyOf(a), tag)
    engine.liveSend({ type: 'room.join', object: ctx.objectId, tag })
  }

  async function send(a: RoomAddress, msg: RoomWire): Promise<void> {
    const tag = tagOf.get(keyOf(a))
    if (!tag || !engine.liveHas(ROOM_RELAY_FEATURE)) return
    const ctx = await engine.roomContext(a.projectId).catch(() => null)
    if (!ctx) return
    const body = await sealJson(ctx.key, msg, aad(ctx.objectId, tag))
    if (body.length > ROOM_BODY_MAX) return
    engine.liveSend({ type: 'room.send', object: ctx.objectId, tag, kv: ctx.version, body })
  }

  // Send sequentially per room so that e.g. hello arrives before presence
  let chain: Promise<void> = Promise.resolve()
  const queue = (job: () => Promise<void>) => {
    chain = chain.then(job).catch(() => undefined)
  }
  // Receive in an own, bounded chain: others' messages do not hold up own sending
  let inbox: Promise<void> = Promise.resolve()
  let waiting = 0
  const receive = (job: () => Promise<void> | void) => {
    if (waiting >= INBOX_MAX) return
    waiting++
    inbox = inbox
      .then(job)
      .catch(() => undefined)
      .finally(() => void waiting--)
  }

  setRoomTransport({
    join: (a) => queue(() => join(a)),
    leave: (a) =>
      queue(async () => {
        const tag = tagOf.get(keyOf(a))
        if (!tag) return
        const j = byTag.get(tag)
        tagOf.delete(keyOf(a))
        byTag.delete(tag)
        if (j) engine.liveSend({ type: 'room.leave', object: j.objectId, tag })
      }),
    send: (a, msg) => queue(() => send(a, msg))
  })

  engine.onLiveRoom((m) => {
    if (m.type === 'room.reset') {
      roomConnGone(null)
      return
    }
    // (re)connected: rejoin open rooms and ask for presence
    if (m.type === 'hello') {
      byTag.clear()
      tagOf.clear()
      for (const { instances, ...a } of openRooms())
        queue(async () => {
          await join(a)
          for (const inst of instances) await send(a, { k: 'hello', inst })
        })
      return
    }
    if (m.type === 'room.left' && typeof m.conn === 'string') {
      // after the still waiting messages of this connection, otherwise it shows up again
      const conn = m.conn
      receive(() => roomConnGone(conn))
      return
    }
    if (m.type !== 'room.msg' || typeof m.tag !== 'string' || typeof m.body !== 'string' || typeof m.kv !== 'number') return
    const j = byTag.get(m.tag)
    const from = m.from as { account?: unknown; conn?: unknown } | undefined
    if (!j || j.objectId !== m.object || typeof from?.account !== 'string' || typeof from.conn !== 'string' || m.body.length > ROOM_BODY_MAX) return
    const tag = m.tag
    const body = m.body
    const kv = m.kv
    const account = from.account
    const conn = from.conn
    receive(async () => {
      const key = await engine.roomKey(j.objectId, kv)
      if (!key) return
      const payload = await openJson<unknown>(key, body, aad(j.objectId, tag)).catch(() => null)
      if (payload === null) return
      const level = await engine.roomLevelOf(j.objectId, account, `design:${j.addr.artifactId}` as DocKey)
      roomIncoming(j.addr, { conn, user: account, level }, payload)
    })
  })
}
