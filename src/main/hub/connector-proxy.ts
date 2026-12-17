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
import { connectorDisabledTools, connectorUpstream, coordinatorConnectorTools } from './connectors'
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
    return send(res, 502, { error: `„${up.name}“ verlangt eine neue Anmeldung – in Leitstand unter Connectors „Neu verbinden“.` })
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
