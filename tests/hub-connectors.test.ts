// Connectors: input validation, separate and masked values, status via http (app's own MCP server) and stdio (mini server).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import {
  checkConnector,
  deleteConnector,
  getActiveConnectors,
  listConnectors,
  probeMcpServer,
  redact,
  saveConnector,
  setConnectorEnabled,
  splitArgs,
  validateConnector
} from '../src/main/hub/connectors'
import { getMcpEndpoint, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'

let srv: RunningMcpServer
let projectId: string
const FIXTURE = resolve(__dirname, 'hub-mcp-stdio-fixture.mjs')

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-hub-con-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  srv = await startMcpServer()
  setMcpEndpointResolver(srv.endpoint)
})
afterAll(async () => {
  await srv.close()
})

describe('Connectors', () => {
  it('validates inputs', () => {
    expect(() => validateConnector({ name: 'Linear', transport: 'http', url: 'https://x.dev/mcp' })).toThrow(/Kleinbuchstaben/)
    expect(() => validateConnector({ name: 'leitstand', transport: 'http', url: 'https://x.dev/mcp' })).toThrow(/reserviert/)
    expect(() => validateConnector({ name: 'a', transport: 'http', url: 'ftp://x' })).toThrow(/http/)
    expect(() => validateConnector({ name: 'a', transport: 'http', url: 'https://u:p@x.dev' })).toThrow(/Kopfzeile/)
    for (const p of ['token', 'api_key', 'APIKEY', 'key', 'access_token', 'Secret', 'password', 'auth'])
      expect(() => validateConnector({ name: 'a', transport: 'http', url: `https://x.dev/mcp?mode=1&${p}=abc` }), p).toThrow(/als Kopfzeile eintragen/)
    expect(() => validateConnector({ name: 'a', transport: 'http', url: 'https://x.dev/mcp?mode=1&keyword=x&author=y' })).not.toThrow()
    expect(() => validateConnector({ name: 'a', transport: 'http', url: 'https://x.dev', headers: [{ key: 'Bad Header', value: 'x' }] })).toThrow()
    expect(() => validateConnector({ name: 'a', transport: 'stdio', command: ' ' })).toThrow(/Befehl/)
    expect(() => validateConnector({ name: 'a', transport: 'stdio', command: 'npx', env: [{ key: '1X', value: 'x' }] })).toThrow()
    expect(() => validateConnector({ name: 'a', transport: 'stdio', command: 'npx', env: [{ key: 'A', value: '1' }, { key: 'a', value: '2' }] })).toThrow(/doppelt/)
    expect(splitArgs(`-y "@scope/pkg name" 'a b' x`)).toEqual(['-y', '@scope/pkg name', 'a b', 'x'])
    expect(splitArgs('-y @modelcontextprotocol/server-everything')).toEqual(['-y', '@modelcontextprotocol/server-everything'])
  })

  it('keeps values separate, outputs them only masked and keeps them when editing', () => {
    const c = saveConnector({ name: 'demo-http', transport: 'http', url: 'https://example.com/mcp', headers: [{ key: 'Authorization', value: 'Bearer abc123' }] })
    expect(c.headers).toEqual([{ key: 'Authorization', hasValue: true }])
    expect(JSON.stringify(listConnectors())).not.toContain('abc123')
    const row = getRepo().db.prepare('SELECT * FROM hub_connectors WHERE id = ?').get(c.id)
    expect(JSON.stringify(row)).not.toContain('abc123')
    const secret = getRepo().db.prepare('SELECT value_enc FROM hub_connector_secrets WHERE connector_id = ?').get(c.id) as { value_enc: string }
    expect(secret.value_enc).not.toContain('abc123')
    // Editing without a value keeps the old one
    saveConnector({ id: c.id, name: 'demo-http', transport: 'http', url: 'https://example.com/mcp2', headers: [{ key: 'Authorization' }] })
    expect(getActiveConnectors().find((x) => x.name === 'demo-http')).toEqual({ name: 'demo-http', transport: 'http', url: 'https://example.com/mcp2', headers: { Authorization: 'Bearer abc123' } })
    // new key without a value is not allowed
    expect(() => saveConnector({ id: c.id, name: 'demo-http', transport: 'http', url: 'https://example.com/mcp', headers: [{ key: 'X-Neu' }] })).toThrow(/fehlt/)
    // duplicate name
    expect(() => saveConnector({ name: 'demo-http', transport: 'stdio', command: 'npx' })).toThrow(/schon/)
    // Removing an entry deletes the value
    saveConnector({ id: c.id, name: 'demo-http', transport: 'http', url: 'https://example.com/mcp', headers: [] })
    expect(getActiveConnectors().find((x) => x.name === 'demo-http')?.headers).toBeUndefined()
    setConnectorEnabled(c.id, false)
    expect(getActiveConnectors().some((x) => x.name === 'demo-http')).toBe(false)
    deleteConnector(c.id)
    expect(getRepo().db.prepare('SELECT COUNT(*) AS n FROM hub_connector_secrets').get()).toEqual({ n: 0 })
  })

  it('http: initialize + tools/list against the app\'s own MCP server, token as header', async () => {
    const ep = getMcpEndpoint({ projectId })
    const c = saveConnector({ name: 'leitstand-test', transport: 'http', url: ep.url, headers: [{ key: 'Authorization', value: `Bearer ${ep.token}` }] })
    const ok = await checkConnector(c.id)
    expect(ok.status).toBe('ok')
    expect(ok.tools).toContain('checklist_set')
    expect(ok.statusDetail).toMatch(/Werkzeug/)

    // wrong token: error without revealing the value
    saveConnector({ id: c.id, name: 'leitstand-test', transport: 'http', url: ep.url, headers: [{ key: 'Authorization', value: 'Bearer falsch-geheim' }] })
    const bad = await checkConnector(c.id)
    expect(bad.status).toBe('error')
    expect(bad.statusDetail).not.toContain('falsch-geheim')
    deleteConnector(c.id)
  })

  it('stdio: start process, initialize, terminate; environment is passed', async () => {
    const c = saveConnector({
      name: 'stdio-test',
      transport: 'stdio',
      command: process.execPath,
      args: [FIXTURE],
      env: [
        { key: 'HUB_TEST_TOKEN', value: 'geheim-123' },
        { key: 'ELECTRON_RUN_AS_NODE', value: '1' }
      ]
    })
    const ok = await checkConnector(c.id)
    expect(ok.statusDetail).toBe('2 Werkzeuge')
    expect(ok.status).toBe('ok')
    expect(ok.tools.sort()).toEqual(['echo', 'ping'])

    // wrong token → process ends; message contains stderr, but secret values masked
    await expect(
      probeMcpServer({ name: 'x', transport: 'stdio', command: process.execPath, args: [FIXTURE], env: { HUB_TEST_TOKEN: 'anderes-geheimnis', ELECTRON_RUN_AS_NODE: '1' } }, 8000)
    ).rejects.toThrow(/falsches Token: ••••/)
  })

  it('test server tests/fixtures/echo-mcp.mjs: stdio and Streamable HTTP with mandatory bearer', async () => {
    const echo = resolve(__dirname, 'fixtures/echo-mcp.mjs')
    const env = { ELECTRON_RUN_AS_NODE: '1' }
    expect((await probeMcpServer({ name: 'e', transport: 'stdio', command: process.execPath, args: [echo], env })).sort()).toEqual(['leitstand_echo', 'leitstand_write'])
    const { spawn } = await import('node:child_process')
    const p = spawn(process.execPath, [echo, '--http', '--token', 'geheim-9'], { env: { ...process.env, ...env } })
    try {
      const url = JSON.parse(await new Promise<string>((r) => p.stdout.once('data', (d) => r(String(d).split('\n')[0])))).url as string
      expect(await probeMcpServer({ name: 'e', transport: 'http', url, headers: { Authorization: 'Bearer geheim-9' } })).toContain('leitstand_echo')
      await expect(probeMcpServer({ name: 'e', transport: 'http', url, headers: { Authorization: 'Bearer falsch' } }, 5000)).rejects.toThrow()
    } finally {
      p.kill()
    }
  })

  it('masks values in texts', () => {
    expect(redact('Fehler bei abc123 und abc123x', ['abc123'])).toBe('Fehler bei •••• und ••••x')
  })
})
