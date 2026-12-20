// Rechte je Artefakt (Doc/Design/Whiteboard) im Log eines geteilten Projekts – gegen SQLite und mit ALRAUNE_TEST_PG gegen Postgres.
// Mutationsprobe: ohne checkArtifactWrite in POST …/log bzw. …/compact schlagen „sperrt Schreiben …“ und „Verdichten …“ fehl.
import {
  ARTIFACT_ENTRY_PREFIX,
  SERVER_FEATURE_STORE_ADMIN,
  artifactEntryId,
  artifactTag,
  artifactTagOf,
  commentEntryId,
  commentTagOf,
  crdtTagOf,
  storeAdminEntryId,
  storeAdminTagOf,
  type MemberGrant,
} from '@alraune/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { harness, PG_URL, type Harness } from './helpers'
import { grantFor, person, requester, rid, sharedSpace, target, type Person } from './share-helpers'

const hash = (): string => rid(16) // 22 Zeichen base64url wie die echte Kennung

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  beforeEach(async () => {
    h = await harness(kind)
  })
  afterEach(async () => {
    await h.close()
  })
  const req = requester(() => h)

  async function team() {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const cleo = await person(h, 'cleo@example.org')
    const sp = await sharedSpace(req, anna)
    const add = async (p: Person, role: MemberGrant['role']) =>
      expect((await req(anna.s, 'POST', `/v1/spaces/${sp.space}/members`, await grantFor(anna.id, sp.space, target(p), role, 1, sp.key))).statusCode).toBe(201)
    await add(ben, 'editor')
    await add(cleo, 'editor')
    const docA = await artifactTag(sp.object, 'doc:doc_aaaaaaaaaaaa')
    const docB = await artifactTag(sp.object, 'design:art_bbbbbbbbbbbb')
    return { anna, ben, cleo, ...sp, docA, docB }
  }
  const append = (p: Person, object: string, ids: string[]) =>
    req(p.s, 'POST', `/v1/objects/${object}/log`, { entries: ids.map((id) => ({ id, body: 'a1.x' })), keyVersion: 1 })

  it('Marke und Kennung: fest, 22 Zeichen, nicht mit älteren Kennungen zu verwechseln', async () => {
    const t = await artifactTag('obj1', 'doc:doc_1')
    expect(t).toHaveLength(22)
    expect(await artifactTag('obj1', 'doc:doc_1')).toBe(t)
    expect(await artifactTag('obj2', 'doc:doc_1')).not.toBe(t)
    const e = artifactEntryId(t, hash())
    expect(e.startsWith(ARTIFACT_ENTRY_PREFIX)).toBe(true)
    expect(artifactTagOf(e)).toBe(t)
    // ältere Yjs-Kennung (yjs- + 22) und gewöhnliche Datensätze haben keine Marke
    expect(artifactTagOf('yjs-a' + 'b'.repeat(21))).toBeNull()
    expect(artifactTagOf('abc')).toBeNull()
  })

  it('sperrt Schreiben an einem eingeschränkten Artefakt – für das Konto und für „alle“', async () => {
    const { anna, ben, cleo, object, docA, docB } = await team()
    // vorher: alle schreiben
    expect((await append(ben, object, [artifactEntryId(docA, hash())])).statusCode).toBe(200)
    // ben darf docA nur lesen
    const put = await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'viewer' })
    expect(put.statusCode).toBe(200)
    expect(put.json()).toEqual([{ tag: docA, account: ben.s.accountId, role: 'viewer' }])
    const denied = await append(ben, object, [artifactEntryId(docA, hash())])
    expect(denied.statusCode).toBe(403)
    // ein Stapel mit einem gesperrten Eintrag wird ganz abgelehnt (nichts davon landet im Log)
    const before = (await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries.length
    expect((await append(ben, object, [artifactEntryId(docB, hash()), artifactEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries.length).toBe(before)
    // anderes Artefakt, gewöhnliche Datensätze: weiter erlaubt
    expect((await append(ben, object, [artifactEntryId(docB, hash()), 'msg-eintrag'])).statusCode).toBe(200)
    // Umgehung ohne Marke (alte Yjs-Kennung): abgelehnt, solange ben irgendwo eingeschränkt ist
    expect((await append(ben, object, ['yjs-' + hash()])).statusCode).toBe(403)
    // cleo ist nicht betroffen, anna (owner) nie
    expect((await append(cleo, object, [artifactEntryId(docA, hash()), 'yjs-' + hash()])).statusCode).toBe(200)
    expect((await append(anna, object, [artifactEntryId(docA, hash())])).statusCode).toBe(200)
    // „alle“ (außer owner/admin): jetzt auch cleo; Kommentieren schreibt am Artefakt ebenfalls nicht
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: '*', role: 'commenter' })).statusCode).toBe(200)
    expect((await append(cleo, object, [artifactEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await append(anna, object, [artifactEntryId(docA, hash())])).statusCode).toBe(200)
    // aufheben
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: '*', role: null })).statusCode).toBe(200)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: null })).statusCode).toBe(200)
    expect((await append(ben, object, [artifactEntryId(docA, hash()), 'yjs-' + hash()])).statusCode).toBe(200)
  })

  it('Kommentare: „Nur kommentieren“ erlaubt sie, „Nur lesen“ nicht; commenter im Bereich nur Kommentare, viewer nichts', async () => {
    const { anna, ben, cleo, object, space, key, docA, docB } = await team()
    const c = commentEntryId(docA, hash())
    expect(commentTagOf(c)).toBe(docA)
    expect(commentTagOf(artifactEntryId(docA, hash()))).toBeNull()
    expect(artifactTagOf(c)).toBeNull()
    // ben darf docA nur kommentieren: Kommentar ja, Yjs nein
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'commenter' })).statusCode).toBe(200)
    expect((await append(ben, object, [commentEntryId(docA, hash())])).statusCode).toBe(200)
    expect((await append(ben, object, [artifactEntryId(docA, hash())])).statusCode).toBe(403)
    // „Nur lesen“: auch keine Kommentare (ganzer Stapel abgelehnt), am anderen Artefakt weiter
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: '*', role: 'viewer' })).statusCode).toBe(200)
    expect((await append(ben, object, [commentEntryId(docB, hash()), commentEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await append(cleo, object, [commentEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await append(cleo, object, [commentEntryId(docB, hash())])).statusCode).toBe(200)
    expect((await append(anna, object, [commentEntryId(docA, hash())])).statusCode).toBe(200)
    // Rolle im Bereich: commenter schreibt nur Kommentar-Einträge, viewer gar nichts
    const dora = await person(h, 'dora@example.org')
    const emil = await person(h, 'emil@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'commenter', 1, key))).statusCode).toBe(201)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(emil), 'viewer', 1, key))).statusCode).toBe(201)
    expect((await append(dora, object, [commentEntryId(docB, hash())])).statusCode).toBe(200)
    expect((await append(dora, object, ['msg-eintrag'])).statusCode).toBe(403)
    expect((await append(dora, object, [commentEntryId(docB, hash()), artifactEntryId(docB, hash())])).statusCode).toBe(403)
    expect((await append(dora, object, [commentEntryId(docA, hash())])).statusCode).toBe(403) // '*' viewer an docA gilt auch hier
    expect((await append(emil, object, [commentEntryId(docB, hash())])).statusCode).toBe(403)
    // Verdichten löscht keine Kommentare
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: artifactEntryId(docB, hash()), body: 'a1.x' }, remove: [c], keyVersion: 1 })).statusCode).toBe(400)
  })

  it('Verdichten: weder Momentaufnahme noch Löschen an einem eingeschränkten Artefakt', async () => {
    const { anna, ben, object, docA, docB } = await team()
    const a1 = artifactEntryId(docA, hash())
    const b1 = artifactEntryId(docB, hash())
    expect((await append(anna, object, [a1, b1])).statusCode).toBe(200)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'viewer' })).statusCode).toBe(200)
    const compact = (entry: string, remove: string[]) =>
      req(ben.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: entry, body: 'a1.snap' }, remove, keyVersion: 1 })
    // Momentaufnahme an docA
    expect((await compact(artifactEntryId(docA, hash()), [])).statusCode).toBe(403)
    // docA-Einträge über eine docB-Momentaufnahme löschen
    expect((await compact(artifactEntryId(docB, hash()), [a1])).statusCode).toBe(403)
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries.map((e: { id: string }) => e.id)).toContain(a1)
    // eigenes, freies Artefakt verdichten geht
    expect((await compact(artifactEntryId(docB, hash()), [b1])).statusCode).toBe(200)
  })

  it('Admin-Speicher von Live-Seiten (yjs-s): nur owner/admin, Anhängen und Verdichten', async () => {
    const { anna, ben, cleo, space, object, key } = await team()
    expect((await req(anna.s, 'GET', '/v1/info')).json().features).toContain(SERVER_FEATURE_STORE_ADMIN)
    const adm = await artifactTag(object, 'storeadmin:art_bbbbbbbbbbbb')
    const st = await artifactTag(object, 'store:art_bbbbbbbbbbbb')
    const s1 = storeAdminEntryId(adm, hash())
    expect(storeAdminTagOf(s1)).toBe(adm)
    expect(artifactTagOf(s1)).toBeNull()
    expect(crdtTagOf(s1)).toBe(adm)
    // ältere Yjs-Kennungen, die zufällig mit 'yjs-s' beginnen, sind keine Admin-Kennungen (editor darf sie anhängen)
    expect(storeAdminTagOf('yjs-s' + 'x'.repeat(21))).toBeNull()
    expect((await append(ben, object, ['yjs-s' + 'x'.repeat(21)])).statusCode).toBe(200)
    // owner darf, editor nicht (auch nicht gemischt im Stapel)
    expect((await append(anna, object, [s1])).statusCode).toBe(200)
    expect((await append(ben, object, [storeAdminEntryId(adm, hash())])).statusCode).toBe(403)
    expect((await append(ben, object, [artifactEntryId(st, hash()), storeAdminEntryId(adm, hash())])).statusCode).toBe(403)
    // gewöhnlicher Speicher (yjs-a) bleibt für editor offen
    expect((await append(ben, object, [artifactEntryId(st, hash())])).statusCode).toBe(200)
    // admin darf
    const dora = await person(h, 'dora@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'admin', 1, key))).statusCode).toBe(201)
    expect((await append(dora, object, [storeAdminEntryId(adm, hash())])).statusCode).toBe(200)
    // Verdichten: editor weder Momentaufnahme noch Löschen von yjs-s
    const compact = (p: Person, entry: string, remove: string[]) => req(p.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: entry, body: 'a1.snap' }, remove, keyVersion: 1 })
    expect((await compact(ben, storeAdminEntryId(adm, hash()), [])).statusCode).toBe(403)
    expect((await compact(ben, artifactEntryId(st, hash()), [s1])).statusCode).toBe(403)
    expect((await compact(anna, storeAdminEntryId(adm, hash()), [s1])).statusCode).toBe(200)
    // Einschränkung an der Marke gilt auch für yjs-s (eingeschränktes Konto bekommt nicht „aktuelle App-Version“)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: st, account: cleo.s.accountId, role: 'viewer' })).statusCode).toBe(200)
    expect((await append(cleo, object, [artifactEntryId(st, hash())])).statusCode).toBe(403)
    const r = await append(cleo, object, [storeAdminEntryId(adm, hash())])
    expect(r.statusCode).toBe(403)
    expect(r.json().error).toMatch(/Besitzer und Admins/)
    // Viewer/Commenter im Bereich schreiben auch hier nicht
    const emil = await person(h, 'emil@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(emil), 'commenter', 1, key))).statusCode).toBe(201)
    expect((await append(emil, object, [artifactEntryId(st, hash())])).statusCode).toBe(403)
    expect((await append(emil, object, [storeAdminEntryId(adm, hash())])).statusCode).toBe(403)
  })

  it('Verwalten: nur owner/admin, keine Einschränkung von owner/admin, Mitglieder sehen nur ihre', async () => {
    const { anna, ben, cleo, space, object, docA, key } = await team()
    const dora = await person(h, 'dora@example.org')
    // editor darf nicht festlegen
    expect((await req(ben.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: cleo.s.accountId, role: 'viewer' })).statusCode).toBe(403)
    // owner nicht einschränkbar
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: anna.s.accountId, role: 'viewer' })).statusCode).toBe(403)
    // Nicht-Mitglied: 404; ungültige Eingaben: 400
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: dora.s.accountId, role: 'viewer' })).statusCode).toBe(404)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: 'kurz', account: ben.s.accountId, role: 'viewer' })).statusCode).toBe(400)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'editor' })).statusCode).toBe(400)
    // Fremde sehen das Objekt nicht
    expect((await req(dora.s, 'GET', `/v1/objects/${object}/rights`)).statusCode).toBe(404)
    await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'viewer' })
    await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: cleo.s.accountId, role: 'commenter' })
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/rights`)).json()).toHaveLength(2)
    expect((await req(ben.s, 'GET', `/v1/objects/${object}/rights`)).json()).toEqual([{ tag: docA, account: ben.s.accountId, role: 'viewer' }])
    // admin darf festlegen, aber keinen anderen admin einschränken
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'admin', 1, key))).statusCode).toBe(201)
    expect((await req(dora.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: cleo.s.accountId, role: null })).statusCode).toBe(200)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: dora.s.accountId, role: 'viewer' })).statusCode).toBe(403)
    // Entfernen räumt die Einschränkungen des Mitglieds mit ab
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${ben.s.accountId}`)).statusCode).toBe(204)
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/rights`)).json()).toEqual([])
  })
}

describe('Rechte je Artefakt (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Rechte je Artefakt (Postgres)', () => suite('postgres'))
