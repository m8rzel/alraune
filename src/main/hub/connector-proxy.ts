// Connector proxy: harnesses address HTTP connectors via Leitstand's own MCP endpoint
// (http://127.0.0.1:<port>/connector/<id>?project=…&thread=…, Bearer = thread token). Leitstand inserts the stored
// headers and the OAuth token, refreshes it when needed and passes request and response (including SSE) through.
// This way no credentials end up in harness configurations, and blocked tools are rejected here.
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

/** Headers passed through between harness and server (everything else stays here). */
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
        reject(new Error('Request too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** Blocked tool calls in the request (project permissions: "deny" per connector or tool). */
export function blockedCalls(body: unknown, server: string, lists: { allowTools: string[]; denyTools?: string[] }): RpcMessage[] {
  const msgs = (Array.isArray(body) ? body : [body]) as RpcMessage[]
  return msgs.filter((m) => m && m.method === 'tools/call' && typeof m.params?.name === 'string' && connectorPolicy(lists, server, m.params.name as string).policy === 'deny')
}

function rpcBlocked(m: RpcMessage, server: string) {
  const tool = String(m.params?.name ?? '')
  return {
    jsonrpc: '2.0',
    id: m.id ?? null,
    result: { content: [{ type: 'text', text: `The tool "${tool}" from "${server}" is blocked in ${PRODUCT_NAME} for this project.` }], isError: true }
  }
}

/** tools/list response with only allowed tools (JSON or SSE stream with data: lines); account: name it in each description. */
export function filterToolList(body: string, contentType: string, keep: (name: string) => boolean, account = ''): string {
  const strip = (json: string): string => {
    try {
      const m = JSON.parse(json) as { result?: { tools?: { name: string; description?: string }[] } }
      if (!Array.isArray(m?.result?.tools)) return json
      m.result.tools = m.result.tools.filter((t) => keep(t.name))
      // Several accounts offer the same tools: say in every description whose data they reach
      if (account) for (const t of m.result.tools) t.description = `[Account "${account}"] ${t.description ?? ''}`.trim()
      return JSON.stringify(m)
    } catch {
      return json
    }
  }
  if (/text\/event-stream/i.test(contentType)) return body.replace(/^data: ?(.*)$/gm, (_l, d: string) => `data: ${strip(d)}`)
  return strip(body)
}

/** Does the SSE text contain a completed event with a JSON-RPC response (id + result/error)? */
export function hasRpcAnswer(text: string): boolean {
  const events = text.split(/\r?\n\r?\n/)
  events.pop() // the last piece is not complete yet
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
  // Coordinator: only enabled connectors, only their read-only tools (unknown ones count as writing)
  const coordinatorTools = coordinator ? coordinatorConnectorTools(connectorId, projectId) : null
  if (coordinator && !coordinatorTools) return send(res, 404, { error: 'Connector not enabled for the coordinator' })
  let up = connectorUpstream(connectorId, projectId, threadId)
  if (!up) return send(res, 404, { error: 'Connector not active in this project' })
  const disabledNow = new Set(connectorDisabledTools(up.id))
  const allowed = (name: string) => !disabledNow.has(name) && (!coordinatorTools || coordinatorTools.has(name))
  const method = (req.method ?? 'GET').toUpperCase()
  let body = method === 'POST' ? await readRaw(req) : undefined
  let listsTools = false

  // Do not pass blocked tools on at all. MCP requires JSON: whatever cannot be parsed does not go on
  // (otherwise the block could be bypassed e.g. with a BOM before the JSON, which the other side tolerates).
  if (body?.length) {
    let parsed: unknown
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
    } catch {
      return send(res, 400, { error: 'Request is not valid JSON' })
    }
    // Project permissions plus the tools switched off under Connectors
    const perms = effectivePermissions(projectId)
    const off = [...disabledNow].map((t) => `mcp__${up!.name}__${t}`)
    const blocked = [
      ...blockedCalls(parsed, up.name, { allowTools: perms.allowTools, denyTools: [...(perms.denyTools ?? []), ...off] }),
      // Coordinator: everything except the read-only tools
      ...(coordinatorTools ? (Array.isArray(parsed) ? parsed : [parsed]).filter((m: RpcMessage) => m?.method === 'tools/call' && typeof m.params?.name === 'string' && !allowed(m.params.name as string)) : [])
    ].filter((m, i, a) => a.indexOf(m) === i)
    if (blocked.length) {
      // Batch with a blocked call: reject as a whole, none of it runs
      if (Array.isArray(parsed)) {
        const answers = blocked.filter((m) => m.id !== undefined).map((m) => rpcBlocked(m, up!.name))
        return answers.length ? send(res, 200, answers) : void res.writeHead(202).end()
      }
      if (blocked[0].id === undefined) return void res.writeHead(202).end()
      return send(res, 200, rpcBlocked(blocked[0], up.name))
    }
    listsTools = !Array.isArray(parsed) && (parsed as RpcMessage)?.method === 'tools/list'
    // Exactly what was checked goes on (the other side cannot read duplicate keys, a BOM or similar differently)
    body = Buffer.from(JSON.stringify(parsed), 'utf8')
  }

  // stdio and SSE: Leitstand's bridge instead of forwarding (the blocks above apply just the same)
  if (up.transport !== 'http') return bridged(req, res, up, projectId, threadId, coordinator, method, body, listsTools, (n) => allowed(n), disabledNow.size > 0 || !!coordinatorTools || !!up.account)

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
    // Token expired or revoked: refresh once and retry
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
    return send(res, 502, { error: `"${up.name}" is not reachable: ${(err as Error).message}` })
  }

  // Do not follow redirects: stored headers must not go to another host
  if (r.status >= 300 && r.status < 400) {
    await r.body?.cancel().catch(() => undefined)
    return send(res, 502, { error: `"${up.name}" redirects. Please check the connector's address.` })
  }
  if (r.status === 401) {
    // The sign-in belongs to Leitstand – the harness should not start its own OAuth flow against the server
    await r.body?.cancel().catch(() => undefined)
    return send(res, 502, { error: `"${up.name}" requires signing in again: in ${PRODUCT_NAME}, under Connectors, click "Reconnect".` })
  }
  const out: Record<string, string> = {}
  for (const h of PASS_RESPONSE) {
    const v = r.headers.get(h)
    if (v) out[h] = v
  }
  // Do not even show switched-off tools (saves context). At most MAX_BODY is buffered, and for SSE only up to
  // the response – if the stream stays open afterwards, the list does not hang. Too large: passed on unfiltered (calls stay blocked).
  const filtering = listsTools && (disabledNow.size > 0 || !!coordinatorTools || !!up.account)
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
      // SSE: done as soon as the event with the response is complete (data line + blank line)
      if (sse && !done && c.value && hasRpcAnswer(Buffer.concat(chunks, size).toString('utf8'))) complete = true
      if (complete) break
    }
    const head = Buffer.concat(chunks)
    if (done || complete) {
      res.writeHead(r.status, out)
      res.end(filterToolList(head.toString('utf8'), ct, allowed, up.account))
      if (!done) await reader.cancel().catch(() => undefined)
      return
    }
    // Over the limit: pass on what was read plus the rest unchanged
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
  // Send headers immediately (an SSE stream can be silent for a long time)
  res.flushHeaders()
  if (!source) return void res.end()
  try {
    await pipeline(Readable.fromWeb(source as unknown as WebReadableStream), res)
  } catch {
    /* connection ended by one side */
    abort.abort()
  }
}

/** Staged working folder of a prewarmed thread not yet created (set by threads/manager.ts). */
let pendingWorkdir: (threadId: string) => string | null = () => null
export function setPendingWorkdirResolver(fn: (threadId: string) => string | null): void {
  pendingWorkdir = fn
}

/** Working folder for a stdio server: the thread's worktree (prewarmed too), otherwise the project folder (if any). */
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
    // Do not show switched-off tools in responses within the stream either
    if (listsTools && filtering) text = filterToolList(text, 'application/json', allowed, up.account)
    res.write(`event: message\ndata: ${text}\n\n`)
  }

  // Back channel: server notifications outside a response
  if (method === 'GET') {
    if (!acceptsSse) return send(res, 406, { error: 'Return channel only as text/event-stream' })
    const listen = bridgeListen({ connectorId: up.id, scope }, typeof sid === 'string' ? sid : undefined)
    if (listen.status !== 200) return send(res, 404, { error: 'Session expired. Please reconnect' })
    // First the head, then the backlog (otherwise the first write sends a head without text/event-stream)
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
      // The session belongs to exactly this scope (the token is bound to project, thread and role)
      scope,
      open: (stderr) => transportFor(spec, stderr, cwd),
      secrets: [...Object.values(up.env), ...Object.values(up.headers)]
    },
    method,
    typeof sid === 'string' ? sid : undefined,
    body?.length ? JSON.parse(body.toString('utf8')) : undefined,
    // Harness accepts SSE: response as a stream, progress before it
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
  // Do not show switched-off tools here either
  if (listsTools && filtering && reply.status === 200) text = filterToolList(text, 'application/json', allowed, up.account)
  res.writeHead(reply.status, { ...headers, 'content-type': 'application/json' })
  res.end(text)
}
