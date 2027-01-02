// "Also add on my other devices": hands new connectors to the user's other computers, with their keys. Only directly and only
// through the tailnet, which is encrypted end to end (WireGuard). Who is who is checked on both sides, right before every send:
// here the destination must be an own device according to the local Tailscale (and the request leaves from the own Tailscale
// address, so without Tailscale it goes nowhere), over there the peer server asks `tailscale whois` for the same login. On top
// of that both computers must be paired: everything is sealed with their keys (pairing.ts).
// Never through the sync cloud, never logged. What is still waiting is in hub/connector-outbox.ts, without values.
import { request } from 'node:http'
import { randomBytes } from 'node:crypto'
import type { ConnectorShareResult, ConnectorView } from '@shared/api/hub'
import { compareLists, listForComparing, type Comparison, type ListedConnector } from '../hub/connector-match'
import { adoptSignIn, readSignIn, refreshConnectorToken, signInLives, signOutConnector } from '../hub/connector-oauth'
import { dropQueued, dropWanted, heldBy, markQueued, noteShownKey, noteSingleSignIn, pairedKey, queuedConnectors, queuedDevices, wantedDevices, wantedFrom, type WaitReason } from '../hub/connector-outbox'
import { isSignIn, packConnector, type ReceiveResult } from '../hub/connector-transfer'
import { getConnector, listConnectors } from '../hub/connectors'
import { openFrom, ownDeviceKey, sealFor } from './pairing'
import type { TailnetStatus } from './tailscale'
import { TAGGED_LOGIN, type PeerIdentity } from './types'

/** In the answer of /leitstand/hello; missing = the version over there cannot take connectors yet */
export const CONNECTOR_FEATURE = 'connectors'
export const CONNECTOR_ADD_PATH = '/leitstand/connectors/add'
/** Sealed questions of a paired computer, see ConnectorQuestion */
export const CONNECTOR_ASK_PATH = '/leitstand/connectors/ask'
export const CONNECTOR_JSON_LIMIT = 256 * 1024

export interface Route {
  /** Own Tailscale address, the request is bound to it */
  from: string
  to: string
}

/** Way to an own device that is connected right now; null = none. Every doubt counts as none. */
export function routeTo(status: TailnetStatus, deviceId: string): Route | null {
  const self = status.self
  // Devices with a tag belong to no person: the same "login" would say nothing there
  if (status.backendState !== 'Running' || !self?.ipv4 || !self.userId || !status.selfLogin || status.selfLogin === TAGGED_LOGIN) return null
  const peer = status.peers.find((p) => p.id === deviceId)
  return peer?.online && peer.ipv4 && peer.userId === self.userId ? { from: self.ipv4, to: peer.ipv4 } : null
}

export interface ConnectorReceiver {
  /** Public keys of this computer */
  key: () => Promise<string>
  /** Sealed answer; null = not from the computer this one is paired with. ask = a question, otherwise a connector to add. */
  receive: (sealed: unknown, from: PeerIdentity, ask?: boolean) => Promise<string | null>
}

/** What /leitstand/hello says about it. Without a readable keychain nothing could be received. */
export async function helloPart(r: ConnectorReceiver | undefined): Promise<{ features: string[]; key?: string }> {
  try {
    return r ? { features: [CONNECTOR_FEATURE], key: await r.key() } : { features: [] }
  } catch {
    return { features: [] }
  }
}

/** look: see which own computers are there, this one may not have met the sender yet. */
export function createConnectorReceiver(
  add: (connector: unknown, from: PeerIdentity) => ReceiveResult,
  look: () => Promise<unknown>,
  answer: (question: unknown, from: PeerIdentity) => Promise<unknown> = async () => ({})
): ConnectorReceiver {
  return {
    key: ownDeviceKey,
    async receive(sealed, from, ask) {
      const id = from.nodeId ?? ''
      const key = pairedKey(id)
      // Not met yet: the next look notes its key, then the settings offer to pair
      if (!key) return void look().catch(() => undefined), null
      let opened: Awaited<ReturnType<typeof openFrom>>
      try {
        opened = await openFrom(key, sealed)
      } catch {
        // Set up anew over there? Then the next look notes the other key and the settings offer to pair again
        void look().catch(() => undefined)
        return null
      }
      return opened.sealAnswer(ask ? await answer(opened.value, from) : { result: add(opened.value, from) })
    }
  }
}

/**
 * list = which connectors are there (fingerprints, no values), get = hand over one the user has chosen on the asking computer,
 * alive = does your sign-in still work, signIn = the provider has ended yours with the new one, here it is.
 */
type ConnectorQuestion = { ask: 'list'; nonce: string } | { ask: 'get' | 'alive'; id: string } | { ask: 'signIn'; id: string; signIn: unknown }

export interface AnswerDeps {
  status: () => Promise<TailnetStatus>
  /** "Control from phone and other computers" is on: only then something is handed out without the user being here */
  open: () => boolean
  changed: () => void
  event: (type: string, payload: Record<string, unknown>) => void
}

/** Answers for a paired computer. Nothing leaves that the user has not chosen over there, and no value with the list. */
export function createConnectorAnswers(deps: AnswerDeps): (question: unknown, from: PeerIdentity) => Promise<unknown> {
  return async (raw, from) => {
    const q = (raw ?? {}) as ConnectorQuestion
    const device = from.nodeId ?? ''
    if (q.ask === 'list') return { items: listForComparing(String(q.nonce), device), open: deps.open() }
    // As before every send: surely an own computer, seen from here too
    if (!routeTo(await deps.status(), device)) return {}
    if (!exists(q.id)) return { gone: true }
    const c = getConnector(q.id)
    if (q.ask === 'get') {
      if (!deps.open()) return { closed: true }
      if (c.handoffFrom) return { gone: true }
      const connector = packConnector(q.id, device)
      deps.event('connector.shared', { connectorId: q.id, device: from.nodeName, result: 'fetched' })
      return { connector }
    }
    if (q.ask === 'alive') return { alive: c.auth === 'oauth' && (await signInLives(q.id)) }
    if (q.ask !== 'signIn' || c.auth !== 'oauth' || !isSignIn(q.signIn) || (await signInLives(q.id))) return {}
    adoptSignIn(q.id, q.signIn)
    if (c.url) noteSingleSignIn(c.url)
    deps.changed()
    return { taken: true }
  }
}

interface Answer {
  status: number
  body: Record<string, unknown>
}

function call(route: Route, port: number, method: 'GET' | 'POST', path: string, body: unknown, timeoutMs: number): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
    // agent: false = own connection, never one of a proxy
    const req = request({ host: route.to, port, path, method, localAddress: route.from, agent: false, headers: { 'x-leitstand': '1', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (res) => {
      const parts: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > CONNECTOR_JSON_LIMIT) req.destroy(new Error('answer too large'))
        else parts.push(c)
      })
      res.on('error', reject)
      res.on('end', () => {
        let json: unknown = null
        try {
          json = JSON.parse(Buffer.concat(parts).toString('utf8'))
        } catch {
          /* not an answer of the app */
        }
        resolve({ status: res.statusCode ?? 0, body: json && typeof json === 'object' ? (json as Record<string, unknown>) : {} })
      })
    })
    const timer = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs)
    req.on('close', () => clearTimeout(timer))
    req.on('error', reject)
    req.end(data ?? undefined)
  })
}

export interface ConnectorShareDeps {
  status: () => Promise<TailnetStatus>
  port: () => number
  /** Lists here have to be loaded again */
  changed: () => void
  event: (type: string, payload: Record<string, unknown>) => void
  /** Add one that was fetched from another computer */
  add: (connector: unknown, deviceId: string) => ReceiveResult
  timeoutMs?: number
  /** Pause after a refused attempt */
  retryMs?: number
}

export interface ConnectorShare {
  /** Sends and fetches what is ready. id: only this one. now: also right after a refused attempt. */
  flush(id?: string, now?: boolean): Promise<ConnectorShareResult[]>
  /** What is where? A reason = cannot be asked right now. */
  compare(deviceId: string): Promise<(Comparison & { open: boolean }) | WaitReason>
  /**
   * First sign-in of a connector that another computer is signed in with: afterwards that one must still be. If the provider only
   * keeps the latest sign-in, it goes to the other computer, and here "Sign in" stays: moved. unreachable = the other one cannot be
   * asked, nothing was started. unsure = signed in here, but the other one stopped answering meanwhile.
   */
  signInBeside(id: string, deviceId: string, remoteId: string, signIn: () => Promise<ConnectorView>): Promise<'signedIn' | 'moved' | 'unreachable' | 'unsure'>
}

const stateOf = (id: string) => {
  const c = getConnector(id)
  return { status: c.status, signInMissing: c.auth === 'oauth' && !c.oauth?.signedIn }
}
const exists = (id: string): boolean => listConnectors().some((c) => c.id === id)

export function createConnectorShare(deps: ConnectorShareDeps): ConnectorShare {
  const timeoutMs = deps.timeoutMs ?? 15_000
  const retryMs = deps.retryMs ?? 10 * 60_000
  const refused = new Map<string, number>()

  /** A paired computer that is there and takes connectors, or why not. */
  async function reach(deviceId: string): Promise<{ route: Route; key: string } | WaitReason> {
    const first = routeTo(await deps.status(), deviceId)
    if (!first) return 'offline'
    const hello = await call(first, deps.port(), 'GET', '/leitstand/hello', undefined, 4000).catch(() => null)
    if (hello?.status !== 200 || hello.body.app !== 'leitstand') return 'offline'
    if (!Array.isArray(hello.body.features) || !hello.body.features.includes(CONNECTOR_FEATURE)) return 'outdated'
    noteShownKey(deviceId, hello.body.key)
    if (!pairedKey(deviceId)) return 'unpaired'
    // Fresh once more: keys only leave while the destination is certain
    const route = routeTo(await deps.status(), deviceId)
    if (!route) return 'offline'
    const key = pairedKey(deviceId)
    return key ? { route, key } : 'unpaired'
  }

  /** Sealed there and back. */
  async function exchange(to: { route: Route; key: string }, path: string, value: unknown): Promise<Record<string, unknown> | WaitReason> {
    let message: Awaited<ReturnType<typeof sealFor>>
    try {
      message = await sealFor(to.key, value)
    } catch {
      return 'failed'
    }
    const r = await call(to.route, deps.port(), 'POST', path, { sealed: message.sealed }, timeoutMs).catch(() => null)
    // No answer: asked again later; if it did arrive, it then counts as already there
    if (!r) return 'offline'
    if (r.status === 409) return 'unpairedThere'
    if (r.status !== 200) return 'failed'
    try {
      return ((await message.openAnswer(r.body.answer)) ?? {}) as Record<string, unknown>
    } catch {
      return 'failed'
    }
  }

  async function ask(deviceId: string, question: ConnectorQuestion): Promise<Record<string, unknown> | WaitReason> {
    const to = await reach(deviceId)
    return typeof to === 'string' ? to : exchange(to, CONNECTOR_ASK_PATH, question)
  }

  /** null = delivered or no longer wanted */
  async function deliver(id: string, deviceId: string, out: (r: ReceiveResult) => void): Promise<WaitReason | null> {
    const to = await reach(deviceId)
    if (typeof to === 'string') return to
    // Removed or withdrawn meanwhile: nothing leaves at all
    if (!exists(id) || !queuedDevices(id).some((d) => d.id === deviceId) || heldBy(id, stateOf(id), deviceId)) return null
    let packed: unknown
    try {
      packed = packConnector(id, deviceId)
    } catch {
      return 'failed'
    }
    const answer = await exchange(to, CONNECTOR_ADD_PATH, packed)
    if (typeof answer === 'string') return answer
    if (answer.result !== 'added' && answer.result !== 'exists') return 'failed'
    markQueued(id, deviceId, null)
    out(answer.result)
    return null
  }

  /** What was chosen here arrives one by one: if it breaks off, the rest stays noted and comes later. */
  async function fetchWanted(): Promise<boolean> {
    let changed = false
    for (const deviceId of wantedDevices()) {
      for (const id of wantedFrom(deviceId)) {
        const key = `${deviceId}>${id}`
        if (Date.now() - (refused.get(key) ?? 0) < retryMs) continue
        refused.delete(key)
        const answer = await ask(deviceId, { ask: 'get', id }).catch((): WaitReason => 'offline')
        if (answer === 'failed') {
          refused.set(key, Date.now())
          continue
        }
        if (typeof answer === 'string' || answer.closed) break
        // Withdrawn here while the other computer was being asked
        if (!wantedFrom(deviceId).includes(id)) continue
        if (answer.connector) {
          try {
            deps.add(answer.connector, deviceId)
          } catch {
            // Cannot be stored here: the next ones still can, and this one is tried again later
            refused.set(key, Date.now())
            continue
          }
        } else if (!answer.gone) continue
        dropWanted(deviceId, id)
        changed = true
      }
    }
    return changed
  }

  async function run(only?: string): Promise<ConnectorShareResult[]> {
    const results: ConnectorShareResult[] = []
    let changed = false
    for (const id of only ? [only] : queuedConnectors()) {
      if (!exists(id)) {
        dropQueued(id)
        continue
      }
      await Promise.all(
        queuedDevices(id).map(async ({ id: deviceId, name }) => {
          if (heldBy(id, stateOf(id), deviceId)) return
          const key = `${id}|${deviceId}`
          if (!only && Date.now() - (refused.get(key) ?? 0) < retryMs) return
          const reason = await deliver(id, deviceId, (result) => {
            results.push({ device: name, result })
            changed = true
            deps.event('connector.shared', { connectorId: id, device: name, result })
          }).catch((): WaitReason => 'offline')
          if (reason === 'failed') refused.set(key, Date.now())
          else refused.delete(key)
          if (reason && markQueued(id, deviceId, reason)) changed = true
        })
      )
    }
    if (!only && (await fetchWanted())) changed = true
    if (changed) deps.changed()
    return results
  }

  // One after the other, otherwise the same connector could be on its way twice
  let last: Promise<unknown> = Promise.resolve()
  return {
    flush(id, now) {
      const next = last.then(() => {
        if (now) refused.clear()
        return run(id)
      })
      last = next.catch(() => undefined)
      return next
    },

    async compare(deviceId) {
      const nonce = randomBytes(32).toString('hex')
      const answer = await ask(deviceId, { ask: 'list', nonce })
      if (typeof answer === 'string') return answer
      if (!Array.isArray(answer.items)) return 'failed'
      const items = (answer.items as ListedConnector[]).filter((x) => x && [x.id, x.name, x.title, x.account, x.address].every((v) => typeof v === 'string'))
      return { ...compareLists(listForComparing(nonce, deviceId), items), open: answer.open === true }
    },

    async signInBeside(id, deviceId, remoteId, signIn) {
      /** null = no answer */
      const alive = async () => {
        const a = await ask(deviceId, { ask: 'alive', id: remoteId }).catch((): WaitReason => 'offline')
        if (typeof a === 'string') return null
        return a.gone ? false : typeof a.alive === 'boolean' ? a.alive : null
      }
      // Only if it works there now can one say afterwards that the new one has ended it
      const before = await alive()
      if (before === null) return 'unreachable'
      await signIn()
      if (!before || !readSignIn(id)?.tokens.refresh_token) return 'signedIn'
      let after = await alive()
      if (after) {
        // Renewed once here and asked again: some providers only end the other one then
        await refreshConnectorToken(id).catch(() => undefined)
        after = await alive()
      }
      if (after) return 'signedIn'
      if (after === null) return 'unsure'
      if (!(await signInLives(id))) return 'signedIn'
      const r = await ask(deviceId, { ask: 'signIn', id: remoteId, signIn: readSignIn(id) }).catch((): WaitReason => 'offline')
      // The answer can get lost although it has arrived: then it works there again
      if ((typeof r === 'string' || !r.taken) && !(await alive())) return 'unsure'
      const { url } = getConnector(id)
      if (url) noteSingleSignIn(url)
      signOutConnector(id)
      return 'moved'
    }
  }
}
