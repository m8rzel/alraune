// Connector proxy: the harness addresses the connector via Leitstand's MCP endpoint, Leitstand inserts the credentials.
// Real MCP server as counterpart (requires a header), client = MCP SDK as in a harness.
import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { getRepo, initContext } from '../src/main/context'
import { blockedCalls, hasRpcAnswer } from '../src/main/hub/connector-proxy'
import { adoptDraftConnectors, checkConnector, connectorsForPick, coordinatorConnectors, getActiveConnectors, saveConnector, setConnectorDisabledTools, setConnectorInPick, setConnectorOffHarnesses } from '../src/main/hub/connectors'
import { connectorProxyUrl, getMcpEndpoint, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { effectivePermissions, savePermissions } from '../src/main/permissions/store'

const SECRET = 'geheim-123'
let srv: RunningMcpServer
let upstream: Server
let upstreamUrl: string
const seenAuth: string[] = []
const ran: string[] = []
let projectId: string
let threadId: string
let connectorId: string

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-proxy-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'T', harness: 'claude-code', status: 'review' }).id
  srv = await startMcpServer()
  setMcpEndpointResolver(srv.endpoint)
  // Counterpart: requires Authorization: Bearer <SECRET>
  upstream = createServer(async (req, res) => {
    seenAuth.push(String(req.headers.authorization ?? ''))
    if (req.headers.authorization !== `Bearer ${SECRET}`) return void res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
    const s = new McpServer({ name: 'fake', version: '1.0.0' })
    s.registerTool('echo', { description: 'Echo', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }))
    s.registerTool('delete_all', { description: 'Löscht alles', annotations: { destructiveHint: true } }, async () => {
      ran.push('delete_all')
      return { content: [{ type: 'text', text: 'gelöscht' }] }
    })
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => void t.close())
    await s.connect(t)
    await t.handleRequest(req, res, body)
  })
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp`
  connectorId = saveConnector({ name: 'fake', transport: 'http', url: upstreamUrl, headers: [{ key: 'Authorization', value: `Bearer ${SECRET}` }] }).id
})
afterAll(async () => {
  await srv.close()
  await new Promise((r) => upstream.close(r))
})

async function client(url: string, token: string): Promise<Client> {
  const c = new Client({ name: 'harness', version: '1.0.0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  return c
}

describe('Connector proxy', () => {
  it('harness configuration contains only the proxy address and Leitstand\'s thread token', () => {
    const mcp = getMcpEndpoint({ projectId, threadId })
    const [spec] = getActiveConnectors(projectId, (id) => ({ url: connectorProxyUrl(mcp.url, id), token: mcp.token }))
    expect(spec.url).toContain(`/connector/${connectorId}?`)
    expect(spec.url).toContain(`thread=${threadId}`)
    expect(JSON.stringify(spec)).not.toContain(SECRET)
    expect(spec.headers).toEqual({ Authorization: `Bearer ${mcp.token}` })
    // without proxy (no Leitstand endpoint) direct as before
    expect(JSON.stringify(getActiveConnectors(projectId))).toContain(SECRET)
  })

  it('passes tools through, inserts the credentials and does not forward the thread token', async () => {
    const mcp = getMcpEndpoint({ projectId, threadId })
    const c = await client(connectorProxyUrl(mcp.url, connectorId), mcp.token)
    const tools = await c.listTools()
    expect(tools.tools.map((t) => t.name).sort()).toEqual(['delete_all', 'echo'])
    const r = await c.callTool({ name: 'echo', arguments: { text: 'hallo' } })
    expect(r.content).toEqual([{ type: 'text', text: 'echo:hallo' }])
    await c.close()
    expect(seenAuth.length).toBeGreaterThan(0)
    expect(seenAuth.every((a) => a === `Bearer ${SECRET}`)).toBe(true)
  })

  it('with an account name every tool description says which account it reaches', async () => {
    getRepo().db.prepare("UPDATE hub_connectors SET account = 'Arbeit' WHERE id = ?").run(connectorId)
    const mcp = getMcpEndpoint({ projectId, threadId })
    const c = await client(connectorProxyUrl(mcp.url, connectorId), mcp.token)
    const { tools } = await c.listTools()
    expect(tools.length).toBe(2)
    for (const x of tools) expect(x.description).toMatch(/^\[Account "Arbeit"\]/)
    expect((await c.callTool({ name: 'echo', arguments: { text: 'hallo' } })).content).toEqual([{ type: 'text', text: 'echo:hallo' }])
    await c.close()
    getRepo().db.prepare("UPDATE hub_connectors SET account = '' WHERE id = ?").run(connectorId)
  })

  it('rejects blocked tools without forwarding them', async () => {
    savePermissions(projectId, { denyTools: ['mcp__fake__delete_all'] })
    const mcp = getMcpEndpoint({ projectId, threadId })
    const c = await client(connectorProxyUrl(mcp.url, connectorId), mcp.token)
    const r = await c.callTool({ name: 'delete_all', arguments: {} })
    expect(r.isError).toBe(true)
    expect(JSON.stringify(r.content)).toContain('blocked')
    expect(ran).toEqual([])
    expect((await c.callTool({ name: 'echo', arguments: { text: 'x' } })).isError).toBeFalsy()
    await c.close()
    savePermissions(projectId, { denyTools: [] })
  })

  it('rejects wrong token, foreign threads and unknown connectors', async () => {
    const mcp = getMcpEndpoint({ projectId, threadId })
    const url = connectorProxyUrl(mcp.url, connectorId)
    const post = (u: string, token: string) => fetch(u, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
    expect((await post(url, 'falsch')).status).toBe(401)
    const other = getRepo().createProject({ name: 'Anderes', path: '/tmp' }).id
    const otherEp = getMcpEndpoint({ projectId: other })
    // Token of another project does not match the thread address
    expect((await post(url, otherEp.token)).status).toBe(401)
    expect((await post(connectorProxyUrl(mcp.url, 'con_gibtsnicht'), mcp.token)).status).toBe(404)
    // Coordinator reference: valid token, but connector not enabled there
    const coord = getMcpEndpoint({ projectId, role: 'coordinator' })
    expect((await post(connectorProxyUrl(coord.url, connectorId), coord.token)).status).toBe(404)
  })

  it('BOM before a blocked call is detected; no valid JSON: 400, nothing goes through', async () => {
    savePermissions(projectId, { denyTools: ['mcp__fake__delete_all'] })
    const mcp = getMcpEndpoint({ projectId, threadId })
    const post = (body: string) =>
      fetch(connectorProxyUrl(mcp.url, connectorId), {
        method: 'POST',
        headers: { Authorization: `Bearer ${mcp.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body
      })
    const call = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"delete_all","arguments":{}}}'
    const bom = await post('\uFEFF' + call)
    expect(bom.status).toBe(200)
    expect(((await bom.json()) as { result: { isError: boolean } }).result.isError).toBe(true)
    expect((await post(call + 'x')).status).toBe(400)
    expect(ran).toEqual([])
    savePermissions(projectId, { denyTools: [] })
  })

  it('follows no redirects (credentials stay with the registered host)', async () => {
    const hits: string[] = []
    const other = createServer((req, res) => {
      hits.push(String(req.headers['x-api-key'] ?? ''))
      res.writeHead(200).end('{}')
    })
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()))
    const redir = createServer((_req, res) => res.writeHead(307, { Location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/mcp` }).end())
    await new Promise<void>((r) => redir.listen(0, '127.0.0.1', () => r()))
    const id = saveConnector({ name: 'umleitung', transport: 'http', url: `http://127.0.0.1:${(redir.address() as AddressInfo).port}/mcp`, headers: [{ key: 'X-API-Key', value: 'k-geheim' }] }).id
    const mcp = getMcpEndpoint({ projectId, threadId })
    const r = await fetch(connectorProxyUrl(mcp.url, id), { method: 'POST', headers: { Authorization: `Bearer ${mcp.token}`, 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
    expect(r.status).toBe(502)
    expect(hits).toEqual([])
    await new Promise((r) => other.close(r))
    await new Promise((r) => redir.close(r))
  })

  it('detects blocked calls in batches too', () => {
    const lists = { allowTools: [], denyTools: ['mcp__x'] }
    expect(blockedCalls([{ method: 'tools/list', id: 1 }, { method: 'tools/call', id: 2, params: { name: 'a' } }], 'x', lists)).toHaveLength(1)
    expect(blockedCalls({ method: 'tools/call', id: 2, params: { name: 'a' } }, 'y', lists)).toHaveLength(0)
  })

  it('check: tool info with write flags and context cost', async () => {
    const v = await checkConnector(connectorId)
    const echo = v.toolInfo.find((t) => t.name === 'echo')!
    const del = v.toolInfo.find((t) => t.name === 'delete_all')!
    expect(echo).toMatchObject({ writes: false, destructive: false })
    expect(del).toMatchObject({ writes: true, destructive: true })
    expect(echo.tokens).toBeGreaterThan(5)
    expect(v.tools.sort()).toEqual(['delete_all', 'echo'])
  })

  it('tool switch: disabled = invisible in tools/list and blocked', async () => {
    setConnectorDisabledTools(connectorId, ['delete_all'])
    const mcp = getMcpEndpoint({ projectId, threadId })
    const c = await client(connectorProxyUrl(mcp.url, connectorId), mcp.token)
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['echo'])
    const r = await c.callTool({ name: 'delete_all', arguments: {} })
    expect(r.isError).toBe(true)
    expect(ran).toEqual([])
    await c.close()
    setConnectorDisabledTools(connectorId, [])
  })

  it('selection per harness and per thread', () => {
    const names = (ctx: { threadId?: string; harness?: string }) => getActiveConnectors(projectId, undefined, ctx).map((s) => s.name)
    expect(names({ harness: 'codex' })).toContain('fake')
    setConnectorOffHarnesses(connectorId, ['codex'])
    expect(names({ harness: 'codex' })).not.toContain('fake')
    expect(names({ harness: 'claude-code' })).toContain('fake')
    setConnectorOffHarnesses(connectorId, [])
    expect(connectorsForPick({ kind: 'thread', threadId }).find((c) => c.id === connectorId)).toMatchObject({ on: true, unavailable: null })
    setConnectorInPick({ kind: 'thread', threadId }, connectorId, false)
    expect(names({ threadId })).not.toContain('fake')
    expect(names({})).toContain('fake')
    expect(connectorsForPick({ kind: 'thread', threadId }).find((c) => c.id === connectorId)?.on).toBe(false)
    setConnectorInPick({ kind: 'thread', threadId }, connectorId, true)
    expect(names({ threadId })).toContain('fake')
  })

  it('disabled HTTP tools are blocked by the proxy, not the harness – "Unrestricted" stays unrestricted; local ones are blocked by the harness', () => {
    setConnectorDisabledTools(connectorId, ['delete_all'])
    expect(effectivePermissions(projectId).denyTools ?? []).not.toContain('mcp__fake__delete_all')
    const local = saveConnector({ name: 'lokal', transport: 'stdio', command: 'true' })
    setConnectorDisabledTools(local.id, ['rm'])
    expect(effectivePermissions(projectId).denyTools).toContain('mcp__lokal__rm')
    setConnectorDisabledTools(connectorId, [])
    setConnectorDisabledTools(local.id, [])
  })

  it('deselected in the thread: even a running process no longer gets through the proxy', async () => {
    const mcp = getMcpEndpoint({ projectId, threadId })
    setConnectorInPick({ kind: 'thread', threadId }, connectorId, false)
    const r = await fetch(connectorProxyUrl(mcp.url, connectorId), { method: 'POST', headers: { Authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
    expect(r.status).toBe(404)
    setConnectorInPick({ kind: 'thread', threadId }, connectorId, true)
  })

  it('tools/list over an SSE stream that stays open: filtered response still arrives immediately', async () => {
    const open = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 7, result: { tools: [{ name: 'lesen', inputSchema: { type: 'object' } }, { name: 'weg', inputSchema: { type: 'object' } }] } })}\n\n`)
        // Stream deliberately stays open
      })
    })
    await new Promise<void>((r) => open.listen(0, '127.0.0.1', r))
    const id = saveConnector({ name: 'offen', transport: 'http', url: `http://127.0.0.1:${(open.address() as AddressInfo).port}/mcp` }).id
    setConnectorDisabledTools(id, ['weg'])
    const mcp = getMcpEndpoint({ projectId, threadId })
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 3000)
    const r = await fetch(connectorProxyUrl(mcp.url, id), { method: 'POST', signal: ctl.signal, headers: { Authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }) })
    const text = await r.text()
    clearTimeout(timer)
    expect(text).toContain('lesen')
    expect(text).not.toContain('weg')
    open.closeAllConnections()
    open.close()
  })

  it('SSE end: only a completed response with id counts, no notification', () => {
    expect(hasRpcAnswer('data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"message":"error"}}\n\n')).toBe(false)
    expect(hasRpcAnswer('data: {"jsonrpc":"2.0","id":1,"result":{}}')).toBe(false)
    expect(hasRpcAnswer('data: {"jsonrpc":"2.0",\ndata: "id":1,"result":{}}\n\n')).toBe(true)
  })

  it('new chat: deselection in the draft applies when prewarming and carries over into the new thread', () => {
    const draft = { kind: 'draft' as const, projectId }
    setConnectorInPick(draft, connectorId, false)
    expect(getActiveConnectors(projectId, undefined, { draft: true }).map((s) => s.name)).not.toContain('fake')
    const t2 = getRepo().createThread({ projectId, title: 'Neu', harness: 'claude-code', status: 'review' }).id
    adoptDraftConnectors(projectId, t2)
    expect(connectorsForPick({ kind: 'thread', threadId: t2 }).find((c) => c.id === connectorId)?.on).toBe(false)
    expect(connectorsForPick(draft).find((c) => c.id === connectorId)?.on).toBe(true)
  })

  it('coordinator: only enabled, only Claude Code/Codex, and only read-only tools via the proxy', async () => {
    await checkConnector(connectorId)
    const pick = { kind: 'coordinator' as const, projectId }
    expect(connectorsForPick(pick).find((c) => c.id === connectorId)).toMatchObject({ on: false, tools: 1 })
    const proxy = (id: string) => ({ url: `http://x/${id}`, token: 't' })
    expect(coordinatorConnectors(projectId, 'claude-code', proxy)).toEqual([])
    setConnectorInPick(pick, connectorId, true)
    expect(coordinatorConnectors(projectId, 'claude-code', proxy).map((s) => s.name)).toEqual(['fake'])
    expect(coordinatorConnectors(projectId, 'gemini', proxy)).toEqual([])
    const coord = getMcpEndpoint({ projectId, role: 'coordinator' })
    const c = await client(connectorProxyUrl(coord.url, connectorId), coord.token)
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['echo'])
    const r = await c.callTool({ name: 'delete_all', arguments: {} })
    expect(r.isError).toBe(true)
    expect(ran).toEqual([])
    const ok = await c.callTool({ name: 'echo', arguments: { text: 'hi' } })
    expect(ok.isError).toBeFalsy()
    await c.close()
    setConnectorInPick(pick, connectorId, false)
  })
})
