// "Also add on my other devices": which connector still has to reach which of the user's computers. Only IDs, device names and
// the reason are kept (setting connectors.outbox), never a value: those are read and decrypted at the moment of sending
// (handoff/connector-share.ts). Sign-ins made here for another computer wait encrypted next to the connector's own ones
// (connector-oauth.ts) and go away with the entry. Own small file, because connectors.ts reads and clears it.
import type { ConnectorPending, ConnectorWanted } from '@shared/api/hub'
import type { DevicePairing, PeerDevice } from '@shared/types'
import { getRepo } from '../context'

export type WaitReason = 'offline' | 'outdated' | 'failed' | 'unpaired' | 'unpairedThere'
interface QueuedDevice {
  name: string
  reason: WaitReason
  /** Chosen in the list of existing connectors: goes over as it is, also if it does not work here right now */
  picked?: boolean
  /** Until the user has signed in for that computer or skipped it */
  ask?: boolean
}
interface QueueEntry {
  devices: Record<string, QueuedDevice>
  /** Set up by an agent: only once it has worked here */
  needsOk?: boolean
  /** "Send anyway": also if it does not work here */
  force?: boolean
}
interface KnownComputer {
  name: string
  seen: string
  /** Public keys it shows, and the ones the user has confirmed (handoff/pairing.ts) */
  shown?: string
  key?: string
}

const QUEUE = 'connectors.outbox'
/** Computers the app has been seen running on. The device list alone also has phones and servers in it. */
const COMPUTERS = 'connectors.computers'
/** A computer not seen for this long is no longer offered */
const FORGET_MS = 60 * 24 * 60 * 60_000

const readQueue = (): Record<string, QueueEntry> => getRepo().getSetting<Record<string, QueueEntry>>(QUEUE, {})
const writeQueue = (q: Record<string, QueueEntry>): void => getRepo().setSetting(QUEUE, q)
const readComputers = (): Record<string, KnownComputer> => getRepo().getSetting<Record<string, KnownComputer>>(COMPUTERS, {})
const writeComputers = (c: Record<string, KnownComputer>): void => getRepo().setSetting(COMPUTERS, c)

/** IDs in the tailnet right now, null = not known yet */
let present: ReadonlySet<string> | null = null

/** After every look at the tailnet: own devices in it, and on which of them the app is running. */
export function noteComputers(own: { id: string; name: string; running: boolean; key?: string }[]): void {
  present = new Set(own.map((d) => d.id))
  const known = readComputers()
  const today = new Date().toISOString().slice(0, 10)
  let changed = false
  for (const d of own) {
    const before = known[d.id]
    if (!d.running && !before) continue
    const next = { ...before, name: d.name, seen: d.running ? today : before.seen, ...(d.key && DEVICE_KEY.test(d.key) ? { shown: d.key } : {}) }
    if (JSON.stringify(before) === JSON.stringify(next)) continue
    known[d.id] = next
    changed = true
  }
  if (changed) writeComputers(known)
  forgetGone()
}

/** Public keys as pairing.ts writes them */
const DEVICE_KEY = /^[\w-]{43}\.[\w-]{43}$/

/** Note the key a known computer shows right now. It counts only once the user has confirmed it. */
export function noteShownKey(deviceId: string, key: unknown): void {
  const known = readComputers()
  const c = known[deviceId]
  if (c && typeof key === 'string' && DEVICE_KEY.test(key) && c.shown !== key) writeComputers({ ...known, [deviceId]: { ...c, shown: key } })
}

/** Key the computer shows, null = not seen yet. */
export const shownKey = (deviceId: string): string | null => readComputers()[deviceId]?.shown ?? null

/** Key of a paired computer, null = not paired or it shows another one than the confirmed one. */
export function pairedKey(deviceId: string): string | null {
  const c = readComputers()[deviceId]
  return c?.key && c.key === c.shown ? c.key : null
}

/** The user has compared the code for exactly this key. */
export function confirmKey(deviceId: string, key: string): void {
  const known = readComputers()
  if (known[deviceId]) writeComputers({ ...known, [deviceId]: { ...known[deviceId], key } })
}

/** Own computers that can be paired. changed = it was paired with another key, e.g. because the app was set up anew there. */
export function pairings(): DevicePairing[] {
  const known = readComputers()
  return otherComputers().flatMap(({ id }) => (known[id].shown ? [{ id, state: pairedKey(id) ? 'paired' : known[id].key ? 'changed' : 'open' } as const] : []))
}

/** No longer an own computer: nothing may keep waiting for it, least of all a sign-in. */
function forgetGone(): void {
  const here = new Set(otherComputers().map((d) => d.id))
  for (const [id, e] of Object.entries(readQueue())) for (const d of Object.keys(e.devices)) if (!here.has(d)) markQueued(id, d, null)
  for (const d of Object.keys(readWanted())) if (!here.has(d)) dropWanted(d)
}

/** The user's other computers with the app, also while they are off. */
export function otherComputers(): PeerDevice[] {
  return Object.entries(readComputers())
    .filter(([id, c]) => (!present || present.has(id)) && Date.now() - Date.parse(c.seen) < FORGET_MS)
    .map(([id, c]) => ({ id, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Remember a new connector for all other computers. Asking again only changes the conditions, a computer already served stays served. */
export function queueConnector(id: string, opts: { needsOk?: boolean; force?: boolean } = {}): void {
  const q = readQueue()
  // "Anyway": not even waiting for the sign-in that is open in the browser
  if (opts.force && confirming.has(id)) {
    stopConfirming(id)
  }
  const devices = q[id]?.devices ?? Object.fromEntries(otherComputers().map((d) => [d.id, { name: d.name, reason: 'offline' as const }]))
  if (!Object.keys(devices).length) return
  writeQueue({ ...q, [id]: { devices, ...opts } })
}

/** Chosen in the list: bring an existing connector to exactly this computer. ask = it needs a sign-in made here first. */
export function queueFor(id: string, device: PeerDevice, ask: boolean): void {
  const q = readQueue()
  const e = q[id] ?? { devices: {} }
  writeQueue({ ...q, [id]: { ...e, devices: { ...e.devices, [device.id]: { name: device.name, reason: 'offline', picked: true, ...(ask ? { ask } : {}) } } } })
}

/** Signed in for that computer, or skipped: nothing holds it back any more. */
export function doneAsking(id: string, deviceId: string): void {
  const q = readQueue()
  const d = q[id]?.devices[deviceId]
  if (!d?.ask) return
  delete d.ask
  writeQueue(q)
}

// ---------- Connectors to fetch from another computer ----------

/** Device → ID there → title. Chosen here, and kept until they have arrived. */
const WANTED = 'connectors.wanted'
type Wanted = Record<string, Record<string, string>>
const readWanted = (): Wanted => getRepo().getSetting<Wanted>(WANTED, {})
export const wantedDevices = (): string[] => Object.keys(readWanted())
export const wantedFrom = (deviceId: string): string[] => Object.keys(readWanted()[deviceId] ?? {})

export function want(deviceId: string, items: { id: string; title: string }[]): void {
  const all = readWanted()
  if (items.length) getRepo().setSetting(WANTED, { ...all, [deviceId]: { ...all[deviceId], ...Object.fromEntries(items.map((i) => [i.id, i.title])) } })
}

/** Arrived, or no longer wanted (without an ID: nothing from this computer). */
export function dropWanted(deviceId: string, id?: string): void {
  const { [deviceId]: items, ...rest } = readWanted()
  if (!items) return
  const left = Object.entries(items).filter(([k]) => id !== undefined && k !== id)
  getRepo().setSetting(WANTED, left.length ? { ...rest, [deviceId]: Object.fromEntries(left) } : rest)
}

/** For the connector view: what is still on its way to this computer. */
export const wantedHere = (): ConnectorWanted[] => otherComputers().flatMap((d) => (readWanted()[d.id] ? [{ device: d.name, deviceId: d.id, titles: Object.values(readWanted()[d.id]) }] : []))

// ---------- The same connector on both ----------

/** Connector here → computer → its ID there. Stays right when the address or the name is changed later on. */
const TWINS = 'connectors.twins'
type Twins = Record<string, Record<string, string>>
const readTwins = (): Twins => getRepo().getSetting<Twins>(TWINS, {})
export const twinsOf = (id: string): Record<string, string> => readTwins()[id] ?? {}
export const twinHere = (deviceId: string, remoteId: string): string | null => Object.entries(readTwins()).find(([, t]) => t[deviceId] === remoteId)?.[0] ?? null

export function noteTwin(id: string, deviceId: string, remoteId: string): void {
  const all = readTwins()
  if (!all[id]?.[deviceId]) getRepo().setSetting(TWINS, { ...all, [id]: { ...all[id], [deviceId]: remoteId } })
}
export function dropTwins(id: string): void {
  const { [id]: gone, ...rest } = readTwins()
  if (gone) getRepo().setSetting(TWINS, rest)
}

// ---------- Providers that only keep the latest sign-in ----------

/** Hosts where a second sign-in has ended the first one. There none is started by itself any more. */
const SINGLE = 'connectors.singleSignIn'
const hostOf = (url: string | null): string => (url && URL.canParse(url) ? new URL(url).host : '')
export const isSingleSignIn = (url: string | null): boolean => !!url && getRepo().getSetting<string[]>(SINGLE, []).includes(hostOf(url))
export function noteSingleSignIn(url: string): void {
  if (hostOf(url) && !isSingleSignIn(url)) getRepo().setSetting(SINGLE, [...getRepo().getSetting<string[]>(SINGLE, []), hostOf(url)])
}

// ---------- Sign-ins for the other computers ----------

/** Name under which the sign-in for another computer is stored with the connector (kind 'oauth'); '' = the one of this computer */
export const signInSlot = (deviceId: string): string => `@${deviceId}`
export const dropSignIns = (id: string, deviceId?: string): void => {
  const db = getRepo().db
  if (deviceId) db.prepare("DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth' AND key IN (?, ?)").run(id, `tokens${signInSlot(deviceId)}`, `client${signInSlot(deviceId)}`)
  else db.prepare("DELETE FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth' AND instr(key, '@') > 0").run(id)
}

/** Connectors whose sign-in for the other computers is under way right now */
const confirming = new Map<string, AbortController>()
/** From here on the connector waits. Ends with the returned function; aborted when nobody wants the sign-in any more or a new one begins. */
export function beginConfirming(id: string): { signal: AbortSignal; end: () => void } {
  const c = new AbortController()
  confirming.get(id)?.abort()
  confirming.set(id, c)
  return { signal: c.signal, end: () => void (confirming.get(id) === c && confirming.delete(id)) }
}

/** After a round: sign-ins for computers the connector no longer goes to */
export function dropUnclaimed(id: string): void {
  const wanted = new Set(Object.keys(readQueue()[id]?.devices ?? {}).map((d) => signInSlot(d)))
  const keys = getRepo().db.prepare("SELECT key FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth' AND instr(key, '@') > 0").pluck().all(id) as string[]
  for (const d of new Set(keys.map((k) => k.slice(k.indexOf('@') + 1)))) if (!wanted.has(signInSlot(d))) dropSignIns(id, d)
}

/** Signed out or another address: what is still open in the browser no longer counts. */
export function stopConfirming(id: string, signOut = false): void {
  const c = confirming.get(id)
  if (c && signOut) signedOut.add(c.signal)
  c?.abort()
}
/** Ended because the user has signed out: then nothing new may take its place. Missing tokens alone do not say that. */
const signedOut = new WeakSet<AbortSignal>()
export const endedBySignOut = (signal: AbortSignal): boolean => signedOut.has(signal)
/** A sign-in for another computer may be there, but it is not clear yet which ones the provider keeps */
export const isConfirming = (id: string): boolean => confirming.has(id)

export function dropQueued(id: string): void {
  // In the middle of it the new sign-in may be the only one left: signInOther decides and cleans up
  if (confirming.has(id)) stopConfirming(id)
  else dropSignIns(id)
  const { [id]: gone, ...rest } = readQueue()
  if (gone) writeQueue(rest)
}

export const queuedConnectors = (): string[] => Object.keys(readQueue())

/** Computers this connector still has to reach and that are still there. */
export function queuedDevices(id: string): PeerDevice[] {
  const here = new Map(otherComputers().map((d) => [d.id, d.name]))
  return Object.keys(readQueue()[id]?.devices ?? {}).flatMap((d) => (here.has(d) ? [{ id: d, name: here.get(d)! }] : []))
}

/** null = it is there now. true = something changed. */
export function markQueued(id: string, deviceId: string, reason: WaitReason | null): boolean {
  const q = readQueue()
  const entry = q[id]
  const before = entry?.devices[deviceId]
  if (!before || before.reason === reason) return false
  if (reason) entry.devices[deviceId] = { ...before, reason }
  else {
    delete entry.devices[deviceId]
    if (!confirming.has(id)) dropSignIns(id, deviceId)
  }
  if (!Object.keys(entry.devices).length) delete q[id]
  writeQueue(q)
  return true
}

export interface ConnectorState {
  status: string
  /** OAuth connector without a sign-in */
  signInMissing: boolean
}

/**
 * Not sent yet: signIn = nobody is signed in here, confirm = the sign-in for the other computers is open in the browser,
 * ask = it still needs one for that computer, check = it does not work here (a mistyped key would otherwise have to be corrected on
 * every computer).
 */
export function heldBy(id: string, s: ConnectorState, deviceId: string): 'signIn' | 'confirm' | 'ask' | 'check' | null {
  const e = readQueue()[id]
  const d = e?.devices[deviceId]
  if (!d || e.force) return null
  if (d.picked) return confirming.has(id) ? 'confirm' : d.ask ? 'ask' : null
  if (s.signInMissing) return 'signIn'
  if (confirming.has(id)) return 'confirm'
  return s.status === 'error' || (e.needsOk && s.status !== 'ok') ? 'check' : null
}

export function pendingFor(id: string, s: ConnectorState): ConnectorPending[] {
  const devices = readQueue()[id]?.devices
  return devices ? queuedDevices(id).map((d) => ({ device: d.name, deviceId: d.id, reason: heldBy(id, s, d.id) ?? devices[d.id].reason })) : []
}

let sender: () => void = () => undefined
export function setOutboxSender(fn: (() => void) | null): void {
  sender = fn ?? (() => undefined)
}
/** Something may be ready to send now (checked successfully, signed in). */
export function kickOutbox(id: string): void {
  if (readQueue()[id]) sender()
}

/** Tests only */
export function resetComputersForTests(): void {
  present = null
  confirming.clear()
}
