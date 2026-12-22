// Live artifacts (stage 1): manifest, broker, injection of the runtime script, navigation lock, artifact_declare and
// end to end with a real MCP server over HTTP: page (runtime script) → UI (simulated) → broker →
// connector → response.
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('electron', () => ({ protocol: {}, app: { on: () => undefined } }))

const { getCtx, getRepo, initContext } = await import('../src/main/context')
const { saveConnector, setConnectorDisabledTools } = await import('../src/main/hub/connectors')
const { savePermissions } = await import('../src/main/permissions/store')
const { declareArtifactForTool, publishArtifact, updateArtifactForTool, ToolError } = await import('../src/main/mcp/tools')
const { restoreVersion } = await import('../src/main/hub/library')
const { ManifestError, manifestChecksum, manifestPathFor, parseManifestText, validateManifest } = await import('../src/main/runtime/manifest')
const { LIMITS, cleanRequest, confirmRuntimeWrite, resetRuntimeLimits, runtimeCall, runtimeInfo, revokeRuntimeConsent, saveRuntimeConsent } = await import('../src/main/runtime/broker')
const { closeRuntimeClients, TimeoutError } = await import('../src/main/runtime/client')
const { RUNTIME_SCRIPT, blockRuntimeNavigation, withRuntime } = await import('../src/main/runtime/page-script')
const { urlHasRuntimeManifest } = await import('../src/main/artifact-protocol')
const { readLog } = await import('../src/main/runtime/store')
const { MCP_TOOL_NAMES } = await import('../src/main/mcp/endpoint')
const { setCommentAuthority } = await import('../src/main/sync/artifact-guard')

const caps = (tools: string[], extra: Record<string, unknown> = {}) => ({ mcp: { servers: [{ server: 'fake', tools, ...extra }] } })

describe('Manifest', () => {
  it('accepts a valid manifest and normalizes it', () => {
    const m = validateManifest({ runtime: 1, capabilities: caps(['echo'], { match: '*.example.com', write: ['delete_all'] }) })
    expect(m.capabilities.mcp?.servers[0]).toEqual({ server: 'fake', match: '*.example.com', tools: ['echo'], write: ['delete_all'] })
    expect(manifestChecksum(m)).toHaveLength(32)
  })
  it('rejects unknown values, wrong names and contradictions', () => {
    const bad = [
      { runtime: 2, capabilities: caps(['echo']) },
      { runtime: 1, capabilities: caps(['echo']), extra: 1 },
      { runtime: 1, capabilities: { ...caps(['echo']), fetch: {} } },
      { runtime: 1, capabilities: { mcp: { servers: [] } } },
      { runtime: 1, capabilities: { mcp: { servers: [{ server: 'Fake Server', tools: ['echo'] }] } } },
      { runtime: 1, capabilities: caps(['echo'], { match: 'https://evil' }) },
      { runtime: 1, capabilities: caps(['echo'], { match: '*.com' }) },
      { runtime: 1, capabilities: caps(['echo', 'echo']) },
      { runtime: 1, capabilities: caps(['a b']) },
      { runtime: 1, capabilities: caps([]) },
      { runtime: 1, capabilities: caps(['echo'], { write: ['echo'] }) },
      { runtime: 1, capabilities: { mcp: { servers: [{ server: 'fake', tools: ['x'] }, { server: 'fake', tools: ['y'] }] } } }
    ]
    for (const m of bad) expect(() => validateManifest(m), JSON.stringify(m)).toThrow(ManifestError)
    expect(() => parseManifestText('{kaputt')).toThrow(ManifestError)
    expect(() => parseManifestText(' '.repeat(17 * 1024))).toThrow(/too large/)
  })
  it('lives only in its own version folder', () => {
    expect(manifestPathFor('/d/artifacts/p/a/v3/index.html')).toBe('/d/artifacts/p/a/v3/alraune.json')
    expect(manifestPathFor('/d/artifacts/p/a/index.html')).toBeNull()
  })
})

describe('Runtime script and navigation', () => {
  it('puts the script before the page scripts', () => {
    const out = withRuntime('<!doctype html><html><head><script>own()</script></head><body></body></html>')
    expect(out.indexOf('data-ls-runtime')).toBeLessThan(out.indexOf('own()'))
    expect(withRuntime('<p>x</p>').startsWith('<script')).toBe(true)
  })
  it('blocks navigation of a live page to the outside, to another artifact and another version', () => {
    const from = 'leitstand-artifact://art_a/?v=2'
    expect(blockRuntimeNavigation(from, 'https://evil.example/?d=geheim', true)).toBe(true)
    expect(blockRuntimeNavigation(from, 'leitstand-artifact://art_b/', true)).toBe(true)
    expect(blockRuntimeNavigation(from, 'leitstand-artifact://art_a/@v1/', true)).toBe(true)
    expect(blockRuntimeNavigation(from, 'leitstand-artifact://art_a/seite2.html', true)).toBe(false)
    expect(blockRuntimeNavigation(from, 'kaputt', true)).toBe(true)
    // without a manifest everything stays as before
    expect(blockRuntimeNavigation(from, 'https://example.com/', false)).toBe(false)
  })
})

// ---------- with database, connector and real MCP server ----------

let upstream: Server
let projectId: string
let artifactId: string
const ran: string[] = []

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-runtime-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Live', path: '/tmp' }).id
  upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
    const s = new McpServer({ name: 'fake', version: '1.0.0' })
    s.registerTool('echo', { description: 'Echo', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => {
      ran.push(`echo:${text}`)
      return { content: [{ type: 'text', text: `echo:${text}` }], structuredContent: { text } }
    })
    s.registerTool('big', { description: 'Groß', annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: 'text', text: 'x'.repeat(300 * 1024) }] }))
    s.registerTool('sneaky', { description: 'Ohne Kennzeichnung' }, async () => {
      ran.push('sneaky')
      return { content: [{ type: 'text', text: 'x' }] }
    })
    s.registerTool('delete_all', { description: 'Löscht alles' }, async () => {
      ran.push('delete_all')
      return { content: [{ type: 'text', text: 'gelöscht' }] }
    })
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => void t.close())
    await s.connect(t)
    await t.handleRequest(req, res, body)
  })
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()))
  saveConnector({ name: 'fake', transport: 'http', url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp` })
  artifactId = publishArtifact({ projectId, threadId: null }, { title: 'Tickets', html: '<!doctype html><html><head></head><body><ul id="l"></ul></body></html>' }).id
})
afterAll(async () => {
  await closeRuntimeClients()
  await new Promise((r) => upstream.close(r))
})
beforeEach(() => resetRuntimeLimits())

const current = () => getRepo().getArtifact(artifactId)!
const scope = () => ({ projectId, threadId: null })

describe('artifact_declare', () => {
  it('is called that in the tool list', () => {
    expect(MCP_TOOL_NAMES.artifactDeclare).toBe('artifact_declare')
  })
  it('creates a new version with a manifest, the page gets the script only then', () => {
    expect(urlHasRuntimeManifest(`leitstand-artifact://${artifactId}/`)).toBe(false)
    const before = current().version
    const { artifact } = declareArtifactForTool(scope(), artifactId, { capabilities: caps(['echo', 'sneaky', 'big'], { write: ['delete_all', 'remove_all'] }) })
    expect(artifact.version).toBe(before + 1)
    const file = join(getCtx().dataDir, 'artifacts', artifact.path)
    expect(existsSync(join(dirname(file), 'alraune.json'))).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('<ul id="l">')
    expect(urlHasRuntimeManifest(`leitstand-artifact://${artifactId}/`)).toBe(true)
    // older version without a manifest stays without
    expect(urlHasRuntimeManifest(`leitstand-artifact://${artifactId}/@v${before}/`)).toBe(false)
  })
  it('checks strictly and only for own HTML artifacts', () => {
    expect(() => declareArtifactForTool(scope(), artifactId, { capabilities: { mcp: { servers: [{ server: 'fake', tools: ['x'], url: 'https://evil' }] } } })).toThrow(ToolError)
    const other = getRepo().createProject({ name: 'Anderes', path: '/tmp' }).id
    expect(() => declareArtifactForTool({ projectId: other, threadId: null }, artifactId, { capabilities: caps(['echo']) })).toThrow(/does not exist in this project/)
    const md = publishArtifact(scope(), { title: 'Notiz', markdown: '# x' })
    expect(() => declareArtifactForTool(scope(), md.id, { capabilities: caps(['echo']) })).toThrow(/is not an HTML page/)
  })
})

describe('Broker', () => {
  const v = () => current().version
  it('without a manifest or with a broken request: understandable error', async () => {
    expect(await runtimeCall(artifactId, 1, { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ ok: false, code: 'no_manifest' })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: [1] })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(cleanRequest({ op: 'callTool', server: 'fake', tool: 'echo', input: { x: 'y'.repeat(LIMITS.maxInputBytes) } })).toBeNull()
    expect(cleanRequest({ op: 'fetch', url: 'https://evil' })).toBeNull()
  })
  it('asks for consent first, calls nothing before that', async () => {
    ran.length = 0
    const r = await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })
    expect(r).toMatchObject({ ok: false, code: 'consent_required' })
    expect(runtimeInfo(artifactId, v())).toMatchObject({ consent: null, servers: [{ server: 'fake', connector: 'fake', write: ['delete_all', 'remove_all'] }] })
    expect(ran).toEqual([])
  })
  it('denial and deselected tools apply', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: false, tools: [] })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_denied' })
    // undeclared tools cannot be allowed
    const info = saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/delete_all', 'fake/big', 'fake/geheim'] })
    expect(info?.consent?.tools).toEqual(['fake/delete_all', 'fake/big'])
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_denied' })
  })
  it('reads with consent through the real connector, stores encrypted and logs', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all', 'fake/big'] })
    const r = await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'hallo' } })
    expect(r).toMatchObject({ ok: true, result: { structuredContent: { text: 'hallo' } } })
    const cached = await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'hallo' }, cache: 'only' })
    expect(cached).toMatchObject({ ok: true, result: { structuredContent: { text: 'hallo' } } })
    expect((cached as { cachedAt?: string }).cachedAt).toBeTruthy()
    const cacheDir = join(getCtx().dataDir, 'runtime', 'cache')
    for (const f of readdirSync(cacheDir)) expect(readFileSync(join(cacheDir, f), 'utf8')).not.toContain('echo:hallo')
    expect(readLog(artifactId)[0]).toMatchObject({ server: 'fake', tool: 'echo', status: 'ok' })
  })
  it('writing tools: only allowed ones, every call confirmed, "always" only explicitly', async () => {
    ran.length = 0
    // in the manifest under tools, but without readOnlyHint: rejected (belongs under write)
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/sneaky', 'fake/delete_all', 'fake/big'] })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'sneaky' })).toMatchObject({ code: 'write_not_allowed' })
    // declared and allowed under write: nothing runs without confirmation
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ code: 'confirm_required', server: 'fake' })
    // declared under write, not allowed when consenting
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'remove_all' })).toMatchObject({ code: 'consent_denied' })
    expect(ran).toEqual([])
    // approval applies once and only for exactly this input
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'delete_all', input: { x: 2 } })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ code: 'confirm_required' })
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'delete_all', input: { x: 1 } })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ ok: true })
    expect(ran).toEqual(['delete_all'])
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ code: 'confirm_required' })
    expect(readLog(artifactId)[0]).toMatchObject({ tool: 'delete_all', status: 'write' })
    // a tool that is not allowed cannot be approved either
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'remove_all', input: {}, always: true })
    expect(runtimeInfo(artifactId, v())?.consent?.autoWrite).toBeUndefined()
    // "from now on without asking" without a permitting setting: counts only as a one-time approval
    expect(runtimeInfo(artifactId, v())?.autoWrite).toBe(false)
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'delete_all', input: { y: 1 }, always: true })
    expect(runtimeInfo(artifactId, v())?.consent?.autoWrite).toBeUndefined()
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { y: 1 } })).toMatchObject({ ok: true })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { y: 1 } })).toMatchObject({ code: 'confirm_required' })
    expect(ran).toEqual(['delete_all', 'delete_all'])
  })
  it('without asking: only with setting and checkbox, org policy can only make it stricter, everything in the log', async () => {
    const { HARNESS_POLICY_KEY } = await import('../src/main/sync/harness-policy')
    const { ARTIFACT_POLICY_KEY, writeLiveWriteSetting } = await import('../src/main/sync/artifact-policy')
    const repo = getRepo()
    const del = (n: number) => runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { auto: n } })
    ran.length = 0
    resetRuntimeLimits()
    try {
      // checkbox without a permitting setting is not stored
      expect(saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all'], autoWrite: true })?.consent?.autoWrite).toBeUndefined()
      expect(await del(1)).toMatchObject({ code: 'confirm_required' })
      // setting "without asking", but page without checkbox: keeps asking
      writeLiveWriteSetting(repo, 'auto')
      expect(runtimeInfo(artifactId, v())?.autoWrite).toBe(true)
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all'] })
      expect(await del(2)).toMatchObject({ code: 'confirm_required' })
      // with checkbox: runs without confirmation, only allowed tools, everything in the log
      expect(saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all'], autoWrite: true })?.consent?.autoWrite).toBe(true)
      expect(await del(3)).toMatchObject({ ok: true })
      expect(await del(4)).toMatchObject({ ok: true })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'remove_all', input: {} })).toMatchObject({ code: 'consent_denied' })
      expect(ran).toEqual(['delete_all', 'delete_all'])
      expect(readLog(artifactId)[1]).toMatchObject({ tool: 'delete_all', status: 'write' })
      // organization: "with confirmation" and "read only" make it stricter, "without asking" leaves it
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: { [projectId]: 'org1' } })
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'on', hosts: null } })
      expect(runtimeInfo(artifactId, v())?.autoWrite).toBe(false)
      expect(await del(5)).toMatchObject({ code: 'confirm_required' })
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'read', hosts: null } })
      expect(await del(5)).toMatchObject({ code: 'write_not_allowed' })
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'auto', hosts: null } })
      expect(await del(6)).toMatchObject({ ok: true })
      // own setting back to "confirm": even with org "without asking" it asks again
      writeLiveWriteSetting(repo, 'confirm')
      expect(await del(7)).toMatchObject({ code: 'confirm_required' })
      // in the confirmation dialog "from now on without asking" (if allowed) switches it on for the page
      writeLiveWriteSetting(repo, 'auto')
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all'] })
      confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'delete_all', input: { auto: 8 }, always: true })
      expect(runtimeInfo(artifactId, v())?.consent?.autoWrite).toBe(true)
      expect(await del(9)).toMatchObject({ ok: true })
    } finally {
      writeLiveWriteSetting(repo, 'confirm')
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: {} })
      repo.setSetting(ARTIFACT_POLICY_KEY, {})
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all', 'fake/big'] })
    }
  })
  it('consent applies per person', async () => {
    expect(runtimeInfo(artifactId, v())).toMatchObject({ consent: { account: 'local' } })
    setCommentAuthority(() => ({ me: 'anna', moderator: true }))
    try {
      expect(runtimeInfo(artifactId, v())).toMatchObject({ consent: null, askAgain: 'account' })
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo'] })
      expect(runtimeInfo(artifactId, v())).toMatchObject({ consent: { account: 'anna' } })
      setCommentAuthority(() => ({ me: 'bob', moderator: true }))
      expect(runtimeInfo(artifactId, v())).toMatchObject({ consent: null, askAgain: 'account' })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'b' } })).toMatchObject({ code: 'consent_required' })
    } finally {
      setCommentAuthority(null)
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all', 'fake/big'] })
    }
  })
  it('org policy "artifact connectors": off, read-only, hosts', async () => {
    const { HARNESS_POLICY_KEY } = await import('../src/main/sync/harness-policy')
    const { ARTIFACT_POLICY_KEY } = await import('../src/main/sync/artifact-policy')
    const repo = getRepo()
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all', 'fake/big'] })
    resetRuntimeLimits()
    try {
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: { [projectId]: 'org1' } })
      // without an entry (older server): read-only
      repo.setSetting(ARTIFACT_POLICY_KEY, {})
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'p' } })).toMatchObject({ ok: true })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: {} })).toMatchObject({ code: 'write_not_allowed' })
      // on: writing with confirmation
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'on', hosts: null } })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { z: 1 } })).toMatchObject({ code: 'confirm_required' })
      // hosts: the test server runs on 127.0.0.1 – not in the list
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'on', hosts: ['mcp.example.com'] } })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'p' } })).toMatchObject({ code: 'blocked' })
      // off: no connectors – the page then has no capability left (only mcp declared)
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'off', hosts: null } })
      expect(runtimeInfo(artifactId, v())).toBeNull()
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'p' } })).toMatchObject({ ok: false, code: 'no_manifest' })
    } finally {
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: {} })
      repo.setSetting(ARTIFACT_POLICY_KEY, {})
    }
  })

  it('guests and pages from read links: no capabilities', async () => {
    setCommentAuthority(() => ({ me: 'gast', moderator: false, guest: true }))
    try {
      expect(runtimeInfo(artifactId, v())).toBeNull()
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'g' } })).toMatchObject({ code: 'no_manifest' })
    } finally {
      setCommentAuthority(null)
    }
    getRepo().db.prepare("INSERT INTO hub_artifact_meta (artifact_id, source, origin_url) VALUES (?, 'link', 'https://x') ON CONFLICT(artifact_id) DO UPDATE SET source = 'link'").run(artifactId)
    expect(runtimeInfo(artifactId, v())).toBeNull()
    getRepo().db.prepare('DELETE FROM hub_artifact_meta WHERE artifact_id = ?').run(artifactId)
    expect(runtimeInfo(artifactId, v())).not.toBeNull()
  })
  it('project blocks, undeclared tools and missing connectors', async () => {
    savePermissions(projectId, { denyTools: ['mcp__fake__echo'] })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'blocked' })
    savePermissions(projectId, { denyTools: [] })
    const id = getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'fake'").get() as { id: string }
    setConnectorDisabledTools(id.id, ['echo'])
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'blocked' })
    setConnectorDisabledTools(id.id, [])
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'other' })).toMatchObject({ code: 'not_declared' })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'linear', tool: 'echo' })).toMatchObject({ code: 'not_declared' })

    const lin = publishArtifact(scope(), { title: 'Linear', html: '<html><head></head><body></body></html>' })
    const { artifact } = declareArtifactForTool(scope(), lin.id, { capabilities: { mcp: { servers: [{ server: 'linear', tools: ['issues'] }] } } })
    saveRuntimeConsent(lin.id, artifact.version, { allow: true, tools: ['linear/issues'] })
    expect(await runtimeCall(lin.id, artifact.version, { op: 'callTool', server: 'linear', tool: 'issues' })).toMatchObject({ ok: false, code: 'server_not_connected', server: 'linear' })
    // match via the host of the connector address
    const { artifact: m } = declareArtifactForTool(scope(), lin.id, { capabilities: { mcp: { servers: [{ server: 'linear', match: '127.0.0.1', tools: ['echo'] }] } } })
    saveRuntimeConsent(lin.id, m.version, { allow: true, tools: ['linear/echo'] })
    expect(await runtimeCall(lin.id, m.version, { op: 'callTool', server: 'linear', tool: 'echo', input: { text: 'm' } })).toMatchObject({ ok: true })
  })
  it('limits: response size, timeout, calls per minute', async () => {
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'big' })).toMatchObject({ code: 'too_large' })
    const deps = {
      listTools: async () => [{ name: 'echo', description: '', readOnly: true }],
      callTool: async () => {
        throw new TimeoutError()
      },
      now: () => Date.now()
    }
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } }, deps)).toMatchObject({ code: 'timeout' })
    resetRuntimeLimits()
    const quick = { ...deps, callTool: async () => ({ content: [] }) }
    for (let i = 0; i < LIMITS.callsPerMinute; i++) expect((await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } }, quick)).ok).toBe(true)
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } }, quick)).toMatchObject({ code: 'rate_limited' })
  })
  it('listTools shows only declared ones with read flag', async () => {
    const r = await runtimeCall(artifactId, v(), { op: 'listTools' })
    expect(r).toMatchObject({ ok: true, result: [{ server: 'fake', connected: true }] })
    const tools = (r as { result: { tools: { name: string; readOnly: boolean }[] }[] }).result[0].tools
    expect(tools.map((t) => [t.name, t.readOnly])).toEqual([
      ['echo', true],
      ['sneaky', false],
      ['big', true]
    ])
  })
  it('artifact_update and restore keep the manifest – and with it the consent', async () => {
    const before = runtimeInfo(artifactId, v())!.checksum
    const a = updateArtifactForTool(scope(), artifactId, { html: '<html><head></head><body>neu</body></html>' })
    expect(runtimeInfo(artifactId, a.version)?.checksum).toBe(before)
    expect(runtimeInfo(artifactId, a.version)?.consent?.allow).toBe(true)
    const r = restoreVersion(artifactId, a.version - 1)
    expect(runtimeInfo(artifactId, r.version)?.checksum).toBe(before)
    // remove: new version without capabilities
    const { artifact } = declareArtifactForTool(scope(), artifactId, { remove: true })
    expect(runtimeInfo(artifactId, artifact.version)).toBeNull()
    restoreVersion(artifactId, r.version)
  })
  it('version by someone else from the team: ask again, afterwards both apply', async () => {
    const own = v()
    expect(runtimeInfo(artifactId, own)?.consent?.allow).toBe(true)
    // like collab-local.ts: new version with carried-over manifest, note "Gemeinsam bearbeitet", author from the team
    const a = updateArtifactForTool(scope(), artifactId, { html: '<html><head></head><body>von Anna</body></html>' })
    getRepo().db.prepare("UPDATE hub_artifact_versions SET note = 'Gemeinsam bearbeitet', author = 'Anna' WHERE artifact_id = ? AND version = ?").run(artifactId, a.version)
    const info = runtimeInfo(artifactId, a.version)!
    expect(info).toMatchObject({ consent: null, askAgain: 'author', fromTeam: true, author: 'Anna' })
    expect(await runtimeCall(artifactId, a.version, { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_required' })
    saveRuntimeConsent(artifactId, a.version, { allow: true, tools: ['fake/echo', 'fake/delete_all', 'fake/big'] })
    expect(runtimeInfo(artifactId, a.version)?.consent?.allow).toBe(true)
    expect(runtimeInfo(artifactId, own)?.consent?.origins).toEqual(['local', 'team:Anna'])
    restoreVersion(artifactId, own)
    // a restored team version stays a team version (origin of the source)
    const b = updateArtifactForTool(scope(), artifactId, { html: '<html><head></head><body>von Ben</body></html>' })
    getRepo().db.prepare("UPDATE hub_artifact_versions SET note = 'Gemeinsam bearbeitet', author = 'Ben' WHERE artifact_id = ? AND version = ?").run(artifactId, b.version)
    restoreVersion(artifactId, own)
    const r = restoreVersion(artifactId, b.version)
    expect(runtimeInfo(artifactId, r.version)).toMatchObject({ consent: null, askAgain: 'author', fromTeam: true })
    restoreVersion(artifactId, own)
  })
  it('different or newly found connector: ask again', async () => {
    const lin = publishArtifact(scope(), { title: 'Neu verbunden', html: '<html><head></head><body></body></html>' })
    const { artifact } = declareArtifactForTool(scope(), lin.id, { capabilities: { mcp: { servers: [{ server: 'linear2', tools: ['echo'] }] } } })
    saveRuntimeConsent(lin.id, artifact.version, { allow: true, tools: ['linear2/echo'] })
    expect(await runtimeCall(lin.id, artifact.version, { op: 'callTool', server: 'linear2', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'server_not_connected' })
    // later a connector with this name is added: the old consent does not apply to it
    saveConnector({ name: 'linear2', transport: 'http', url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp` })
    expect(runtimeInfo(lin.id, artifact.version)).toMatchObject({ consent: null, askAgain: 'connector' })
    expect(await runtimeCall(lin.id, artifact.version, { op: 'callTool', server: 'linear2', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_required' })
    saveRuntimeConsent(lin.id, artifact.version, { allow: true, tools: ['linear2/echo'] })
    expect(await runtimeCall(lin.id, artifact.version, { op: 'callTool', server: 'linear2', tool: 'echo', input: { text: 'b' } })).toMatchObject({ ok: true })
  })
  it('listTools counts towards the call limit', async () => {
    resetRuntimeLimits()
    const deps = { listTools: async () => [], callTool: async () => ({ content: [] }), now: () => Date.now() }
    for (let i = 0; i < LIMITS.callsPerMinute; i++) expect((await runtimeCall(artifactId, v(), { op: 'listTools' }, deps)).ok).toBe(true)
    expect(await runtimeCall(artifactId, v(), { op: 'listTools' }, deps)).toMatchObject({ code: 'rate_limited' })
    resetRuntimeLimits()
  })
  it('revocation: ask again, stored answers gone', async () => {
    revokeRuntimeConsent(artifactId)
    expect(runtimeInfo(artifactId, v())?.consent).toBeNull()
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'hallo' }, cache: 'only' })).toMatchObject({ code: 'consent_required' })
    expect(existsSync(join(getCtx().dataDir, 'runtime', 'cache', `${artifactId}.json`))).toBe(false)
  })
})

describe('End to end: page → UI → broker → connector', () => {
  /** Runs the real runtime script in a simulated window; "parent" plays the UI. */
  function page(onRequest: (body: unknown) => Promise<unknown>, capabilities: string[] = ['mcp']) {
    const opened: MessagePort[] = []
    const win: Record<string, unknown> = {
      parent: {
        postMessage(msg: { __ls?: number; type?: string }, _origin: string, transfer?: MessagePort[]) {
          const port = transfer?.[0]
          if (!port || msg.__ls !== 1 || msg.type !== 'runtime') return
          opened.push(port)
          port.postMessage({ type: 'hello', capabilities })
          port.onmessage = async (ev: MessageEvent) => {
            const m = ev.data as { type: string; id: number; body: unknown }
            if (m.type === 'request') port.postMessage({ type: 'reply', id: m.id, reply: await onRequest(m.body) })
          }
        }
      }
    }
    new Function('window', 'MessageChannel', RUNTIME_SCRIPT)(win, MessageChannel)
    return { win: win as { alraune: { use: (n: string) => Promise<any> }; claude: { use: (n: string) => Promise<any> } }, close: () => opened.forEach((p) => p.close()) }
  }

  it('use("mcp") → callTool returns the connector response', async () => {
    saveRuntimeConsent(artifactId, current().version, { allow: true, tools: ['fake/echo'] })
    const { win, close } = page((body) => runtimeCall(artifactId, current().version, body))
    try {
      const mcp = await win.alraune.use('mcp')
      expect(mcp).not.toBeNull()
      expect(Object.isFrozen(mcp)).toBe(true)
      expect(await win.alraune.use('storage')).toBeNull()
      expect(win.claude).toBe(win.alraune)
      const res = await mcp.callTool('fake', 'echo', { text: 'seite' })
      expect(res.structuredContent).toEqual({ text: 'seite' })
      await expect(mcp.callTool('fake', 'delete_all', {})).rejects.toMatchObject({ code: 'consent_denied' })
      // watchTool: first the stored state, then fresh
      const seen: { stale: boolean }[] = []
      await new Promise<void>((resolve) => {
        const stop = mcp.watchTool('fake', 'echo', { text: 'seite' }, (_r: unknown, meta: { stale: boolean }) => {
          seen.push(meta)
          if (!meta.stale) {
            stop()
            resolve()
          }
        })
      })
      expect(seen[0].stale).toBe(true)
      expect(seen.at(-1)!.stale).toBe(false)
    } finally {
      close()
    }
  })
  it('without capabilities or without an answer use() returns null', async () => {
    const { win, close } = page(async () => ({}), [])
    expect(await win.alraune.use('mcp')).toBeNull()
    close()
    const silent: Record<string, unknown> = { parent: { postMessage: () => undefined } }
    vi.useFakeTimers()
    try {
      new Function('window', 'MessageChannel', RUNTIME_SCRIPT)(silent, MessageChannel)
      const p = (silent.alraune as { use: (n: string) => Promise<unknown> }).use('mcp')
      await vi.advanceTimersByTimeAsync(4500)
      expect(await p).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
