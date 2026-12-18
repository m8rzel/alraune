// Große Dateien in Teilen: Rechte wie bei den Objekt-Routen, Größen- und Kontingent-Grenzen, Wiederaufnahme, Aufräumen.
// Gegen SQLite und mit ALRAUNE_TEST_PG gegen Postgres; Blob-Speicher ist ein Wegwerf-Ordner.
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dirBlobStore, type BlobStore } from '../src/blob'
import { BLOB_STALE_MS, partKey } from '../src/blob-routes'
import { bearer, harness, PG_URL, type Harness } from './helpers'
import { grantFor, person, requester, rid, sharedSpace, target, type Person } from './share-helpers'

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  let dir: string
  let blobs: BlobStore
  const env = { BLOB_PART_MAX_BYTES: '1024', BLOB_MAX_BYTES: String(64 * 1024) }
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'alraune-blobs-'))
    blobs = dirBlobStore(dir)
    h = await harness(kind, env, { blobs })
  })
  afterEach(async () => {
    await h.close()
    await rm(dir, { recursive: true, force: true })
  })
  const req = requester(() => h)
  const put = (p: Person, blob: string, n: number, data: Uint8Array, type = 'application/octet-stream') =>
    h.app.inject({ method: 'PUT', url: `/v1/blobs/${blob}/parts/${n}`, payload: Buffer.from(data), headers: bearer(p.s, { 'content-type': type }) })
  const get = (p: Person, blob: string, n: number) => h.app.inject({ method: 'GET', url: `/v1/blobs/${blob}/parts/${n}`, headers: bearer(p.s) })

  async function trio() {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const vera = await person(h, 'vera@example.org')
    const sp = await sharedSpace(req, anna)
    for (const [p, role] of [
      [ben, 'editor'],
      [vera, 'viewer'],
    ] as const)
      expect((await req(anna.s, 'POST', `/v1/spaces/${sp.space}/members`, await grantFor(anna.id, sp.space, target(p), role, 1, sp.key))).statusCode).toBe(201)
    return { anna, ben, vera, ...sp }
  }

  it('lädt in Teilen hoch, nimmt wieder auf, schließt ab und liefert die Teile an Mitglieder', async () => {
    const { anna, ben, vera, object } = await trio()
    const id = rid()
    const a = randomBytes(1024)
    const b = randomBytes(500)
    const r = await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 1524, parts: 2 })
    expect(r.statusCode).toBe(201)
    expect(r.json()).toMatchObject({ id, object, size: 1524, parts: 2, complete: false, uploaded: [] })
    expect((await put(ben, id, 1, b)).statusCode).toBe(204)
    // Wiederaufnahme: gleiche Ankündigung → 200 mit den schon vorhandenen Teilen
    const again = await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 1524, parts: 2 })
    expect(again.statusCode).toBe(200)
    expect(again.json().uploaded).toEqual([1])
    // abweichende Ankündigung unter derselben ID
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 1525, parts: 2 })).statusCode).toBe(409)
    // noch nicht vollständig: kein Abschluss, kein Lesen
    expect((await req(ben.s, 'POST', `/v1/blobs/${id}/complete`)).statusCode).toBe(409)
    expect((await get(anna, id, 1)).statusCode).toBe(409)
    expect((await put(ben, id, 0, a)).statusCode).toBe(204)
    const done = await req(ben.s, 'POST', `/v1/blobs/${id}/complete`)
    expect(done.statusCode).toBe(200)
    expect(done.json()).toMatchObject({ complete: true, uploaded: [0, 1] })
    // jedes Mitglied liest (auch viewer), Inhalt unverändert
    for (const p of [anna, ben, vera]) {
      const g0 = await get(p, id, 0)
      expect(g0.statusCode).toBe(200)
      expect(g0.headers['content-type']).toBe('application/octet-stream')
      expect(Buffer.compare(g0.rawPayload, a)).toBe(0)
      expect(Buffer.compare((await get(p, id, 1)).rawPayload, b)).toBe(0)
    }
    expect((await req(vera.s, 'GET', `/v1/blobs/${id}`)).json()).toMatchObject({ complete: true, size: 1524 })
    // abgeschlossen: keine Teile mehr
    expect((await put(ben, id, 0, a)).statusCode).toBe(409)
    expect((await get(anna, id, 2)).statusCode).toBe(400)
    // liegt im Speicher unter Kennung_Nummer
    expect(await blobs.get(partKey(id, 0))).not.toBeNull()
  })

  it('Rechte: Fremde sehen nichts, viewer legen nichts an, nur das hochladende Konto sendet Teile', async () => {
    const { anna, ben, vera, object } = await trio()
    const fremd = await person(h, 'fremd@example.org')
    const id = rid()
    expect((await req(fremd.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 10, parts: 1 })).statusCode).toBe(404)
    expect((await req(vera.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 10, parts: 1 })).statusCode).toBe(403)
    expect((await req(null, 'POST', `/v1/objects/${object}/blobs`, { id, size: 10, parts: 1 })).statusCode).toBe(401)
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 10, parts: 1 })).statusCode).toBe(201)
    // anna (owner) darf nicht in bens laufenden Upload schreiben, vera und Fremde erst recht nicht
    expect((await put(anna, id, 0, randomBytes(10))).statusCode).toBe(403)
    expect((await put(vera, id, 0, randomBytes(10))).statusCode).toBe(403)
    expect((await put(fremd, id, 0, randomBytes(10))).statusCode).toBe(404)
    expect((await put(ben, id, 0, randomBytes(10))).statusCode).toBe(204)
    expect((await req(anna.s, 'POST', `/v1/blobs/${id}/complete`)).statusCode).toBe(403)
    expect((await req(ben.s, 'POST', `/v1/blobs/${id}/complete`)).statusCode).toBe(200)
    expect((await get(fremd, id, 0)).statusCode).toBe(404)
    expect((await req(fremd.s, 'GET', `/v1/blobs/${id}`)).statusCode).toBe(404)
    // Löschen: Fremde 404, viewer 403, owner darf
    expect((await req(fremd.s, 'DELETE', `/v1/blobs/${id}`)).statusCode).toBe(404)
    expect((await req(vera.s, 'DELETE', `/v1/blobs/${id}`)).statusCode).toBe(403)
    expect((await req(anna.s, 'DELETE', `/v1/blobs/${id}`)).statusCode).toBe(204)
    expect((await req(ben.s, 'GET', `/v1/blobs/${id}`)).statusCode).toBe(404)
    expect(await blobs.get(partKey(id, 0))).toBeNull()
    // entferntes Mitglied verliert den Zugriff auf bestehende Dateien
    const id2 = rid()
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: id2, size: 5, parts: 1 })).statusCode).toBe(201)
    expect((await put(ben, id2, 0, randomBytes(5))).statusCode).toBe(204)
    expect((await req(ben.s, 'POST', `/v1/blobs/${id2}/complete`)).statusCode).toBe(200)
    const sp = (await req(anna.s, 'GET', `/v1/objects/${object}/log`)).statusCode
    expect(sp).toBe(200)
    const space = (await h.store.getObject(object))!.space_id
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${vera.s.accountId}`)).statusCode).toBe(204)
    expect((await get(vera, id2, 0)).statusCode).toBe(404)
    expect((await get(ben, id2, 0)).statusCode).toBe(200)
  })

  it('Grenzen: Größe je Datei, Teilgröße, mehr Daten als angekündigt, falsche Art, ungültige IDs', async () => {
    const { ben, object } = await trio()
    const big = { id: rid(), size: 64 * 1024 + 1, parts: 65 }
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, big)).statusCode).toBe(413)
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 3000, parts: 2 })).statusCode).toBe(400) // 2 × 1024 < 3000
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 3, parts: 5 })).statusCode).toBe(400)
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: 'kurz', size: 3, parts: 1 })).statusCode).toBe(400)
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 0, parts: 1 })).statusCode).toBe(400)
    const id = rid()
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 1500, parts: 2 })).statusCode).toBe(201)
    expect((await put(ben, id, 0, randomBytes(1025))).statusCode).toBe(413) // über BLOB_PART_MAX_BYTES
    expect((await put(ben, id, 0, randomBytes(1024))).statusCode).toBe(204)
    expect((await put(ben, id, 1, randomBytes(477))).statusCode).toBe(413) // 1024 + 477 > 1500
    expect((await put(ben, id, 2, randomBytes(10))).statusCode).toBe(400) // außerhalb der Ankündigung
    expect((await put(ben, id, 1, randomBytes(10), 'application/json')).statusCode).toBe(400)
    // überschreiben desselben Teils zählt nicht doppelt
    expect((await put(ben, id, 0, randomBytes(1000))).statusCode).toBe(204)
    expect((await put(ben, id, 1, randomBytes(500))).statusCode).toBe(204)
    expect((await req(ben.s, 'POST', `/v1/blobs/${id}/complete`)).statusCode).toBe(200)
    expect((await req(ben.s, 'GET', `/v1/blobs/../x`)).statusCode).toBe(404)
  })

  it('Kontingent: angekündigte Größe zählt beim Besitzer, auch mit dem Log zusammen', async () => {
    await h.close()
    h = await harness(kind, { ...env, QUOTA_BYTES: '2000' }, { blobs })
    const { anna, ben, object } = await trio()
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 1500, parts: 2 })).statusCode).toBe(201)
    expect(await h.store.usageBytes(anna.s.accountId)).toBe(1500)
    // noch 500 frei: 600 passt nicht, 400 schon
    const over = await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 600, parts: 1 })
    expect(over.statusCode).toBe(413)
    expect(over.json().code).toBe('limit')
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 400, parts: 1 })).statusCode).toBe(201)
    // das Log sieht die Blobs mit: kein Platz mehr für Einträge
    const log = await req(ben.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: rid(), body: 'x'.repeat(200) }] })
    expect(log.statusCode).toBe(413)
  })

  it('Abo-Seite: Speicher aufgeteilt in Log und Dateien, nur für eigene Bereiche, nie fremde Zahlen', async () => {
    const { anna, ben, vera, object } = await trio()
    // Ben lädt in Annas Bereich hoch, Anna schreibt ins Log: beides zählt bei Anna (Besitzerin), nicht bei Ben
    expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 1500, parts: 2 })).statusCode).toBe(201)
    const before = (await req(anna.s, 'GET', '/v1/billing')).json().usage
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: rid(), body: 'x'.repeat(300) }] })).statusCode).toBe(200)
    const u = (await req(anna.s, 'GET', '/v1/billing')).json().usage
    expect(u.storageFileBytes).toBe(1500)
    expect(u.storageLogBytes).toBe(before.storageLogBytes + 300)
    expect(u.storageBytes).toBe(u.storageLogBytes + u.storageFileBytes)
    expect(u.storageBytes).toBe(await h.store.usageBytes(anna.s.accountId))
    // Mitglieder sehen für Annas Bereich nichts – ihre eigenen Zahlen bleiben leer
    for (const p of [ben, vera]) expect((await req(p.s, 'GET', '/v1/billing')).json().usage).toMatchObject({ storageBytes: 0, storageLogBytes: 0, storageFileBytes: 0 })
    // ohne Anmeldung keine Zahlen
    expect((await h.app.inject({ method: 'GET', url: '/v1/billing' })).statusCode).toBe(401)
  })

  it('entfernt nie abgeschlossene Uploads nach einem Tag (Verwaltung und Speicher)', async () => {
    const { ben, object } = await trio()
    const stale = rid()
    const done = rid()
    for (const id of [stale, done]) {
      expect((await req(ben.s, 'POST', `/v1/objects/${object}/blobs`, { id, size: 10, parts: 1 })).statusCode).toBe(201)
      expect((await put(ben, id, 0, randomBytes(10))).statusCode).toBe(204)
    }
    expect((await req(ben.s, 'POST', `/v1/blobs/${done}/complete`)).statusCode).toBe(200)
    await h.app.sweepBlobs()
    expect(await h.store.getBlob(stale)).not.toBeNull() // noch frisch
    h.clock.t += BLOB_STALE_MS + 1000
    await h.app.sweepBlobs()
    expect(await h.store.getBlob(stale)).toBeNull()
    expect(await blobs.get(partKey(stale, 0))).toBeNull()
    expect(await h.store.getBlob(done)).not.toBeNull()
    expect(await blobs.get(partKey(done, 0))).not.toBeNull()
    const files = await readdir(dir, { recursive: true })
    expect(files.some((f) => f.includes(stale))).toBe(false)
  })
}

describe('Große Dateien (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Große Dateien (Postgres)', () => suite('postgres'))
