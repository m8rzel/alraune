// Connector-Proxy: Harnesses sprechen HTTP-Connectors über Leitstands eigenen MCP-Endpunkt an
// (http://127.0.0.1:<port>/connector/<id>?project=…&thread=…, Bearer = Thread-Token). Leitstand setzt die gespeicherten
// Kopfzeilen und das OAuth-Token ein, frischt es bei Bedarf auf und reicht Anfrage und Antwort (auch SSE) durch.
// Damit landen keine Zugangsdaten in Harness-Konfigurationen, und gesperrte Werkzeuge werden hier abgewiesen.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { connectorPolicy } from '@shared/connector-policy'
import { effectivePermissions } from '../permissions/store'
import { connectorUpstream } from './connectors'
import { needsRefresh, refreshConnectorToken } from './connector-oauth'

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
    result: { content: [{ type: 'text', text: `Das Werkzeug „${tool}“ von „${server}“ ist in Leitstand für dieses Projekt gesperrt.` }], isError: true }
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}

export async function proxyConnectorRequest(req: IncomingMessage, res: ServerResponse, connectorId: string, projectId: string): Promise<void> {
  let up = connectorUpstream(connectorId, projectId)
  if (!up) return send(res, 404, { error: 'Connector nicht aktiv in diesem Projekt' })
  const method = (req.method ?? 'GET').toUpperCase()
  let body = method === 'POST' ? await readRaw(req) : undefined

  // Gesperrte Werkzeuge gar nicht erst weitergeben. MCP verlangt JSON: was sich nicht lesen lässt, geht nicht weiter
  // (sonst ließe sich die Sperre z. B. mit einem BOM vor dem JSON umgehen, das die Gegenseite verzeiht).
  if (body?.length) {
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
    } catch {
      return send(res, 400, { error: 'Anfrage ist kein gültiges JSON' })
    }
    const blocked = blockedCalls(parsed, up.name, effectivePermissions(projectId))
    if (blocked.length) {
      // Stapel mit gesperrtem Aufruf: als Ganzes ablehnen, nichts davon läuft
      if (Array.isArray(parsed)) {
        const answers = blocked.filter((m) => m.id !== undefined).map((m) => rpcBlocked(m, up!.name))
        return answers.length ? send(res, 200, answers) : void res.writeHead(202).end()
      }
      if (blocked[0].id === undefined) return void res.writeHead(202).end()
      return send(res, 200, rpcBlocked(blocked[0], up.name))
    }
    // Weiter geht genau das, was geprüft wurde (doppelte Schlüssel, BOM o. Ä. kann die Gegenseite nicht anders lesen)
    body = Buffer.from(JSON.stringify(parsed), 'utf8')
  }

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
    up = connectorUpstream(connectorId, projectId) ?? up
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
        up = connectorUpstream(connectorId, projectId) ?? up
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
    return send(res, 502, { error: `„${up.name}“ verlangt eine neue Anmeldung – in Leitstand unter Connectors „Neu verbinden“.` })
  }
  const out: Record<string, string> = {}
  for (const h of PASS_RESPONSE) {
    const v = r.headers.get(h)
    if (v) out[h] = v
  }
  res.writeHead(r.status, out)
  // Kopfzeilen sofort schicken (SSE-Strom kann lange still sein)
  res.flushHeaders()
  if (!r.body) return void res.end()
  try {
    await pipeline(Readable.fromWeb(r.body as unknown as WebReadableStream), res)
  } catch {
    /* Verbindung von einer Seite beendet */
    abort.abort()
  }
}
