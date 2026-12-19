// Fernsteuerung für die iPhone-App (mobile/) über den Peer-Server im Tailnet.
// Die App ruft nur Kanäle aus REMOTE_CHANNELS auf; dieselben Handler wie die Oberfläche (src/main/ipc/handle.ts),
// aber mit geprüften und beschnittenen Argumenten. Live-Hinweise holt sie per Long-Poll aus einem Ringpuffer
// der UiEvents. Wer anfragen darf, entscheidet der Peer-Server (gleicher Tailscale-Login, x-leitstand-Header).
// Vertrag für die App: mobile/src/api/contract.ts – Änderungen dort mitziehen.
import { randomUUID } from 'node:crypto'
import type { ApiChannel } from '@shared/ipc'
import { HARNESS_IDS, type Thread, type UiEvent } from '@shared/types'
import type { PeerIdentity } from './types'

/** Kanäle, die die App aufrufen darf. Alles andere (Terminal, Einstellungen, Dateien …) bleibt dem Mac vorbehalten. */
export const REMOTE_CHANNELS = [
  'remote.status',
  'projects.list',
  'chat.list',
  'chat.send',
  'chat.stop',
  'threads.list',
  'threads.get',
  'threads.start',
  'threads.send',
  'threads.stop',
  'threads.markRead',
  'decisions.list',
  'decisions.answer',
  'harness.list',
  'artifacts.list',
  'devices.list',
  'devices.refresh',
  'handoff.start'
] as const satisfies readonly (ApiChannel | 'remote.status')[]

/** Relevante Änderungen (nicht „gelesen“ oder Geräteliste auffrischen): landen im Ereignisprotokoll des Macs (remote.call). */
const WRITE_CHANNELS = new Set<RemoteChannel>(['chat.send', 'chat.stop', 'threads.start', 'threads.send', 'threads.stop', 'decisions.answer', 'handoff.start'])
export type RemoteChannel = (typeof REMOTE_CHANNELS)[number]

/** UiEvents, die an die App gehen (Fenster-, Menü- und Sync-Interna nicht). */
const FORWARDED_EVENTS = new Set<UiEvent['type']>([
  'projects.changed',
  'project.updated',
  'chat.changed',
  'message.created',
  'message.delta',
  'thread.updated',
  'checklist.updated',
  'decision.updated',
  'harness.updated',
  'devices.updated',
  'coordinator.busy',
  'handoff.progress'
])

export interface RemoteStatus {
  deviceName: string
  appVersion: string
  platform: string
  cpuPercent: number | null
  memUsedGb: number
  memTotalGb: number
  runningThreads: number
  activeThreads: Thread[]
}

export interface EventsResponse {
  /** Wechselt bei jedem Start der Fernsteuerung: anderer Wert in der Anfrage = alles neu laden. */
  bootId: string
  seq: number
  events: UiEvent[]
  reset: boolean
}

export interface RemoteDeps {
  /** Registrierten IPC-Handler holen (localHandler aus ipc/handle.ts); null = nicht registriert. */
  handler: (channel: string) => ((...args: unknown[]) => unknown) | null
  /** UiEvents abonnieren (addUiSink aus bus.ts); liefert die Abmeldung. */
  subscribe: (sink: (e: UiEvent) => void) => () => void
  status: () => RemoteStatus
  /** Schalter in den Einstellungen; false = alles unter /leitstand/remote/ wird abgewiesen. Ohne: an. */
  enabled?: () => boolean
  /** Schreibende Aufrufe protokollieren (wer, was). */
  audit?: (channel: string, who: PeerIdentity) => void
  /** Größe des Ringpuffers; Standard 1000. */
  bufferSize?: number
}

export interface RemoteResult {
  status: number
  body: unknown
}

export interface RemoteBridge {
  /** Eine Anfrage unter /leitstand/remote/… beantworten. readJson liest den Rumpf erst, wenn er gebraucht wird. */
  handle(method: string, path: string, query: URLSearchParams, readJson: () => Promise<unknown>, who: PeerIdentity): Promise<RemoteResult>
  close(): void
}

class RemoteError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const MAX_WAIT_MS = 25_000
const MAX_TEXT = 200_000

const str = (v: unknown, name: string, max = 200): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new RemoteError(400, `Ungültiger Wert für ${name}`)
  return v
}
const text = (v: unknown): string => {
  if (typeof v !== 'string' || !v.trim()) throw new RemoteError(400, 'Text fehlt')
  if (v.length > MAX_TEXT) throw new RemoteError(413, 'Text ist zu lang')
  return v
}
/** Modell und Aufwand landen als CLI-Argument bei der Harness: nur schlichte Namen, nichts, was wie ein Schalter aussieht. */
const OPTION_RE = /^[A-Za-z0-9][\w.:\[\]-]{0,79}$/
const option = (v: unknown, name: string): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !OPTION_RE.test(v)) throw new RemoteError(400, `Ungültiger Wert für ${name}`)
  return v
}
const HARNESSES = new Set<string>(HARNESS_IDS)

/** Argumente je Kanal prüfen und auf das beschneiden, was die App setzen darf. */
export function sanitizeArgs(channel: RemoteChannel, args: unknown[]): unknown[] {
  switch (channel) {
    case 'remote.status':
    case 'projects.list':
    case 'harness.list':
    case 'devices.list':
    case 'devices.refresh':
      return []
    case 'chat.list':
    case 'chat.stop':
    case 'threads.list':
    case 'decisions.list':
    case 'artifacts.list':
      return [str(args[0], 'projectId')]
    case 'threads.get':
    case 'threads.stop':
    case 'threads.markRead':
      return [str(args[0], 'threadId')]
    case 'chat.send':
      return [str(args[0], 'projectId'), text(args[1])]
    case 'threads.send':
      // Harness-Wechsel (dritter Parameter) bleibt dem Mac vorbehalten
      return [str(args[0], 'threadId'), text(args[1])]
    case 'decisions.answer':
      return [str(args[0], 'decisionId'), text(args[1])]
    case 'handoff.start':
      // Nur ganze Projekte; Chats ohne Projekt (threadIds) bleiben dem Mac vorbehalten
      return [str(args[0], 'projectId'), str(args[1], 'deviceId')]
    case 'threads.start': {
      const i = args[0]
      if (!i || typeof i !== 'object' || Array.isArray(i)) throw new RemoteError(400, 'Angaben für den neuen Thread fehlen')
      const o = i as Record<string, unknown>
      const input: Record<string, unknown> = { projectId: str(o.projectId, 'projectId'), title: str(o.title, 'title', 300), prompt: text(o.prompt) }
      if (o.harness !== undefined && o.harness !== null) {
        if (typeof o.harness !== 'string' || !HARNESSES.has(o.harness)) throw new RemoteError(400, 'Unbekannte Harness')
        input.harness = o.harness
      }
      for (const k of ['model', 'effort'] as const) {
        const v = option(o[k], k)
        if (v !== undefined) input[k] = v
      }
      return [input]
    }
  }
}

export function createRemoteBridge(deps: RemoteDeps): RemoteBridge {
  const size = deps.bufferSize ?? 1000
  const bootId = randomUUID()
  const buffer: { seq: number; e: UiEvent }[] = []
  let seq = 0
  /** Höchste Folgenummer, die schon an eine App ging: Einträge danach darf man noch zusammenfassen. */
  let delivered = 0
  const waiters = new Set<() => void>()
  const allowed = new Set<string>(REMOTE_CHANNELS)

  const unsubscribe = deps.subscribe((e) => {
    if (!FORWARDED_EVENTS.has(e.type)) return
    // Text-Deltas kommen pro Token: an den letzten, noch nicht abgeholten Delta derselben Nachricht anhängen,
    // sonst läuft der Puffer beim Streamen in Sekunden über
    const last = buffer[buffer.length - 1]
    if (e.type === 'message.delta' && last && last.seq > delivered && last.e.type === 'message.delta' && last.e.messageId === e.messageId) {
      last.e = { ...last.e, text: last.e.text + e.text }
      for (const w of [...waiters]) w()
      return
    }
    seq += 1
    buffer.push({ seq, e })
    if (buffer.length > size) buffer.splice(0, buffer.length - size)
    for (const w of [...waiters]) w()
  })

  function collect(after: number, boot: string | null): EventsResponse {
    // Anderer Start, Zähler kleiner oder Puffer übergelaufen: App lädt alles neu
    const oldest = buffer.length ? buffer[0].seq : seq + 1
    if ((boot && boot !== bootId) || after > seq || (after > 0 && after < oldest - 1)) return { bootId, seq, events: [], reset: true }
    delivered = Math.max(delivered, seq)
    return { bootId, seq, events: buffer.filter((b) => b.seq > after).map((b) => b.e), reset: false }
  }

  async function poll(after: number, boot: string | null, waitMs: number): Promise<EventsResponse> {
    const now = collect(after, boot)
    if (now.reset || now.events.length || waitMs <= 0) return now
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      waiters.add(done)
    })
    return collect(after, boot)
  }

  async function call(channel: string, args: unknown, who: PeerIdentity): Promise<unknown> {
    if (!allowed.has(channel)) throw new RemoteError(403, `Vom iPhone aus nicht erlaubt: ${channel}`)
    if (!Array.isArray(args)) throw new RemoteError(400, 'args muss eine Liste sein')
    const clean = sanitizeArgs(channel as RemoteChannel, args)
    if (channel === 'remote.status') return deps.status()
    const fn = deps.handler(channel)
    if (!fn) throw new RemoteError(503, `${channel} ist auf diesem Mac gerade nicht verfügbar`)
    if (WRITE_CHANNELS.has(channel as RemoteChannel)) deps.audit?.(channel, who)
    return await fn(...clean)
  }

  return {
    async handle(method, path, query, readJson, who) {
      try {
        if (deps.enabled && !deps.enabled()) throw new RemoteError(404, 'Die Fernsteuerung ist auf diesem Mac ausgeschaltet (Einstellungen → Geräte).')
        if (method === 'POST' && path === '/leitstand/remote/call') {
          const body = (await readJson()) as { channel?: unknown; args?: unknown }
          if (typeof body?.channel !== 'string') throw new RemoteError(400, 'channel fehlt')
          const result = await call(body.channel, body.args ?? [], who)
          return { status: 200, body: { result: result ?? null } }
        }
        if (method === 'GET' && path === '/leitstand/remote/events') {
          const after = Number(query.get('after') ?? 0)
          const wait = Number(query.get('wait') ?? 0)
          if (!Number.isInteger(after) || after < 0) throw new RemoteError(400, 'Ungültiger Wert für after')
          const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait * 1000, MAX_WAIT_MS) : 0
          return { status: 200, body: await poll(after, query.get('boot'), waitMs) }
        }
        return { status: 404, body: { error: 'Unbekannter Endpunkt' } }
      } catch (err) {
        if (err instanceof RemoteError) return { status: err.status, body: { error: err.message } }
        // Fehler der Handler (Sperre, Validierung) als 400; Fehler mit eigenem Status (z. B. 413 vom Server) behalten
        const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 400
        console.error(`[remote] ${method} ${path}:`, err)
        return { status, body: { error: err instanceof Error ? err.message : String(err) } }
      }
    },
    close() {
      unsubscribe()
      for (const w of [...waiters]) w()
    }
  }
}
