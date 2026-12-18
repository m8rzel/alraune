// Connector-Brücke: stdio- und SSE-Connectors (alter MCP-Transport) startet bzw. verbindet Leitstand selbst und bietet sie
// den Harnesses über denselben Proxy-Endpunkt wie HTTP-Connectors an (Streamable HTTP). Antworten kommen als JSON oder –
// wenn die Harness text/event-stream annimmt – als SSE mit den Fortschritts-Meldungen davor. Andere Benachrichtigungen
// des Servers (z. B. geänderte Werkzeugliste) gehen über den Rückkanal per GET; ohne offenen Rückkanal werden die
// letzten 50 aufbewahrt und beim Öffnen nachgeliefert.
// Je Harness-Sitzung (initialize) ein eigener Prozess bzw. eine eigene Verbindung; Leerlauf und App-Ende beenden sie.
// Geheime Umgebungswerte und Kopfzeilen bleiben damit im Hauptprozess, und gesperrte Werkzeuge prüft der Proxy davor.
import { randomUUID } from 'node:crypto'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { redact } from './redact'
import { PRODUCT_NAME } from '@shared/brand'

/** Leerlauf, nach dem eine Sitzung (samt Prozess) endet; die Harness bekommt dann 404 und meldet sich neu an. */
export const BRIDGE_IDLE_MS = 10 * 60_000
/** Höchstens so viele Sitzungen je Connector und Bezug (Thread); darüber fliegt die am längsten unbenutzte ohne offene Anfrage. */
export const BRIDGE_MAX_SESSIONS = 8
const START_TIMEOUT_MS = 60_000
const CALL_TIMEOUT_MS = 10 * 60_000

export interface BridgeTarget {
  connectorId: string
  name: string
  /** Bezug (Projekt/Thread/Rolle): eine Sitzung gilt nur für den Bezug, der sie angelegt hat. */
  scope: string
  /** Baut Prozess bzw. Verbindung; stderr bekommt die letzten Zeilen für Fehlermeldungen. */
  open: (stderr: { text: string }) => Transport
  /** Werte, die in Fehlermeldungen nicht auftauchen dürfen. */
  secrets: string[]
}

export interface BridgeReply {
  status: number
  headers?: Record<string, string>
  body?: unknown
}

interface RpcLike {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: unknown
}

interface Session {
  id: string
  connectorId: string
  scope: string
  transport: Transport
  pending: Map<string, (m: RpcLike) => void>
  stderr: { text: string }
  secrets: string[]
  lastUsed: number
  closed: boolean
  /** Fortschritts-Empfänger laufender POST-Anfragen (Stream-Antwort), nach progressToken */
  progress: Map<string, (m: RpcLike) => void>
  /** Rückkanal (GET), höchstens einer je Sitzung */
  listener: { notify: (m: RpcLike) => void; end: () => void } | null
  /** Benachrichtigungen ohne offenen Rückkanal */
  backlog: RpcLike[]
}

export const BRIDGE_BACKLOG = 50

/** Für die Harness bestimmte Benachrichtigung des Servers zustellen (Fortschritt an die laufende Anfrage, Rest an den Rückkanal). */
function deliver(s: Session, m: RpcLike): void {
  // Fortschritt gehört zu genau einer laufenden Anfrage; ohne Empfänger ist er wertlos (nicht aufbewahren)
  if (m.method === 'notifications/progress') return void s.progress.get(key(m.params?.progressToken))?.(m)
  if (s.listener) return s.listener.notify(m)
  s.backlog.push(m)
  if (s.backlog.length > BRIDGE_BACKLOG) s.backlog.shift()
}

const sessions = new Map<string, Session>()
let reaper: ReturnType<typeof setInterval> | null = null

const key = (id: unknown) => JSON.stringify(id)
const isRequest = (m: RpcLike) => typeof m.method === 'string' && m.id !== undefined && m.id !== null

function rpcError(id: RpcLike['id'], code: number, message: string): RpcLike {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

function closeSession(s: Session, reason: string): void {
  if (s.closed) return
  s.closed = true
  sessions.delete(s.id)
  for (const [k, resolve] of s.pending) resolve(rpcError(JSON.parse(k) as RpcLike['id'], -32000, reason))
  s.pending.clear()
  s.progress.clear()
  s.listener?.end()
  s.listener = null
  void s.transport.close().catch(() => undefined)
}

function ensureReaper(): void {
  if (reaper) return
  reaper = setInterval(() => {
    const now = Date.now()
    for (const s of [...sessions.values()]) if (now - s.lastUsed > BRIDGE_IDLE_MS && s.pending.size === 0) closeSession(s, 'Sitzung wegen Leerlauf beendet')
    if (!sessions.size && reaper) {
      clearInterval(reaper)
      reaper = null
    }
  }, 60_000)
  reaper.unref?.()
}

/** Antwort auf eine Anfrage abwarten (oder Fehler bei Zeitablauf bzw. Ende der Sitzung). */
function awaitReply(s: Session, m: RpcLike, timeoutMs: number): Promise<RpcLike> {
  return new Promise((resolve) => {
    const k = key(m.id)
    const timer = setTimeout(() => {
      s.pending.delete(k)
      resolve(rpcError(m.id, -32001, `Keine Antwort nach ${Math.round(timeoutMs / 1000)} s`))
    }, timeoutMs)
    timer.unref?.()
    s.pending.set(k, (reply) => {
      clearTimeout(timer)
      s.pending.delete(k)
      resolve(reply)
    })
  })
}

async function openSession(target: BridgeTarget): Promise<Session> {
  // Zu viele Sitzungen dieses Connectors im selben Thread: die am längsten unbenutzte ohne laufende Anfrage beenden
  // (ein Server mitten in der Arbeit bleibt; ein anderer Thread verdrängt hier nie etwas)
  const mine = [...sessions.values()].filter((s) => s.connectorId === target.connectorId && s.scope === target.scope)
  const idle = mine.filter((s) => s.pending.size === 0).sort((a, b) => a.lastUsed - b.lastUsed)
  for (let n = mine.length; n >= BRIDGE_MAX_SESSIONS && idle.length; n--) closeSession(idle.shift()!, 'Zu viele Sitzungen – älteste beendet')
  const stderr = { text: '' }
  const transport = target.open(stderr)
  const s: Session = {
    id: randomUUID(),
    connectorId: target.connectorId,
    scope: target.scope,
    transport,
    pending: new Map(),
    stderr,
    secrets: target.secrets,
    lastUsed: Date.now(),
    closed: false,
    progress: new Map(),
    listener: null,
    backlog: []
  }
  transport.onmessage = (raw) => {
    const m = raw as RpcLike
    if (m.method === undefined && m.id !== undefined && m.id !== null) {
      s.pending.get(key(m.id))?.(m)
      return
    }
    // Anfragen des Servers (Sampling, Rückfragen …) kann die Brücke nicht an die Harness weitergeben
    if (isRequest(m)) void transport.send(rpcError(m.id, -32601, `Über ${PRODUCT_NAME} nicht verfügbar`) as JSONRPCMessage).catch(() => undefined)
    else if (typeof m.method === 'string') deliver(s, m)
  }
  transport.onclose = () => {
    const tail = s.stderr.text.trim().split('\n').slice(-2).join(' | ')
    closeSession(s, redact(`„${target.name}“ wurde beendet${tail ? ` (${tail})` : ''}`, s.secrets))
  }
  transport.onerror = () => undefined
  await transport.start()
  sessions.set(s.id, s)
  ensureReaper()
  return s
}

/** Fähigkeiten, die die Brücke nicht bedienen kann, aus dem initialize der Harness streichen (sonst fragt der Server nach). */
function withoutClientFeatures(m: RpcLike): RpcLike {
  const params = { ...(m.params ?? {}) }
  const caps = {
    ...((params.capabilities as Record<string, unknown> | undefined) ?? {})
  }
  delete caps.roots
  delete caps.sampling
  delete caps.elicitation
  params.capabilities = caps
  return { ...m, params }
}

export interface BridgeStream {
  /** Wird aufgerufen, bevor auf Antworten gewartet wird: ab hier ist die Antwort ein SSE-Strom. */
  begin: () => void
  notify: (m: RpcLike) => void
}

/**
 * Eine Anfrage der Harness an einen stdio- oder SSE-Connector. `parsed` ist das schon geprüfte JSON (Sperren erledigt der
 * Proxy vorher). Antwort als JSON, bei initialize mit neuer Mcp-Session-Id; mit `stream` (Harness nimmt SSE an) als Strom
 * mit dem Fortschritt der eigenen Anfragen davor (`streamed: true`).
 */
export async function bridgeRequest(target: BridgeTarget, method: string, sessionId: string | undefined, parsed: unknown, stream?: BridgeStream): Promise<BridgeReply & { streamed?: boolean }> {
  const known = sessionId ? sessions.get(sessionId) : undefined
  const session = known && known.connectorId === target.connectorId && known.scope === target.scope ? known : undefined
  if (method === 'DELETE') {
    if (session) closeSession(session, 'Sitzung beendet')
    return { status: 200 }
  }
  // Rückkanal (GET) öffnet bridgeListen
  if (method !== 'POST') return { status: 405, headers: { Allow: 'GET, POST, DELETE' } }
  const msgs = (Array.isArray(parsed) ? parsed : [parsed]) as RpcLike[]
  if (!msgs.length || msgs.some((m) => !m || typeof m !== 'object')) return { status: 400, body: rpcError(null, -32600, 'Ungültige Anfrage') }

  const init = msgs.find((m) => m.method === 'initialize')
  if (init) {
    if (msgs.length > 1)
      return {
        status: 400,
        body: rpcError(init.id, -32600, 'initialize darf nicht im Stapel stehen')
      }
    let s: Session
    try {
      s = await openSession(target)
    } catch (err) {
      return {
        status: 502,
        body: rpcError(init.id, -32000, redact(`„${target.name}“ startet nicht: ${(err as Error).message}`, target.secrets))
      }
    }
    const reply = awaitReply(s, init, START_TIMEOUT_MS)
    try {
      await s.transport.send(withoutClientFeatures(init) as JSONRPCMessage)
    } catch (err) {
      closeSession(s, 'Start fehlgeschlagen')
      return {
        status: 502,
        body: rpcError(init.id, -32000, redact(`„${target.name}“ startet nicht: ${(err as Error).message}`, target.secrets))
      }
    }
    const answer = await reply
    if (answer.error !== undefined && s.closed) return { status: 502, body: answer }
    if (answer.error !== undefined) closeSession(s, 'Anmeldung abgelehnt')
    return {
      status: 200,
      headers: answer.error === undefined ? { 'mcp-session-id': s.id } : {},
      body: answer
    }
  }

  // Abgelaufene oder fremde Sitzung: 404 – die Harness meldet sich laut MCP neu an
  if (!session || session.closed)
    return {
      status: 404,
      body: rpcError(msgs.find(isRequest)?.id ?? null, -32001, 'Sitzung abgelaufen – bitte neu verbinden')
    }
  session.lastUsed = Date.now()
  const streaming = !!stream && msgs.some(isRequest)
  const tokens = msgs.map((m) => (m.params?._meta as { progressToken?: unknown } | undefined)?.progressToken).filter((t) => t !== undefined).map(key)
  if (streaming) {
    stream!.begin()
    for (const t of tokens) session.progress.set(t, stream!.notify)
  }
  const waits: Promise<RpcLike>[] = []
  for (const m of msgs) {
    const wait = isRequest(m) ? awaitReply(session, m, CALL_TIMEOUT_MS) : null
    try {
      await session.transport.send(m as JSONRPCMessage)
    } catch (err) {
      if (wait) session.pending.get(key(m.id))?.(rpcError(m.id, -32000, redact(`„${target.name}“: ${(err as Error).message}`, session.secrets)))
    }
    if (wait) waits.push(wait)
  }
  if (!waits.length) return { status: 202 }
  const answers = await Promise.all(waits).finally(() => {
    for (const t of tokens) if (session.progress.get(t) === stream?.notify) session.progress.delete(t)
  })
  session.lastUsed = Date.now()
  return { status: 200, body: Array.isArray(parsed) ? answers : answers[0], streamed: streaming }
}

/**
 * Rückkanal (GET mit Mcp-Session-Id): liefert aufbewahrte und künftige Benachrichtigungen des Servers. Ein zweiter
 * Rückkanal derselben Sitzung ersetzt den ersten. Erst prüfen (Status), dann – nach dem Antwortkopf – `attach`, das den
 * Rückstand nachliefert und eine Funktion zum Abmelden zurückgibt.
 */
export function bridgeListen(
  target: Pick<BridgeTarget, 'connectorId' | 'scope'>,
  sessionId: string | undefined
): { status: 404 } | { status: 200; attach: (sink: { notify: (m: RpcLike) => void; end: () => void }) => () => void } {
  const s = sessionId ? sessions.get(sessionId) : undefined
  if (!s || s.closed || s.connectorId !== target.connectorId || s.scope !== target.scope) return { status: 404 }
  return {
    status: 200,
    attach: (sink) => {
      if (s.closed) {
        sink.end()
        return () => undefined
      }
      s.listener?.end()
      s.listener = sink
      s.lastUsed = Date.now()
      for (const m of s.backlog.splice(0)) sink.notify(m)
      return () => {
        if (s.listener === sink) s.listener = null
      }
    }
  }
}

/** Sitzungen eines Connectors beenden (Einstellungen geändert, abgeschaltet, gelöscht) – die nächste Anfrage startet neu. */
export function closeBridgeSessions(connectorId: string): void {
  for (const s of [...sessions.values()]) if (s.connectorId === connectorId) closeSession(s, 'Connector geändert')
}

/** Sitzungen eines Connectors nur in einem Thread beenden (dort abgewählt). Der Bezug lautet Projekt|Thread|Rolle. */
export function closeThreadBridgeSessions(connectorId: string, threadId: string): void {
  for (const s of [...sessions.values()]) if (s.connectorId === connectorId && s.scope.split('|')[1] === threadId) closeSession(s, 'Im Thread abgewählt')
}

/** Alle Sitzungen beenden (App-Ende). */
export function closeAllBridgeSessions(): void {
  for (const s of [...sessions.values()]) closeSession(s, `${PRODUCT_NAME} wird beendet`)
}

/** Laufende Sitzungen (für Tests und die Anzeige). */
export function bridgeSessionCount(connectorId?: string): number {
  return [...sessions.values()].filter((s) => !connectorId || s.connectorId === connectorId).length
}
