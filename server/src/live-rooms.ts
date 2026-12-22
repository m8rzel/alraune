// Rooms of live pages (stage 4): relaying sealed short messages between the connections that have entered the same
// room (object + tag). Nothing is stored. app.ts checks membership on entry, on sending
// after more than 60 s and regularly for all listeners (stale → recheck); whoever has been unchecked for longer than 3 minutes gets
// nothing anymore. Topic permissions are enforced by the apps (the server sees no contents).
import { randomBytes } from 'node:crypto'
import { ROOM_BODY_MAX, type RoomServerMessage } from '@alraune/protocol'

export const ROOM_LIMITS = {
  roomsPerConn: 20,
  connsPerRoom: 200,
  /** Messages per connection: bucket of 100, refills at 50 per second */
  burst: 100,
  perSecond: 50,
  recheckMs: 60_000,
  /** unchecked for longer than this: receives no more messages (in case the regular check hangs) */
  deafMs: 180_000,
  /** pending messages per connection (app.ts processes them in order) */
  queue: 200
}

export const TAG_RE = /^[A-Za-z0-9_-]{22}$/

export interface RoomSocket {
  send(data: string): void
  readonly readyState: number
}

export interface RoomConn {
  id: string
  accountId: string
  socket: RoomSocket
  /** room → time of the last membership check */
  rooms: Map<string, number>
  tokens: number
  at: number
  /** connection closed: accepts no more rooms (not even after a check still in progress) */
  closed: boolean
}

export class RoomHub {
  private readonly rooms = new Map<string, Set<RoomConn>>()

  conn(socket: RoomSocket, accountId: string, now = Date.now()): RoomConn {
    return { id: randomBytes(9).toString('base64url'), accountId, socket, rooms: new Map(), tokens: ROOM_LIMITS.burst, at: now, closed: false }
  }

  private take(c: RoomConn, now: number): boolean {
    c.tokens = Math.min(ROOM_LIMITS.burst, c.tokens + ((now - c.at) / 1000) * ROOM_LIMITS.perSecond)
    c.at = now
    if (c.tokens < 1) return false
    c.tokens -= 1
    return true
  }

  /** false: too many rooms or room full */
  join(c: RoomConn, object: string, tag: string, now = Date.now()): boolean {
    const key = `${object}/${tag}`
    if (c.closed) return false
    if (c.rooms.has(key)) {
      c.rooms.set(key, now)
      return true
    }
    if (c.rooms.size >= ROOM_LIMITS.roomsPerConn) return false
    let set = this.rooms.get(key)
    if (set && set.size >= ROOM_LIMITS.connsPerRoom) return false
    if (!set) this.rooms.set(key, (set = new Set()))
    set.add(c)
    c.rooms.set(key, now)
    return true
  }

  leave(c: RoomConn, object: string, tag: string): void {
    const key = `${object}/${tag}`
    if (!c.rooms.delete(key)) return
    const set = this.rooms.get(key)
    set?.delete(c)
    if (set && !set.size) this.rooms.delete(key)
    // no room.left: the app reports leaving a room itself (sealed); room.left means "connection gone"
  }

  /** Does membership need to be rechecked (room entered, but a while ago)? null = not in the room */
  needsRecheck(c: RoomConn, object: string, tag: string, now = Date.now()): boolean | null {
    const at = c.rooms.get(`${object}/${tag}`)
    if (at === undefined) return null
    return now - at > ROOM_LIMITS.recheckMs
  }

  /** To all other connections in the room; false = not in the room, too large or too fast */
  send(c: RoomConn, object: string, tag: string, kv: number, body: string, now = Date.now()): boolean {
    const set = this.rooms.get(`${object}/${tag}`)
    if (!set?.has(c) || body.length > ROOM_BODY_MAX || !this.take(c, now)) return false
    const msg = JSON.stringify({ type: 'room.msg', object, tag, kv, body, from: { account: c.accountId, conn: c.id } } satisfies RoomServerMessage)
    for (const o of set) {
      if (o === c || o.socket.readyState !== 1) continue
      const checked = o.rooms.get(`${object}/${tag}`) ?? 0
      if (now - checked > ROOM_LIMITS.deafMs) continue
      o.socket.send(msg)
    }
    return true
  }

  /** Check passed: only refresh, never re-enter (a room.leave during the check stays valid) */
  refresh(c: RoomConn, object: string, tag: string, now = Date.now()): void {
    const key = `${object}/${tag}`
    if (!c.closed && c.rooms.has(key)) c.rooms.set(key, now)
  }

  /** Rooms whose membership check is older than recheckMs (for the regular check) */
  stale(now = Date.now()): { conn: RoomConn; object: string; tag: string }[] {
    const out: { conn: RoomConn; object: string; tag: string }[] = []
    for (const set of this.rooms.values())
      for (const c of set)
        for (const [key, at] of c.rooms) {
          if (now - at <= ROOM_LIMITS.recheckMs) continue
          const i = key.lastIndexOf('/')
          out.push({ conn: c, object: key.slice(0, i), tag: key.slice(i + 1) })
        }
    // a connection is in several rooms: remove duplicate entries
    return [...new Map(out.map((x) => [`${x.conn.id}/${x.object}/${x.tag}`, x])).values()]
  }

  /** Connection closed: out of all rooms, the others there are notified */
  drop(c: RoomConn): void {
    c.closed = true
    const others = new Set<RoomConn>()
    for (const key of c.rooms.keys()) {
      const set = this.rooms.get(key)
      set?.delete(c)
      if (set && !set.size) this.rooms.delete(key)
      for (const o of set ?? []) others.add(o)
    }
    c.rooms.clear()
    this.tellLeft(c, others)
  }

  private tellLeft(c: RoomConn, to: Iterable<RoomConn> | undefined): void {
    const msg = JSON.stringify({ type: 'room.left', conn: c.id } satisfies RoomServerMessage)
    for (const o of to ?? []) if (o.socket.readyState === 1) o.socket.send(msg)
  }

  get size(): number {
    return this.rooms.size
  }
}
