// Connector bridge: Leitstand starts stdio connectors and connects SSE connectors (old MCP transport) itself and offers them
// to the harnesses via the same proxy endpoint as HTTP connectors (Streamable HTTP). Responses come as JSON or –
// if the harness accepts text/event-stream – as SSE with the progress messages before them. Other notifications
// from the server (e.g. a changed tool list) go through the back channel via GET; without an open back channel the
// last 50 are kept and delivered when it opens.
// One process or connection per harness session (initialize); idleness and app exit end them.
// Secret environment values and headers thus stay in the main process, and the proxy checks blocked tools beforehand.
import { randomUUID } from 'node:crypto'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { redact } from './redact'
import { PRODUCT_NAME } from '@shared/brand'

/** Idle time after which a session (including its process) ends; the harness then gets 404 and signs in again. */
export const BRIDGE_IDLE_MS = 10 * 60_000
/** At most this many sessions per connector and scope (thread); beyond that the least recently used one without an open request is dropped. */
export const BRIDGE_MAX_SESSIONS = 8
const START_TIMEOUT_MS = 60_000
const CALL_TIMEOUT_MS = 10 * 60_000

export interface BridgeTarget {
  connectorId: string
  name: string
  /** Scope (project/thread/role): a session only applies to the scope that created it. */
  scope: string
  /** Builds the process or connection; stderr gets the last lines for error messages. */
  open: (stderr: { text: string }) => Transport
  /** Values that must not appear in error messages. */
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
  /** Progress receivers of running POST requests (stream response), by progressToken */
  progress: Map<string, (m: RpcLike) => void>
  /** Back channel (GET), at most one per session */
  listener: { notify: (m: RpcLike) => void; end: () => void } | null
  /** Notifications without an open back channel */
  backlog: RpcLike[]
}

export const BRIDGE_BACKLOG = 50

/** Deliver a server notification meant for the harness (progress to the running request, the rest to the back channel). */
function deliver(s: Session, m: RpcLike): void {
  // Progress belongs to exactly one running request; without a receiver it is worthless (do not keep it)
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

/** Wait for the response to a request (or an error on timeout or when the session ends). */
function awaitReply(s: Session, m: RpcLike, timeoutMs: number): Promise<RpcLike> {
  return new Promise((resolve) => {
    const k = key(m.id)
    const timer = setTimeout(() => {
      s.pending.delete(k)
      resolve(rpcError(m.id, -32001, `No response after ${Math.round(timeoutMs / 1000)} s`))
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
  // Too many sessions of this connector in the same thread: end the least recently used one without a running request
  // (a server in the middle of work stays; another thread never displaces anything here)
  const mine = [...sessions.values()].filter((s) => s.connectorId === target.connectorId && s.scope === target.scope)
  const idle = mine.filter((s) => s.pending.size === 0).sort((a, b) => a.lastUsed - b.lastUsed)
  for (let n = mine.length; n >= BRIDGE_MAX_SESSIONS && idle.length; n--) closeSession(idle.shift()!, 'Too many sessions: oldest closed')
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
    // The bridge cannot pass server requests (sampling, follow-up questions …) on to the harness
    if (isRequest(m)) void transport.send(rpcError(m.id, -32601, `Not available through ${PRODUCT_NAME}`) as JSONRPCMessage).catch(() => undefined)
    else if (typeof m.method === 'string') deliver(s, m)
  }
  transport.onclose = () => {
    const tail = s.stderr.text.trim().split('\n').slice(-2).join(' | ')
    closeSession(s, redact(`"${target.name}" has exited${tail ? ` (${tail})` : ''}`, s.secrets))
  }
  transport.onerror = () => undefined
  await transport.start()
  sessions.set(s.id, s)
  ensureReaper()
  return s
}

/** Strip capabilities the bridge cannot serve from the harness's initialize (otherwise the server asks for them). */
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
  /** Called before waiting for responses: from here on the response is an SSE stream. */
  begin: () => void
  notify: (m: RpcLike) => void
}

/**
 * A harness request to a stdio or SSE connector. `parsed` is the already checked JSON (the proxy handles blocks
 * beforehand). Response as JSON, for initialize with a new Mcp-Session-Id; with `stream` (harness accepts SSE) as a stream
 * with the progress of its own requests before it (`streamed: true`).
 */
export async function bridgeRequest(target: BridgeTarget, method: string, sessionId: string | undefined, parsed: unknown, stream?: BridgeStream): Promise<BridgeReply & { streamed?: boolean }> {
  const known = sessionId ? sessions.get(sessionId) : undefined
  const session = known && known.connectorId === target.connectorId && known.scope === target.scope ? known : undefined
  if (method === 'DELETE') {
    if (session) closeSession(session, 'Sitzung beendet')
    return { status: 200 }
  }
  // bridgeListen opens the back channel (GET)
  if (method !== 'POST') return { status: 405, headers: { Allow: 'GET, POST, DELETE' } }
  const msgs = (Array.isArray(parsed) ? parsed : [parsed]) as RpcLike[]
  if (!msgs.length || msgs.some((m) => !m || typeof m !== 'object')) return { status: 400, body: rpcError(null, -32600, 'Invalid request') }

  const init = msgs.find((m) => m.method === 'initialize')
  if (init) {
    if (msgs.length > 1)
      return {
        status: 400,
        body: rpcError(init.id, -32600, 'initialize must not be part of a batch')
      }
    let s: Session
    try {
      s = await openSession(target)
    } catch (err) {
      return {
        status: 502,
        body: rpcError(init.id, -32000, redact(`"${target.name}" does not start: ${(err as Error).message}`, target.secrets))
      }
    }
    const reply = awaitReply(s, init, START_TIMEOUT_MS)
    try {
      await s.transport.send(withoutClientFeatures(init) as JSONRPCMessage)
    } catch (err) {
      closeSession(s, 'Start failed')
      return {
        status: 502,
        body: rpcError(init.id, -32000, redact(`"${target.name}" does not start: ${(err as Error).message}`, target.secrets))
      }
    }
    const answer = await reply
    if (answer.error !== undefined && s.closed) return { status: 502, body: answer }
    if (answer.error !== undefined) closeSession(s, 'Initialization rejected')
    return {
      status: 200,
      headers: answer.error === undefined ? { 'mcp-session-id': s.id } : {},
      body: answer
    }
  }

  // Expired or foreign session: 404 – per MCP the harness signs in again
  if (!session || session.closed)
    return {
      status: 404,
      body: rpcError(msgs.find(isRequest)?.id ?? null, -32001, 'Session expired. Please reconnect')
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
      if (wait) session.pending.get(key(m.id))?.(rpcError(m.id, -32000, redact(`"${target.name}": ${(err as Error).message}`, session.secrets)))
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
 * Back channel (GET with Mcp-Session-Id): delivers kept and future notifications from the server. A second
 * back channel of the same session replaces the first. Check first (status), then – after the response head – `attach`, which
 * delivers the backlog and returns a function to unsubscribe.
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

/** End a connector's sessions (settings changed, switched off, deleted) – the next request starts afresh. */
export function closeBridgeSessions(connectorId: string): void {
  for (const s of [...sessions.values()]) if (s.connectorId === connectorId) closeSession(s, 'Connector changed')
}

/** End a connector's sessions only in one thread (deselected there). The scope is project|thread|role. */
export function closeThreadBridgeSessions(connectorId: string, threadId: string): void {
  for (const s of [...sessions.values()]) if (s.connectorId === connectorId && s.scope.split('|')[1] === threadId) closeSession(s, 'Deselected in the thread')
}

/** End all sessions (app exit). */
export function closeAllBridgeSessions(): void {
  for (const s of [...sessions.values()]) closeSession(s, `${PRODUCT_NAME} is quitting`)
}

/** Running sessions (for tests and the display). */
export function bridgeSessionCount(connectorId?: string): number {
  return [...sessions.values()].filter((s) => !connectorId || s.connectorId === connectorId).length
}
