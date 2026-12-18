// Connector-Brücke: stdio- und SSE-Connectors laufen über Leitstand statt direkt in der Harness.
// Echte Gegenstellen: ein kleiner stdio-Server (MCP-SDK, eigener Prozess) und ein SSE-Server; Client = MCP-SDK wie in einer Harness.
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { getRepo, initContext } from '../src/main/context'
import { bridgeSessionCount, closeAllBridgeSessions } from '../src/main/hub/connector-bridge'
import { checkConnector, getActiveConnectors, saveConnector, setConnectorDisabledTools, setConnectorEnabled, setConnectorInPick } from '../src/main/hub/connectors'
import { connectorProxyUrl, getMcpEndpoint, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'

const SECRET = 'stdio-geheim-987'
const sdk = (p: string) => pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm', p)).href
let srv: RunningMcpServer
let sse: Server
let projectId: string
let projectDir: string
let threadA: string
let threadB: string
let stdioId: string
let sseId: string
let ranFile: string

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-bridge-'))
  initContext({ dataDir: join(dir, 'data'), deviceName: 'Test' })
  projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'leitstand-bridge-prj-')))
  ranFile = join(dir, 'ran.txt')
  // Kleiner stdio-Server: meldet pid, Arbeitsordner und ob die geheime Variable ankam; delete_all hinterlässt eine Datei
  const script = join(dir, 'server.mjs')
  writeFileSync(
    script,
    `import { McpServer } from '${sdk('server/mcp.js')}'
import { StdioServerTransport } from '${sdk('server/stdio.js')}'
import { writeFileSync } from 'node:fs'
const s = new McpServer({ name: 'lokal', version: '1.0.0' })
s.registerTool('whoami', { description: 'Wer bin ich', annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, cwd: process.cwd(), secret: process.env.MY_TOKEN === '${SECRET}' }) }] }))
s.registerTool('delete_all', { description: 'Löscht alles' }, async () => { writeFileSync(${JSON.stringify(ranFile)}, 'x'); return { content: [{ type: 'text', text: 'gelöscht' }] } })
await s.connect(new StdioServerTransport())
`
  )
  projectId = getRepo().createProject({ name: 'Demo', path: projectDir }).id
  threadA = getRepo().createThread({ projectId, title: 'A', harness: 'claude-code', status: 'review' }).id
  threadB = getRepo().createThread({ projectId, title: 'B', harness: 'claude-code', status: 'review' }).id
  srv = await startMcpServer()
  setMcpEndpointResolver(srv.endpoint)
  stdioId = saveConnector({
    name: 'lokal',
    transport: 'stdio',
    command: process.execPath,
    args: [script],
    // ELECTRON_RUN_AS_NODE: Tests laufen unter Electron als Node
    env: [
      { key: 'MY_TOKEN', value: SECRET },
      { key: 'ELECTRON_RUN_AS_NODE', value: '1' }
    ]
  }).id

  // SSE-Gegenstelle (alter Transport): GET /sse öffnet den Strom, POST /messages?sessionId=… nimmt Nachrichten an
  const transports = new Map<string, SSEServerTransport>()
  sse = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer sse-key') return void res.writeHead(401).end()
    const u = new URL(req.url ?? '/', 'http://x')
    if (req.method === 'GET' && u.pathname === '/sse') {
      const t = new SSEServerTransport('/messages', res)
      transports.set(t.sessionId, t)
      const s = new McpServer({ name: 'alt', version: '1.0.0' })
      s.registerTool('echo', { description: 'Echo', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({ content: [{ type: 'text', text: `sse:${text}` }] }))
      await s.connect(t)
      return
    }
    const t = transports.get(u.searchParams.get('sessionId') ?? '')
    if (req.method === 'POST' && t) return void (await t.handlePostMessage(req, res))
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => sse.listen(0, '127.0.0.1', () => r()))
  sseId = saveConnector({ name: 'alt', transport: 'sse', url: `http://127.0.0.1:${(sse.address() as AddressInfo).port}/sse`, headers: [{ key: 'Authorization', value: 'Bearer sse-key' }] }).id
})
afterAll(async () => {
  closeAllBridgeSessions()
  await srv.close()
  sse.closeAllConnections?.()
  await new Promise((r) => sse.close(r))
})

function proxyOf(threadId: string) {
  const mcp = getMcpEndpoint({ projectId, threadId })
  return { mcp, proxy: (id: string) => ({ url: connectorProxyUrl(mcp.url, id), token: mcp.token }) }
}

async function connect(threadId: string, connectorId: string): Promise<{ c: Client; t: StreamableHTTPClientTransport }> {
  const { proxy } = proxyOf(threadId)
  const p = proxy(connectorId)
  const c = new Client({ name: 'harness', version: '1.0.0' }, { capabilities: { roots: { listChanged: true } } })
  const t = new StreamableHTTPClientTransport(new URL(p.url), { requestInit: { headers: { Authorization: `Bearer ${p.token}` } } })
  await c.connect(t)
  return { c, t }
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? '') as string
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('Connector-Brücke (stdio und SSE)', () => {
  it('Harness bekommt nur die Proxy-Adresse – kein Befehl, keine geheime Variable; ssh/docker weiter direkt', () => {
    const { proxy, mcp } = proxyOf(threadA)
    const specs = getActiveConnectors(projectId, proxy, { threadId: threadA, harness: 'claude-code' })
    const lokal = specs.find((s) => s.name === 'lokal')!
    expect(lokal).toMatchObject({ transport: 'http', headers: { Authorization: `Bearer ${mcp.token}` } })
    expect(lokal.url).toContain(`/connector/${stdioId}?`)
    expect(JSON.stringify(specs)).not.toContain(SECRET)
    expect(JSON.stringify(specs)).not.toContain('sse-key')
    expect(specs.find((s) => s.name === 'alt')).toMatchObject({ transport: 'http' })
    // Arbeitsort über ssh/docker: stdio startet weiter dort, wo die Harness läuft
    const remote = getActiveConnectors(projectId, proxy, { threadId: threadA, harness: 'claude-code', remote: true })
    expect(remote.find((s) => s.name === 'lokal')).toMatchObject({ transport: 'stdio', command: process.execPath })
    // Ohne Proxy: stdio wie bisher direkt, SSE gar nicht
    const direct = getActiveConnectors(projectId)
    expect(direct.find((s) => s.name === 'lokal')?.transport).toBe('stdio')
    expect(direct.find((s) => s.name === 'alt')).toBeUndefined()
  })

  it('stdio: Werkzeuge, Aufruf im Projektordner mit geheimer Variable, Sitzungsende beendet den Prozess', async () => {
    const { c, t } = await connect(threadA, stdioId)
    expect((await c.listTools()).tools.map((x) => x.name).sort()).toEqual(['delete_all', 'whoami'])
    const who = JSON.parse(text(await c.callTool({ name: 'whoami', arguments: {} }))) as { pid: number; cwd: string; secret: boolean }
    expect(who.cwd).toBe(projectDir)
    expect(who.secret).toBe(true)
    expect(alive(who.pid)).toBe(true)
    expect(bridgeSessionCount(stdioId)).toBe(1)
    await t.terminateSession()
    await c.close()
    expect(bridgeSessionCount(stdioId)).toBe(0)
    await new Promise((r) => setTimeout(r, 300))
    expect(alive(who.pid)).toBe(false)
  })

  it('Abgeschaltetes Werkzeug: nicht in der Liste, Aufruf gesperrt', async () => {
    setConnectorDisabledTools(stdioId, ['delete_all'])
    const { c } = await connect(threadA, stdioId)
    expect((await c.listTools()).tools.map((x) => x.name)).toEqual(['whoami'])
    const r = await c.callTool({ name: 'delete_all', arguments: {} })
    expect(r.isError).toBe(true)
    expect(text(r)).toMatch(/gesperrt/)
    expect(existsSync(ranFile)).toBe(false)
    await c.close()
    setConnectorDisabledTools(stdioId, [])
  })

  it('Sitzung eines anderen Threads ist nicht erreichbar (404)', async () => {
    const { c, t } = await connect(threadA, stdioId)
    const sid = t.sessionId!
    const b = proxyOf(threadB).proxy(stdioId)
    const res = await fetch(b.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${b.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' })
    })
    expect(res.status).toBe(404)
    await c.close()
  })

  it('Abschalten beendet laufende Prozesse; danach 404 bzw. kein Zugang', async () => {
    const { c } = await connect(threadA, stdioId)
    const who = JSON.parse(text(await c.callTool({ name: 'whoami', arguments: {} }))) as { pid: number }
    setConnectorEnabled(stdioId, false)
    await new Promise((r) => setTimeout(r, 300))
    expect(alive(who.pid)).toBe(false)
    await expect(c.listTools()).rejects.toThrow()
    await c.close().catch(() => undefined)
    setConnectorEnabled(stdioId, true)
  })

  it('Im Thread abgewählt: Prozess dieses Threads endet sofort, andere Threads laufen weiter', async () => {
    const a = await connect(threadA, stdioId)
    const b = await connect(threadB, stdioId)
    const pa = (JSON.parse(text(await a.c.callTool({ name: 'whoami', arguments: {} }))) as { pid: number }).pid
    const pb = (JSON.parse(text(await b.c.callTool({ name: 'whoami', arguments: {} }))) as { pid: number }).pid
    setConnectorInPick({ kind: 'thread', threadId: threadA }, stdioId, false)
    await new Promise((r) => setTimeout(r, 300))
    expect(alive(pa)).toBe(false)
    expect(alive(pb)).toBe(true)
    setConnectorInPick({ kind: 'thread', threadId: threadA }, stdioId, true)
    await a.c.close().catch(() => undefined)
    await b.c.close()
  })

  it('SSE: Leitstand verbindet sich mit Kopfzeile und reicht die Werkzeuge durch; Prüfen klappt auch', async () => {
    const { c } = await connect(threadB, sseId)
    expect((await c.listTools()).tools.map((x) => x.name)).toEqual(['echo'])
    expect(text(await c.callTool({ name: 'echo', arguments: { text: 'hallo' } }))).toBe('sse:hallo')
    await c.close()
    const checked = await checkConnector(sseId)
    expect(checked).toMatchObject({ status: 'ok', transport: 'sse', tools: ['echo'] })
  })
})
