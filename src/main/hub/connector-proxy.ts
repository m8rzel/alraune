// Connector-Proxy: Harnesses sprechen HTTP-Connectors über Leitstands eigenen MCP-Endpunkt an
// (http://127.0.0.1:<port>/connector/<id>?project=…&thread=…, Bearer = Thread-Token). Leitstand setzt die gespeicherten
// Kopfzeilen und das OAuth-Token ein, frischt es bei Bedarf auf und reicht Anfrage und Antwort (auch SSE) durch.
// Damit landen keine Zugangsdaten in Harness-Konfigurationen, und gesperrte Werkzeuge werden hier abgewiesen.
import { existsSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { connectorPolicy } from '@shared/connector-policy'
import { effectivePermissions } from '../permissions/store'
import { getRepo } from '../context'
import { bridgeListen, bridgeRequest } from './connector-bridge'
import { connectorDisabledTools, connectorUpstream, coordinatorConnectorTools, transportFor, type ConnectorUpstream } from './connectors'
import { needsRefresh, refreshConnectorToken } from './connector-oauth'
import { PRODUCT_NAME } from '@shared/brand'

/** Kopfzeilen, die zwischen Harness und Server durchgereicht werden (alles andere bleibt hier). */
const PASS_REQUEST = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']
const PASS_RESPONSE = ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'cache-control']
const MAX_BODY = 8 * 1024 * 1024

interface RpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: { name?: unknown }
}

function readRaw(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('Anfrage zu groß'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** Gesperrte Werkzeugaufrufe in der Anfrage (Rechte des Projekts: „ablehnen“ je Connector bzw. Werkzeug). */
export function blockedCalls(body: unknown, server: string, lists: { allowTools: string[]; denyTools?: string[] }): RpcMessage[] {
  const msgs = (Array.isArray(body) ? body : [body]) as RpcMessage[]
  return msgs.filter((m) => m && m.method === 'tools/call' && typeof m.params?.name === 'string' && connectorPolicy(lists, server, m.params.name as string).policy === 'deny')
}

function rpcBlocked(m: RpcMessage, server: string) {
  const tool = String(m.params?.name ?? '')
  return {
    jsonrpc: '2.0',
    id: m.id ?? null,
    result: { content: [{ type: 'text', text: `Das Werkzeug „${tool}“ von „${server}“ ist in ${PRODUCT_NAME} für dieses Projekt gesperrt.` }], isError: true }
  }
}

/** tools/list-Antwort nur mit erlaubten Werkzeugen (JSON oder SSE-Strom mit data:-Zeilen). */
export function filterToolList(body: string, contentType: string, keep: (name: string) => boolean): string {
  const strip = (json: string): string => {
    try {
      const m = JSON.parse(json) as { result?: { tools?: { name: string }[] } }
      if (!Array.isArray(m?.result?.tools)) return json
      m.result.tools = m.result.tools.filter((t) => keep(t.name))
      return JSON.stringify(m)
    } catch {
      return json
    }
  }
  if (/text\/event-stream/i.test(contentType)) return body.replace(/^data: ?(.*)$/gm, (_l, d: string) => `data: ${strip(d)}`)
  return strip(body)
}

/** Enthält der SSE-Text ein abgeschlossenes Ereignis mit einer JSON-RPC-Antwort (id + result/error)? */
export function hasRpcAnswer(text: string): boolean {
  const events = text.split(/\r?\n\r?\n/)
  events.pop() // letztes Stück ist noch nicht abgeschlossen
  return events.some((ev) => {
    const data = ev
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n')
    try {
      const m = JSON.parse(data) as Record<string, unknown>
      return m !== null && typeof m === 'object' && m.id !== undefined && ('result' in m || 'error' in m)
    } catch {
      return false
    }
  })
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}

export async function proxyConnectorRequest(req: IncomingMessage, res: ServerResponse, connectorId: string, projectId: string, threadId?: string | null, coordinator = false): Promise<void> {
  // Koordinator: nur eingeschaltete Connectors, nur ihre lesenden Werkzeuge (unbekannte gelten als schreibend)
  const coordinatorTools = coordinator ? coordinatorConnectorTools(connectorId, projectId) : null
  if (coordinator && !coordinatorTools) return send(res, 404, { error: 'Connector im Koordinator nicht eingeschaltet' })
  let up = connectorUpstream(connectorId, projectId, threadId)
  if (!up) return send(res, 404, { error: 'Connector nicht aktiv in diesem Projekt' })
  const disabledNow = new Set(connectorDisabledTools(up.id))
  const allowed = (name: string) => !disabledNow.has(name) && (!coordinatorTools || coordinatorTools.has(name))
  const method = (req.method ?? 'GET').toUpperCase()
  let body = method === 'POST' ? await readRaw(req) : undefined
  let listsTools = false

  // Gesperrte Werkzeuge gar nicht erst weitergeben. MCP verlangt JSON: was sich nicht lesen lässt, geht nicht weiter
  // (sonst ließe sich die Sperre z. B. mit einem BOM vor dem JSON umgehen, das die Gegenseite verzeiht).
  if (body?.length) {
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
    } catch {
      return send(res, 400, { error: 'Anfrage ist kein gültiges JSON' })
    }
    // Rechte des Projekts plus die unter Connectors abgeschalteten Werkzeuge
    const perms = effectivePermissions(projectId)
    const off = [...disabledNow].map((t) => `mcp__${up!.name}__${t}`)
    const blocked = [
      ...blockedCalls(parsed, up.name, { allowTools: perms.allowTools, denyTools: [...(perms.denyTools ?? []), ...off] }),
      // Koordinator: alles außer den lesenden Werkzeugen
      ...(coordinatorTools ? (Array.isArray(parsed) ? parsed : [parsed]).filter((m: RpcMessage) => m?.method === 'tools/call' && typeof m.params?.name === 'string' && !allowed(m.params.name as string)) : [])
    ].filter((m, i, a) => a.indexOf(m) === i)
    if (blocked.length) {
      // Stapel mit gesperrtem Aufruf: als Ganzes ablehnen, nichts davon läuft
      if (Array.isArray(parsed)) {
        const answers = blocked.filter((m) => m.id !== undefined).map((m) => rpcBlocked(m, up!.name))
        return answers.length ? send(res, 200, answers) : void res.writeHead(202).end()
      }
      if (blocked[0].id === undefined) return void res.writeHead(202).end()
      return send(res, 200, rpcBlocked(blocked[0], up.name))
    }
    listsTools = !Array.isArray(parsed) && (parsed as RpcMessage)?.method === 'tools/list'
    // Weiter geht genau das, was geprüft wurde (doppelte Schlüssel, BOM o. Ä. kann die Gegenseite nicht anders lesen)
    body = Buffer.from(JSON.stringify(parsed), 'utf8')
  }

  // stdio und SSE: Leitstands Brücke statt Weiterleitung (Sperren oben gelten genauso)
  if (up.transport !== 'http') return bridged(req, res, up, projectId, threadId, coordinator, method, body, listsTools, (n) => allowed(n), disabledNow.size > 0 || !!coordinatorTools)

  const abort = new AbortController()
  res.on('close', () => abort.abort())
  const call = async () => {
    const headers: Record<string, string> = {}
    for (const h of PASS_REQUEST) {
      const v = req.headers[h]
      if (typeof v === 'string') headers[h] = v
    }
    Object.assign(headers, up!.headers)
    return fetch(up!.url, { method, headers, body: body?.length ? new Uint8Array(body) : undefined, signal: abort.signal, redirect: 'manual' })
  }

  if (up.auth === 'oauth' && needsRefresh(up.id)) {
    await refreshConnectorToken(up.id).catch(() => undefined)
    up = connectorUpstream(connectorId, projectId, threadId) ?? up
  }
  let r: Response
  try {
    r = await call()
    // Token abgelaufen oder widerrufen: einmal auffrischen und wiederholen
    if (r.status === 401 && up.auth === 'oauth') {
      await r.body?.cancel().catch(() => undefined)
      const ok = await refreshConnectorToken(up.id).then(
        () => true,
        () => false
      )
      if (ok) {
        up = connectorUpstream(connectorId, projectId, threadId) ?? up
        r = await call()
      }
    }
  } catch (err) {
    if (abort.signal.aborted) return
    return send(res, 502, { error: `„${up.name}“ nicht erreichbar: ${(err as Error).message}` })
  }

  // Weiterleitungen nicht folgen: gespeicherte Kopfzeilen dürfen nicht an einen anderen Host gehen
  if (r.status >= 300 && r.status < 400) {
    await r.body?.cancel().catch(() => undefined)
    return send(res, 502, { error: `„${up.name}“ leitet weiter – bitte die Adresse des Connectors prüfen.` })
  }
  if (r.status === 401) {
    // Die Anmeldung gehört Leitstand – die Harness soll keinen eigenen OAuth-Ablauf gegen den Server starten
    await r.body?.cancel().catch(() => undefined)
    return send(res, 502, { error: `„${up.name}“ verlangt eine neue Anmeldung – in ${PRODUCT_NAME} unter Connectors „Neu verbinden“.` })
  }
  const out: Record<string, string> = {}
  for (const h of PASS_RESPONSE) {
    const v = r.headers.get(h)
    if (v) out[h] = v
  }
  // Abgeschaltete Werkzeuge gar nicht erst zeigen (spart Kontext). Gepuffert wird höchstens MAX_BODY und bei SSE nur bis
  // zur Antwort – bleibt der Strom danach offen, hängt die Liste nicht. Zu groß: ungefiltert weiter (Aufrufe bleiben gesperrt).
  const filtering = listsTools && (disabledNow.size > 0 || !!coordinatorTools)
  let source: ReadableStream<Uint8Array> | null = r.body
  if (filtering && r.ok && r.body) {
    const ct = out['content-type'] ?? ''
    const sse = /text\/event-stream/i.test(ct)
    const reader = r.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    let done = false
    let complete = false
    while (!done && size <= MAX_BODY) {
      const c = await reader.read()
      done = c.done
      if (c.value) (chunks.push(c.value), (size += c.value.length))
      // SSE: fertig, sobald das Ereignis mit der Antwort abgeschlossen ist (data-Zeile + Leerzeile)
      if (sse && !done && c.value && hasRpcAnswer(Buffer.concat(chunks, size).toString('utf8'))) complete = true
      if (complete) break
    }
    const head = Buffer.concat(chunks)
    if (done || complete) {
      res.writeHead(r.status, out)
      res.end(filterToolList(head.toString('utf8'), ct, allowed))
      if (!done) await reader.cancel().catch(() => undefined)
      return
    }
    // Über der Grenze: Gelesenes plus Rest unverändert durchreichen
    source = new ReadableStream<Uint8Array>({
      start: (ctl) => ctl.enqueue(new Uint8Array(head)),
      pull: async (ctl) => {
        const c = await reader.read()
        if (c.done) ctl.close()
        else ctl.enqueue(c.value)
      },
      cancel: () => reader.cancel()
    })
  }
  res.writeHead(r.status, out)
  // Kopfzeilen sofort schicken (SSE-Strom kann lange still sein)
  res.flushHeaders()
  if (!source) return void res.end()
  try {
    await pipeline(Readable.fromWeb(source as unknown as WebReadableStream), res)
  } catch {
    /* Verbindung von einer Seite beendet */
    abort.abort()
  }
}

/** Vorgemerkter Arbeitsordner eines vorgewärmten, noch nicht angelegten Threads (setzt threads/manager.ts). */
let pendingWorkdir: (threadId: string) => string | null = () => null
export function setPendingWorkdirResolver(fn: (threadId: string) => string | null): void {
  pendingWorkdir = fn
}

/** Arbeitsordner für einen stdio-Server: Worktree des Threads (auch vorgewärmt), sonst der Projektordner (falls vorhanden). */
export function bridgeCwd(projectId: string, threadId?: string | null): string {
  const repo = getRepo()
  const t = threadId ? repo.getThread(threadId) : null
  const dir = t?.worktreePath ?? (threadId ? pendingWorkdir(threadId) : null) ?? repo.getProject(projectId)?.path ?? null
  return dir && existsSync(dir) ? dir : homedir()
}

async function bridged(
  req: IncomingMessage,
  res: ServerResponse,
  up: ConnectorUpstream,
  projectId: string,
  threadId: string | null | undefined,
  coordinator: boolean,
  method: string,
  body: Buffer | undefined,
  listsTools: boolean,
  allowed: (name: string) => boolean,
  filtering: boolean
): Promise<void> {
  const sid = req.headers['mcp-session-id']
  const scope = `${projectId}|${threadId ?? ''}|${coordinator ? 'coordinator' : ''}`
  const acceptsSse = String(req.headers.accept ?? '').includes('text/event-stream')
  const event = (m: unknown) => {
    let text = JSON.stringify(m)
    // Abgeschaltete Werkzeuge auch in Antworten im Strom nicht zeigen
    if (listsTools && filtering) text = filterToolList(text, 'application/json', allowed)
    res.write(`event: message\ndata: ${text}\n\n`)
  }

  // Rückkanal: Benachrichtigungen des Servers außerhalb einer Antwort
  if (method === 'GET') {
    if (!acceptsSse) return send(res, 406, { error: 'Rückkanal nur als text/event-stream' })
    const listen = bridgeListen({ connectorId: up.id, scope }, typeof sid === 'string' ? sid : undefined)
    if (listen.status !== 200) return send(res, 404, { error: 'Sitzung abgelaufen – bitte neu verbinden' })
    // Erst der Kopf, dann der Rückstand (sonst schickt das erste write einen Kopf ohne text/event-stream)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write(': verbunden\n\n')
    const beat = setInterval(() => res.write(': \n\n'), 25_000)
    beat.unref?.()
    const detach = listen.attach({
      notify: (m) => event(m),
      end: () => {
        clearInterval(beat)
        res.end()
      }
    })
    res.on('close', () => {
      clearInterval(beat)
      detach()
    })
    return
  }

  const cwd = up.transport === 'stdio' ? bridgeCwd(projectId, threadId) : undefined
  const spec =
    up.transport === 'stdio'
      ? { name: up.name, transport: 'stdio' as const, command: up.command, args: up.args, env: up.env }
      : { name: up.name, transport: 'sse' as const, url: up.url, headers: up.headers }
  const reply = await bridgeRequest(
    {
      connectorId: up.id,
      name: up.name,
      // Sitzung gehört genau diesem Bezug (das Token ist an Projekt, Thread und Rolle gebunden)
      scope,
      open: (stderr) => transportFor(spec, stderr, cwd),
      secrets: [...Object.values(up.env), ...Object.values(up.headers)]
    },
    method,
    typeof sid === 'string' ? sid : undefined,
    body?.length ? JSON.parse(body.toString('utf8')) : undefined,
    // Harness nimmt SSE an: Antwort als Strom, Fortschritt davor
    acceptsSse && method === 'POST'
      ? {
          begin: () => res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }),
          notify: (m) => event(m)
        }
      : undefined
  )
  if (reply.streamed) {
    const all = Array.isArray(reply.body) ? reply.body : [reply.body]
    for (const m of all) event(m)
    return void res.end()
  }
  const headers: Record<string, string> = { ...(reply.headers ?? {}) }
  if (reply.body === undefined) return void res.writeHead(reply.status, headers).end()
  let text = JSON.stringify(reply.body)
  // Abgeschaltete Werkzeuge auch hier nicht zeigen
  if (listsTools && filtering && reply.status === 200) text = filterToolList(text, 'application/json', allowed)
  res.writeHead(reply.status, { ...headers, 'content-type': 'application/json' })
  res.end(text)
}
