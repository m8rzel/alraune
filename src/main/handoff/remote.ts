// Fernsteuerung für die iPhone-App (mobile/) über den Peer-Server im Tailnet.
// Die App ruft nur Kanäle aus REMOTE_CHANNELS auf; dieselben Handler wie die Oberfläche (src/main/ipc/handle.ts),
// aber mit geprüften und beschnittenen Argumenten. Live-Hinweise holt sie per Long-Poll aus einem Ringpuffer
// der UiEvents. Wer anfragen darf, entscheidet der Peer-Server (gleicher Tailscale-Login, x-leitstand-Header).
// Vertrag für die App: mobile/src/api/contract.ts – Änderungen dort mitziehen.
import { randomUUID } from 'node:crypto'
import type { ApiChannel } from '@shared/ipc'
import { pluginRunsCommands, type PluginView } from '@shared/api/hub'
import { HARNESS_IDS, type Thread, type UiEvent } from '@shared/types'
import type { SimInput, SimOrientation } from '@shared/api/simulator'
import { SIM_STREAM_PREFIX, type PictureSink, type SimulatorRemote } from '../simulator/remote'
import type { PeerIdentity } from './types'
import { t } from '@shared/i18n'

/** Kanäle, die die App aufrufen darf. Alles andere (Terminal, Einstellungen, Dateien …) bleibt dem Mac vorbehalten. */
export const REMOTE_CHANNELS = [
  'remote.status',
  'projects.list',
  'inbox.ensure',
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
  'handoff.start',
  'threads.setModel',
  'threads.moveTargets',
  'threads.move',
  'hub.artifacts.versions',
  'hub.artifacts.comments',
  'hub.artifacts.comment',
  'hub.artifacts.thumbnail',
  'hub.connectors.list',
  'hub.connectors.setEnabled',
  'hub.skills.list',
  'hub.skills.setEnabled',
  'hub.plugins.list',
  'hub.plugins.setEnabled',
  'routing.rules',
  'quota.list',
  'permissions.global.get',
  'attachments.dataStart',
  'attachments.dataAppend',
  'attachments.dataFinish',
  'attachments.dataAbort',
  'remote.sim.state',
  'remote.sim.frame',
  'remote.sim.open',
  'remote.sim.close',
  'remote.sim.ticket',
  'remote.sim.alive',
  'remote.sim.input',
  'remote.sim.text',
  'remote.sim.rotate',
  'remote.sim.repair',
  'remote.sim.photo'
] as const satisfies readonly (ApiChannel | 'remote.status' | `remote.sim.${keyof SimulatorRemote & string}`)[]

/** Relevante Änderungen (nicht „gelesen“ oder Geräteliste auffrischen): landen im Ereignisprotokoll des Macs (remote.call). */
const WRITE_CHANNELS = new Set<RemoteChannel>([
  'chat.send',
  'chat.stop',
  'threads.start',
  'threads.send',
  'threads.stop',
  'decisions.answer',
  'handoff.start',
  'threads.setModel',
  'threads.move',
  'hub.artifacts.comment',
  'hub.connectors.setEnabled',
  'hub.skills.setEnabled',
  'hub.plugins.setEnabled',
  'attachments.dataFinish',
  'remote.sim.open',
  'remote.sim.close',
  // Beginn des Zuschauens; einzelne Eingaben werden nicht protokolliert
  'remote.sim.ticket',
  'remote.sim.repair',
  'remote.sim.photo'
])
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
  'handoff.progress',
  // Nur der Hinweis, nie ein Bild
  'sim.updated'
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
  /**
   * Datei eines Artefakts lesen (rel: Pfad innerhalb des Artefakts, leer = Hauptdatei). null = gibt es nicht oder
   * bricht aus dem Artefakt-Ordner aus. Ohne: keine Vorschau.
   */
  artifactFile?: (artifactId: string, rel: string, runtimeVersion?: number | null) => Promise<ArtifactFile | null>
  /**
   * Live-Teile in der Vorschau (runtime/broker.ts): open = aktuelle Fassung und was die Seite nutzen darf (nur lesend),
   * null = keine Live-Seite; call = eine Anfrage nur lesend auf dem Mac ausführen. Ohne: Vorschau ohne Live-Teile.
   */
  artifactRuntime?: {
    open: (artifactId: string) => { version: number; capabilities: string[]; userId: string | null } | null
    call: (artifactId: string, version: number, req: unknown) => Promise<unknown>
  }
  /** iPhone-Simulator dieses Macs (simulator/remote.ts). Ohne: die App blendet ihn aus. */
  simulator?: SimulatorRemote
}

export interface ArtifactFile {
  body: Buffer
  contentType: string
  csp: string
}

export interface RemoteRawResult {
  status: number
  headers: Record<string, string>
  body: Buffer | string
}

export interface RemoteResult {
  status: number
  body: unknown
}

export interface RemoteBridge {
  /** Eine Anfrage unter /leitstand/remote/… beantworten. readJson liest den Rumpf erst, wenn er gebraucht wird. */
  handle(method: string, path: string, query: URLSearchParams, readJson: () => Promise<unknown>, who: PeerIdentity): Promise<RemoteResult>
  /**
   * Artefakt-Vorschau für die WebView der App: GET /leitstand/artifact/<token>/<pfad>. Die WebView kann keinen
   * x-leitstand-Header setzen; stattdessen gilt ein kurzlebiges Token, das die App vorher mit Header geholt hat.
   */
  artifact(path: string, who: PeerIdentity): Promise<RemoteRawResult>
  /** Live-Bild des Simulators: GET /leitstand/sim/<token>/, Einmal-Token wie bei der Vorschau. Schreibt, bis es endet. */
  simStream(path: string, who: PeerIdentity, out: PictureSink): Promise<void>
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
/** Gültigkeit eines Vorschau-Tokens; die App holt für jedes Öffnen ein neues. */
const ARTIFACT_TOKEN_MS = 10 * 60_000
export const ARTIFACT_PREVIEW_PREFIX = '/leitstand/artifact/'
const MAX_TOKENS = 100
/**
 * Alle Artefakte teilen sich in der App einen Ursprung mit /leitstand/remote/*: zusätzlich zur CSP des Artefakts
 * keine Formulare, kein Einrahmen, kein base-Umbiegen, kein Referrer.
 */
const PREVIEW_CSP_EXTRA = "; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
const MAX_TEXT = 200_000

const str = (v: unknown, name: string, max = 200): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new RemoteError(400, t('Invalid value for {name}', { name }))
  return v
}
const text = (v: unknown): string => {
  if (typeof v !== 'string' || !v.trim()) throw new RemoteError(400, t('Text missing'))
  if (v.length > MAX_TEXT) throw new RemoteError(413, t('Text is too long'))
  return v
}
/** Modell und Aufwand landen als CLI-Argument bei der Harness: nur schlichte Namen, nichts, was wie ein Schalter aussieht. */
const OPTION_RE = /^[A-Za-z0-9][\w.:\[\]-]{0,79}$/
const option = (v: unknown, name: string): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !OPTION_RE.test(v)) throw new RemoteError(400, t('Invalid value for {name}', { name }))
  return v
}
const HARNESSES = new Set<string>(HARNESS_IDS)
const bool = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new RemoteError(400, t('Switch must be on or off'))
  return v
}
const ORIENTATIONS = new Set<unknown>(['portrait', 'landscape-left', 'landscape-right', 'portrait-upside-down'] satisfies SimOrientation[])
const EDGES = new Set<unknown>(['left', 'top', 'right', 'bottom'])
const SIM_KEYS = new Set<unknown>(['Enter', 'Backspace'])
const SIM_BUTTONS = new Set<unknown>(['home', 'back', 'app-switcher'])
const MAX_INPUTS = 60
/** Eingaben für den Simulator: nur bekannte Arten, nur ihre Felder, nur endliche Zahlen. */
function simInputs(v: unknown): SimInput[] {
  const bad = (): never => {
    throw new RemoteError(400, t('Invalid value for {name}', { name: 'input' }))
  }
  if (!Array.isArray(v) || !v.length || v.length > MAX_INPUTS) return bad()
  return v.map((raw: unknown): SimInput => {
    const o = (raw && typeof raw === 'object' ? raw : bad()) as Record<string, unknown>
    const num = (k: string): number => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : bad())
    switch (o.type) {
      case 'down':
      case 'move':
      case 'up':
        return { type: o.type, x: num('x'), y: num('y'), ...(EDGES.has(o.edge) ? { edge: o.edge as 'left' } : {}) }
      case 'down2':
      case 'move2':
      case 'up2':
        return { type: o.type, x1: num('x1'), y1: num('y1'), x2: num('x2'), y2: num('y2') }
      case 'key':
        return SIM_KEYS.has(o.code) ? { type: 'key', code: o.code as string, modifiers: [] } : bad()
      case 'button':
        return SIM_BUTTONS.has(o.name) ? { type: 'button', name: o.name as string } : bad()
      default:
        return bad()
    }
  })
}
/** Rohgröße eines Anhang-Stücks; als Base64 samt JSON-Hülle bleibt es sicher unter der Rumpf-Grenze von 256 KiB. */
export const ATTACHMENT_CHUNK_BYTES = 128 * 1024
const MAX_CHUNK_B64 = Math.ceil(ATTACHMENT_CHUNK_BYTES / 3) * 4

/**
 * Ergebnisse, die mehr enthalten, als das iPhone braucht (Befehle, Umgebungsvariablen, URLs der Connectors, Liste
 * freigegebener Ordner), vor dem Versand beschneiden.
 */
export function trimResult(channel: RemoteChannel, result: unknown): unknown {
  if (channel === 'hub.connectors.list' && Array.isArray(result))
    return result.map((c: Record<string, unknown>) => ({
      id: c.id,
      name: c.name,
      enabled: c.enabled,
      status: c.status,
      // Fehlertexte der Prüfung können URLs samt Schlüssel oder Befehlszeilen enthalten
      statusDetail: typeof c.statusDetail === 'string' ? c.statusDetail.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, '<URL>').replace(/\s+/g, ' ').slice(0, 120) : null,
      toolCount: Array.isArray(c.tools) ? c.tools.length : 0
    }))
  if (channel === 'hub.connectors.setEnabled' && result && typeof result === 'object') return (trimResult('hub.connectors.list', [result]) as unknown[])[0]
  if (channel === 'permissions.global.get' && result && typeof result === 'object') {
    const p = result as Record<string, unknown>
    return { level: p.level, sensitive: p.sensitive, updatedAt: p.updatedAt ?? null }
  }
  return result
}

/** Argumente je Kanal prüfen und auf das beschneiden, was die App setzen darf. */
export function sanitizeArgs(channel: RemoteChannel, args: unknown[]): unknown[] {
  switch (channel) {
    case 'remote.status':
    case 'projects.list':
    case 'inbox.ensure':
    case 'harness.list':
    case 'devices.list':
    case 'devices.refresh':
    case 'hub.connectors.list':
    case 'hub.skills.list':
    case 'hub.plugins.list':
    case 'quota.list':
    case 'permissions.global.get':
      return []
    case 'routing.rules':
      // Nur globale Regeln oder die eines Projekts
      return args[0] === undefined || args[0] === null ? [] : [str(args[0], 'projectId')]
    case 'threads.moveTargets':
      return [str(args[0], 'threadId')]
    case 'threads.move':
      return [str(args[0], 'threadId'), str(args[1], 'projectId')]
    case 'threads.setModel':
      // Harness-Wechsel (vierter Parameter) bleibt dem Mac vorbehalten
      return [str(args[0], 'threadId'), option(args[1], 'model') ?? null, option(args[2], 'effort') ?? null]
    case 'hub.artifacts.versions':
    case 'hub.artifacts.comments':
      return [str(args[0], 'artifactId')]
    case 'hub.artifacts.thumbnail': {
      const v = args[1]
      if (v !== undefined && v !== null && (!Number.isInteger(v) || (v as number) < 1)) throw new RemoteError(400, t('Invalid version'))
      return v === undefined || v === null ? [str(args[0], 'artifactId')] : [str(args[0], 'artifactId'), v]
    }
    case 'hub.artifacts.comment':
      // Ohne Pin und ohne Entwurf: der Kommentar geht sofort an den Thread bzw. den Koordinator
      return [str(args[0], 'artifactId'), text(args[1])]
    case 'hub.connectors.setEnabled':
    case 'hub.plugins.setEnabled':
      return [str(args[0], 'id'), bool(args[1])]
    case 'hub.skills.setEnabled':
      return [str(args[0], 'name'), bool(args[1])]
    case 'attachments.dataStart': {
      const name = str(args[0], 'name', 200)
      // keine Pfade, keine versteckten Dateien, keine Steuer-, Richtungs- oder unsichtbaren Zeichen (…exe.pdf-Tarnung)
      if (/[/\\\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(name) || name.startsWith('.')) throw new RemoteError(400, t('Invalid file name'))
      return [name, args[1] === undefined || args[1] === null ? null : str(args[1], 'projectId')]
    }
    case 'attachments.dataAppend': {
      // Binärdaten kommen als Base64 (JSON kennt keine Bytes); höchstens ein Stück je Aufruf
      if (typeof args[1] !== 'string' || args[1].length > MAX_CHUNK_B64 || args[1].length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(args[1])) throw new RemoteError(400, t('Invalid data chunk'))
      return [str(args[0], 'id'), new Uint8Array(Buffer.from(args[1], 'base64'))]
    }
    case 'remote.sim.state':
    case 'remote.sim.frame':
    case 'remote.sim.close':
    case 'remote.sim.ticket':
    case 'remote.sim.alive':
    case 'remote.sim.repair':
    case 'remote.sim.photo':
      return [str(args[0], 'threadId')]
    case 'remote.sim.open':
      return [str(args[0], 'threadId'), str(args[1], 'udid')]
    case 'remote.sim.input':
      return [str(args[0], 'threadId'), simInputs(args[1])]
    case 'remote.sim.text': {
      // Leerzeichen allein sind erlaubt; ohne Text nähme der Mac sonst seine eigene Zwischenablage
      if (typeof args[1] !== 'string' || !args[1] || args[1].length > 5000) throw new RemoteError(400, t('Text missing'))
      return [str(args[0], 'threadId'), args[1]]
    }
    case 'remote.sim.rotate':
      if (!ORIENTATIONS.has(args[1])) throw new RemoteError(400, t('Invalid value for {name}', { name: 'orientation' }))
      return [str(args[0], 'threadId'), args[1]]
    case 'attachments.dataFinish':
    case 'attachments.dataAbort':
      return [str(args[0], 'id')]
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
      if (!i || typeof i !== 'object' || Array.isArray(i)) throw new RemoteError(400, t('Details for the new thread are missing'))
      const o = i as Record<string, unknown>
      const input: Record<string, unknown> = { projectId: str(o.projectId, 'projectId'), title: str(o.title, 'title', 300), prompt: text(o.prompt) }
      if (o.harness !== undefined && o.harness !== null) {
        if (typeof o.harness !== 'string' || !HARNESSES.has(o.harness)) throw new RemoteError(400, t('Unknown harness'))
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
  /** Vorschau-Tokens: token → Artefakt, Ablauf und Tailscale-Knoten, der es geholt hat. */
  const tokens = new Map<string, { artifactId: string; expires: number; node: string; version: number | null }>()
  const pruneTokens = (): void => {
    const now = Date.now()
    for (const [k, v] of tokens) if (v.expires <= now) tokens.delete(k)
  }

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

  /** Alles zum Simulator braucht eine Knoten-Kennung: Bild und Eingaben hängen am Gerät. */
  async function callSimulator(channel: RemoteChannel, args: unknown[], who: PeerIdentity): Promise<unknown> {
    const sim = deps.simulator
    if (!sim) throw new RemoteError(503, t('{channel} isn’t available on this Mac right now', { channel }))
    const node = who.nodeId
    if (!node) throw new RemoteError(403, t('Device not clearly identified in the tailnet'))
    const id = args[0] as string
    switch (channel) {
      case 'remote.sim.state':
        return sim.state(id)
      case 'remote.sim.frame':
        return sim.frame(id)
      case 'remote.sim.open':
        return sim.open(id, args[1] as string)
      case 'remote.sim.close':
        return sim.close(id)
      case 'remote.sim.ticket':
        return sim.ticket(id, node)
      case 'remote.sim.alive':
        return sim.alive(id, node)
      case 'remote.sim.input':
        return sim.input(id, node, args[1] as SimInput[])
      case 'remote.sim.text':
        return sim.text(id, node, args[1] as string)
      case 'remote.sim.rotate':
        return sim.rotate(id, node, args[1] as SimOrientation)
      case 'remote.sim.repair':
        return sim.repair(id, node)
      case 'remote.sim.photo':
        return sim.photo(id)
      default:
        return null
    }
  }

  async function call(channel: string, args: unknown, who: PeerIdentity): Promise<unknown> {
    if (!allowed.has(channel)) throw new RemoteError(403, t('Not allowed from the iPhone: {channel}', { channel }))
    if (!Array.isArray(args)) throw new RemoteError(400, t('args must be a list'))
    const clean = sanitizeArgs(channel as RemoteChannel, args)
    if (channel === 'remote.status') return deps.status()
    if (channel.startsWith('remote.sim.')) {
      if (WRITE_CHANNELS.has(channel as RemoteChannel)) deps.audit?.(channel, who)
      return callSimulator(channel as RemoteChannel, clean, who)
    }
    const fn = deps.handler(channel)
    if (!fn) throw new RemoteError(503, t('{channel} isn’t available on this Mac right now', { channel }))
    // Plugins mit Hooks, MCP oder LSP führen Befehle aus: einschalten nur am Mac mit dessen Warnung, ausschalten geht
    if (channel === 'hub.plugins.setEnabled' && clean[1] === true) {
      const list = deps.handler('hub.plugins.list')
      const p = list ? ((await list()) as PluginView[]).find((x) => x.id === clean[0]) : undefined
      if (!p || pluginRunsCommands(p.components)) throw new RemoteError(403, t('Turn on plugins that run commands (hooks, MCP, LSP) on the Mac.'))
    }
    if (WRITE_CHANNELS.has(channel as RemoteChannel)) deps.audit?.(channel, who)
    return trimResult(channel as RemoteChannel, await fn(...clean))
  }

  return {
    async handle(method, path, query, readJson, who) {
      try {
        if (deps.enabled && !deps.enabled()) throw new RemoteError(404, t('Remote control is turned off on this Mac (Settings → Devices).'))
        if (method === 'POST' && path === '/leitstand/remote/call') {
          const body = (await readJson()) as { channel?: unknown; args?: unknown }
          if (typeof body?.channel !== 'string') throw new RemoteError(400, t('channel missing'))
          const result = await call(body.channel, body.args ?? [], who)
          return { status: 200, body: { result: result ?? null } }
        }
        if (method === 'POST' && path === '/leitstand/remote/artifact-token') {
          if (!deps.artifactFile) throw new RemoteError(503, t('Preview isn’t available on this Mac'))
          const body = (await readJson()) as { artifactId?: unknown }
          const artifactId = str(body?.artifactId, 'artifactId')
          // Ohne Knoten-Kennung ließe sich das Token nicht an ein Gerät binden
          if (!who.nodeId) throw new RemoteError(403, t('Device not clearly identified in the tailnet'))
          pruneTokens()
          // höchstens MAX_TOKENS gleichzeitig; das älteste fällt zuerst (Map behält die Einfügereihenfolge)
          while (tokens.size >= MAX_TOKENS) tokens.delete(tokens.keys().next().value as string)
          const token = randomUUID()
          // Live-Seite: Fassung ans Token binden (spätere Fassungen brauchen ein neues Token und damit neue Prüfung)
          const live = deps.artifactRuntime?.open(artifactId) ?? null
          tokens.set(token, { artifactId, expires: Date.now() + ARTIFACT_TOKEN_MS, node: who.nodeId, version: live?.version ?? null })
          const runtime = live ? { capabilities: live.capabilities, userId: live.userId } : null
          return { status: 200, body: { result: { token, path: `${ARTIFACT_PREVIEW_PREFIX}${token}/`, runtime } } }
        }
        // Anfrage einer Live-Seite aus der Vorschau: nur mit gültigem Token desselben Geräts, nur lesend (prüft der Vermittler)
        if (method === 'POST' && path === '/leitstand/remote/artifact-call') {
          const body = (await readJson()) as { token?: unknown; req?: unknown }
          const token = str(body?.token, 'token')
          pruneTokens()
          const tok = tokens.get(token)
          if (!tok || !who.nodeId || tok.node !== who.nodeId) throw new RemoteError(403, t('Preview expired'))
          if (!deps.artifactRuntime || tok.version === null) throw new RemoteError(403, t('This page has no live parts'))
          return { status: 200, body: { result: await deps.artifactRuntime.call(tok.artifactId, tok.version, body?.req) } }
        }
        if (method === 'GET' && path === '/leitstand/remote/events') {
          const after = Number(query.get('after') ?? 0)
          const wait = Number(query.get('wait') ?? 0)
          if (!Number.isInteger(after) || after < 0) throw new RemoteError(400, t('Invalid value for {name}', { name: 'after' }))
          const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait * 1000, MAX_WAIT_MS) : 0
          return { status: 200, body: await poll(after, query.get('boot'), waitMs) }
        }
        return { status: 404, body: { error: t('Unknown endpoint') } }
      } catch (err) {
        if (err instanceof RemoteError) return { status: err.status, body: { error: err.message } }
        // Fehler der Handler (Sperre, Validierung) als 400; Fehler mit eigenem Status (z. B. 413 vom Server) behalten
        const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 400
        console.error(`[remote] ${method} ${path}:`, err)
        return { status, body: { error: err instanceof Error ? err.message : String(err) } }
      }
    },
    async artifact(path, who) {
      const notFound: RemoteRawResult = { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: t('Not found') }
      if (deps.enabled && !deps.enabled()) return { ...notFound, body: t('Remote control is turned off on this Mac') }
      if (!deps.artifactFile || !path.startsWith(ARTIFACT_PREVIEW_PREFIX)) return notFound
      const rest = path.slice(ARTIFACT_PREVIEW_PREFIX.length)
      const slash = rest.indexOf('/')
      const token = slash < 0 ? rest : rest.slice(0, slash)
      pruneTokens()
      const tok = tokens.get(token)
      // Token gilt nur für den Knoten, der es geholt hat
      if (!tok || !who.nodeId || tok.node !== who.nodeId) return { ...notFound, status: 403, body: t('Preview expired') }
      let rel: string
      try {
        rel = slash < 0 ? '' : decodeURIComponent(rest.slice(slash + 1))
      } catch {
        return notFound
      }
      const file = await deps.artifactFile(tok.artifactId, rel, tok.version)
      if (!file) return notFound
      return {
        status: 200,
        headers: {
          'content-type': file.contentType,
          'content-security-policy': file.csp + PREVIEW_CSP_EXTRA,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'cross-origin-resource-policy': 'same-origin',
          'cache-control': 'no-store'
        },
        body: file.body
      }
    },
    async simStream(path, who, out) {
      if (!deps.simulator || !path.startsWith(SIM_STREAM_PREFIX) || (deps.enabled && !deps.enabled())) {
        out.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        out.end(t('Not found'))
        return
      }
      await deps.simulator.stream(path, who.nodeId ?? null, out)
    },
    close() {
      deps.simulator?.shutdown()
      unsubscribe()
      for (const w of [...waiters]) w()
    }
  }
}
