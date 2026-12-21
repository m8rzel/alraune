// Live-Artefakte (Stufe 1): Manifest, Vermittler, Einsetzen des Laufzeit-Skripts, Navigationssperre, artifact_declare und
// Ende zu Ende mit einem echten MCP-Server über HTTP: Seite (Laufzeit-Skript) → Oberfläche (nachgestellt) → Vermittler →
// Connector → Antwort.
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
  it('nimmt ein gültiges Manifest und normalisiert es', () => {
    const m = validateManifest({ runtime: 1, capabilities: caps(['echo'], { match: '*.example.com', write: ['delete_all'] }) })
    expect(m.capabilities.mcp?.servers[0]).toEqual({ server: 'fake', match: '*.example.com', tools: ['echo'], write: ['delete_all'] })
    expect(manifestChecksum(m)).toHaveLength(32)
  })
  it('lehnt unbekannte Angaben, falsche Namen und Widersprüche ab', () => {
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
  it('liegt nur in einem eigenen Versionsordner', () => {
    expect(manifestPathFor('/d/artifacts/p/a/v3/index.html')).toBe('/d/artifacts/p/a/v3/alraune.json')
    expect(manifestPathFor('/d/artifacts/p/a/index.html')).toBeNull()
  })
})

describe('Laufzeit-Skript und Navigation', () => {
  it('setzt das Skript vor die Skripte der Seite', () => {
    const out = withRuntime('<!doctype html><html><head><script>own()</script></head><body></body></html>')
    expect(out.indexOf('data-ls-runtime')).toBeLessThan(out.indexOf('own()'))
    expect(withRuntime('<p>x</p>').startsWith('<script')).toBe(true)
  })
  it('sperrt Navigation einer Live-Seite nach außen, auf ein anderes Artefakt und eine andere Version', () => {
    const from = 'leitstand-artifact://art_a/?v=2'
    expect(blockRuntimeNavigation(from, 'https://evil.example/?d=geheim', true)).toBe(true)
    expect(blockRuntimeNavigation(from, 'leitstand-artifact://art_b/', true)).toBe(true)
    expect(blockRuntimeNavigation(from, 'leitstand-artifact://art_a/@v1/', true)).toBe(true)
    expect(blockRuntimeNavigation(from, 'leitstand-artifact://art_a/seite2.html', true)).toBe(false)
    expect(blockRuntimeNavigation(from, 'kaputt', true)).toBe(true)
    // ohne Manifest bleibt alles wie bisher
    expect(blockRuntimeNavigation(from, 'https://example.com/', false)).toBe(false)
  })
})

// ---------- mit Datenbank, Connector und echtem MCP-Server ----------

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
  it('heißt so in der Werkzeugliste', () => {
    expect(MCP_TOOL_NAMES.artifactDeclare).toBe('artifact_declare')
  })
  it('legt eine neue Version mit Manifest an, die Seite bekommt das Skript nur dann', () => {
    expect(urlHasRuntimeManifest(`leitstand-artifact://${artifactId}/`)).toBe(false)
    const before = current().version
    const { artifact } = declareArtifactForTool(scope(), artifactId, { capabilities: caps(['echo', 'sneaky', 'big'], { write: ['delete_all', 'remove_all'] }) })
    expect(artifact.version).toBe(before + 1)
    const file = join(getCtx().dataDir, 'artifacts', artifact.path)
    expect(existsSync(join(dirname(file), 'alraune.json'))).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('<ul id="l">')
    expect(urlHasRuntimeManifest(`leitstand-artifact://${artifactId}/`)).toBe(true)
    // ältere Version ohne Manifest bleibt ohne
    expect(urlHasRuntimeManifest(`leitstand-artifact://${artifactId}/@v${before}/`)).toBe(false)
  })
  it('prüft streng und nur für eigene HTML-Artefakte', () => {
    expect(() => declareArtifactForTool(scope(), artifactId, { capabilities: { mcp: { servers: [{ server: 'fake', tools: ['x'], url: 'https://evil' }] } } })).toThrow(ToolError)
    const other = getRepo().createProject({ name: 'Anderes', path: '/tmp' }).id
    expect(() => declareArtifactForTool({ projectId: other, threadId: null }, artifactId, { capabilities: caps(['echo']) })).toThrow(/does not exist in this project/)
    const md = publishArtifact(scope(), { title: 'Notiz', markdown: '# x' })
    expect(() => declareArtifactForTool(scope(), md.id, { capabilities: caps(['echo']) })).toThrow(/is not an HTML page/)
  })
})

describe('Vermittler', () => {
  const v = () => current().version
  it('ohne Manifest oder mit kaputter Anfrage: verständlicher Fehler', async () => {
    expect(await runtimeCall(artifactId, 1, { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ ok: false, code: 'no_manifest' })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: [1] })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(cleanRequest({ op: 'callTool', server: 'fake', tool: 'echo', input: { x: 'y'.repeat(LIMITS.maxInputBytes) } })).toBeNull()
    expect(cleanRequest({ op: 'fetch', url: 'https://evil' })).toBeNull()
  })
  it('fragt zuerst nach Zustimmung, ruft vorher nichts auf', async () => {
    ran.length = 0
    const r = await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })
    expect(r).toMatchObject({ ok: false, code: 'consent_required' })
    expect(runtimeInfo(artifactId, v())).toMatchObject({ consent: null, servers: [{ server: 'fake', connector: 'fake', write: ['delete_all', 'remove_all'] }] })
    expect(ran).toEqual([])
  })
  it('Ablehnen und abgewählte Werkzeuge gelten', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: false, tools: [] })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_denied' })
    // nicht erklärte Werkzeuge lassen sich nicht erlauben
    const info = saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/delete_all', 'fake/big', 'fake/geheim'] })
    expect(info?.consent?.tools).toEqual(['fake/delete_all', 'fake/big'])
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_denied' })
  })
  it('liest mit Zustimmung über den echten Connector, speichert verschlüsselt und protokolliert', async () => {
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
  it('schreibende Werkzeuge: nur erlaubt, jeder Aufruf bestätigt, „immer“ nur ausdrücklich', async () => {
    ran.length = 0
    // im Manifest unter tools, aber ohne readOnlyHint: abgelehnt (gehört unter write)
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/sneaky', 'fake/delete_all', 'fake/big'] })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'sneaky' })).toMatchObject({ code: 'write_not_allowed' })
    // unter write erklärt und erlaubt: ohne Bestätigung läuft nichts
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ code: 'confirm_required', server: 'fake' })
    // unter write erklärt, beim Zustimmen nicht erlaubt
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'remove_all' })).toMatchObject({ code: 'consent_denied' })
    expect(ran).toEqual([])
    // Freigabe gilt einmal und nur für genau diese Eingabe
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'delete_all', input: { x: 2 } })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ code: 'confirm_required' })
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'delete_all', input: { x: 1 } })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ ok: true })
    expect(ran).toEqual(['delete_all'])
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { x: 1 } })).toMatchObject({ code: 'confirm_required' })
    expect(readLog(artifactId)[0]).toMatchObject({ tool: 'delete_all', status: 'write' })
    // nicht erlaubtes Werkzeug lässt sich auch nicht freigeben
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'remove_all', input: {}, always: true })
    expect(runtimeInfo(artifactId, v())?.consent?.autoWrite).toBeUndefined()
    // „künftig ohne Nachfrage“ ohne erlaubende Einstellung: zählt nur als einmalige Freigabe
    expect(runtimeInfo(artifactId, v())?.autoWrite).toBe(false)
    confirmRuntimeWrite(artifactId, v(), { server: 'fake', tool: 'delete_all', input: { y: 1 }, always: true })
    expect(runtimeInfo(artifactId, v())?.consent?.autoWrite).toBeUndefined()
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { y: 1 } })).toMatchObject({ ok: true })
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { y: 1 } })).toMatchObject({ code: 'confirm_required' })
    expect(ran).toEqual(['delete_all', 'delete_all'])
  })
  it('ohne Nachfrage: nur mit Einstellung und Häkchen, Org-Richtlinie kann es nur strenger machen, alles im Protokoll', async () => {
    const { HARNESS_POLICY_KEY } = await import('../src/main/sync/harness-policy')
    const { ARTIFACT_POLICY_KEY, writeLiveWriteSetting } = await import('../src/main/sync/artifact-policy')
    const repo = getRepo()
    const del = (n: number) => runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { auto: n } })
    ran.length = 0
    resetRuntimeLimits()
    try {
      // Häkchen ohne erlaubende Einstellung wird nicht gespeichert
      expect(saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all'], autoWrite: true })?.consent?.autoWrite).toBeUndefined()
      expect(await del(1)).toMatchObject({ code: 'confirm_required' })
      // Einstellung „ohne Nachfrage“, aber Seite ohne Häkchen: fragt weiter
      writeLiveWriteSetting(repo, 'auto')
      expect(runtimeInfo(artifactId, v())?.autoWrite).toBe(true)
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all'] })
      expect(await del(2)).toMatchObject({ code: 'confirm_required' })
      // mit Häkchen: läuft ohne Bestätigung, nur erlaubte Werkzeuge, alles im Protokoll
      expect(saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all'], autoWrite: true })?.consent?.autoWrite).toBe(true)
      expect(await del(3)).toMatchObject({ ok: true })
      expect(await del(4)).toMatchObject({ ok: true })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'remove_all', input: {} })).toMatchObject({ code: 'consent_denied' })
      expect(ran).toEqual(['delete_all', 'delete_all'])
      expect(readLog(artifactId)[1]).toMatchObject({ tool: 'delete_all', status: 'write' })
      // Organisation: „mit Bestätigung“ und „nur lesen“ machen es strenger, „ohne Nachfrage“ lässt es
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: { [projectId]: 'org1' } })
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'on', hosts: null } })
      expect(runtimeInfo(artifactId, v())?.autoWrite).toBe(false)
      expect(await del(5)).toMatchObject({ code: 'confirm_required' })
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'read', hosts: null } })
      expect(await del(5)).toMatchObject({ code: 'write_not_allowed' })
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'auto', hosts: null } })
      expect(await del(6)).toMatchObject({ ok: true })
      // eigene Einstellung zurück auf „bestätigen“: auch mit Org „ohne Nachfrage“ wird wieder gefragt
      writeLiveWriteSetting(repo, 'confirm')
      expect(await del(7)).toMatchObject({ code: 'confirm_required' })
      // im Bestätigungsdialog „künftig ohne Nachfrage“ (wenn erlaubt) schaltet es für die Seite ein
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
  it('Zustimmung gilt je Person', async () => {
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
  it('Org-Richtlinie „Artefakt-Connectors“: aus, nur lesend, Hosts', async () => {
    const { HARNESS_POLICY_KEY } = await import('../src/main/sync/harness-policy')
    const { ARTIFACT_POLICY_KEY } = await import('../src/main/sync/artifact-policy')
    const repo = getRepo()
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: ['fake/echo', 'fake/delete_all', 'fake/big'] })
    resetRuntimeLimits()
    try {
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: { [projectId]: 'org1' } })
      // ohne Eintrag (älterer Server): nur lesend
      repo.setSetting(ARTIFACT_POLICY_KEY, {})
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'p' } })).toMatchObject({ ok: true })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: {} })).toMatchObject({ code: 'write_not_allowed' })
      // an: schreibend mit Bestätigung
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'on', hosts: null } })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'delete_all', input: { z: 1 } })).toMatchObject({ code: 'confirm_required' })
      // Hosts: der Testserver läuft auf 127.0.0.1 – nicht in der Liste
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'on', hosts: ['mcp.example.com'] } })
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'p' } })).toMatchObject({ code: 'blocked' })
      // aus: keine Connectors – die Seite hat dann keine Fähigkeit mehr (nur mcp erklärt)
      repo.setSetting(ARTIFACT_POLICY_KEY, { org1: { mode: 'off', hosts: null } })
      expect(runtimeInfo(artifactId, v())).toBeNull()
      expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'p' } })).toMatchObject({ ok: false, code: 'no_manifest' })
    } finally {
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: {} })
      repo.setSetting(ARTIFACT_POLICY_KEY, {})
    }
  })

  it('Gäste und Seiten aus Lese-Links: keine Fähigkeiten', async () => {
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
  it('Projekt-Sperren, nicht erklärte Werkzeuge und fehlende Connectors', async () => {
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
    // match über den Host der Connector-Adresse
    const { artifact: m } = declareArtifactForTool(scope(), lin.id, { capabilities: { mcp: { servers: [{ server: 'linear', match: '127.0.0.1', tools: ['echo'] }] } } })
    saveRuntimeConsent(lin.id, m.version, { allow: true, tools: ['linear/echo'] })
    expect(await runtimeCall(lin.id, m.version, { op: 'callTool', server: 'linear', tool: 'echo', input: { text: 'm' } })).toMatchObject({ ok: true })
  })
  it('Grenzen: Antwortgröße, Zeitlimit, Aufrufe pro Minute', async () => {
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
  it('listTools zeigt nur Erklärtes mit Lese-Kennzeichen', async () => {
    const r = await runtimeCall(artifactId, v(), { op: 'listTools' })
    expect(r).toMatchObject({ ok: true, result: [{ server: 'fake', connected: true }] })
    const tools = (r as { result: { tools: { name: string; readOnly: boolean }[] }[] }).result[0].tools
    expect(tools.map((t) => [t.name, t.readOnly])).toEqual([
      ['echo', true],
      ['sneaky', false],
      ['big', true]
    ])
  })
  it('artifact_update und Wiederherstellen behalten das Manifest – und damit die Zustimmung', async () => {
    const before = runtimeInfo(artifactId, v())!.checksum
    const a = updateArtifactForTool(scope(), artifactId, { html: '<html><head></head><body>neu</body></html>' })
    expect(runtimeInfo(artifactId, a.version)?.checksum).toBe(before)
    expect(runtimeInfo(artifactId, a.version)?.consent?.allow).toBe(true)
    const r = restoreVersion(artifactId, a.version - 1)
    expect(runtimeInfo(artifactId, r.version)?.checksum).toBe(before)
    // remove: neue Version ohne Fähigkeiten
    const { artifact } = declareArtifactForTool(scope(), artifactId, { remove: true })
    expect(runtimeInfo(artifactId, artifact.version)).toBeNull()
    restoreVersion(artifactId, r.version)
  })
  it('Fassung von jemand anderem aus dem Team: neu fragen, danach gelten beide', async () => {
    const own = v()
    expect(runtimeInfo(artifactId, own)?.consent?.allow).toBe(true)
    // wie collab-local.ts: neue Version mit mitgenommenem Manifest, Notiz „Gemeinsam bearbeitet“, Autor aus dem Team
    const a = updateArtifactForTool(scope(), artifactId, { html: '<html><head></head><body>von Anna</body></html>' })
    getRepo().db.prepare("UPDATE hub_artifact_versions SET note = 'Gemeinsam bearbeitet', author = 'Anna' WHERE artifact_id = ? AND version = ?").run(artifactId, a.version)
    const info = runtimeInfo(artifactId, a.version)!
    expect(info).toMatchObject({ consent: null, askAgain: 'author', fromTeam: true, author: 'Anna' })
    expect(await runtimeCall(artifactId, a.version, { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_required' })
    saveRuntimeConsent(artifactId, a.version, { allow: true, tools: ['fake/echo', 'fake/delete_all', 'fake/big'] })
    expect(runtimeInfo(artifactId, a.version)?.consent?.allow).toBe(true)
    expect(runtimeInfo(artifactId, own)?.consent?.origins).toEqual(['local', 'team:Anna'])
    restoreVersion(artifactId, own)
    // Wiederhergestellte Team-Fassung bleibt eine Team-Fassung (Herkunft der Quelle)
    const b = updateArtifactForTool(scope(), artifactId, { html: '<html><head></head><body>von Ben</body></html>' })
    getRepo().db.prepare("UPDATE hub_artifact_versions SET note = 'Gemeinsam bearbeitet', author = 'Ben' WHERE artifact_id = ? AND version = ?").run(artifactId, b.version)
    restoreVersion(artifactId, own)
    const r = restoreVersion(artifactId, b.version)
    expect(runtimeInfo(artifactId, r.version)).toMatchObject({ consent: null, askAgain: 'author', fromTeam: true })
    restoreVersion(artifactId, own)
  })
  it('anderer oder neu gefundener Connector: neu fragen', async () => {
    const lin = publishArtifact(scope(), { title: 'Neu verbunden', html: '<html><head></head><body></body></html>' })
    const { artifact } = declareArtifactForTool(scope(), lin.id, { capabilities: { mcp: { servers: [{ server: 'linear2', tools: ['echo'] }] } } })
    saveRuntimeConsent(lin.id, artifact.version, { allow: true, tools: ['linear2/echo'] })
    expect(await runtimeCall(lin.id, artifact.version, { op: 'callTool', server: 'linear2', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'server_not_connected' })
    // später kommt ein Connector mit diesem Namen dazu: die alte Zustimmung gilt nicht für ihn
    saveConnector({ name: 'linear2', transport: 'http', url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp` })
    expect(runtimeInfo(lin.id, artifact.version)).toMatchObject({ consent: null, askAgain: 'connector' })
    expect(await runtimeCall(lin.id, artifact.version, { op: 'callTool', server: 'linear2', tool: 'echo', input: { text: 'a' } })).toMatchObject({ code: 'consent_required' })
    saveRuntimeConsent(lin.id, artifact.version, { allow: true, tools: ['linear2/echo'] })
    expect(await runtimeCall(lin.id, artifact.version, { op: 'callTool', server: 'linear2', tool: 'echo', input: { text: 'b' } })).toMatchObject({ ok: true })
  })
  it('listTools zählt zum Aufruflimit', async () => {
    resetRuntimeLimits()
    const deps = { listTools: async () => [], callTool: async () => ({ content: [] }), now: () => Date.now() }
    for (let i = 0; i < LIMITS.callsPerMinute; i++) expect((await runtimeCall(artifactId, v(), { op: 'listTools' }, deps)).ok).toBe(true)
    expect(await runtimeCall(artifactId, v(), { op: 'listTools' }, deps)).toMatchObject({ code: 'rate_limited' })
    resetRuntimeLimits()
  })
  it('Widerruf: wieder fragen, gespeicherte Antworten weg', async () => {
    revokeRuntimeConsent(artifactId)
    expect(runtimeInfo(artifactId, v())?.consent).toBeNull()
    expect(await runtimeCall(artifactId, v(), { op: 'callTool', server: 'fake', tool: 'echo', input: { text: 'hallo' }, cache: 'only' })).toMatchObject({ code: 'consent_required' })
    expect(existsSync(join(getCtx().dataDir, 'runtime', 'cache', `${artifactId}.json`))).toBe(false)
  })
})

describe('Ende zu Ende: Seite → Oberfläche → Vermittler → Connector', () => {
  /** Lässt das echte Laufzeit-Skript in einem nachgestellten Fenster laufen; „parent“ spielt die Oberfläche. */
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

  it('use("mcp") → callTool liefert die Antwort des Connectors', async () => {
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
      // watchTool: erst gespeicherter Stand, dann frisch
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
  it('ohne Fähigkeiten oder ohne Antwort liefert use() null', async () => {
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
