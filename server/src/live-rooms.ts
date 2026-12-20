// Räume von Live-Seiten (Stufe 4): Weiterreichen verschlossener Kurznachrichten zwischen den Verbindungen, die denselben
// Raum (Objekt + Marke) betreten haben. Nichts wird gespeichert. Mitgliedschaft prüft app.ts beim Betreten, beim Senden
// nach mehr als 60 s und für alle Zuhörer regelmäßig (stale → recheck); wer länger als 3 Minuten ungeprüft ist, bekommt
// nichts mehr. Themen-Rechte setzen die Apps durch (der Server sieht keine Inhalte).
import { randomBytes } from 'node:crypto'
import { ROOM_BODY_MAX, type RoomServerMessage } from '@alraune/protocol'

export const ROOM_LIMITS = {
  roomsPerConn: 20,
  connsPerRoom: 200,
  /** Nachrichten je Verbindung: Eimer mit 100, füllt sich mit 50 pro Sekunde */
  burst: 100,
  perSecond: 50,
  recheckMs: 60_000,
  /** ungeprüft länger als das: bekommt keine Nachrichten mehr (falls die regelmäßige Prüfung hängt) */
  deafMs: 180_000,
  /** wartende Nachrichten je Verbindung (app.ts verarbeitet der Reihe nach) */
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
  /** Raum → Zeitpunkt der letzten Mitgliedschaftsprüfung */
  rooms: Map<string, number>
  tokens: number
  at: number
  /** Verbindung zu: nimmt keinen Raum mehr an (auch nicht nach einer noch laufenden Prüfung) */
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

  /** false: zu viele Räume oder voller Raum */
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
    // kein room.left: die App meldet das Verlassen eines Raums selbst (verschlossen); room.left heißt „Verbindung weg“
  }

  /** Muss die Mitgliedschaft neu geprüft werden (Raum betreten, aber länger her)? null = nicht im Raum */
  needsRecheck(c: RoomConn, object: string, tag: string, now = Date.now()): boolean | null {
    const at = c.rooms.get(`${object}/${tag}`)
    if (at === undefined) return null
    return now - at > ROOM_LIMITS.recheckMs
  }

  /** An alle anderen Verbindungen im Raum; false = nicht im Raum, zu groß oder zu schnell */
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

  /** Prüfung bestanden: nur auffrischen, nie neu betreten (ein room.leave während der Prüfung bleibt gültig) */
  refresh(c: RoomConn, object: string, tag: string, now = Date.now()): void {
    const key = `${object}/${tag}`
    if (!c.closed && c.rooms.has(key)) c.rooms.set(key, now)
  }

  /** Räume, deren Mitgliedschaftsprüfung älter als recheckMs ist (für die regelmäßige Prüfung) */
  stale(now = Date.now()): { conn: RoomConn; object: string; tag: string }[] {
    const out: { conn: RoomConn; object: string; tag: string }[] = []
    for (const set of this.rooms.values())
      for (const c of set)
        for (const [key, at] of c.rooms) {
          if (now - at <= ROOM_LIMITS.recheckMs) continue
          const i = key.lastIndexOf('/')
          out.push({ conn: c, object: key.slice(0, i), tag: key.slice(i + 1) })
        }
    // eine Verbindung steht in mehreren Räumen: doppelte Einträge entfernen
    return [...new Map(out.map((x) => [`${x.conn.id}/${x.object}/${x.tag}`, x])).values()]
  }

  /** Verbindung zu: aus allen Räumen, die anderen dort erfahren es */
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
