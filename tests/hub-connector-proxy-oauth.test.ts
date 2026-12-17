// Connector-Proxy mit OAuth gegen den Fake-Autorisierungsserver (tests/fixtures/echo-mcp.mjs --oauth): Anmeldung in
// Leitstand, die Harness sieht nur den Thread-Token; abgelaufenes/ungültiges Zugriffstoken frischt der Proxy selbst auf.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { signInConnector } from '../src/main/hub/connector-oauth'
import { getActiveConnectors, getConnectorSecret, saveConnector, setConnectorSecret } from '../src/main/hub/connectors'
import { connectorProxyUrl, getMcpEndpoint, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'

const FIXTURE = resolve(__dirname, 'fixtures/echo-mcp.mjs')
let proc: ChildProcess
let srv: RunningMcpServer
let mcpUrl = ''
let base = ''
let projectId: string
let threadId: string
let connectorId: string

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-proxy-oauth-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'T', harness: 'codex', status: 'review' }).id
  srv = await startMcpServer()
  setMcpEndpointResolver(srv.endpoint)
  proc = spawn(process.execPath, [FIXTURE, '--http', '--oauth', '--token-ttl', '3600'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const first = await new Promise<string>((r) => proc.stdout!.once('data', (d) => r(String(d).split('\n')[0])))
  mcpUrl = JSON.parse(first).url
  base = mcpUrl.replace(/\/mcp$/, '')
  connectorId = saveConnector({ name: 'oauth-echo', transport: 'http', url: mcpUrl, auth: 'oauth' }).id
  await signInConnector(connectorId, {
    open: async (url) => {
      const loc = (await fetch(url, { redirect: 'manual' })).headers.get('location')
      await fetch(loc!)
    }
  })
})
afterAll(async () => {
  proc?.kill()
  await srv.close()
})

const stats = async () => (await fetch(base + '/stats')).json() as Promise<{ refreshes: number }>

async function viaProxy(): Promise<Client> {
  const mcp = getMcpEndpoint({ projectId, threadId })
  const c = new Client({ name: 'harness', version: '1.0.0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(connectorProxyUrl(mcp.url, connectorId)), { requestInit: { headers: { Authorization: `Bearer ${mcp.token}` } } }))
  return c
}

describe('Connector-Proxy mit OAuth', () => {
  it('Harness bekommt kein OAuth-Token, Werkzeuge laufen über den Proxy', async () => {
    const mcp = getMcpEndpoint({ projectId, threadId })
    const spec = getActiveConnectors(projectId, (id) => ({ url: connectorProxyUrl(mcp.url, id), token: mcp.token }))[0]
    const access = JSON.parse(getConnectorSecret(connectorId, 'oauth', 'tokens')!).access_token as string
    expect(JSON.stringify(spec)).not.toContain(access)
    const c = await viaProxy()
    expect((await c.listTools()).tools.map((t) => t.name)).toContain('leitstand_echo')
    const r = await c.callTool({ name: 'leitstand_echo', arguments: { text: 'hi' } })
    expect(JSON.stringify(r.content)).toContain('hi')
    await c.close()
  })

  it('ungültiges Zugriffstoken: Proxy frischt per Refresh-Token auf und wiederholt', async () => {
    const tok = JSON.parse(getConnectorSecret(connectorId, 'oauth', 'tokens')!)
    setConnectorSecret(connectorId, 'oauth', 'tokens', JSON.stringify({ ...tok, access_token: 'at_ungueltig' }))
    const before = (await stats()).refreshes
    const c = await viaProxy()
    expect((await c.listTools()).tools.length).toBeGreaterThan(0)
    await c.close()
    expect((await stats()).refreshes).toBe(before + 1)
    expect(JSON.parse(getConnectorSecret(connectorId, 'oauth', 'tokens')!).access_token).not.toBe('at_ungueltig')
  })

  it('ohne gültige Anmeldung: klare Meldung statt OAuth-Aufforderung an die Harness', async () => {
    setConnectorSecret(connectorId, 'oauth', 'tokens', JSON.stringify({ access_token: 'at_weg', token_type: 'Bearer' }))
    const mcp = getMcpEndpoint({ projectId, threadId })
    const r = await fetch(connectorProxyUrl(mcp.url, connectorId), { method: 'POST', headers: { Authorization: `Bearer ${mcp.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
    expect(r.status).toBe(502)
    expect(r.headers.get('www-authenticate')).toBeNull()
    expect(((await r.json()) as { error: string }).error).toMatch(/Neu verbinden/)
  })
})
