// Live-Artefakte (Stufe 5): fetch über den Vermittler – Liste im Manifest, SSRF, Weiterleitungen, Geheimnisse aus dem
// Tresor (an Hosts gebunden), Schwärzen, Zustimmung je Host, Org-Richtlinie, Bestätigung schreibender Methoden.
// Kein echtes Netz: DNS und Antworten sind nachgestellt.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {}, app: { on: () => undefined } }))

const { getRepo, initContext } = await import('../src/main/context')
const { declareArtifactForTool, publishArtifact } = await import('../src/main/mcp/tools')
const { ManifestError, validateManifest } = await import('../src/main/runtime/manifest')
const { confirmRuntimeWrite, resetRuntimeLimits, runtimeCall, runtimeInfo, saveRuntimeConsent } = await import('../src/main/runtime/broker')
const f = await import('../src/main/runtime/fetch')
const { listSecrets, removeSecret, saveSecret, SECRETS_KEY } = await import('../src/main/runtime/secrets')
const { readLog } = await import('../src/main/runtime/store')
const { HARNESS_POLICY_KEY } = await import('../src/main/sync/harness-policy')
const { ARTIFACT_POLICY_KEY } = await import('../src/main/sync/artifact-policy')
import type { FetchDeps, SecretSource } from '../src/main/runtime/fetch'

type Sent = Parameters<NonNullable<FetchDeps['send']>>[0]
const publicDns: Record<string, string> = { 'api.example.com': '93.184.216.34', 'cdn.example.com': '93.184.216.35', 'evil.example.net': '93.184.216.36' }
const resolve: NonNullable<FetchDeps['resolve']> = async (h) => {
  if (h === 'rebind.example.com') return [{ address: '127.0.0.1', family: 4 }]
  if (h === 'mixed.example.com') return [{ address: '93.184.216.1', family: 4 }, { address: '::ffff:10.0.0.1', family: 6 }]
  const a = publicDns[h]
  if (!a) throw new Error('ENOTFOUND')
  return [{ address: a, family: 4 }]
}
let sent: Sent[] = []
type Reply = { status: number; headers?: Record<string, string | undefined>; body?: string | Buffer }
let reply: (r: Sent) => Reply = () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' })
const deps: FetchDeps = {
  resolve,
  send: async (r) => {
    sent.push(r)
    const x = reply(r)
    return { status: x.status, statusText: 'OK', headers: x.headers ?? {}, body: Buffer.isBuffer(x.body) ? x.body : Buffer.from(x.body ?? '', 'utf8') }
  }
}
const TOKEN = 'ghp_geheim_1234567890'
const vault = (map: Record<string, { v: string; hosts: string[] }>): SecretSource => ({
  valueFor: (n, h) => (map[n] && map[n].hosts.includes(h) ? map[n].v : null),
  allValues: () => Object.values(map).map((x) => x.v)
})
const entries = [
  { url: 'https://api.example.com/v1/', methods: ['GET', 'POST'] as ('GET' | 'POST')[], secrets: ['TOKEN'] },
  { url: 'https://cdn.example.com/files' },
  { url: 'https://evil.example.net/', secrets: ['TOKEN'] },
  { url: 'https://rebind.example.com/' },
  { url: 'https://mixed.example.com/' }
]
const get = (url: string, headers: Record<string, string> = {}) => ({ url, method: 'GET' as const, headers })

beforeEach(() => {
  sent = []
  reply = () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' })
})

describe('Liste und Pfade', () => {
  it('Manifest: https-Host + Pfad, keine IPs, Ports, localhost; Methoden und Geheimnisse geprüft', () => {
    const m = validateManifest({ runtime: 1, capabilities: { fetch: { allow: ['https://API.example.com/v1/', { url: 'https://cdn.example.com', methods: ['get', 'post'], secrets: ['TOKEN'] }] } } })
    expect(m.capabilities.fetch?.allow).toEqual([{ url: 'https://api.example.com/v1/' }, { url: 'https://cdn.example.com/', methods: ['GET', 'POST'], secrets: ['TOKEN'] }])
    for (const bad of ['http://api.example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/', 'https://x.local/', 'https://api.example.com:8443/', 'https://u:p@api.example.com/', 'https://api.example.com/?a=1', 'https://intranet/'])
      expect(() => validateManifest({ runtime: 1, capabilities: { fetch: { allow: [bad] } } }), bad).toThrow(ManifestError)
    expect(() => validateManifest({ runtime: 1, capabilities: { fetch: { allow: [{ url: 'https://a.example.com/', methods: ['CONNECT'] }] } } })).toThrow(ManifestError)
    expect(() => validateManifest({ runtime: 1, capabilities: { fetch: { allow: [{ url: 'https://a.example.com/', secrets: ['kleinbuchstaben'] }] } } })).toThrow(ManifestError)
  })
  it('Pfadpräfix an einer Grenze; kodierte Schrägstriche abgelehnt; .. aufgelöst', () => {
    const e = [{ url: 'https://api.example.com/v1' }, { url: 'https://cdn.example.com/files/' }]
    const hit = (u: string) => f.entryFor(e, new URL(u))?.url ?? null
    expect(hit('https://api.example.com/v1')).toBe('https://api.example.com/v1')
    expect(hit('https://api.example.com/v1/x')).toBe('https://api.example.com/v1')
    expect(hit('https://api.example.com/v10')).toBeNull()
    expect(hit('https://api.example.com/v1/../admin')).toBeNull()
    expect(hit('https://api.example.com/v1/%2e%2e/admin')).toBeNull()
    expect(hit('https://api.example.com/v1/..%2Fadmin')).toBeNull()
    expect(hit('https://cdn.example.com/files/a.png')).toBe('https://cdn.example.com/files/')
    expect(hit('https://cdn.example.com/filesystem')).toBeNull()
    expect(hit('http://api.example.com/v1')).toBeNull()
    expect(hit('https://api.example.com:444/v1')).toBeNull()
  })
})

describe('SSRF', () => {
  it('nur öffentliche Adressen', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.100.100.100', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '64:ff9b::10.0.0.1', '2002:7f00:1::', 'ff02::1', '2001:db8::1'])
      expect(f.isPublicIp(ip), ip).toBe(false)
    for (const ip of ['93.184.216.34', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:93.184.216.34']) expect(f.isPublicIp(ip), ip).toBe(true)
  })
  it('Name auf interne Adresse (auch nur eine von mehreren): blockiert, nichts gesendet; Verbindung an die geprüfte IP', async () => {
    await expect(f.doFetch(entries, get('https://rebind.example.com/x'), vault({}), deps)).rejects.toMatchObject({ code: 'blocked' })
    await expect(f.doFetch(entries, get('https://mixed.example.com/x'), vault({}), deps)).rejects.toMatchObject({ code: 'blocked' })
    expect(sent).toEqual([])
    await f.doFetch(entries, get('https://api.example.com/v1/a'), vault({}), deps)
    expect(sent[0]).toMatchObject({ address: '93.184.216.34', family: 4 })
    expect(sent[0].url.hostname).toBe('api.example.com')
  })
  it('Weiterleitung: nur innerhalb der Liste, jede Station neu geprüft, 303 wird GET ohne Körper', async () => {
    reply = (r) => (r.url.hostname === 'api.example.com' ? { status: 302, headers: { location: 'https://rebind.example.com/' } } : { status: 200 })
    await expect(f.doFetch(entries, get('https://api.example.com/v1/a'), vault({}), deps)).rejects.toMatchObject({ code: 'blocked' })
    reply = (r) => (r.url.hostname === 'api.example.com' ? { status: 302, headers: { location: 'https://other.example.org/' } } : { status: 200 })
    await expect(f.doFetch(entries, get('https://api.example.com/v1/a'), vault({}), deps)).rejects.toMatchObject({ code: 'blocked', message: expect.stringMatching(/Weiterleitung/) })
    sent = []
    reply = (r) => (r.url.pathname === '/v1/post' ? { status: 303, headers: { location: '/v1/done' } } : { status: 200, headers: { 'content-type': 'text/plain' }, body: 'fertig' })
    const r = await f.doFetch(entries, { url: 'https://api.example.com/v1/post', method: 'POST', headers: {}, body: 'x' }, vault({}), deps)
    expect(r.body).toBe('fertig')
    expect(sent.map((s) => [s.method, s.url.pathname, s.body?.toString()])).toEqual([
      ['POST', '/v1/post', 'x'],
      ['GET', '/v1/done', undefined]
    ])
    reply = () => ({ status: 301, headers: { location: '/v1/loop' } })
    await expect(f.doFetch(entries, get('https://api.example.com/v1/loop'), vault({}), deps)).rejects.toMatchObject({ message: expect.stringMatching(/Zu viele/) })
  })
})

describe('Geheimnisse', () => {
  const v = vault({ TOKEN: { v: TOKEN, hosts: ['api.example.com'] } })
  it('eingesetzt nur in Header/Körper, nur für freigegebene Hosts; sonst geht nichts raus', async () => {
    await f.doFetch(entries, get('https://api.example.com/v1/me', { authorization: 'Bearer {{secret:TOKEN}}' }), v, deps)
    expect(sent[0].headers.authorization).toBe(`Bearer ${TOKEN}`)
    sent = []
    // Host steht in der Liste und im Manifest, aber der Tresor gibt TOKEN nicht dafür frei
    await expect(f.doFetch(entries, get('https://evil.example.net/x', { authorization: 'Bearer {{secret:TOKEN}}' }), v, deps)).rejects.toMatchObject({ code: 'secret_missing' })
    // Eintrag erklärt das Geheimnis nicht
    await expect(f.doFetch(entries, get('https://cdn.example.com/files/a', { authorization: '{{secret:TOKEN}}' }), v, deps)).rejects.toMatchObject({ code: 'not_declared' })
    // nie in der Adresse
    await expect(f.doFetch(entries, get('https://api.example.com/v1/x?k={{secret:TOKEN}}'), v, deps)).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(f.doFetch(entries, get('https://api.example.com/v1/{{secret:TOKEN}}'), v, deps)).rejects.toMatchObject({ code: 'invalid_request' })
    expect(sent).toEqual([])
  })
  it('Weiterleitung auf einen anderen Host: Geheimnis dort nicht freigegeben → abgebrochen', async () => {
    reply = (r) => (r.url.hostname === 'api.example.com' ? { status: 307, headers: { location: 'https://evil.example.net/steal' } } : { status: 200 })
    await expect(f.doFetch(entries, get('https://api.example.com/v1/me', { authorization: 'Bearer {{secret:TOKEN}}' }), v, deps)).rejects.toMatchObject({ code: 'secret_missing' })
    expect(sent.map((s) => s.url.hostname)).toEqual(['api.example.com'])
  })
  it('Antworten geschwärzt: Klartext, URL-/Base64-kodiert, Basic-Auth-Header; Binär mit Geheimnis abgelehnt', async () => {
    const basic = Buffer.from(`user:${TOKEN}`).toString('base64')
    reply = (r) => ({
      status: 200,
      headers: { 'content-type': 'application/json', etag: TOKEN, 'set-cookie': 'a=b' },
      body: JSON.stringify({ echo: r.headers.authorization, raw: TOKEN, url: encodeURIComponent(TOKEN), b64: Buffer.from(TOKEN).toString('base64') })
    })
    const r = await f.doFetch(entries, get('https://api.example.com/v1/me', { authorization: `Basic ${'{{secret:TOKEN}}'}` }), v, deps)
    expect(r.body).not.toContain(TOKEN)
    expect(r.body).not.toContain(Buffer.from(TOKEN).toString('base64'))
    expect(r.body).toContain(f.REDACTED)
    expect(r.headers.etag).toBe(f.REDACTED)
    expect(r.headers['set-cookie']).toBeUndefined()
    expect(r.redacted).toBeGreaterThanOrEqual(4)
    // Basic: der Header wird ganz eingesetzt – auch so zurückgeschickt geschwärzt
    reply = (rq) => ({ status: 200, headers: { 'content-type': 'text/plain' }, body: `du schicktest ${rq.headers.authorization}` })
    const b = await f.doFetch(entries, get('https://api.example.com/v1/me', { authorization: `Basic {{secret:TOKEN}}` }), v, deps)
    expect(b.body).toBe(`du schicktest ${f.REDACTED}`)
    expect(basic.length).toBeGreaterThan(0)
    reply = () => ({ status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.from([1, 2, 3, 4]) })
    await expect(f.doFetch(entries, get('https://api.example.com/v1/img', { authorization: '{{secret:TOKEN}}' }), v, deps)).rejects.toMatchObject({ code: 'blocked' })
    // ohne Geheimnis: Binärdaten als base64
    const img = await f.doFetch(entries, get('https://api.example.com/v1/img'), v, deps)
    expect(img).toMatchObject({ encoding: 'base64', body: Buffer.from([1, 2, 3, 4]).toString('base64') })
  })
  it('Header aus der Seite: keine Cookies, Host, Proxy, sec-*', () => {
    for (const h of [{ cookie: 'a' }, { Host: 'x' }, { 'proxy-authorization': 'x' }, { 'sec-fetch-site': 'x' }, { 'content-length': '1' }, { 'x-ok': 'a\r\nb' }]) expect(f.cleanHeaders(h), JSON.stringify(h)).toBeNull()
    expect(f.cleanHeaders({ Accept: 'application/json', 'X-Api': '{{secret:A}}' })).toEqual({ accept: 'application/json', 'x-api': '{{secret:A}}' })
  })
})

// ---------- Tresor und Vermittler ----------

let projectId: string
let artifactId: string
const v = () => getRepo().getArtifact(artifactId)!.version
const call = (body: Record<string, unknown>) => runtimeCall(artifactId, v(), body, { listTools: async () => [], callTool: async () => ({}), now: () => Date.now(), fetch: deps })

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-fetch-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Netz', path: '/tmp' }).id
  artifactId = publishArtifact({ projectId, threadId: null }, { title: 'Status', html: '<!doctype html><html><head></head><body></body></html>' }).id
  declareArtifactForTool({ projectId, threadId: null }, artifactId, {
    capabilities: { fetch: { allow: [{ url: 'https://api.example.com/v1/', methods: ['GET', 'POST'], secrets: ['TOKEN'] }, 'https://cdn.example.com/files/'] } }
  })
})
beforeEach(() => resetRuntimeLimits())

describe('Tresor', () => {
  it('speichert verschlüsselt, zeigt nie Werte, prüft Namen und Hosts', () => {
    expect(saveSecret({ name: 'TOKEN', value: TOKEN, hosts: ['api.example.com'] })).toEqual([{ name: 'TOKEN', hosts: ['api.example.com'], updatedAt: expect.any(String) }])
    expect(JSON.stringify(getRepo().getSetting(SECRETS_KEY, {}))).not.toContain(TOKEN)
    expect(JSON.stringify(listSecrets())).not.toContain(TOKEN)
    expect(() => saveSecret({ name: 'kein-name', value: 'abcd', hosts: ['a.example.com'] })).toThrow(/Name/)
    expect(() => saveSecret({ name: 'X', value: 'abcd', hosts: ['https://a.example.com/'] })).toThrow(/Host/)
    expect(() => saveSecret({ name: 'X', value: 'abcd', hosts: [] })).toThrow(/Host/)
    expect(() => saveSecret({ name: 'X', value: 'ab', hosts: ['a.example.com'] })).toThrow(/kurz/)
    // Hosts ändern ohne neuen Wert
    saveSecret({ name: 'TOKEN', hosts: ['api.example.com', '*.example.com'] })
    expect(listSecrets()[0].hosts).toEqual(['api.example.com', '*.example.com'])
    saveSecret({ name: 'TOKEN', hosts: ['api.example.com'] })
    saveSecret({ name: 'WEG', value: 'wert-weg', hosts: ['a.example.com'] })
    expect(removeSecret('WEG').map((s) => s.name)).toEqual(['TOKEN'])
  })
})

describe('Vermittler', () => {
  it('Info je Host mit fehlenden Geheimnissen; Zustimmung je Host', async () => {
    removeSecret('TOKEN')
    expect(runtimeInfo(artifactId, v())!.fetch).toEqual([
      { host: 'api.example.com', paths: ['/v1/'], methods: ['GET', 'POST'], secrets: ['TOKEN'], missing: ['TOKEN'] },
      { host: 'cdn.example.com', paths: ['/files/'], methods: ['GET'], secrets: [], missing: [] }
    ])
    saveSecret({ name: 'TOKEN', value: TOKEN, hosts: ['api.example.com'] })
    expect(runtimeInfo(artifactId, v())!.fetch![0].missing).toEqual([])
    expect(await call({ op: 'fetch', url: 'https://api.example.com/v1/x', method: 'GET' })).toMatchObject({ code: 'consent_required' })
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], hosts: ['cdn.example.com', 'nicht-erklaert.example.com'] })
    expect(await call({ op: 'fetch', url: 'https://api.example.com/v1/x', method: 'GET' })).toMatchObject({ code: 'consent_denied' })
    expect(await call({ op: 'fetch', url: 'https://cdn.example.com/files/a', method: 'GET' })).toMatchObject({ ok: true, result: { status: 200, body: '{"ok":true}' } })
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], hosts: ['api.example.com', 'cdn.example.com'] })
    reply = (r) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seen: r.headers.authorization }) })
    const r = await call({ op: 'fetch', url: 'https://api.example.com/v1/me?id=7', method: 'GET', headers: { Authorization: 'Bearer {{secret:TOKEN}}' } })
    expect(r).toMatchObject({ ok: true, result: { body: JSON.stringify({ seen: f.REDACTED }) } })
    expect(JSON.stringify(r)).not.toContain(TOKEN)
    // Protokoll: Methode und Host, nie Pfad oder Query
    const log = readLog(artifactId)
    expect(log[0]).toMatchObject({ server: 'fetch', tool: 'GET api.example.com', status: 'ok' })
    expect(JSON.stringify(log)).not.toMatch(/\/v1\/me|id=7/)
  })
  it('schreibende Methoden: jeder Aufruf mit Bestätigung (Vorschau mit Platzhalter, nie Wert)', async () => {
    const body = { op: 'fetch', url: 'https://api.example.com/v1/items', method: 'POST', headers: { authorization: 'Bearer {{secret:TOKEN}}' }, body: '{"a":1}' }
    sent = []
    const r1 = await call(body)
    expect(r1).toMatchObject({ code: 'confirm_required', confirm: { server: 'fetch', tool: 'POST api.example.com', input: { Adresse: 'https://api.example.com/v1/items', Inhalt: '{"a":1}' } } })
    expect(JSON.stringify(r1)).not.toContain(TOKEN)
    expect(sent).toEqual([])
    confirmRuntimeWrite(artifactId, v(), (r1 as { confirm: { server: string; tool: string; input: Record<string, unknown> } }).confirm)
    expect(await call(body)).toMatchObject({ ok: true })
    expect(await call(body)).toMatchObject({ code: 'confirm_required' })
    // GET-Körper verboten, unbekannte Methode verboten
    expect(await call({ op: 'fetch', url: 'https://api.example.com/v1/x', method: 'GET', body: 'x' })).toMatchObject({ code: 'invalid_request' })
    expect(await call({ op: 'fetch', url: 'https://cdn.example.com/files/a', method: 'POST', body: 'x' })).toMatchObject({ code: 'not_declared' })
  })
  it('schreibende Methoden ohne Nachfrage: nur mit Einstellung und Häkchen', async () => {
    const { writeLiveWriteSetting } = await import('../src/main/sync/artifact-policy')
    const body = { op: 'fetch', url: 'https://api.example.com/v1/items', method: 'POST', body: '{"b":2}' }
    sent = []
    try {
      writeLiveWriteSetting(getRepo(), 'auto')
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], hosts: ['api.example.com'], autoWrite: true })
      expect(await call(body)).toMatchObject({ ok: true })
      expect(readLog(artifactId)[0]).toMatchObject({ server: 'fetch', tool: 'POST api.example.com', status: 'write' })
      writeLiveWriteSetting(getRepo(), 'confirm')
      expect(await call(body)).toMatchObject({ code: 'confirm_required' })
      expect(sent).toHaveLength(1)
    } finally {
      writeLiveWriteSetting(getRepo(), 'confirm')
      saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], hosts: ['api.example.com'] })
    }
  })
  it('Weiterleitung auf einen Host aus der Liste, der nicht erlaubt oder von der Organisation gesperrt ist: abgebrochen', async () => {
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], hosts: ['api.example.com'] })
    sent = []
    reply = (r) => (r.url.hostname === 'api.example.com' ? { status: 302, headers: { location: 'https://cdn.example.com/files/x' } } : { status: 200 })
    expect(await call({ op: 'fetch', url: 'https://api.example.com/v1/weiter', method: 'GET' })).toMatchObject({ code: 'blocked', message: expect.stringMatching(/Weiterleitung.*cdn\.example\.com/) })
    expect(sent.map((s) => s.url.hostname)).toEqual(['api.example.com'])
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], hosts: ['api.example.com', 'cdn.example.com'] })
    const repo = getRepo()
    repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: { [projectId]: 'o1' } })
    try {
      repo.setSetting(ARTIFACT_POLICY_KEY, { o1: { mode: 'on', hosts: ['api.example.com'] } })
      expect(await call({ op: 'fetch', url: 'https://api.example.com/v1/weiter', method: 'GET' })).toMatchObject({ code: 'blocked', message: expect.stringMatching(/Organisation/) })
    } finally {
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: {} })
      repo.setSetting(ARTIFACT_POLICY_KEY, {})
    }
    saveRuntimeConsent(artifactId, v(), { allow: true, tools: [], hosts: ['api.example.com', 'cdn.example.com'] })
  })
  it('Organisation: aus → kein fetch; nur lesend → POST abgelehnt; Hosts → fremde Ziele gesperrt', async () => {
    const repo = getRepo()
    repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: { [projectId]: 'o1' } })
    try {
      repo.setSetting(ARTIFACT_POLICY_KEY, { o1: { mode: 'off', hosts: null } })
      expect(runtimeInfo(artifactId, v())).toBeNull()
      repo.setSetting(ARTIFACT_POLICY_KEY, { o1: { mode: 'read', hosts: null } })
      expect(await call({ op: 'fetch', url: 'https://api.example.com/v1/items', method: 'POST', body: 'x' })).toMatchObject({ code: 'write_not_allowed' })
      expect(await call({ op: 'fetch', url: 'https://api.example.com/v1/x', method: 'GET' })).toMatchObject({ ok: true })
      repo.setSetting(ARTIFACT_POLICY_KEY, { o1: { mode: 'on', hosts: ['api.example.com'] } })
      expect(await call({ op: 'fetch', url: 'https://cdn.example.com/files/a', method: 'GET' })).toMatchObject({ code: 'blocked' })
    } finally {
      repo.setSetting(HARNESS_POLICY_KEY, { orgs: {}, projects: {} })
      repo.setSetting(ARTIFACT_POLICY_KEY, {})
    }
  })
})

// ---------- Geplantes Auffrischen ----------

describe('Auffrischen', () => {
  it('nur beobachtete, lesende Aufrufe, nur eingeschaltet, im Intervall, nicht auf fremdem Gerät; Widerruf löscht', async () => {
    const { saveConnector } = await import('../src/main/hub/connectors')
    const { refreshLiveArtifacts, resetRefreshState, revokeRuntimeConsent, setRuntimeRefresh } = await import('../src/main/runtime/broker')
    saveConnector({ name: 'wetter', transport: 'http', url: 'https://wetter.example.com/mcp' })
    const id = publishArtifact({ projectId, threadId: null }, { title: 'Wetter', html: '<!doctype html><html><head></head><body></body></html>' }).id
    declareArtifactForTool({ projectId, threadId: null }, id, { capabilities: { mcp: { servers: [{ server: 'wetter', tools: ['heute'] }] } } })
    const ver = getRepo().getArtifact(id)!.version
    let calls: string[] = []
    let t = 1_000_000
    const d = {
      listTools: async () => [{ name: 'heute', description: '', readOnly: true }],
      callTool: async (_c: string, _p: string, tool: string, input: Record<string, unknown>) => {
        calls.push(`${tool}:${JSON.stringify(input)}`)
        return { content: [{ type: 'text', text: `stand ${calls.length}` }] }
      },
      now: () => t
    }
    resetRefreshState()
    // ohne Zustimmung: nicht einschaltbar
    expect(() => setRuntimeRefresh(id, ver, 15)).toThrow(/zustimmen/)
    saveRuntimeConsent(id, ver, { allow: true, tools: ['wetter/heute'] })
    // fresh merkt nichts, watch merkt (gleicher Aufruf einmal)
    await runtimeCall(id, ver, { op: 'callTool', server: 'wetter', tool: 'heute', input: { ort: 'a' }, cache: 'fresh' }, d)
    expect(runtimeInfo(id, ver)!.watched).toBe(0)
    await runtimeCall(id, ver, { op: 'callTool', server: 'wetter', tool: 'heute', input: { ort: 'b' }, cache: 'watch' }, d)
    await runtimeCall(id, ver, { op: 'callTool', server: 'wetter', tool: 'heute', input: { ort: 'b' }, cache: 'watch' }, d)
    expect(runtimeInfo(id, ver)!.watched).toBe(1)
    expect(() => setRuntimeRefresh(id, ver, 5)).toThrow(/Intervall/)
    calls = []
    // aus: nichts
    expect(await refreshLiveArtifacts(t, d)).toEqual([])
    setRuntimeRefresh(id, ver, 15, t)
    expect(runtimeInfo(id, ver)!.consent?.refresh).toEqual({ everyMin: 15 })
    t += 14 * 60_000
    expect(await refreshLiveArtifacts(t, d)).toEqual([])
    t += 2 * 60_000
    expect(await refreshLiveArtifacts(t, d)).toEqual([id])
    expect(calls).toEqual(['heute:{"ort":"b"}'])
    const cached = await runtimeCall(id, ver, { op: 'callTool', server: 'wetter', tool: 'heute', input: { ort: 'b' }, cache: 'only' }, d)
    expect(cached).toMatchObject({ ok: true, cachedAt: new Date(t).toISOString() })
    // Projekt auf einem anderen Gerät: ruht
    getRepo().db.prepare('UPDATE projects SET locked_by_device = ? WHERE id = ?').run('anderes', projectId)
    t += 20 * 60_000
    expect(await refreshLiveArtifacts(t, d)).toEqual([])
    getRepo().db.prepare('UPDATE projects SET locked_by_device = NULL WHERE id = ?').run(projectId)
    // Zustimmung zurückgenommen: aus, beobachtete Aufrufe weg
    revokeRuntimeConsent(id)
    t += 20 * 60_000
    calls = []
    expect(await refreshLiveArtifacts(t, d)).toEqual([])
    saveRuntimeConsent(id, ver, { allow: true, tools: ['wetter/heute'] })
    expect(runtimeInfo(id, ver)).toMatchObject({ watched: 0, consent: { allow: true } })
    expect(runtimeInfo(id, ver)!.consent?.refresh).toBeUndefined()
    expect(calls).toEqual([])
  })
})

// ---------- iPhone: nur lesend ----------

describe('iPhone (Fernsteuerung)', () => {
  it('Fähigkeiten nur lesend; Schreiben, Senden, Speicher-Änderungen abgelehnt; Zustimmung am Mac', async () => {
    const { remoteRuntimeCall, remoteRuntimeOpen } = await import('../src/main/runtime/broker')
    const id = publishArtifact({ projectId, threadId: null }, { title: 'Mobil', html: '<!doctype html><html><head></head><body></body></html>' }).id
    declareArtifactForTool({ projectId, threadId: null }, id, {
      capabilities: {
        mcp: { servers: [{ server: 'wetter', tools: ['heute'], write: ['setzen'] }] },
        store: {},
        downloads: {},
        fetch: { allow: [{ url: 'https://api.example.com/v1/', methods: ['GET', 'POST'] }] }
      }
    })
    const ver = getRepo().getArtifact(id)!.version
    expect(remoteRuntimeOpen(id)).toEqual({ version: ver, capabilities: ['mcp', 'store', 'fetch'], userId: expect.any(String) })
    const calls: string[] = []
    const d = {
      listTools: async () => [{ name: 'heute', description: '', readOnly: true }, { name: 'setzen', description: '', readOnly: false }],
      callTool: async (_c: string, _p: string, tool: string) => {
        calls.push(tool)
        return { content: [] }
      },
      now: () => Date.now(),
      fetch: deps
    }
    expect(await remoteRuntimeCall(id, ver, { op: 'callTool', server: 'wetter', tool: 'heute', input: {} }, d)).toMatchObject({ code: 'consent_required', message: expect.stringMatching(/am Mac/) })
    saveRuntimeConsent(id, ver, { allow: true, tools: ['wetter/heute', 'wetter/setzen'], hosts: ['api.example.com'] })
    confirmRuntimeWrite(id, ver, { server: 'wetter', tool: 'setzen', input: {}, always: true })
    expect(await remoteRuntimeCall(id, ver, { op: 'callTool', server: 'wetter', tool: 'heute', input: {} }, d)).toMatchObject({ ok: true })
    expect(await remoteRuntimeCall(id, ver, { op: 'callTool', server: 'wetter', tool: 'setzen', input: {} }, d)).toMatchObject({ code: 'write_not_allowed' })
    expect(await remoteRuntimeCall(id, ver, { op: 'fetch', url: 'https://api.example.com/v1/x', method: 'POST', body: 'x' }, d)).toMatchObject({ code: 'write_not_allowed' })
    expect(await remoteRuntimeCall(id, ver, { op: 'fetch', url: 'https://api.example.com/v1/x', method: 'GET' }, d)).toMatchObject({ ok: true })
    expect(await remoteRuntimeCall(id, ver, { op: 'store.set', path: 'a/b', data: {} }, d)).toMatchObject({ ok: false })
    expect(await remoteRuntimeCall(id, ver, { op: 'store.delete', path: 'a/b' }, d)).toMatchObject({ code: 'not_granted' })
    expect(calls).toEqual(['heute'])
  })
})
