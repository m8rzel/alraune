// OAuth für entfernte Connectors gegen den lokalen Fake-Autorisierungsserver aus tests/fixtures/echo-mcp.mjs (--oauth):
// Discovery (Protected Resource + AS-Metadaten), dynamische Registrierung, PKCE, Loopback-Rückleitung, Token im
// verschlüsselten Speicher, Header an die Harnesses, Auffrischen vor Ablauf, state-Prüfung, Abmelden.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { needsRefresh, probeChallenge, refreshConnectorToken, refreshExpiringTokens, signInConnector, signOutConnector } from '../src/main/hub/connector-oauth'
import { checkConnector, getActiveConnectors, getConnector, probeMcpServer, saveConnector } from '../src/main/hub/connectors'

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
})
