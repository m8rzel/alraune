// Connector-Brücke: Benachrichtigungen des Servers kommen bei der Harness an – Fortschritt in der Antwort (SSE),
// geänderte Werkzeugliste über den Rückkanal (GET). Echte Gegenstelle: stdio-Server mit dem MCP-SDK.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { BRIDGE_BACKLOG, closeAllBridgeSessions } from '../src/main/hub/connector-bridge'
import { saveConnector } from '../src/main/hub/connectors'
import { connectorProxyUrl, getMcpEndpoint, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'

const sdk = (p: string) => pathToFileURL(resolve('node_modules/@modelcontextprotocol/sdk/dist/esm', p)).href
let srv: RunningMcpServer
let projectId: string
let threadId: string
let connectorId: string

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-bridge-notify-'))
  initContext({ dataDir: join(dir, 'data'), deviceName: 'Test' })
  const script = join(dir, 'server.mjs')
  writeFileSync(
    script,
    `import { McpServer } from '${sdk('server/mcp.js')}'
import { StdioServerTransport } from '${sdk('server/stdio.js')}'
import { z } from '${pathToFileURL(resolve('node_modules/zod/index.js')).href}'
const s = new McpServer({ name: 'melder', version: '1.0.0' })
s.registerTool('langsam', { description: 'Meldet Fortschritt', annotations: { readOnlyHint: true } }, async (extra) => {
  const token = extra._meta?.progressToken
  for (const p of [1, 2]) {
    if (token !== undefined) await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: p, total: 2, message: 'Schritt ' + p } })
    await new Promise((r) => setTimeout(r, 30))
  }
  return { content: [{ type: 'text', text: 'fertig' }] }
})
s.registerTool('wachsen', { description: 'Legt ein neues Werkzeug an', inputSchema: { n: z.string() } }, async ({ n }) => {
  s.registerTool('neu_' + n, { description: 'neu' }, async () => ({ content: [{ type: 'text', text: 'neu' }] }))
  return { content: [{ type: 'text', text: 'gewachsen' }] }
})
await s.connect(new StdioServerTransport())
`
  )
  projectId = getRepo().createProject({ name: 'Demo', path: dir }).id
  threadId = getRepo().createThread({ projectId, title: 'A', harness: 'claude-code', status: 'review' }).id
  srv = await startMcpServer()
  setMcpEndpointResolver(srv.endpoint)
  connectorId = saveConnector({
    name: 'melder',
    transport: 'stdio',
    command: process.execPath,
    args: [script],
    env: [{ key: 'ELECTRON_RUN_AS_NODE', value: '1' }]
  }).id
})
afterAll(async () => {
  closeAllBridgeSessions()
  await srv.close()
})

function proxy() {
  const mcp = getMcpEndpoint({ projectId, threadId })
  return { url: connectorProxyUrl(mcp.url, connectorId), token: mcp.token }
}

async function connect(): Promise<{ c: Client; t: StreamableHTTPClientTransport }> {
  const p = proxy()
  const c = new Client({ name: 'harness', version: '1.0.0' })
  const t = new StreamableHTTPClientTransport(new URL(p.url), { requestInit: { headers: { Authorization: `Bearer ${p.token}` } } })
  await c.connect(t)
  return { c, t }
}

describe('Connector-Brücke: Benachrichtigungen', () => {
  it('Fortschritt kommt während des Aufrufs an, danach die Antwort', async () => {
    const { c, t } = await connect()
    const seen: string[] = []
    const r = await c.callTool({ name: 'langsam', arguments: {} }, undefined, { onprogress: (p) => seen.push(`${p.progress}/${p.total} ${p.message}`) })
    expect((r as { content: { text: string }[] }).content[0].text).toBe('fertig')
    expect(seen).toEqual(['1/2 Schritt 1', '2/2 Schritt 2'])
    await t.terminateSession()
    await c.close()
  })

  it('zwei gleichzeitige Aufrufe bekommen nur ihren eigenen Fortschritt', async () => {
    const { c, t } = await connect()
    const a: number[] = []
    const b: number[] = []
    await Promise.all([
      c.callTool({ name: 'langsam', arguments: {} }, undefined, { onprogress: (p) => a.push(p.progress) }),
      c.callTool({ name: 'langsam', arguments: {} }, undefined, { onprogress: (p) => b.push(p.progress) })
    ])
    expect(a).toEqual([1, 2])
    expect(b).toEqual([1, 2])
    await t.terminateSession()
    await c.close()
  })

  it('geänderte Werkzeugliste kommt über den Rückkanal (GET) an', async () => {
    const { c, t } = await connect()
    let changed = 0
    c.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      changed++
    })
    await c.callTool({ name: 'wachsen', arguments: { n: 'a' } })
    for (let i = 0; i < 40 && !changed; i++) await new Promise((r) => setTimeout(r, 50))
    expect(changed).toBeGreaterThan(0)
    expect((await c.listTools()).tools.map((x) => x.name)).toContain('neu_a')
    await t.terminateSession()
    await c.close()
  })

  it('ohne Rückkanal: aufbewahrt und beim Öffnen nachgeliefert; fremde Sitzung → 404', async () => {
    const p = proxy()
    const headers = { Authorization: `Bearer ${p.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
    const init = await fetch(p.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'roh', version: '1' } } })
    })
    const sid = init.headers.get('mcp-session-id')!
    expect(sid).toBeTruthy()
    const h2 = { ...headers, 'mcp-session-id': sid, 'mcp-protocol-version': '2025-06-18' }
    await fetch(p.url, { method: 'POST', headers: h2, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
    // Aufruf ohne SSE-Annahme: Antwort als JSON
    const call = await fetch(p.url, { method: 'POST', headers: { ...h2, accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wachsen', arguments: { n: 'b' } } }) })
    expect(call.headers.get('content-type')).toContain('application/json')
    // Rückkanal danach öffnen: die aufbewahrte list_changed kommt sofort
    const ac = new AbortController()
    const get = await fetch(p.url, { method: 'GET', headers: { Authorization: headers.Authorization, accept: 'text/event-stream', 'mcp-session-id': sid }, signal: ac.signal })
    expect(get.status).toBe(200)
    expect(get.headers.get('content-type')).toContain('text/event-stream')
    const reader = get.body!.getReader()
    let buf = ''
    for (let i = 0; i < 20 && !buf.includes('list_changed'); i++) buf += new TextDecoder().decode((await reader.read()).value)
    expect(buf).toContain('notifications/tools/list_changed')
    ac.abort()
    const wrong = await fetch(p.url, { method: 'GET', headers: { Authorization: headers.Authorization, accept: 'text/event-stream', 'mcp-session-id': 'fremd' } })
    expect(wrong.status).toBe(404)
    expect(BRIDGE_BACKLOG).toBe(50)
    await fetch(p.url, { method: 'DELETE', headers: h2 })
  })
})
