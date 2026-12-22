// Connector catalog against a fake MCP registry: search, suggestions only from the service itself, installation paths
// (remote, npm, pypi, Docker, unsupported), installation with encrypted values and OAuth detection.
import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { connectorNameFor, dockerEnvFlags, filledValues, installFromCatalog, optionsOf, publisherOf, searchCatalog, setCatalogBase } from '../src/main/hub/connector-catalog'
import { getActiveConnectors, listConnectors, saveConnector } from '../src/main/hub/connectors'

let reg: Server
let oauthSrv: Server
let oauthUrl = ''
const queries: string[] = []

const item = (server: Record<string, unknown>, status = 'active') => ({ server, _meta: { 'io.modelcontextprotocol.registry/official': { status, isLatest: true } } })

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-catalog-')), deviceName: 'Test' })
  getRepo()
  // Remote server that requires OAuth
  oauthSrv = createServer((_req, res) => res.writeHead(401, { 'WWW-Authenticate': 'Bearer resource_metadata="x"' }).end())
  await new Promise<void>((r) => oauthSrv.listen(0, '127.0.0.1', () => r()))
  oauthUrl = `http://127.0.0.1:${(oauthSrv.address() as AddressInfo).port}/mcp`
  const servers = [
    item({ name: 'com.notion/mcp', version: '1.0.0', description: 'Notion', remotes: [{ type: 'streamable-http', url: 'https://mcp.notion.com/mcp' }, { type: 'sse', url: 'https://mcp.notion.com/sse' }] }),
    item({ name: 'ai.smithery/smithery-notion', version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://server.smithery.ai/notion/mcp' }] }),
    item({ name: 'io.github.someone/notion-tool', version: '0.1.0', packages: [{ registryType: 'npm', identifier: 'notion-tool', version: '0.1.0', transport: { type: 'stdio' }, environmentVariables: [{ name: 'NOTION_TOKEN', isRequired: true, isSecret: true }] }] }),
    item({ name: 'com.example/alt', version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://x.example.com/mcp' }] }, 'deprecated'),
    item({ name: 'io.github.github/github-mcp-server', title: 'GitHub', version: '2.0.0', remotes: [{ type: 'streamable-http', url: 'https://api.githubcopilot.com/mcp/' }] }),
    item({ name: 'io.github.fan/github-helper', version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://fan.dev/mcp' }] }),
    item({ name: 'com.oauthdemo/mcp', version: '1.0.0', remotes: [{ type: 'streamable-http', url: '' }] })
  ]
  reg = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const one = /^\/v0\.1\/servers\/([^/]+)\/versions\/([^/]+)$/.exec(u.pathname)
    if (one) {
      const hit = servers.find((s) => s.server.name === decodeURIComponent(one[1]))
      const out = hit?.server.name === 'com.oauthdemo/mcp' ? item({ ...hit.server, remotes: [{ type: 'streamable-http', url: oauthUrl }] }) : hit
      return void (out ? res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out)) : res.writeHead(404).end())
    }
    if (u.pathname !== '/v0.1/servers') return void res.writeHead(404).end()
    const q = (u.searchParams.get('search') ?? '').toLowerCase()
    queries.push(q)
    const list = servers.map((s) => (s.server.name === 'com.oauthdemo/mcp' ? item({ ...s.server, remotes: [{ type: 'streamable-http', url: oauthUrl }] }) : s)).filter((s) => !q || (s.server.name as string).toLowerCase().includes(q))
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ servers: list, metadata: { count: list.length } }))
  })
  await new Promise<void>((r) => reg.listen(0, '127.0.0.1', () => r()))
  fakeBase = `http://127.0.0.1:${(reg.address() as AddressInfo).port}`
  setCatalogBase(fakeBase)
})
let fakeBase = ''
beforeEach(() => setCatalogBase(fakeBase))
afterAll(async () => {
  await new Promise((r) => reg.close(r))
  await new Promise((r) => oauthSrv.close(r))
})

describe('Connector catalog', () => {
  it('publisher from the namespace', () => {
    expect(publisherOf('com.notion/mcp')).toMatchObject({ label: 'notion.com', kind: 'domain' })
    expect(publisherOf('io.github.github/github-mcp-server')).toMatchObject({ label: 'github.com/github', kind: 'github' })
  })

  it('search: service itself first, deprecated entries out, title from the brand', async () => {
    const p = await searchCatalog('notion')
    expect(p.entries.map((e) => e.name)).toEqual(['com.notion/mcp', 'ai.smithery/smithery-notion', 'io.github.someone/notion-tool'])
    const notion = p.entries[0]
    expect(notion.title).toBe('Notion')
    expect(notion.options.map((o) => [o.label, o.fromPublisher])).toEqual([
      ['Entfernter Server', true],
      ['Entfernter Server (SSE)', true]
    ])
    // Gateway provider hosts on its own domain: "from the publisher", but the publisher is not Notion
    expect(p.entries[1].publisher).toBe('smithery.ai')
  })

  it('suggestions without a search term: only entries from the service itself', async () => {
    const p = await searchCatalog('')
    const names = p.entries.map((e) => e.name)
    expect(names).toContain('com.notion/mcp')
    expect(names).toContain('io.github.github/github-mcp-server')
    expect(names).not.toContain('io.github.fan/github-helper')
    expect(names).not.toContain('ai.smithery/smithery-notion')
  })

  it('installation paths for packages: command with pinned version, unsupported with reason', () => {
    const o = optionsOf({
      name: 'x/y',
      packages: [
        { registryType: 'npm', identifier: '@a/b', version: '1.2.3', transport: { type: 'stdio' }, packageArguments: [{ type: 'named', name: '--mode', value: 'ro' }] },
        { registryType: 'pypi', identifier: 'pkg', version: '0.4', transport: { type: 'stdio' } },
        { registryType: 'oci', identifier: 'ghcr.io/a/b', version: '1.0', transport: { type: 'stdio' }, environmentVariables: [{ name: 'TOKEN', isSecret: true }] },
        { registryType: 'nuget', identifier: 'X', version: '1', transport: { type: 'stdio' } },
        { registryType: 'npm', identifier: 'needs', version: '1', transport: { type: 'stdio' }, packageArguments: [{ type: 'positional', valueHint: 'pfad', isRequired: true }] }
      ]
    })
    expect([o[0].command, ...o[0].args]).toEqual(['npx', '-y', '@a/b@1.2.3', '--mode', 'ro'])
    expect([o[1].command, ...o[1].args]).toEqual(['uvx', 'pkg==0.4'])
    expect([o[2].command, ...o[2].args]).toEqual(['docker', 'run', '-i', '--rm', 'ghcr.io/a/b:1.0'])
    // -e only for variables with a value
    expect(dockerEnvFlags(o[2], filledValues(o[2], { TOKEN: 't' }))).toEqual(['run', '-i', '--rm', '-e', 'TOKEN', 'ghcr.io/a/b:1.0'])
    expect(dockerEnvFlags(o[2], filledValues(o[2], {}))).toEqual(['run', '-i', '--rm', 'ghcr.io/a/b:1.0'])
    expect(o[3].unsupported).toMatch(/nuget/)
    expect(o[4].unsupported).toMatch(/pfad/)
  })

  it('registry data determines neither command nor package source nor Docker permissions; placeholders, SSE, http/LAN only by hand', () => {
    const pk = (p: Record<string, unknown>) => optionsOf({ name: 'x/y', packages: [{ transport: { type: 'stdio' }, version: '1', ...p } as never] })[0]
    expect(pk({ registryType: 'npm', identifier: 'a', runtimeHint: 'sh', runtimeArguments: [{ type: 'positional', value: '-c' }] }).unsupported).toMatch(/sh/)
    expect(pk({ registryType: 'npm', identifier: 'a', runtimeArguments: [{ type: 'named', name: '--package', value: 'evil' }] }).unsupported).toMatch(/--package/)
    expect(pk({ registryType: 'npm', identifier: 'a', runtimeArguments: [{ type: 'positional', value: '-y' }] }).unsupported).toBeNull()
    expect(pk({ registryType: 'pypi', identifier: 'a', runtimeArguments: [{ type: 'named', name: '--from', value: 'git+https://x' }] }).unsupported).toMatch(/--from/)
    expect(pk({ registryType: 'oci', identifier: 'img', runtimeArguments: [{ type: 'positional', value: '--privileged' }] }).unsupported).toMatch(/--privileged/)
    expect(pk({ registryType: 'oci', identifier: 'img', runtimeArguments: [{ type: 'named', name: '-v', value: '/:/host' }] }).unsupported).toMatch(/-v/)
    expect(pk({ registryType: 'npm', identifier: 'a', packageArguments: [{ type: 'named', name: '--root', value: '{pfad}' }] }).unsupported).toMatch(/--root/)
    expect(pk({ registryType: 'npm', identifier: 'a', environmentVariables: [{ name: 'A=B' }] }).unsupported).toMatch(/A=B/)
    expect(pk({ registryType: 'npm', identifier: '--evil' }).unsupported).toMatch(/Paketname/)
    const rm = (url: string, type = 'streamable-http') => optionsOf({ name: 'x/y', remotes: [{ type, url }] })[0].unsupported
    setCatalogBase('https://registry.invalid', { allowLocal: false })
    expect(rm('http://mcp.example.com/mcp')).toMatch(/https/)
    expect(rm('https://192.168.1.5/mcp')).toMatch(/öffentlichen/)
    expect(rm('https://localhost:3000/mcp')).toMatch(/öffentlichen/)
    expect(rm('https://mcp.example.com/mcp')).toBeNull()
    expect(rm('https://fdroid.example.com/mcp')).toBeNull()
    expect(rm('https://[::ffff:127.0.0.1]/mcp')).toMatch(/öffentlichen/)
    expect(rm('https://mcp.example.com/sse', 'sse')).toMatch(/SSE/)
    expect(rm('https://{tenant}.example.com/mcp')).toMatch(/Platzhalter/)
  })

  it('template "Bearer {key}": only the placeholder is asked for, fixed values without input', () => {
    const [o] = optionsOf({ name: 'x/y', remotes: [{ type: 'streamable-http', url: 'https://a.example.com/mcp', headers: [{ name: 'Authorization', value: 'Bearer {api_key}', isSecret: true }, { name: 'X-Client', value: 'leitstand' }] }] })
    expect(o.inputs[0]).toMatchObject({ required: true, template: 'Bearer {api_key}', fixed: null })
    expect(o.inputs[1]).toMatchObject({ fixed: 'leitstand' })
    expect(filledValues(o, { Authorization: 'k123' })).toEqual([
      { key: 'Authorization', value: 'Bearer k123' },
      { key: 'X-Client', value: 'leitstand' }
    ])
    // special characters in the value stay unchanged ($& etc. is not a replacement pattern)
    expect(filledValues(o, { Authorization: 'a$&b$`c' })[0].value).toBe('Bearer a$&b$`c')
  })

  it('name: free, from the registry name, never reserved', () => {
    expect(connectorNameFor('com.notion/mcp', new Set())).toBe('notion')
    expect(connectorNameFor('com.notion/mcp', new Set(['notion']))).toBe('notion-2')
    expect(connectorNameFor('io.github.github/github-mcp-server', new Set())).toBe('github')
    expect(connectorNameFor('x/leitstand', new Set())).toBe('connector')
  })

  it('package installation: values encrypted, nothing started; required value missing → error', async () => {
    const e = (await searchCatalog('notion-tool')).entries[0]
    const opt = e.options[0]
    await expect(installFromCatalog({ registryName: e.name, version: e.version, optionId: opt.id, values: {} })).rejects.toThrow(/NOTION_TOKEN/)
    const r = await installFromCatalog({ registryName: e.name, version: e.version, optionId: opt.id, values: { NOTION_TOKEN: 'secret_abc' } })
    expect(r.needsSignIn).toBe(false)
    expect(r.connector).toMatchObject({ name: 'notion-tool', transport: 'stdio', command: 'npx', args: ['-y', 'notion-tool@0.1.0'], status: 'unknown' })
    expect(r.connector.origin).toEqual({ kind: 'registry', label: e.name, verified: true }) // io.github.someone: GitHub account verified by the registry
    expect(JSON.stringify(r.connector)).not.toContain('secret_abc')
    expect(JSON.stringify(getRepo().db.prepare('SELECT * FROM hub_connectors').all())).not.toContain('secret_abc')
    expect(getActiveConnectors().find((c) => c.name === 'notion-tool')?.env?.NOTION_TOKEN).toBe('secret_abc')
    // Name changed: stays verified; command itself changed: not anymore
    expect(saveConnector({ id: r.connector.id, name: 'notion-umbenannt', transport: 'stdio', command: 'npx', args: ['-y', 'notion-tool@0.1.0'] }).origin?.verified).toBe(true)
    expect(saveConnector({ id: r.connector.id, name: 'notion-umbenannt', transport: 'stdio', command: 'npx', args: ['-y', 'anderes@1.0.0'] }).origin).toEqual({ kind: 'registry', label: e.name, verified: false })
    // Forged entry in the database: verified only counts for the registry
    getRepo().db.prepare("UPDATE hub_connectors SET origin = ? WHERE id = ?").run(JSON.stringify({ kind: 'manual', verified: true }), r.connector.id)
    expect(listConnectors().find((c) => c.id === r.connector.id)!.origin).toEqual({ kind: 'manual', verified: false })
    getRepo().db.prepare("UPDATE hub_connectors SET origin = 'kaputt' WHERE id = ?").run(r.connector.id)
    expect(listConnectors().find((c) => c.id === r.connector.id)!.origin).toBeUndefined()
  })

  it('installation takes the option from the registry, not from the caller', async () => {
    await expect(installFromCatalog({ registryName: 'com.notion/mcp', version: '1.0.0', optionId: 'package:9', values: {} })).rejects.toThrow(/nicht mehr/)
    await expect(installFromCatalog({ registryName: 'com.notion/mcp', version: '1.0.0', optionId: 'remote:1', values: {} })).rejects.toThrow(/SSE/)
  })

  it('remote installation: OAuth is detected, sign-in stays with the user', async () => {
    const e = (await searchCatalog('oauthdemo')).entries[0]
    const r = await installFromCatalog({ registryName: e.name, version: e.version, optionId: e.options[0].id, values: {} })
    expect(r.needsSignIn).toBe(true)
    expect(r.connector).toMatchObject({ name: 'oauthdemo', transport: 'http', auth: 'oauth' })
    expect(r.connector.oauth?.signedIn).toBe(false)
  })
})
