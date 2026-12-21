// Teilen mit Personen, Schlüsselwechsel, Verschieben und Links (Phase 2) – gegen SQLite und mit ALRAUNE_TEST_PG gegen Postgres.
import { linkKey, newKey, openForPerson, openLink, sealLink, sealLinkWithPassword, signGrant, type LinkSnapshot, type MemberGrant } from '@alraune/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { harness, PG_URL, type Harness } from './helpers'
import { grantFor, person, requester, rid, sharedSpace, target, type Person } from './share-helpers'

// unter 15 Minuten, damit die (ungebundenen) Test-Sitzungen gültig bleiben
const SHORT = 10 * 60_000
const snapshot: LinkSnapshot = { v: 1, title: 'Alpha', createdAt: '2026-12-18T10:00:00.000Z', threads: [{ id: 't', title: 'Faden', messages: [{ role: 'user', text: 'Hallo', at: '2026-12-18T10:00:00.000Z' }] }] }

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  beforeEach(async () => {
    h = await harness(kind)
  })
  afterEach(async () => {
    await h.close()
  })
  const req = requester(() => h)

  /** anna (owner) mit geteiltem Bereich, ben als Mitglied in der Rolle `role` */
  async function duo(role: MemberGrant['role'] = 'editor') {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const sp = await sharedSpace(req, anna)
    const g = await grantFor(anna.id, sp.space, target(ben), role, 1, sp.key)
    const r = await req(anna.s, 'POST', `/v1/spaces/${sp.space}/members`, g)
    expect(r.statusCode).toBe(201)
    return { anna, ben, ...sp }
  }
  async function add(by: Person, space: string, to: Person, role: MemberGrant['role'], key: Uint8Array, keyVersion = 1) {
    return req(by.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(by.id, space, target(to), role, keyVersion, key))
  }

  it('findet Konten per E-Mail – nur mit hinterlegter Identität', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'Ben@Example.org')
    const r = await req(anna.s, 'GET', '/v1/accounts/lookup?email=BEN@example.org')
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ account: ben.s.accountId, email: 'ben@example.org', identity: ben.pub })
    const { login } = await import('./helpers')
    await login(h, 'ohne@example.org')
    expect((await req(anna.s, 'GET', '/v1/accounts/lookup?email=ohne@example.org')).statusCode).toBe(404)
    expect((await req(anna.s, 'GET', '/v1/accounts/lookup?email=niemand@example.org')).statusCode).toBe(404)
    expect((await req(anna.s, 'GET', '/v1/accounts/lookup?email=kaputt')).statusCode).toBe(400)
    expect((await req(null, 'GET', '/v1/accounts/lookup?email=ben@example.org')).statusCode).toBe(401)
  })

  it('begrenzt die Suche nach Konten', async () => {
    await h.close()
    h = await harness(kind, { RATE_LIMITS: 'true' })
    const anna = await person(h, 'anna@example.org')
    for (let i = 0; i < 30; i++) expect((await req(anna.s, 'GET', `/v1/accounts/lookup?email=x${i}@example.org`)).statusCode).toBe(404)
    expect((await req(anna.s, 'GET', '/v1/accounts/lookup?email=y@example.org')).statusCode).toBe(429)
  })

  it('teilt einen Bereich: Mitglieder, Bereichs-Info, Schreiben und Feed', async () => {
    const { anna, ben, space, object } = await duo('editor')
    const members = (await req(ben.s, 'GET', `/v1/spaces/${space}/members`)).json()
    expect(members).toHaveLength(2)
    const mb = members.find((m: { account: string }) => m.account === ben.s.accountId)
    expect(mb).toMatchObject({ email: 'ben@example.org', role: 'editor', keyVersion: 1, identity: ben.pub, rotationDue: false })
    expect(mb.grant).toMatchObject({ account: ben.s.accountId, role: 'editor', grantedBy: anna.pub.id, grantedBySign: anna.pub.signPublic })
    // der Ersteller hat keine Freigabe
    expect(members.find((m: { account: string }) => m.account === anna.s.accountId).grant).toBeNull()
    const spaces = (await req(ben.s, 'GET', '/v1/spaces')).json()
    expect(spaces).toEqual([expect.objectContaining({ id: space, kind: 'shared', role: 'editor', keyVersion: 1, meta: 'a1.name', memberCount: 2, org: null })])
    expect(spaces[0].grant.sealedKey).toBe(mb.grant.sealedKey)
    expect((await req(anna.s, 'GET', '/v1/spaces')).json()[0]).toMatchObject({ grant: null, memberCount: 2 })
    // Schreiben mit und ohne keyVersion
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'a1.eins' }], keyVersion: 1 })).statusCode).toBe(200)
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'a1.zwei' }] })).statusCode).toBe(200)
    const feed = (await req(ben.s, 'GET', '/v1/feed')).json()
    expect(feed.entries.map((e: { id: string; keyVersion: number }) => [e.id, e.keyVersion])).toEqual([
      ['e1', 1],
      ['e2', 1],
    ])
    // geteilte Bereiche brauchen einen verschlossenen Namen; Team/Org nur über /v1/orgs
    expect((await req(anna.s, 'POST', '/v1/spaces', { id: rid(), kind: 'shared', sealedKey: 'a1.k' })).statusCode).toBe(400)
    expect((await req(anna.s, 'POST', '/v1/spaces', { id: rid(), kind: 'team', sealedKey: 'a1.k', meta: 'a1.m' })).statusCode).toBe(400)
  })

  it('setzt Rollenrechte durch', async () => {
    const { anna, ben, space, object, key } = await duo('editor')
    const cara = await person(h, 'cara@example.org')
    const dora = await person(h, 'dora@example.org')
    // editor verwaltet keine Mitglieder
    expect((await add(ben, space, cara, 'viewer', key)).statusCode).toBe(403)
    expect((await add(anna, space, cara, 'admin', key)).statusCode).toBe(201)
    // admin vergibt nicht über der eigenen Rolle und ändert keinen owner
    expect((await add(cara, space, dora, 'owner', key)).statusCode).toBe(403)
    expect((await add(cara, space, anna, 'admin', key)).statusCode).toBe(403)
    expect((await add(cara, space, dora, 'viewer', key)).statusCode).toBe(201)
    // Rolle ändern → 200
    expect((await add(cara, space, dora, 'commenter', key)).statusCode).toBe(200)
    // commenter/viewer lesen nur
    const w = await req(dora.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'x', body: 'a1.x' }] })
    expect(w.statusCode).toBe(403)
    expect((await req(dora.s, 'GET', `/v1/objects/${object}/log`)).statusCode).toBe(200)
    // Freigabe muss von der eigenen Identität stammen (cara reicht annas Freigabe ein)
    const annaSigned = await grantFor(anna.id, space, target(dora), 'viewer', 1, key)
    expect((await req(cara.s, 'POST', `/v1/spaces/${space}/members`, annaSigned)).statusCode).toBe(403)
    // manipulierte Signatur, falscher Bereich, alte Version
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, { ...annaSigned, role: 'editor' })).statusCode).toBe(400)
    const other = await grantFor(anna.id, 'anderer-bereich', target(dora), 'viewer', 1, key)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, other)).statusCode).toBe(400)
    expect((await add(anna, space, dora, 'viewer', key, 2)).statusCode).toBe(409)
    // Konto ohne Identität
    const { login } = await import('./helpers')
    const nobody = await login(h, 'nobody@example.org')
    const g = await signGrant(anna.id, { space, account: nobody.accountId, role: 'viewer', keyVersion: 1, sealedKey: 'a1.x' })
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, g)).statusCode).toBe(404)
    // admin entfernt keinen owner; der letzte owner bleibt
    expect((await req(cara.s, 'DELETE', `/v1/spaces/${space}/members/${anna.s.accountId}`)).statusCode).toBe(403)
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${anna.s.accountId}`)).statusCode).toBe(409)
    expect((await add(anna, space, anna, 'admin', key)).statusCode).toBe(409)
    // ein zweiter owner, dann darf der erste gehen
    expect((await add(anna, space, cara, 'owner', key)).statusCode).toBe(200)
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${anna.s.accountId}`)).statusCode).toBe(204)
    // Nicht-Mitglieder sehen die Mitglieder nicht
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).statusCode).toBe(404)
  })

  it('teilt keine privaten Bereiche', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const space = rid()
    expect((await req(anna.s, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'a1.k' })).statusCode).toBe(201)
    expect((await add(anna, space, ben, 'viewer', await newKey())).statusCode).toBe(403)
  })

  it('wechselt nach dem Entfernen den Schlüssel: das entfernte Mitglied bekommt die neue Version nicht', async () => {
    const { anna, ben, space, object } = await duo('editor')
    await req(ben.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'vorher', body: 'a1.v1' }] })
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${ben.s.accountId}`)).statusCode).toBe(204)
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).json()).toEqual([expect.objectContaining({ account: anna.s.accountId, rotationDue: true })])
    // ben: weder schreiben noch lesen
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'nachher', body: 'a1.x' }] })).statusCode).toBe(404)
    expect((await req(ben.s, 'GET', '/v1/feed')).json().entries).toEqual([])
    expect((await req(ben.s, 'GET', `/v1/objects/${object}/keys`)).statusCode).toBe(404)
    expect((await req(ben.s, 'GET', '/v1/spaces')).json()).toEqual([])

    const key2 = await newKey()
    const own = await grantFor(anna.id, space, target(anna), 'owner', 2, key2)
    const rot = { keyVersion: 2, members: [own], objects: [{ id: object, wrappedKey: 'a1.wrapped-v2' }] }
    // falsche Version, fehlendes Objekt, zusätzliches (entferntes) Mitglied, falsche Rolle
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/rotate`, { ...rot, keyVersion: 3, members: [await grantFor(anna.id, space, target(anna), 'owner', 3, key2)] })).statusCode).toBe(409)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/rotate`, { ...rot, objects: [] })).statusCode).toBe(409)
    const forBen = await grantFor(anna.id, space, target(ben), 'editor', 2, key2)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/rotate`, { ...rot, members: [own, forBen] })).statusCode).toBe(409)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/rotate`, { ...rot, members: [await grantFor(anna.id, space, target(anna), 'admin', 2, key2)] })).statusCode).toBe(409)
    // Freigabe mit abweichender Version
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/rotate`, { ...rot, members: [await grantFor(anna.id, space, target(anna), 'owner', 1, key2)] })).statusCode).toBe(400)
    // richtig
    const ok = await req(anna.s, 'POST', `/v1/spaces/${space}/rotate`, rot)
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toEqual({ keyVersion: 2 })
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).json()).toEqual([expect.objectContaining({ keyVersion: 2, rotationDue: false })])
    expect((await req(anna.s, 'GET', '/v1/spaces')).json()[0]).toMatchObject({ keyVersion: 2, sealedKey: own.sealedKey })
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/keys`)).json()).toEqual([
      { object, keyVersion: 1, wrappedKey: 'a1.wrapped-v1' },
      { object, keyVersion: 2, wrappedKey: 'a1.wrapped-v2' },
    ])
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/objects`)).json()[0].wrappedKey).toBe('a1.wrapped-v2')
    // alte Version beim Anhängen → 409, ohne Angabe gilt die neue
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'alt', body: 'a1.x' }], keyVersion: 1 })).statusCode).toBe(409)
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'neu', body: 'a1.y' }] })).statusCode).toBe(200)
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'neu2', body: 'a1.z' }], keyVersion: 2 })).statusCode).toBe(200)
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'kaputt', body: 'a1.z' }], keyVersion: 'zwei' })).statusCode).toBe(400)
    const log = (await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries
    expect(log.map((e: { id: string; keyVersion: number }) => [e.id, e.keyVersion])).toEqual([
      ['vorher', 1],
      ['neu', 2],
      ['neu2', 2],
    ])
    // ben bleibt draußen, auch nach dem Wechsel
    expect((await req(ben.s, 'GET', '/v1/feed')).json().entries).toEqual([])
    // nur owner/admin wechseln Schlüssel
    const cara = await person(h, 'cara@example.org')
    expect((await add(anna, space, cara, 'editor', key2, 2)).statusCode).toBe(201)
    expect((await req(cara.s, 'POST', `/v1/spaces/${space}/rotate`, { keyVersion: 3, members: [], objects: [] })).statusCode).toBe(403)
  })

  it('Verlassen setzt rotationDue; der Schlüssel muss gewechselt werden', async () => {
    const { anna, ben, space } = await duo('viewer')
    expect((await req(ben.s, 'DELETE', `/v1/spaces/${space}/members/${ben.s.accountId}`)).statusCode).toBe(204)
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).json()[0].rotationDue).toBe(true)
    expect((await req(ben.s, 'GET', `/v1/spaces/${space}/members`)).statusCode).toBe(404)
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${ben.s.accountId}`)).statusCode).toBe(404)
  })

  it('verschiebt ein Projekt aus dem privaten in einen geteilten Bereich und zurück', async () => {
    const { anna, ben, space } = await duo('editor')
    const priv = rid()
    const obj = rid()
    expect((await req(anna.s, 'POST', '/v1/spaces', { id: priv, kind: 'private', sealedKey: 'a1.k' })).statusCode).toBe(201)
    expect((await req(anna.s, 'POST', `/v1/spaces/${priv}/objects`, { id: obj, kind: 'project', wrappedKey: 'a1.priv', meta: 'a1.m' })).statusCode).toBe(201)
    await req(anna.s, 'POST', `/v1/objects/${obj}/log`, { entries: [{ id: 'p1', body: 'a1.p' }] })
    expect((await req(anna.s, 'POST', `/v1/objects/${obj}/move`, { space, wrappedKey: 'a1.shared', keyVersion: 2 })).statusCode).toBe(409)
    expect((await req(ben.s, 'POST', `/v1/objects/${obj}/move`, { space, wrappedKey: 'a1.shared', keyVersion: 1 })).statusCode).toBe(404)
    const mv = await req(anna.s, 'POST', `/v1/objects/${obj}/move`, { space, wrappedKey: 'a1.shared', keyVersion: 1 })
    expect(mv.statusCode).toBe(200)
    expect(mv.json()).toMatchObject({ id: obj, space, wrappedKey: 'a1.shared' })
    // ben sieht Objekt und Log; editor darf nicht zurückverschieben
    expect((await req(ben.s, 'GET', `/v1/objects/${obj}/log`)).json().entries).toHaveLength(1)
    expect((await req(ben.s, 'GET', `/v1/objects/${obj}/keys`)).json()).toEqual([{ object: obj, keyVersion: 1, wrappedKey: 'a1.shared' }])
    expect((await req(ben.s, 'POST', `/v1/objects/${obj}/move`, { space: priv, wrappedKey: 'a1.x', keyVersion: 1 })).statusCode).toBe(404)
    expect((await req(anna.s, 'POST', `/v1/objects/${obj}/move`, { space, wrappedKey: 'a1.x', keyVersion: 1 })).statusCode).toBe(400)
    // nach einem Schlüsselwechsel mit Einträgen unter v1 lässt es sich nicht mehr verschieben
    const objs = (await req(anna.s, 'GET', `/v1/spaces/${space}/objects`)).json() as { id: string }[]
    const key2 = await newKey()
    const rot = {
      keyVersion: 2,
      members: [await grantFor(anna.id, space, target(anna), 'owner', 2, key2), await grantFor(anna.id, space, target(ben), 'editor', 2, key2)],
      objects: objs.map((o) => ({ id: o.id, wrappedKey: `a1.v2-${o.id}` })),
    }
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/rotate`, rot)).statusCode).toBe(200)
    expect((await req(anna.s, 'POST', `/v1/objects/${obj}/move`, { space: priv, wrappedKey: 'a1.zurueck', keyVersion: 1 })).statusCode).toBe(409)
  })

  it('purgeHistory: löscht beim Verlassen des privaten Bereichs nur einen ganz eigenen Verlauf', async () => {
    const { anna, ben, space, object } = await duo('editor')
    // Test-Sitzungen haben kein Gerät: Einträge hier den Geräten der Konten zuordnen
    const sql = (h.store as unknown as { sql: { run(q: string, p: unknown[]): Promise<number> } }).sql
    const dev = async (who: Person): Promise<string> => {
      const d = rid()
      await sql.run('INSERT INTO devices (id, account_id, name, certificate, created_at) VALUES (?, ?, ?, ?, ?)', [d, who.s.accountId, 'Gerät', 'x', 1])
      return d
    }
    const [da, db] = [await dev(anna), await dev(ben)]
    const write = async (who: Person, d: string, obj: string, entry: string): Promise<void> => {
      await req(who.s, 'POST', `/v1/objects/${obj}/log`, { entries: [{ id: entry, body: 'a1.e' }] })
      await sql.run('UPDATE log SET device_id = ? WHERE object_id = ? AND entry_id = ?', [d, obj, entry])
    }
    const priv = rid()
    expect((await req(anna.s, 'POST', '/v1/spaces', { id: priv, kind: 'private', sealedKey: 'a1.k' })).statusCode).toBe(201)
    // Privates Projekt nur mit eigenen Einträgen: die privaten Fassungen sind nach dem Verschieben weg (die App sendet neu)
    const own = rid()
    expect((await req(anna.s, 'POST', `/v1/spaces/${priv}/objects`, { id: own, kind: 'project', wrappedKey: 'a1.priv', meta: 'a1.m' })).statusCode).toBe(201)
    await write(anna, da, own, 'p1')
    expect((await req(anna.s, 'POST', `/v1/objects/${own}/move`, { space, wrappedKey: 'a1.s', keyVersion: 1, purgeHistory: true })).statusCode).toBe(200)
    expect((await req(ben.s, 'GET', `/v1/objects/${own}/log`)).json().entries).toHaveLength(0)
    // Umweg über den privaten Bereich: Einträge von ben bleiben, auch mit purgeHistory
    await write(ben, db, object, 'b1')
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/move`, { space: priv, wrappedKey: 'a1.p2', keyVersion: 1 })).statusCode).toBe(200)
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/move`, { space, wrappedKey: 'a1.s2', keyVersion: 1, purgeHistory: true })).statusCode).toBe(200)
    expect((await req(ben.s, 'GET', `/v1/objects/${object}/log`)).json().entries.map((e: { entry_id?: string; id?: string }) => e.id ?? e.entry_id)).toContain('b1')
  })

  it('verschiebt ohne ältere Einträge auch zurück in den privaten Bereich', async () => {
    const { anna, space, object } = await duo('editor')
    const priv = rid()
    expect((await req(anna.s, 'POST', '/v1/spaces', { id: priv, kind: 'private', sealedKey: 'a1.k' })).statusCode).toBe(201)
    await req(anna.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'x', body: 'a1.x' }] })
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/move`, { space: priv, wrappedKey: 'a1.privat', keyVersion: 1 })).statusCode).toBe(200)
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/objects`)).json()).toEqual([])
  })

  it('Links: anlegen, ohne Anmeldung abrufen, entschlüsseln, aktualisieren, ablaufen, löschen', async () => {
    const { anna, ben, space, object, key } = await duo('editor')
    const lid = rid(16)
    const lk = await linkKey()
    const body = await sealLink(lk, lid, snapshot)
    const r = await req(ben.s, 'POST', '/v1/links', { id: lid, object, body, expiresAt: null })
    expect(r.statusCode).toBe(201)
    expect(r.json()).toMatchObject({ id: lid, object, size: body.length, expiresAt: null })
    expect((await req(ben.s, 'POST', '/v1/links', { id: lid, object, body, expiresAt: null })).statusCode).toBe(409)
    expect((await req(ben.s, 'POST', '/v1/links', { id: 'kurz', object, body })).statusCode).toBe(400)
    // öffentlich, ohne Anmeldung
    const pub = await req(null, 'GET', `/v1/links/${lid}/body`)
    expect(pub.statusCode).toBe(200)
    expect(pub.headers['cache-control']).toBe('no-store')
    expect(pub.headers['referrer-policy']).toBe('no-referrer')
    expect(await openLink(lk, lid, pub.json().body)).toEqual(snapshot)
    // Web-Ansicht mit strenger CSP
    const page = await req(null, 'GET', `/l/${lid}`)
    expect(page.statusCode).toBe(200)
    expect(page.headers['content-type']).toContain('text/html')
    expect(page.headers['content-security-policy']).toContain("script-src 'self' 'wasm-unsafe-eval'")
    expect(page.headers['content-security-policy']).toContain("default-src 'self'")
    // Board-HTML aus Designs läuft nur in <iframe sandbox srcdoc>: keine Inline-Skripte, keine fremden Seiten;
    // Rahmen nur aus blob:-Adressen (geteiltes PDF) und die eigene Rahmenseite für Seiten mit Skripten, nichts von anderen Adressen
    expect(page.headers['content-security-policy']).toContain("frame-src 'self' blob:;")
    expect(page.headers['content-security-policy']).toContain('object-src blob:;')
    expect(page.headers['content-security-policy']).not.toMatch(/frame-src[^;]*(https?:|\*)/)
    expect(page.headers['content-security-policy']).not.toMatch(/script-src[^;]*unsafe-inline/)
    expect(page.headers['x-frame-options']).toBe('DENY')
    expect(page.headers['referrer-policy']).toBe('no-referrer')
    expect(page.body).toContain('/l/assets/link.js')
    expect(page.body).not.toMatch(/<script>|style=/)
    expect((await req(null, 'GET', '/l/assets/link.css')).headers['content-security-policy']).toBeDefined()
    // aktualisieren (nur eigene)
    const body2 = await sealLink(lk, lid, { ...snapshot, title: 'Beta' })
    expect((await req(anna.s, 'PUT', `/v1/links/${lid}`, { body: body2 })).statusCode).toBe(404)
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, { body: body2 })).statusCode).toBe(200)
    expect((await openLink(lk, lid, (await req(null, 'GET', `/v1/links/${lid}/body`)).json().body)).title).toBe('Beta')
    expect((await req(ben.s, 'GET', '/v1/links')).json()).toEqual([expect.objectContaining({ id: lid })])
    expect((await req(anna.s, 'GET', '/v1/links')).json()).toEqual([])
    // Ablauf
    const lid2 = rid(16)
    const exp = new Date(h.clock.t + SHORT).toISOString()
    expect((await req(anna.s, 'POST', '/v1/links', { id: lid2, object, body: await sealLink(lk, lid2, snapshot), expiresAt: exp })).json().expiresAt).toBe(exp)
    expect((await req(null, 'GET', `/v1/links/${lid2}/body`)).statusCode).toBe(200)
    h.clock.t += SHORT + 1
    const gone = await req(null, 'GET', `/v1/links/${lid2}/body`)
    expect(gone.statusCode).toBe(410)
    expect(gone.json()).toMatchObject({ code: 'expired' })
    expect(gone.body).not.toContain('a1.')
    expect((await req(anna.s, 'POST', '/v1/links', { id: rid(16), object, body, expiresAt: new Date(h.clock.t - 1).toISOString() })).statusCode).toBe(400)
    // Löschen → sofort unerreichbar
    expect((await req(anna.s, 'DELETE', `/v1/links/${lid}`)).statusCode).toBe(404)
    expect((await req(ben.s, 'DELETE', `/v1/links/${lid}`)).statusCode).toBe(204)
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(404)
    // Leser dürfen keine Links anlegen; wer entfernt wird, dessen Links enden
    const cara = await person(h, 'cara@example.org')
    expect((await add(anna, space, cara, 'viewer', key)).statusCode).toBe(201)
    expect((await req(cara.s, 'POST', '/v1/links', { id: rid(16), object, body })).statusCode).toBe(403)
    const lid3 = rid(16)
    expect((await req(ben.s, 'POST', '/v1/links', { id: lid3, object, body })).statusCode).toBe(201)
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${ben.s.accountId}`)).statusCode).toBe(204)
    expect((await req(null, 'GET', `/v1/links/${lid3}/body`)).statusCode).toBe(404)
    expect((await req(null, 'GET', `/v1/links/unbekannt-0123456789/body`)).statusCode).toBe(404)
  })

  it('Links: Ablauf nachträglich ändern, abgelaufen → 410, Aufräumen entfernt den Inhalt, dann die Zeile', async () => {
    const { ben, object } = await duo('editor')
    const lid = rid(16)
    const lk = await linkKey()
    const body = await sealLink(lk, lid, snapshot)
    const day = 86_400_000
    const exp1 = new Date(h.clock.t + SHORT).toISOString()
    const created = (await req(ben.s, 'POST', '/v1/links', { id: lid, object, body, expiresAt: exp1 })).json()
    // nur den Ablauf ändern: verlängern, aufheben, verkürzen – der Stand (updatedAt) bleibt
    const exp2 = new Date(h.clock.t + 30 * day).toISOString()
    const ext = await req(ben.s, 'PUT', `/v1/links/${lid}`, { expiresAt: exp2 })
    expect(ext.statusCode).toBe(200)
    expect(ext.json()).toMatchObject({ expiresAt: exp2, updatedAt: created.updatedAt, size: body.length })
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, { expiresAt: null })).json().expiresAt).toBeNull()
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, { expiresAt: new Date(h.clock.t - 1).toISOString() })).statusCode).toBe(400)
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, {})).statusCode).toBe(400)
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, { expiresAt: exp1 })).json().expiresAt).toBe(exp1)
    expect(await openLink(lk, lid, (await req(null, 'GET', `/v1/links/${lid}/body`)).json().body)).toEqual(snapshot)
    // abgelaufen: öffentlich 410 (auch vor dem Aufräumen), nicht mehr verlängern oder aktualisieren
    h.clock.t += SHORT + 1
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(410)
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, { expiresAt: exp2 })).statusCode).toBe(410)
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, { body })).statusCode).toBe(410)
    // Aufräumen: Inhalt sofort weg, Grabstein bleibt (weiter 410), nach 30 Tagen ganz weg (404)
    await h.store.cleanup(h.clock.t)
    const row = await h.store.getLink(lid)
    expect(row).toMatchObject({ body: '' })
    expect(Number(row!.size)).toBe(0)
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(410)
    expect((await req(ben.s, 'GET', '/v1/links')).json()).toEqual([expect.objectContaining({ id: lid, expiresAt: exp1 })])
    h.clock.t += 31 * day
    await h.store.cleanup(h.clock.t)
    expect(await h.store.getLink(lid)).toBeNull()
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(404)
  })

  it('Links mit Passwort: Server speichert nur den Rumpf; ohne Passwort nicht lesbar', async () => {
    const { ben, object } = await duo('editor')
    const lid = rid(16)
    const lk = await linkKey()
    const { body } = await sealLinkWithPassword(lk, lid, snapshot, 'Passwort-123')
    expect((await req(ben.s, 'POST', '/v1/links', { id: lid, object, body, expiresAt: null })).statusCode).toBe(201)
    const pub = (await req(null, 'GET', `/v1/links/${lid}/body`)).json().body
    expect(pub).toBe(body)
    expect(pub.startsWith('p1.')).toBe(true)
    await expect(openLink(lk, lid, pub)).rejects.toMatchObject({ reason: 'required' })
    await expect(openLink(lk, lid, pub, 'falsch-123')).rejects.toMatchObject({ reason: 'wrong' })
    expect(await openLink(lk, lid, pub, 'Passwort-123')).toEqual(snapshot)
  }, 30_000)

  it('Gast: liest genau ein Projekt, sieht nur die Besitzer, schreibt nicht', async () => {
    const { anna, ben, space, object, key } = await duo('editor')
    const gina = await person(h, 'gina@example.org')
    expect((await add(anna, space, gina, 'guest', key)).statusCode).toBe(201)
    // Mitgliederliste: Gast sieht Besitzerin und sich selbst, nicht Ben
    const seen = (await req(gina.s, 'GET', `/v1/spaces/${space}/members`)).json()
    expect(seen.map((m: { email: string }) => m.email).sort()).toEqual(['anna@example.org', 'gina@example.org'])
    expect(seen.find((m: { email: string }) => m.email === 'gina@example.org').role).toBe('guest')
    // alle anderen sehen weiter alle
    expect((await req(ben.s, 'GET', `/v1/spaces/${space}/members`)).json()).toHaveLength(3)
    // lesen ja, schreiben nein, verwalten nein, Links nein
    expect((await req(gina.s, 'GET', `/v1/spaces/${space}/objects`)).json().map((o: { id: string }) => o.id)).toEqual([object])
    expect((await req(gina.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'g1', body: 'a1.x' }] })).statusCode).toBe(403)
    expect((await add(gina, space, await person(h, 'x@example.org'), 'guest', key)).statusCode).toBe(403)
    const guestLink = await req(gina.s, 'POST', '/v1/links', { id: rid(16), object, body: 'a1.x' })
    expect(guestLink.statusCode).toBe(403)
    expect(guestLink.json().error).toMatch(/Guests cannot create links/)
    // genau ein Projekt: kein zweites Objekt in einen Bereich mit Gast
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/objects`, { id: rid(), kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })).statusCode).toBe(409)
    const other = await sharedSpace(req, anna)
    expect((await req(anna.s, 'POST', `/v1/objects/${other.object}/move`, { space, wrappedKey: 'a1.x', keyVersion: 1 })).statusCode).toBe(409)
    // ohne Gast geht es wieder
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${gina.s.accountId}`)).statusCode).toBe(204)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/objects`, { id: rid(), kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })).statusCode).toBe(201)
    // … aber ein Bereich mit mehreren Projekten nimmt keinen Gast auf
    expect((await add(anna, space, gina, 'guest', key)).statusCode).toBe(409)
  })

  it('Gast: zum Gast herabgestuft ruhen eigene Links, Mitgliederliste ohne fremde Adressen', async () => {
    const { anna, ben, space, object, key } = await duo('editor')
    const carl = await person(h, 'carl@example.org')
    expect((await add(anna, space, carl, 'editor', key)).statusCode).toBe(201)
    const lk = await linkKey()
    const lid = rid(16)
    expect((await req(ben.s, 'POST', '/v1/links', { id: lid, object, body: await sealLink(lk, lid, snapshot), expiresAt: null })).statusCode).toBe(201)
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(200)
    // Ben wird Gast: sein Link liefert nichts mehr, ändern darf er ihn auch nicht
    expect((await add(anna, space, ben, 'guest', key)).statusCode).toBe(200)
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(404)
    expect((await req(ben.s, 'PUT', `/v1/links/${lid}`, { body: await sealLink(lk, lid, snapshot) })).statusCode).toBe(403)
    // Mitgliederliste des Gasts: keine Adresse eines anderen Mitglieds außer der Besitzerin
    const seen = (await req(ben.s, 'GET', `/v1/spaces/${space}/members`)).json() as { email: string; role: string }[]
    expect(seen.map((m) => m.email).sort()).toEqual(['anna@example.org', 'ben@example.org'])
    expect(JSON.stringify(seen)).not.toContain('carl@example.org')
    // wieder Bearbeiter: der Link gilt wieder
    expect((await add(anna, space, ben, 'editor', key)).statusCode).toBe(200)
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(200)
  }, 30_000)

  it('begrenzt den öffentlichen Link-Abruf', async () => {
    await h.close()
    h = await harness(kind, { RATE_LIMITS: 'true' })
    // unbekannte IDs sperren schon nach LINK_MISS_MAX (Durchprobieren, ops.test.ts); die allgemeine Grenze je IP
    // (120 je 10 Minuten) zeigt sich an einem vorhandenen Link
    const anna = await person(h, 'anna@example.org')
    const { object } = await sharedSpace(req, anna)
    const lid = rid(16)
    expect((await req(anna.s, 'POST', '/v1/links', { id: lid, object, body: 'a1.link', expiresAt: null })).statusCode).toBe(201)
    for (let i = 0; i < 120; i++) expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(200)
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(429)
  })

  it('ruft den Haken für Stufen-Grenzen auf (Mitglieder, Links)', async () => {
    await h.close()
    const calls: string[] = []
    const { limitReached } = await import('../src/app')
    h = await harness(kind, {}, {
      shareLimits: {
        async check(_account, kind) {
          calls.push(kind)
          if (kind === 'links') throw limitReached('Free erlaubt keine Links')
        },
      },
    })
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const sp = await sharedSpace(req, anna)
    expect((await add(anna, sp.space, ben, 'viewer', sp.key)).statusCode).toBe(201)
    // Rollenwechsel zählt nicht als neues Mitglied
    expect((await add(anna, sp.space, ben, 'editor', sp.key)).statusCode).toBe(200)
    const r = await req(anna.s, 'POST', '/v1/links', { id: rid(16), object: sp.object, body: 'a1.x' })
    expect(r.statusCode).toBe(402)
    expect(r.json()).toEqual({ error: 'Free erlaubt keine Links', code: 'limit' })
    expect(calls).toEqual(['shareMembers', 'links'])
  })

  it('meldet Änderungen an Mitgliedern und Schlüsseln live', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const sp = await sharedSpace(req, anna)
    await h.app.listen({ host: '127.0.0.1', port: 0 })
    const addr = h.app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
    const messages: { type: string; reason?: string }[] = []
    const waitFor = (n: number) =>
      new Promise<void>((resolve) => {
        const check = () => (messages.length >= n ? resolve() : setTimeout(check, 10))
        check()
      })
    ws.on('message', (d) => messages.push(JSON.parse(d.toString())))
    await new Promise((r) => ws.on('open', r))
    ws.send(JSON.stringify({ type: 'auth', token: ben.s.token }))
    await waitFor(1)
    expect((await add(anna, sp.space, ben, 'editor', sp.key)).statusCode).toBe(201)
    await waitFor(2)
    expect(messages[1]).toEqual({ type: 'spaces', reason: 'member' })
    const key2 = await newKey()
    const rot = {
      keyVersion: 2,
      members: [await grantFor(anna.id, sp.space, target(anna), 'owner', 2, key2), await grantFor(anna.id, sp.space, target(ben), 'editor', 2, key2)],
      objects: [{ id: sp.object, wrappedKey: 'a1.v2' }],
    }
    expect((await req(anna.s, 'POST', `/v1/spaces/${sp.space}/rotate`, rot)).statusCode).toBe(200)
    await waitFor(3)
    expect(messages[2]).toEqual({ type: 'spaces', reason: 'rotate' })
    // ben kann seinen neuen Schlüssel öffnen
    const mine = (await req(ben.s, 'GET', '/v1/spaces')).json()[0]
    expect(mine.keyVersion).toBe(2)
    expect(mine.sealedKey).toBe(rot.members[1].sealedKey)
    expect(await openForPerson(ben.id, mine.sealedKey)).toEqual(key2)
    ws.close()
  })
}

describe('Teilen (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Teilen (Postgres)', () => suite('postgres'))
