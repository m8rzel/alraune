// Permissions per artifact (doc/design/whiteboard) in the log of a shared project – against SQLite and with ALRAUNE_TEST_PG against Postgres.
// Mutation probe: without checkArtifactWrite in POST …/log or …/compact, "locks writing …" and "compaction …" fail.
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

const hash = (): string => rid(16) // 22 characters base64url like the real identifier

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

  it('tag and identifier: fixed, 22 characters, not to be confused with older identifiers', async () => {
    const t = await artifactTag('obj1', 'doc:doc_1')
    expect(t).toHaveLength(22)
    expect(await artifactTag('obj1', 'doc:doc_1')).toBe(t)
    expect(await artifactTag('obj2', 'doc:doc_1')).not.toBe(t)
    const e = artifactEntryId(t, hash())
    expect(e.startsWith(ARTIFACT_ENTRY_PREFIX)).toBe(true)
    expect(artifactTagOf(e)).toBe(t)
    // older Yjs identifier (yjs- + 22) and ordinary records have no tag
    expect(artifactTagOf('yjs-a' + 'b'.repeat(21))).toBeNull()
    expect(artifactTagOf('abc')).toBeNull()
  })

  it('locks writing on a restricted artifact – for the account and for "everyone"', async () => {
    const { anna, ben, cleo, object, docA, docB } = await team()
    // before: everyone writes
    expect((await append(ben, object, [artifactEntryId(docA, hash())])).statusCode).toBe(200)
    // ben may only read docA
    const put = await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'viewer' })
    expect(put.statusCode).toBe(200)
    expect(put.json()).toEqual([{ tag: docA, account: ben.s.accountId, role: 'viewer' }])
    const denied = await append(ben, object, [artifactEntryId(docA, hash())])
    expect(denied.statusCode).toBe(403)
    // a batch with one locked entry is rejected entirely (none of it ends up in the log)
    const before = (await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries.length
    expect((await append(ben, object, [artifactEntryId(docB, hash()), artifactEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries.length).toBe(before)
    // other artifact, ordinary records: still allowed
    expect((await append(ben, object, [artifactEntryId(docB, hash()), 'msg-eintrag'])).statusCode).toBe(200)
    // bypass without tag (old Yjs identifier): rejected as long as ben is restricted anywhere
    expect((await append(ben, object, ['yjs-' + hash()])).statusCode).toBe(403)
    // cleo is not affected, anna (owner) never
    expect((await append(cleo, object, [artifactEntryId(docA, hash()), 'yjs-' + hash()])).statusCode).toBe(200)
    expect((await append(anna, object, [artifactEntryId(docA, hash())])).statusCode).toBe(200)
    // "everyone" (except owner/admin): now cleo too; commenting does not write to the artifact either
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: '*', role: 'commenter' })).statusCode).toBe(200)
    expect((await append(cleo, object, [artifactEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await append(anna, object, [artifactEntryId(docA, hash())])).statusCode).toBe(200)
    // remove
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: '*', role: null })).statusCode).toBe(200)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: null })).statusCode).toBe(200)
    expect((await append(ben, object, [artifactEntryId(docA, hash()), 'yjs-' + hash()])).statusCode).toBe(200)
  })

  it('comments: "Comment only" allows them, "Read only" does not; commenter in the space only comments, viewer nothing', async () => {
    const { anna, ben, cleo, object, space, key, docA, docB } = await team()
    const c = commentEntryId(docA, hash())
    expect(commentTagOf(c)).toBe(docA)
    expect(commentTagOf(artifactEntryId(docA, hash()))).toBeNull()
    expect(artifactTagOf(c)).toBeNull()
    // ben may only comment on docA: comment yes, Yjs no
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'commenter' })).statusCode).toBe(200)
    expect((await append(ben, object, [commentEntryId(docA, hash())])).statusCode).toBe(200)
    expect((await append(ben, object, [artifactEntryId(docA, hash())])).statusCode).toBe(403)
    // "Read only": no comments either (whole batch rejected), on the other artifact still allowed
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: '*', role: 'viewer' })).statusCode).toBe(200)
    expect((await append(ben, object, [commentEntryId(docB, hash()), commentEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await append(cleo, object, [commentEntryId(docA, hash())])).statusCode).toBe(403)
    expect((await append(cleo, object, [commentEntryId(docB, hash())])).statusCode).toBe(200)
    expect((await append(anna, object, [commentEntryId(docA, hash())])).statusCode).toBe(200)
    // role in the space: commenter only writes comment entries, viewer nothing at all
    const dora = await person(h, 'dora@example.org')
    const emil = await person(h, 'emil@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'commenter', 1, key))).statusCode).toBe(201)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(emil), 'viewer', 1, key))).statusCode).toBe(201)
    expect((await append(dora, object, [commentEntryId(docB, hash())])).statusCode).toBe(200)
    expect((await append(dora, object, ['msg-eintrag'])).statusCode).toBe(403)
    expect((await append(dora, object, [commentEntryId(docB, hash()), artifactEntryId(docB, hash())])).statusCode).toBe(403)
    expect((await append(dora, object, [commentEntryId(docA, hash())])).statusCode).toBe(403) // '*' viewer on docA applies here too
    expect((await append(emil, object, [commentEntryId(docB, hash())])).statusCode).toBe(403)
    // compaction does not delete comments
    expect((await req(anna.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: artifactEntryId(docB, hash()), body: 'a1.x' }, remove: [c], keyVersion: 1 })).statusCode).toBe(400)
  })

  it('compaction: neither snapshot nor deletion on a restricted artifact', async () => {
    const { anna, ben, object, docA, docB } = await team()
    const a1 = artifactEntryId(docA, hash())
    const b1 = artifactEntryId(docB, hash())
    expect((await append(anna, object, [a1, b1])).statusCode).toBe(200)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'viewer' })).statusCode).toBe(200)
    const compact = (entry: string, remove: string[]) =>
      req(ben.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: entry, body: 'a1.snap' }, remove, keyVersion: 1 })
    // snapshot on docA
    expect((await compact(artifactEntryId(docA, hash()), [])).statusCode).toBe(403)
    // delete docA entries via a docB snapshot
    expect((await compact(artifactEntryId(docB, hash()), [a1])).statusCode).toBe(403)
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/log`)).json().entries.map((e: { id: string }) => e.id)).toContain(a1)
    // compacting an own, unrestricted artifact works
    expect((await compact(artifactEntryId(docB, hash()), [b1])).statusCode).toBe(200)
  })

  it('admin storage of live pages (yjs-s): only owner/admin, appending and compaction', async () => {
    const { anna, ben, cleo, space, object, key } = await team()
    expect((await req(anna.s, 'GET', '/v1/info')).json().features).toContain(SERVER_FEATURE_STORE_ADMIN)
    const adm = await artifactTag(object, 'storeadmin:art_bbbbbbbbbbbb')
    const st = await artifactTag(object, 'store:art_bbbbbbbbbbbb')
    const s1 = storeAdminEntryId(adm, hash())
    expect(storeAdminTagOf(s1)).toBe(adm)
    expect(artifactTagOf(s1)).toBeNull()
    expect(crdtTagOf(s1)).toBe(adm)
    // older Yjs identifiers that happen to start with 'yjs-s' are not admin identifiers (editor may append them)
    expect(storeAdminTagOf('yjs-s' + 'x'.repeat(21))).toBeNull()
    expect((await append(ben, object, ['yjs-s' + 'x'.repeat(21)])).statusCode).toBe(200)
    // owner may, editor not (not even mixed in the batch)
    expect((await append(anna, object, [s1])).statusCode).toBe(200)
    expect((await append(ben, object, [storeAdminEntryId(adm, hash())])).statusCode).toBe(403)
    expect((await append(ben, object, [artifactEntryId(st, hash()), storeAdminEntryId(adm, hash())])).statusCode).toBe(403)
    // ordinary storage (yjs-a) stays open for editor
    expect((await append(ben, object, [artifactEntryId(st, hash())])).statusCode).toBe(200)
    // admin may
    const dora = await person(h, 'dora@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'admin', 1, key))).statusCode).toBe(201)
    expect((await append(dora, object, [storeAdminEntryId(adm, hash())])).statusCode).toBe(200)
    // compaction: editor neither snapshot nor deletion of yjs-s
    const compact = (p: Person, entry: string, remove: string[]) => req(p.s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: entry, body: 'a1.snap' }, remove, keyVersion: 1 })
    expect((await compact(ben, storeAdminEntryId(adm, hash()), [])).statusCode).toBe(403)
    expect((await compact(ben, artifactEntryId(st, hash()), [s1])).statusCode).toBe(403)
    expect((await compact(anna, storeAdminEntryId(adm, hash()), [s1])).statusCode).toBe(200)
    // restriction on the tag also applies to yjs-s (restricted account does not get "current app version")
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: st, account: cleo.s.accountId, role: 'viewer' })).statusCode).toBe(200)
    expect((await append(cleo, object, [artifactEntryId(st, hash())])).statusCode).toBe(403)
    const r = await append(cleo, object, [storeAdminEntryId(adm, hash())])
    expect(r.statusCode).toBe(403)
    expect(r.json().error).toMatch(/owners and admins/)
    // viewer/commenter in the space do not write here either
    const emil = await person(h, 'emil@example.org')
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(emil), 'commenter', 1, key))).statusCode).toBe(201)
    expect((await append(emil, object, [artifactEntryId(st, hash())])).statusCode).toBe(403)
    expect((await append(emil, object, [storeAdminEntryId(adm, hash())])).statusCode).toBe(403)
  })

  it('managing: only owner/admin, no restriction of owner/admin, members only see their own', async () => {
    const { anna, ben, cleo, space, object, docA, key } = await team()
    const dora = await person(h, 'dora@example.org')
    // editor may not set
    expect((await req(ben.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: cleo.s.accountId, role: 'viewer' })).statusCode).toBe(403)
    // owner cannot be restricted
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: anna.s.accountId, role: 'viewer' })).statusCode).toBe(403)
    // non-member: 404; invalid input: 400
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: dora.s.accountId, role: 'viewer' })).statusCode).toBe(404)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: 'kurz', account: ben.s.accountId, role: 'viewer' })).statusCode).toBe(400)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'editor' })).statusCode).toBe(400)
    // strangers do not see the object
    expect((await req(dora.s, 'GET', `/v1/objects/${object}/rights`)).statusCode).toBe(404)
    await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: ben.s.accountId, role: 'viewer' })
    await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: cleo.s.accountId, role: 'commenter' })
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/rights`)).json()).toHaveLength(2)
    expect((await req(ben.s, 'GET', `/v1/objects/${object}/rights`)).json()).toEqual([{ tag: docA, account: ben.s.accountId, role: 'viewer' }])
    // admin may set, but not restrict another admin
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, target(dora), 'admin', 1, key))).statusCode).toBe(201)
    expect((await req(dora.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: cleo.s.accountId, role: null })).statusCode).toBe(200)
    expect((await req(anna.s, 'PUT', `/v1/objects/${object}/rights`, { tag: docA, account: dora.s.accountId, role: 'viewer' })).statusCode).toBe(403)
    // removal also clears the member's restrictions
    expect((await req(anna.s, 'DELETE', `/v1/spaces/${space}/members/${ben.s.accountId}`)).statusCode).toBe(204)
    expect((await req(anna.s, 'GET', `/v1/objects/${object}/rights`)).json()).toEqual([])
  })
}

describe('Permissions per artifact (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Permissions per artifact (Postgres)', () => suite('postgres'))
