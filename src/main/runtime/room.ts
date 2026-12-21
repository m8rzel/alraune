// Live-Artefakte (Stufe 4), Fähigkeit room: wer eine Seite gerade offen hat – Anwesenheit (presence) und kurze
// Ereignisse (emit/on). Nichts wird gespeichert. Auf diesem Gerät verteilt der Hauptprozess selbst an alle offenen
// Seiten-Instanzen; zu anderen Geräten und Personen geht es über einen Transport (sync/room-relay.ts: verschlossen mit
// dem Bereichsschlüssel über den Live-Kanal), sofern der Server Räume weiterreicht.
import type { RoomLevel, RoomPeer, RuntimePush } from '@shared/api/runtime'
import { t } from '@shared/i18n'

export const ROOM_LIMITS = {
  eventBytes: 16 * 1024,
  presenceBytes: 4 * 1024,
  /** Nachrichten je Instanz: Eimer mit 40, füllt sich mit 20 pro Sekunde */
  burst: 40,
  perSecond: 20,
  roomsPerInstance: 10,
  peers: 200,
  nameLength: 64,
  /** Anwesenheit wird so oft erneut gesendet; wer so lange nichts schickt, gilt als weg */
  heartbeatMs: 15_000,
  expireMs: 45_000
}

export const ROOM_NAME_RE = /^[A-Za-z0-9_.:-]{0,64}$/
export const ROOM_TOPIC_RE = /^[A-Za-z0-9_.:-]{1,64}$/

/** Was zwischen Geräten läuft (im Umschlag verschlossen); inst = Seiten-Instanz beim Absender */
export type RoomWire =
  | { k: 'event'; inst: string; event: string; data: unknown }
  | { k: 'presence'; inst: string; state: Record<string, unknown> }
  /** Neu im Raum: bitte eure Anwesenheit schicken */
  | { k: 'hello'; inst: string }
  | { k: 'bye'; inst: string }

export interface RoomAddress {
  projectId: string
  artifactId: string
  room: string
}

/** Weg zu anderen Geräten; fehlt er (kein Konto, Server ohne Räume, privates Projekt), bleibt es bei diesem Gerät */
export interface RoomTransport {
  /** Raum abonnieren (erste Instanz) bzw. abbestellen (letzte) */
  join(a: RoomAddress): void
  leave(a: RoomAddress): void
  send(a: RoomAddress, msg: RoomWire): void
}

/** Eingang von anderen Geräten: from.conn = Verbindung beim Server, from.user = Konto, from.level = dessen Stufe an der Seite */
export interface RoomIncoming {
  conn: string
  user: string
  level: 'view' | RoomLevel
}

interface Instance {
  user: string
  level: 'view' | RoomLevel
  state: Record<string, unknown>
  push: (p: RuntimePush) => void
}

interface Remote {
  conn: string
  inst: string
  user: string
  state: Record<string, unknown>
  seen: number
}

interface Room {
  addr: RoomAddress
  topics: Record<string, RoomLevel>
  local: Map<string, Instance>
  remote: Map<string, Remote>
}

const RANK = { view: 0, interact: 1, admin: 2 } as const

const rooms = new Map<string, Room>()
const buckets = new Map<string, { tokens: number; at: number }>()
let transport: RoomTransport | null = null

const roomKey = (a: { artifactId: string; room: string }) => `${a.artifactId}\n${a.room}`
const peerId = (conn: string, inst: string) => `${conn}:${inst}`

export function setRoomTransport(t: RoomTransport | null): void {
  transport = t
}

export function resetRooms(): void {
  rooms.clear()
  buckets.clear()
}

export class RoomError extends Error {
  constructor(
    readonly code: 'invalid_request' | 'forbidden' | 'too_large' | 'rate_limited',
    message: string
  ) {
    super(message)
  }
}

function take(instance: string, now: number): void {
  const b = buckets.get(instance) ?? { tokens: ROOM_LIMITS.burst, at: now }
  b.tokens = Math.min(ROOM_LIMITS.burst, b.tokens + ((now - b.at) / 1000) * ROOM_LIMITS.perSecond)
  b.at = now
  if (b.tokens < 1) throw new RoomError('rate_limited', t('At most {count} messages per second', { count: ROOM_LIMITS.perSecond }))
  b.tokens -= 1
  buckets.set(instance, b)
}

function jsonSize(v: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(v ?? null))
  } catch {
    return Infinity
  }
}

function peersOf(r: Room, me: string): RoomPeer[] {
  const out: RoomPeer[] = []
  for (const [id, i] of r.local) out.push({ id, user: i.user, you: id === me, state: i.state })
  for (const [id, p] of r.remote) out.push({ id, user: p.user, you: false, state: p.state })
  return out.slice(0, ROOM_LIMITS.peers)
}

function announcePeers(r: Room): void {
  for (const [id, i] of r.local) i.push({ topic: 'room.peers', room: r.addr.room, peers: peersOf(r, id) })
}

export interface JoinInput extends RoomAddress {
  instance: string
  user: string
  level: 'view' | RoomLevel
  topics: Record<string, RoomLevel>
  push: (p: RuntimePush) => void
}

export function joinRoom(j: JoinInput): void {
  if (!ROOM_NAME_RE.test(j.room)) throw new RoomError('invalid_request', t('Room name: letters, digits, _ . : - (at most 64)'))
  const mine = [...rooms.values()].filter((r) => r.local.has(j.instance) && r.addr.artifactId === j.artifactId).length
  const key = roomKey(j)
  let r = rooms.get(key)
  if (r?.local.has(j.instance)) {
    announcePeers(r)
    return
  }
  if (mine >= ROOM_LIMITS.roomsPerInstance) throw new RoomError('rate_limited', t('At most {count} rooms per page', { count: ROOM_LIMITS.roomsPerInstance }))
  const first = !r
  if (!r) {
    r = { addr: { projectId: j.projectId, artifactId: j.artifactId, room: j.room }, topics: j.topics, local: new Map(), remote: new Map() }
    rooms.set(key, r)
  }
  r.topics = j.topics
  r.local.set(j.instance, { user: j.user, level: j.level, state: {}, push: j.push })
  if (first) transport?.join(r.addr)
  transport?.send(r.addr, { k: 'hello', inst: j.instance })
  announcePeers(r)
}

export function leaveRoom(a: { artifactId: string; room: string }, instance: string): void {
  const r = rooms.get(roomKey(a))
  if (!r?.local.delete(instance)) return
  transport?.send(r.addr, { k: 'bye', inst: instance })
  if (!r.local.size) {
    rooms.delete(roomKey(a))
    transport?.leave(r.addr)
    return
  }
  announcePeers(r)
}

/** Seite zu (Kanal weg): alle Räume dieser Instanz verlassen */
export function leaveAllRooms(instance: string): void {
  for (const r of [...rooms.values()]) if (r.local.has(instance)) leaveRoom(r.addr, instance)
  buckets.delete(instance)
}

function joined(a: { artifactId: string; room: string }, instance: string): { r: Room; me: Instance } {
  const r = rooms.get(roomKey(a))
  const me = r?.local.get(instance)
  if (!r || !me) throw new RoomError('invalid_request', t('Join the room first'))
  return { r, me }
}

export function emitRoom(a: { artifactId: string; room: string }, instance: string, event: string, data: unknown, now: number): void {
  if (!ROOM_TOPIC_RE.test(event)) throw new RoomError('invalid_request', t('Topic: letters, digits, _ . : - (1–64)'))
  const { r, me } = joined(a, instance)
  const need = r.topics[event] ?? 'interact'
  if (RANK[me.level] < RANK[need]) throw new RoomError('forbidden', need === 'admin' ? t('Only owners and admins send this topic') : t('Viewers who only look at the page don’t send events'))
  if (jsonSize(data) > ROOM_LIMITS.eventBytes) throw new RoomError('too_large', t('Event too large (at most 16 KB)'))
  take(instance, now)
  const clean = JSON.parse(JSON.stringify(data ?? null)) as unknown
  for (const [id, i] of r.local) if (id !== instance) i.push({ topic: 'room.event', room: r.addr.room, event, data: clean, from: { id: instance, user: me.user } })
  transport?.send(r.addr, { k: 'event', inst: instance, event, data: clean })
}

export function setPresence(a: { artifactId: string; room: string }, instance: string, state: Record<string, unknown>, now: number): void {
  const { r, me } = joined(a, instance)
  if (jsonSize(state) > ROOM_LIMITS.presenceBytes) throw new RoomError('too_large', t('Presence too large (at most 4 KB)'))
  take(instance, now)
  me.state = JSON.parse(JSON.stringify(state)) as Record<string, unknown>
  transport?.send(r.addr, { k: 'presence', inst: instance, state: me.state })
  announcePeers(r)
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Eingang vom Transport (schon entschlüsselt); alles Unpassende fällt still weg */
export function roomIncoming(a: { artifactId: string; room: string }, from: RoomIncoming, raw: unknown, now = Date.now()): void {
  const r = rooms.get(roomKey(a))
  if (!r || !isPlainObject(raw) || typeof raw.inst !== 'string' || raw.inst.length > 80) return
  const id = peerId(from.conn, raw.inst)
  if (raw.k === 'event') {
    if (typeof raw.event !== 'string' || !ROOM_TOPIC_RE.test(raw.event)) return
    // Empfänger prüfen selbst: Lesende senden keine Ereignisse, Admin-Themen nur Admins
    if (RANK[from.level] < RANK[r.topics[raw.event] ?? 'interact']) return
    if (jsonSize(raw.data) > ROOM_LIMITS.eventBytes) return
    for (const i of r.local.values()) i.push({ topic: 'room.event', room: r.addr.room, event: raw.event, data: raw.data, from: { id, user: from.user } })
    return
  }
  if (raw.k === 'presence' || raw.k === 'hello') {
    if (raw.k === 'presence' && (!isPlainObject(raw.state) || jsonSize(raw.state) > ROOM_LIMITS.presenceBytes)) return
    const known = r.remote.get(id)
    if (!known && r.remote.size >= ROOM_LIMITS.peers) return
    const state = raw.k === 'presence' ? (raw.state as Record<string, unknown>) : (known?.state ?? {})
    r.remote.set(id, { conn: from.conn, inst: raw.inst, user: from.user, state, seen: now })
    // Neuling: eigene Anwesenheit schicken
    if (raw.k === 'hello') for (const [inst, i] of r.local) transport?.send(r.addr, { k: 'presence', inst, state: i.state })
    // Herzschlag ohne Änderung: niemanden neu benachrichtigen
    if (!known || JSON.stringify(known.state) !== JSON.stringify(state)) announcePeers(r)
    return
  }
  if (raw.k === 'bye') {
    if (r.remote.delete(id)) announcePeers(r)
  }
}

/** Verbindung beim Server weg (anderes Gerät geschlossen, Netz weg): alle ihre Teilnehmer entfernen */
export function roomConnGone(conn: string | null): void {
  for (const r of rooms.values()) {
    let changed = false
    for (const [id, p] of r.remote) if (conn === null || p.conn === conn) changed = r.remote.delete(id) || changed
    if (changed) announcePeers(r)
  }
}

/** Herzschlag (alle heartbeatMs): eigene Anwesenheit erneut senden, Verstummte entfernen */
export function roomTick(now = Date.now()): void {
  for (const r of rooms.values()) {
    let changed = false
    for (const [id, p] of r.remote) if (now - p.seen > ROOM_LIMITS.expireMs) changed = r.remote.delete(id) || changed
    if (changed) announcePeers(r)
    for (const [inst, i] of r.local) transport?.send(r.addr, { k: 'presence', inst, state: i.state })
  }
}

let ticker: ReturnType<typeof setInterval> | null = null
export function startRoomTicker(): void {
  if (ticker) return
  ticker = setInterval(() => roomTick(), ROOM_LIMITS.heartbeatMs)
  ticker.unref?.()
}

/** Offene Räume (für den Transport nach einem Neuverbinden) */
export function openRooms(): (RoomAddress & { instances: string[] })[] {
  return [...rooms.values()].map((r) => ({ ...r.addr, instances: [...r.local.keys()] }))
}
