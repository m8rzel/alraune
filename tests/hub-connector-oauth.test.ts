// OAuth für entfernte Connectors gegen den lokalen Fake-Autorisierungsserver aus tests/fixtures/echo-mcp.mjs (--oauth):
// Discovery (Protected Resource + AS-Metadaten), dynamische Registrierung, PKCE, Loopback-Rückleitung, Token im
// verschlüsselten Speicher, Header an die Harnesses, Auffrischen vor Ablauf, state-Prüfung, Abmelden.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { needsRefresh, probeChallenge, refreshConnectorToken, refreshExpiringTokens, setClientMetadataUrl, signInConnector, signOutConnector } from '../src/main/hub/connector-oauth'
import { checkConnector, getActiveConnectors, getConnector, getConnectorSecret, probeMcpServer, saveConnector, setConnectorSecret } from '../src/main/hub/connectors'

const FIXTURE = resolve(__dirname, 'fixtures/echo-mcp.mjs')
let proc: ChildProcess
let mcpUrl = ''
let base = ''

/** Simuliert den Browser: Anmeldeseite aufrufen, Weiterleitung (Code) an den Loopback-Port zustellen. */
async function fakeBrowser(url: string, tamper?: (u: URL) => void): Promise<number> {
  const res = await fetch(url, { redirect: 'manual' })
  const loc = res.headers.get('location')
  if (!loc) throw new Error('keine Weiterleitung')
  const u = new URL(loc)
  tamper?.(u)
  return (await fetch(u)).status
}

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-oauth-')), deviceName: 'Test' })
  proc = spawn(process.execPath, [FIXTURE, '--http', '--oauth', '--token-ttl', '120'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const first = await new Promise<string>((r) => proc.stdout!.once('data', (d) => r(String(d).split('\n')[0])))
  mcpUrl = JSON.parse(first).url
  base = mcpUrl.replace(/\/mcp$/, '')
})
afterAll(() => {
  proc?.kill()
})

const stats = async () => (await fetch(base + '/stats')).json() as Promise<{ registrations: number; authorizations: number; tokenCalls: number; refreshes: number }>

describe('Connector-OAuth', () => {
  it('ohne Anmeldung: 401 mit Hinweis', async () => {
    const c = saveConnector({ name: 'oauth-ohne', transport: 'http', url: mcpUrl })
    const r = await checkConnector(c.id)
    expect(r.status).toBe('error')
    expect(r.statusDetail).toMatch(/Anmeldung/)
  })

  it('Anmeldung: Discovery, Registrierung, PKCE, Token verschlüsselt, Header an die Harnesses', async () => {
    const c = saveConnector({ name: 'oauth-echo', transport: 'http', url: mcpUrl, auth: 'oauth' })
    expect(c.auth).toBe('oauth')
    expect(c.oauth?.signedIn).toBe(false)
    let opened = ''
    const v = await signInConnector(c.id, {
      open: async (url) => {
        opened = url
        await fakeBrowser(url)
      }
    })
    const u = new URL(opened)
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(u.searchParams.get('resource')).toBe(mcpUrl)
    expect(v.status).toBe('ok')
    expect(v.tools.sort()).toEqual(['leitstand_echo', 'leitstand_write'])
    expect(v.oauth).toMatchObject({ signedIn: true, hasRefreshToken: true, error: null })
    expect(Date.parse(v.oauth!.expiresAt!)).toBeGreaterThan(Date.now())
    expect((await stats()).registrations).toBe(1)

    // Token nur verschlüsselt (Test-Kodierung), nie in hub_connectors oder in der Ansicht
    const spec = getActiveConnectors().find((x) => x.name === 'oauth-echo')!
    const token = spec.headers!.Authorization.replace('Bearer ', '')
    expect(token).toMatch(/^at_/)
    expect(JSON.stringify(getRepo().db.prepare('SELECT * FROM hub_connectors').all())).not.toContain(token)
    const enc = getRepo().db.prepare("SELECT value_enc FROM hub_connector_secrets WHERE kind = 'oauth'").all() as { value_enc: string }[]
    expect(enc.length).toBe(2) // tokens + client
    expect(enc.map((x) => x.value_enc).join()).not.toContain(token)
    expect(JSON.stringify(getConnector(c.id))).not.toContain(token)
    // Der Header wirkt wie ein statischer Header
    expect(await probeMcpServer(spec)).toContain('leitstand_echo')
  })

  it('Auffrischen vor Ablauf (Refresh-Token), neue Token gelten', async () => {
    const id = getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }
    const before = getActiveConnectors().find((x) => x.name === 'oauth-echo')!.headers!.Authorization
    // 120 s Laufzeit: mit 10 s Puffer noch nicht fällig, mit dem Standardpuffer (5 min) schon
    expect(needsRefresh(id.id, 10_000)).toBe(false)
    expect(needsRefresh(id.id)).toBe(true)
    await refreshExpiringTokens()
    const after = getActiveConnectors().find((x) => x.name === 'oauth-echo')!
    expect(after.headers!.Authorization).not.toBe(before)
    expect((await stats()).refreshes).toBe(1)
    expect(await probeMcpServer(after)).toContain('leitstand_echo')
    expect(getConnector(id.id).oauth?.error).toBeNull()
  })

  it('gleichzeitiges Auffrischen läuft je Connector nur einmal', async () => {
    const id = (getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }).id
    const before = (await stats()).refreshes
    // Ohne Sperre würde der zweite Aufruf das schon verbrauchte Refresh-Token senden → invalid_grant → Abmeldung
    await Promise.all([refreshConnectorToken(id), refreshConnectorToken(id), refreshConnectorToken(id)])
    expect((await stats()).refreshes).toBe(before + 1)
    expect(getConnector(id).oauth).toMatchObject({ signedIn: true, error: null })
    expect(await probeMcpServer(getActiveConnectors().find((x) => x.name === 'oauth-echo')!)).toContain('leitstand_echo')
  })

  it('Neuanmeldung: Abbruch lässt die alten Token stehen, Erfolg ersetzt sie', async () => {
    const id = (getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }).id
    const header = () => getActiveConnectors().find((x) => x.name === 'oauth-echo')!.headers!.Authorization
    const old = header()
    // Browser geschlossen (keine Rückleitung) → Zeitlimit
    await expect(signInConnector(id, { open: async () => undefined, timeoutMs: 300 })).rejects.toThrow(/Zeitlimit/)
    expect(header()).toBe(old)
    expect(getConnector(id).oauth?.signedIn).toBe(true)
    // Fremder state → abgewiesen, Zeitlimit, alte Anmeldung bleibt
    await expect(signInConnector(id, { open: async (url) => void (await fakeBrowser(url, (u) => u.searchParams.set('state', 'fremd'))), timeoutMs: 500 })).rejects.toThrow(/state/)
    expect(header()).toBe(old)
    expect(await probeMcpServer(getActiveConnectors().find((x) => x.name === 'oauth-echo')!)).toContain('leitstand_echo')
    // Gelungene Neuanmeldung ersetzt
    const v = await signInConnector(id, { open: async (url) => void (await fakeBrowser(url)) })
    expect(v.status).toBe('ok')
    expect(header()).not.toBe(old)
    expect(v.oauth).toMatchObject({ signedIn: true, error: null })
  })

  it('Rückleitung mit falschem state oder ohne Code: 400, weiter warten; erst der richtige state beendet', async () => {
    const c = saveConnector({ name: 'oauth-wait', transport: 'http', url: mcpUrl, auth: 'oauth' })
    const statuses: number[] = []
    const v = await signInConnector(c.id, {
      open: async (url) => {
        const callback = new URL(new URL(url).searchParams.get('redirect_uri')!)
        statuses.push((await fetch(`${callback}?code=x&state=fremd`)).status) // fremder state
        statuses.push((await fetch(`${callback}?error=access_denied`)).status) // Fehler ohne state bricht nicht ab
        callback.searchParams.set('state', new URL(url).searchParams.get('state')!)
        statuses.push((await fetch(callback)).status) // richtiger state, aber kein Code
        statuses.push(await fakeBrowser(url)) // echte Rückleitung
      },
      timeoutMs: 5000
    })
    expect(statuses).toEqual([400, 400, 400, 200])
    expect(v.oauth).toMatchObject({ signedIn: true, error: null })
  })

  it('falscher state wird abgelehnt, Fehler ohne Code im Text', async () => {
    const c = saveConnector({ name: 'oauth-state', transport: 'http', url: mcpUrl, auth: 'oauth' })
    await expect(signInConnector(c.id, { open: async (url) => void (await fakeBrowser(url, (u) => u.searchParams.set('state', 'fremd'))), timeoutMs: 500 })).rejects.toThrow(/state/)
    expect(getConnector(c.id).oauth?.signedIn).toBe(false)
    expect(getConnector(c.id).oauth?.error).toMatch(/state/)
  })

  it('Abmelden löscht Token und Client; Auffrischen ohne Refresh-Token verlangt neue Anmeldung', async () => {
    const id = (getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }).id
    const v = signOutConnector(id)
    expect(v.oauth?.signedIn).toBe(false)
    expect(getRepo().db.prepare("SELECT COUNT(*) AS n FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth'").get(id)).toEqual({ n: 0 })
    expect(getActiveConnectors().find((x) => x.name === 'oauth-echo')?.headers).toBeUndefined()
    // URL-Wechsel bzw. OAuth aus löscht ebenfalls
    saveConnector({ id, name: 'oauth-echo', transport: 'http', url: mcpUrl, auth: 'none' })
    expect(getConnector(id).auth).toBe('none')
    expect(getConnector(id).oauth).toBeUndefined()
  })

  it('eigene Client-ID: feste Rückleitung, keine Registrierung', async () => {
    const c = saveConnector({ name: 'oauth-own', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'mein-client' })
    expect(c.oauth?.clientId).toBe('mein-client')
    expect(c.oauth?.redirectUrl).toBe('http://127.0.0.1:33418/callback')
    let opened = ''
    // Der Fake-Server kennt den Client nicht → er lehnt ab (400); wichtig: es wurde nicht registriert
    const regBefore = (await stats()).registrations
    await expect(
      signInConnector(c.id, {
        open: async (url) => {
          opened = url
          await fakeBrowser(url).catch(() => undefined)
        },
        timeoutMs: 1500
      })
    ).rejects.toThrow()
    expect(new URL(opened).searchParams.get('client_id')).toBe('mein-client')
    expect(new URL(opened).searchParams.get('redirect_uri')).toBe('http://127.0.0.1:33418/callback')
    expect((await stats()).registrations).toBe(regBefore)
  })

  it('Reihenfolge nach Spezifikation: 401 mit WWW-Authenticate nennt die Metadaten; fremde http-Adressen zählen nicht', async () => {
    const c = await probeChallenge(mcpUrl)
    expect(c.resourceMetadataUrl?.href).toBe(`${base}/.well-known/oauth-protected-resource/mcp`)
    const fake = (header: string) => (async () => new Response('{}', { status: 401, headers: { 'WWW-Authenticate': header } })) as unknown as typeof fetch
    expect(await probeChallenge('https://mcp.example.com/mcp', fake('Bearer resource_metadata="http://boese.example/meta", scope="files:read files:write"'))).toEqual({ scope: 'files:read files:write' })
    expect((await probeChallenge('https://mcp.example.com/mcp', fake('Bearer resource_metadata="https://auth.example.com/meta"'))).resourceMetadataUrl?.href).toBe('https://auth.example.com/meta')
    expect(await probeChallenge('https://mcp.example.com/mcp', (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)).toEqual({})
  })

  it('Client-Secret zur eigenen Client-ID: verschlüsselt, nie sichtbar, fällt mit der Client-ID weg', () => {
    const c = saveConnector({ name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'vertraulich', oauthClientSecret: 's3cr3t-wert' })
    expect(c.oauth?.hasClientSecret).toBe(true)
    expect(JSON.stringify(c)).not.toContain('s3cr3t-wert')
    const enc = getRepo().db.prepare("SELECT value_enc FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'client'").get(c.id) as { value_enc: string }
    expect(enc.value_enc).not.toContain('s3cr3t-wert')
    // leer lassen = behalten
    expect(saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'vertraulich' }).oauth?.hasClientSecret).toBe(true)
    // andere Client-ID: altes Secret passt nicht mehr
    expect(saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer' }).oauth?.hasClientSecret).toBe(false)
    saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer', oauthClientSecret: 'zwei' })
    // ausdrücklich löschen, ebenso ohne OAuth
    expect(saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer', oauthClientSecret: null }).oauth?.hasClientSecret).toBe(false)
    saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer', oauthClientSecret: 'drei' })
    saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'none' })
    expect(getRepo().db.prepare("SELECT 1 FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'client'").get(c.id)).toBeUndefined()
  })

  // ---------- Registrierung in der Reihenfolge der Spezifikation (Test-Autorisierungsserver steuerbar über /control) ----------
  const control = async (c: Record<string, unknown>) => (await fetch(base + '/control', { method: 'POST', body: JSON.stringify(c) })).json()
  const signIn = (id: string) => signInConnector(id, { open: async (url) => void (await fakeBrowser(url)), timeoutMs: 5000 })

  it('dynamische Registrierung meldet sich als native App', async () => {
    const c = saveConnector({ name: 'oauth-native', transport: 'http', url: mcpUrl, auth: 'oauth' })
    expect((await signIn(c.id)).oauth?.signedIn).toBe(true)
    expect(await (await fetch(base + '/last-registration')).json()).toMatchObject({ application_type: 'native', token_endpoint_auth_method: 'none' })
  })

  it('eigener vertraulicher Client: Secret beim Token-Tausch, keine Registrierung, Secret nicht doppelt gespeichert', async () => {
    await control({ clients: { 'firmen-client': { redirect_uris: ['http://127.0.0.1:33418/callback'], secret: 'firmen-geheim' } } })
    const c = saveConnector({ name: 'oauth-firma', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'firmen-client', oauthClientSecret: 'firmen-geheim' })
    expect(c.oauth?.clientMode).toBe('own')
    const reg = (await stats()).registrations
    expect((await signIn(c.id)).oauth?.signedIn).toBe(true)
    expect((await stats()).registrations).toBe(reg)
    // gebunden an den Aussteller, ohne Secret-Kopie
    const stored = JSON.parse(getConnectorSecret(c.id, 'oauth', 'client') ?? '{}')
    expect(stored).toEqual({ client_id: 'firmen-client', issuer: base })
    // Altbestand mit Secret-Kopie in der Bindung: wird beim nächsten Lesen entfernt
    setConnectorSecret(c.id, 'oauth', 'client', JSON.stringify({ client_id: 'firmen-client', client_secret: 'alt-kopie', issuer: base }))
    await refreshConnectorToken(c.id)
    expect(JSON.parse(getConnectorSecret(c.id, 'oauth', 'client') ?? '{}')).toEqual({ client_id: 'firmen-client', issuer: base })
    // falsches Secret → der Anbieter lehnt ab, Meldung ohne Secret
    saveConnector({ id: c.id, name: 'oauth-firma', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'firmen-client', oauthClientSecret: 'falsch-xyz' })
    const err = await signIn(c.id).catch((e: Error) => e.message)
    expect(String(err)).not.toContain('falsch-xyz')
    expect(getConnector(c.id).oauth?.error).toBeTruthy()
  })

  it('veröffentlichte Identität: nur mit eingestellter Adresse und wenn der Server sie annimmt; sonst Registrierung', async () => {
    expect(() => setClientMetadataUrl('http://example.com/client.json')).toThrow(/https/)
    expect(() => setClientMetadataUrl('https://example.com/')).toThrow(/Pfad/)
    // ohne Adresse: übersprungen, es wird registriert
    await control({ cimd: true })
    const a = saveConnector({ name: 'oauth-cimd', transport: 'http', url: mcpUrl, auth: 'oauth' })
    let reg = (await stats()).registrations
    await signIn(a.id)
    expect((await stats()).registrations).toBe(reg + 1)
    // mit Adresse: die Adresse ist die Client-ID, keine Registrierung
    setClientMetadataUrl('https://alraune.example/client.json')
    const b = saveConnector({ name: 'oauth-cimd2', transport: 'http', url: mcpUrl, auth: 'oauth' })
    reg = (await stats()).registrations
    let opened = ''
    await signInConnector(b.id, { open: async (url) => ((opened = url), void (await fakeBrowser(url))), timeoutMs: 5000 })
    expect(new URL(opened).searchParams.get('client_id')).toBe('https://alraune.example/client.json')
    expect((await stats()).registrations).toBe(reg)
    // „Automatisch registrieren“ überspringt die veröffentlichte Identität
    const d = saveConnector({ name: 'oauth-dcr', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'dynamic' })
    expect(d.oauth?.clientMode).toBe('dynamic')
    await signIn(d.id)
    expect((await stats()).registrations).toBe(reg + 1)
    // „Veröffentlichte Identität“ erzwungen, Server nimmt sie nicht an → klare Meldung, keine Registrierung
    await control({ cimd: false })
    try {
      const e = saveConnector({ name: 'oauth-pub', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'published' })
      const r2 = (await stats()).registrations
      await expect(signIn(e.id)).rejects.toThrow(/nimmt keine veröffentlichte Identität an/)
      expect((await stats()).registrations).toBe(r2)
      // Adresse geleert: gespeicherte Identität von b gilt nicht mehr, es wird normal registriert
      setClientMetadataUrl('')
      await expect(signIn(e.id)).rejects.toThrow(/keine Adresse eingestellt/)
      await control({ cimd: true })
      let o2 = ''
      await signInConnector(b.id, { open: async (url) => ((o2 = url), void (await fakeBrowser(url))), timeoutMs: 5000 })
      expect(new URL(o2).searchParams.get('client_id')).not.toBe('https://alraune.example/client.json')
    } finally {
      setClientMetadataUrl('')
      await control({ cimd: false })
    }
  })

  it('ohne Registrierung beim Anbieter und ohne eigene Daten: Nachfrage nach eigener Client-ID', async () => {
    await control({ dcr: false })
    try {
      const c = saveConnector({ name: 'oauth-nodcr', transport: 'http', url: mcpUrl, auth: 'oauth' })
      await expect(signIn(c.id)).rejects.toThrow(/eigenen Client mit Client-ID/)
    } finally {
      await control({ dcr: true })
    }
  })

  it('Ausstellerwechsel: Auffrischen verlangt neu anmelden, neue Anmeldung registriert beim neuen Aussteller', async () => {
    const c = saveConnector({ name: 'oauth-wechsel', transport: 'http', url: mcpUrl, auth: 'oauth' })
    await signIn(c.id)
    expect(getConnector(c.id).oauth?.issuer).toBe(base)
    await control({ as: 'as2' })
    try {
      await expect(refreshConnectorToken(c.id)).rejects.toThrow(/neu anmelden/)
      const reg = (await stats()).registrations
      const v = await signIn(c.id)
      expect(v.oauth?.signedIn).toBe(true)
      expect(v.oauth?.issuer).toBe(`${base}/as2`)
      expect((await stats()).registrations).toBe(reg + 1)
      // eigener Client, an den alten Aussteller gebunden: nicht still ersetzen
      await control({ as: '', clients: { 'gebunden': { redirect_uris: ['http://127.0.0.1:33418/callback'] } } })
      const o = saveConnector({ name: 'oauth-gebunden', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'gebunden' })
      await signIn(o.id)
      await control({ as: 'as2' })
      const regBefore = (await stats()).registrations
      await expect(signIn(o.id)).rejects.toThrow(/anderen Anmeldedienst/)
      // keine verwaiste Registrierung beim neuen Anbieter
      expect((await stats()).registrations).toBe(regBefore)
      // veröffentlichte Identität: gilt bei jedem Aussteller – nach dem Wechsel klappt „neu anmelden“ direkt
      await control({ as: '', cimd: true })
      setClientMetadataUrl('https://alraune.example/client.json')
      const p = saveConnector({ name: 'oauth-pub-wechsel', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'published' })
      await signIn(p.id)
      await control({ as: 'as2' })
      const r3 = (await stats()).registrations
      expect((await signIn(p.id)).oauth?.issuer).toBe(`${base}/as2`)
      expect((await stats()).registrations).toBe(r3)
      // Auffrischen klappt danach ohne neue Anmeldung
      await refreshConnectorToken(p.id)
      expect(getConnector(p.id).oauth?.signedIn).toBe(true)
    } finally {
      setClientMetadataUrl('')
      await control({ as: '', cimd: false })
    }
  })

  it('Kopfzeilen: mit OAuth keine eigene Authorization', () => {
    const h = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `X-K${i}`, value: 'v' }))
    // Grenze nur im Dialog: Importe mit mehr Kopfzeilen bleiben speicherbar
    expect(saveConnector({ name: 'k5', transport: 'http', url: mcpUrl, headers: h(5) }).headers).toHaveLength(5)
    expect(() => saveConnector({ name: 'k-auth', transport: 'http', url: mcpUrl, auth: 'oauth', headers: [{ key: 'authorization', value: 'Bearer x' }] })).toThrow(/Authorization/)
    expect(() => saveConnector({ name: 'k-own', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'own' })).toThrow(/Client-ID/)
  })
})
