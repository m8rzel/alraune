// Räume von Live-Seiten über Geräte und Personen hinweg (Stufe 4): Transport für runtime/room.ts über den Live-Kanal.
// Nur wenn der Server Räume weiterreicht (hello.features enthält ROOM_RELAY_FEATURE), sonst bleibt es bei diesem Gerät.
// Der Server sieht je Raum nur Objekt und Marke (artifactTag(objekt, 'room:<artifact>/<raum>')) und leitet an die
// Verbindungen weiter, die ihn betreten haben – gespeichert wird nichts. Inhalte sind mit dem Inhalts-Schlüssel des
// Projekts verschlossen; Absender (Konto, Verbindung) stempelt der Server, die Stufe des Absenders an der Seite bestimmt
// der Empfänger selbst (Rolle im Bereich, Einschränkung am Artefakt).
// Ehrlich: Themen-Rechte setzen die Apps durch, nicht der Server – wer das Projekt lesen kann, kann auch mithören.
import { artifactTag, openJson, sealJson } from '@protocol'
import type { DocKey } from './collab-local'
import { openRooms, roomConnGone, roomIncoming, setRoomTransport, type RoomAddress, type RoomWire } from '../runtime/room'

export const ROOM_RELAY_FEATURE = 'room-relay'
/** Verschlossener Inhalt höchstens (der Server lehnt größere ab) */
export const ROOM_BODY_MAX = 24 * 1024
/** wartende empfangene Nachrichten; darüber wird verworfen (Anwesenheit kommt mit dem Herzschlag wieder) */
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
  /** Marke → Raum (nur betretene) */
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

  // Nacheinander je Raum senden, damit z. B. hello vor presence ankommt
  let chain: Promise<void> = Promise.resolve()
  const queue = (job: () => Promise<void>) => {
    chain = chain.then(job).catch(() => undefined)
  }
  // Empfang in eigener, begrenzter Kette: fremde Nachrichten halten das eigene Senden nicht auf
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
    // (wieder) verbunden: offene Räume neu betreten und Anwesenheit erfragen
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
      // nach den noch wartenden Nachrichten dieser Verbindung, sonst taucht sie wieder auf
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
