// Live artifacts (stage 3, team): signed store entries, check on arrival (owner, admin, role,
// replay), tombstones instead of absence, limits on arrival and private data per person.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { b64, createRecovery, deriveIdentity, sodium, type Identity } from '@protocol'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {}, app: { on: () => undefined } }))

const { getRepo, initContext } = await import('../src/main/context')
const { declareArtifactForTool, publishArtifact } = await import('../src/main/mcp/tools')
const { runtimeCall } = await import('../src/main/runtime/broker')
const { initDatastore, resetStoreLimits } = await import('../src/main/runtime/datastore')
const { setArtifactGuard, setCommentAuthority } = await import('../src/main/sync/artifact-guard')
const { listLocal, readLocal, writeLocal } = await import('../src/main/sync/collab-local')
const { checkIncomingStore, stampStoreRecords, verifyStoreSig } = await import('../src/main/sync/store-sig')

type Rec = { data: Record<string, unknown>; owner: string; by: string; at: string; deleted?: true; sig?: string }

let projectId: string
let artifactId: string
let dataDir: string
let anna: Identity
let bob: Identity
const deps = { listTools: async () => [], callTool: async () => ({}), now: () => Date.now() }
const call = (body: unknown) => runtimeCall(artifactId, getRepo().getArtifact(artifactId)!.version, body, deps)
const ok = async (body: unknown) => {
  const r = await call(body)
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  return r.result as any
}
const valueOf = (path: string): Rec | null => {
  const r = getRepo().db.prepare('SELECT value FROM artifact_store WHERE artifact_id = ? AND path = ?').get(artifactId, path) as { value: string } | undefined
  return r ? (JSON.parse(r.value) as Rec) : null
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'leitstand-store-team-'))
  initContext({ dataDir, deviceName: 'Test' })
  initDatastore()
  projectId = getRepo().createProject({ name: 'Team', path: '/tmp' }).id
  artifactId = publishArtifact({ projectId, threadId: null }, { title: 'Board', html: '<!doctype html><html><head></head><body></body></html>' }).id
  declareArtifactForTool({ projectId, threadId: null }, artifactId, {
    capabilities: { store: { rules: { info: { read: 'view', write: 'admin' }, posts: { read: 'view', write: 'owner' } } } }
  })
  anna = await deriveIdentity((await createRecovery()).entropy)
  bob = await deriveIdentity((await createRecovery()).entropy)
})
afterEach(() => {
  setArtifactGuard(null)
  setCommentAuthority(null)
  resetStoreLimits()
})

describe('Signatures and check on arrival', () => {
  it('own entries are signed; foreign, forged and old ones are discarded', async () => {
    const s = await sodium()
    setCommentAuthority(() => ({ me: 'anna', moderator: false }))
    await ok({ op: 'store.set', path: 'posts/p1', data: { text: 'von Anna' } })
    expect(stampStoreRecords(s, getRepo(), projectId, 'anna', anna.signSecret)).toBe(1)
    const signed = valueOf('posts/p1')!
    expect(verifyStoreSig(s, anna.signPublic, projectId, artifactId, 'store', 'posts/p1', signed)).toBe(true)
    // different area, different path: does not match
    expect(verifyStoreSig(s, anna.signPublic, projectId, artifactId, 'storeadmin', 'posts/p1', signed)).toBe(false)
    expect(verifyStoreSig(s, anna.signPublic, projectId, artifactId, 'store', 'posts/p2', signed)).toBe(false)

    const members = new Map([
      ['anna', { key: anna.signPublic, role: 'editor' }],
      ['bob', { key: bob.signPublic, role: 'editor' }],
      ['viewer', { key: bob.signPublic, role: 'viewer' }]
    ])
    const ctx = { projectId, artifactId, scope: 'store', path: 'posts/p1', rule: 'owner', me: 'carl', complete: false }
    const sign = (who: Identity, r: Rec): Rec => {
      const sig = b64(s.crypto_sign_detached(storeSigBytesOf(s, r), who.signSecret))
      return { ...r, sig }
    }
    const storeSigBytesOf = (s2: typeof s, r: Rec) => storeSig.storeSigBytes(s2, projectId, artifactId, 'store', 'posts/p1', r)
    const later = new Date(Date.parse(signed.at) + 1000).toISOString()

    // Bob overwrites Anna's entry (validly signed by Bob): discarded (owner collection)
    const bobs = sign(bob, { data: { text: 'überschrieben' }, owner: 'anna', by: 'bob', at: later })
    expect(checkIncomingStore(s, ctx, bobs, signed, (a) => members.get(a))).toBe('reject')
    // Bob takes over the entry (owner = bob): discarded
    expect(checkIncomingStore(s, ctx, sign(bob, { data: {}, owner: 'bob', by: 'bob', at: later }), signed, (a) => members.get(a))).toBe('reject')
    // Bob deletes Anna's entry via tombstone: discarded
    expect(checkIncomingStore(s, ctx, sign(bob, { data: {}, owner: 'anna', by: 'bob', at: later, deleted: true }), signed, (a) => members.get(a))).toBe('reject')
    // Anna changes her own: accepted
    expect(checkIncomingStore(s, ctx, sign(anna, { data: { text: 'neu' }, owner: 'anna', by: 'anna', at: later }), signed, (a) => members.get(a))).toBe('accept')
    // forged: "by: anna", but signed by Bob
    expect(checkIncomingStore(s, ctx, sign(bob, { data: { text: 'neu' }, owner: 'anna', by: 'anna', at: later }), signed, (a) => members.get(a))).toBe('reject')
    // replay of an older, validly signed version
    expect(checkIncomingStore(s, ctx, signed, { ...signed, at: later }, (a) => members.get(a))).toBe('reject')
    // without signature: never overwrite
    expect(checkIncomingStore(s, ctx, { data: {}, owner: 'anna', by: 'anna', at: later }, signed, (a) => members.get(a))).toBe('reject')
    // unknown signer: retry later while the member list is incomplete – otherwise discarded
    expect(checkIncomingStore(s, ctx, sign(bob, { data: {}, owner: 'x', by: 'x', at: later }), null, (a) => members.get(a))).toBe('later')
    expect(checkIncomingStore(s, { ...ctx, complete: true }, sign(bob, { data: {}, owner: 'x', by: 'x', at: later }), null, (a) => members.get(a))).toBe('reject')
    // unsigned under own name or "local": never (otherwise this device would sign foreign entries)
    const ictx = { ...ctx, rule: 'interact', path: 'posts/neu' }
    expect(checkIncomingStore(s, ictx, { data: {}, owner: 'carl', by: 'carl', at: later }, null, (a) => members.get(a))).toBe('reject')
    expect(checkIncomingStore(s, ictx, { data: {}, owner: 'local', by: 'local', at: later }, null, (a) => members.get(a))).toBe('reject')
    expect(checkIncomingStore(s, ictx, { data: {}, owner: 'bob', by: 'bob', at: later }, null, (a) => members.get(a))).toBe('accept')
    // time far in the future: discarded
    const far = new Date(Date.now() + 3 * 86_400_000).toISOString()
    expect(checkIncomingStore(s, ctx, sign(anna, { data: {}, owner: 'anna', by: 'anna', at: far }), signed, (a) => members.get(a))).toBe('reject')
    // readers do not write
    const ctx2 = { ...ctx, rule: 'interact', path: 'posts/p1' }
    expect(checkIncomingStore(s, ctx2, sign(bob, { data: {}, owner: 'viewer', by: 'viewer', at: later }), null, (a) => members.get(a))).toBe('reject')
    // admin collection: only owner/admin
    const actx = { projectId, artifactId, scope: 'storeadmin', path: 'info/i1', rule: 'admin', me: 'carl', complete: true }
    const asig = (who: Identity, by: string) => {
      const r: Rec = { data: { t: 1 }, owner: by, by, at: later }
      return { ...r, sig: b64(s.crypto_sign_detached(storeSig.storeSigBytes(s, projectId, artifactId, 'storeadmin', 'info/i1', r), who.signSecret)) }
    }
    expect(checkIncomingStore(s, actx, asig(bob, 'bob'), null, (a) => members.get(a))).toBe('reject')
    expect(checkIncomingStore(s, actx, asig(bob, 'bob'), null, (a) => (a === 'bob' ? { key: bob.signPublic, role: 'admin' } : undefined))).toBe('accept')
  })

  it('writeLocal only takes over what the check accepts; absence deletes nothing', () => {
    const repo = getRepo()
    const before = valueOf('posts/p1')!
    const content = readLocal(repo, dataDir, `store:${artifactId}`, projectId) as { kind: 'store'; title: string; records: Record<string, string> }
    const forged = JSON.stringify({ data: { text: 'böse' }, owner: 'anna', by: 'bob', at: new Date(Date.now() + 5000).toISOString() })
    const fresh = JSON.stringify({ data: { text: 'neu' }, owner: 'bob', by: 'bob', at: new Date().toISOString() })
    const ok2 = writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { ...content, records: { 'posts/p1': forged, 'posts/p9': fresh } }, {
      storeCheck: (_a, _s, path) => (path === 'posts/p1' ? 'reject' : 'accept')
    })
    expect(ok2).toBe(true)
    expect(valueOf('posts/p1')).toEqual(before)
    expect(valueOf('posts/p9')?.owner).toBe('bob')
    // empty state: nothing deleted
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: {} })).toBe(true)
    expect(valueOf('posts/p1')).toEqual(before)
    // "later": false, so that the state is written again
    const other = JSON.stringify({ data: {}, owner: 'x', by: 'x', at: new Date().toISOString() })
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { 'posts/px': other } }, { storeCheck: () => 'later' })).toBe(false)
  })

  it('limits on arrival: oldest first, the same on all devices', () => {
    const repo = getRepo()
    const used = repo.db.prepare("SELECT COUNT(*) AS n FROM artifact_store WHERE artifact_id = ? AND scope <> 'private'").get(artifactId) as { n: number }
    const records: Record<string, string> = {}
    const base = Date.now()
    for (let i = 0; i < 10_010 - used.n; i++) records[`viel/${String(i).padStart(5, '0')}`] = JSON.stringify({ data: {}, owner: 'x', by: 'x', at: new Date(base + i).toISOString() })
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records })).toBe(true)
    const n = repo.db.prepare("SELECT COUNT(*) AS n FROM artifact_store WHERE artifact_id = ? AND scope <> 'private'").get(artifactId) as { n: number }
    expect(n.n).toBe(10_000)
    // the newest are missing
    expect(valueOf(`viel/${String(10_009 - used.n).padStart(5, '0')}`)).toBeNull()
    expect(valueOf('viel/00000')).not.toBeNull()
    repo.db.prepare("DELETE FROM artifact_store WHERE artifact_id = ? AND path LIKE 'viel/%'").run(artifactId)
  })
})

describe('Writing back into the shared document', () => {
  it('a newer entry that was not taken over is not overwritten by the old local state', async () => {
    const Y = await import('yjs')
    const { ingest, render } = await import('../src/main/sync/collab-model')
    const old = JSON.stringify({ data: { v: 1 }, owner: 'anna', by: 'anna', at: new Date(1000).toISOString() })
    const neu = JSON.stringify({ data: { v: 2 }, owner: 'anna', by: 'anna', at: new Date(2000).toISOString() })
    const d = new Y.Doc()
    ingest(d, { kind: 'store', title: '', records: { 'a/1': neu } }, 'remote')
    // locally there is still the old version (e.g. "later"), next to it a new own change
    const mine = JSON.stringify({ data: {}, owner: 'me', by: 'me', at: new Date(3000).toISOString() })
    ingest(d, { kind: 'store', title: '', records: { 'a/1': old, 'b/1': mine } }, 'local')
    const r = render(d) as { records: Record<string, string> }
    expect(r.records['a/1']).toBe(neu)
    expect(r.records['b/1']).toBe(mine)
  })
})

describe('No freezing of paths', () => {
  it('time far in the future or discarded version: own state wins when writing back', async () => {
    const Y = await import('yjs')
    const { ingest, render } = await import('../src/main/sync/collab-model')
    const { storeRejected, storeValueHash } = await import('../src/main/sync/collab-local')
    const future = JSON.stringify({ data: { v: 'eingefroren' }, owner: 'x', by: 'x', at: new Date(Date.now() + 5 * 86_400_000).toISOString() })
    const soon = JSON.stringify({ data: { v: 'fremd' }, owner: 'x', by: 'x', at: new Date(Date.now() + 3_600_000).toISOString() })
    const mine = JSON.stringify({ data: { v: 'meins' }, owner: 'me', by: 'me', at: new Date().toISOString() })
    const d = new Y.Doc()
    ingest(d, { kind: 'store', title: '', records: { 'a/1': future, 'a/2': soon } }, 'remote')
    // remember discarded version (like writeStore on "reject")
    const repo = getRepo()
    const key = `store:${artifactId}` as const
    writeLocal(repo, dataDir, key, projectId, { kind: 'store', title: '', records: { 'a/2': soon } }, { storeCheck: () => 'reject' })
    expect(storeRejected(repo, key).has('a/2')).toBe(true)
    const over = () => {
      const m = storeRejected(repo, key)
      return { has: (p: string, sh: unknown) => typeof sh === 'string' && m.get(p) === storeValueHash(sh) }
    }
    ingest(d, { kind: 'store', title: '', records: { 'a/1': mine, 'a/2': mine } }, 'local', over())
    const r = render(d) as { records: Record<string, string> }
    expect(r.records['a/1']).toBe(mine)
    expect(r.records['a/2']).toBe(mine)
    // a newer, different version at the remembered path is not overwritten
    const newer = JSON.stringify({ data: { v: 'neuer' }, owner: 'x', by: 'x', at: new Date(Date.now() + 7_200_000).toISOString() })
    ingest(d, { kind: 'store', title: '', records: { 'a/2': newer } }, 'remote')
    ingest(d, { kind: 'store', title: '', records: { 'a/2': mine } }, 'local', over())
    expect((render(d) as { records: Record<string, string> }).records['a/2']).toBe(newer)
    // accepted: no longer remembered
    writeLocal(repo, dataDir, key, projectId, { kind: 'store', title: '', records: { 'a/2': soon } }, { storeCheck: () => 'accept' })
    expect(storeRejected(repo, key).has('a/2')).toBe(false)
    repo.db.prepare("DELETE FROM artifact_store WHERE artifact_id = ? AND path LIKE 'a/%'").run(artifactId)
  })
})

describe('Limits and equal time', () => {
  it('changes count with their growth against 5 MB; shrinking ones go through', () => {
    const repo = getRepo()
    const base = new Date(Date.now() - 60_000).getTime()
    const big = (i: number, n: number, t: number) => JSON.stringify({ data: { x: 'y'.repeat(n) }, owner: 'x', by: 'x', at: new Date(t).toISOString(), i })
    // 80 entries of ~68 KB each ≈ 5.4 MB → only as many as fit under 5 MB (rest free < 68 KB)
    const records: Record<string, string> = {}
    for (let i = 0; i < 80; i++) records[`gross/${String(i).padStart(3, '0')}`] = big(i, 68_000, base + i)
    writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records })
    const size = () => (repo.db.prepare("SELECT COALESCE(SUM(LENGTH(value)), 0) AS n FROM artifact_store WHERE artifact_id = ? AND scope <> 'private'").get(artifactId) as { n: number }).n
    expect(size()).toBeLessThanOrEqual(5 * 1024 * 1024)
    const first = 'gross/000'
    const small = JSON.stringify({ data: { x: 'kurz' }, owner: 'x', by: 'x', at: new Date(base + 1000).toISOString() })
    // a small entry growing over the limit: not taken over
    const smallPath = 'gross/klein'
    repo.db.prepare("INSERT OR REPLACE INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, ?, 'store', ?, 'x')").run(artifactId, smallPath, small)
    const before = size()
    const free = 5 * 1024 * 1024 - before
    writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { [smallPath]: big(0, Math.min(free + 1000, 69_000), base + 2000) } })
    expect(free + 1000).toBeLessThan(69_000)
    expect(valueOf(smallPath)).toEqual(JSON.parse(small))
    // shrinking always works
    writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { [first]: JSON.stringify({ data: {}, owner: 'x', by: 'x', at: new Date(base + 3000).toISOString() }) } })
    expect(valueOf(first)?.data).toEqual({})
    repo.db.prepare("DELETE FROM artifact_store WHERE artifact_id = ? AND path LIKE 'gross/%'").run(artifactId)
  })

  it('equal time: the signed version replaces the unsigned one, not the other way round', async () => {
    const s = await sodium()
    const Y = await import('yjs')
    const { ingest, render } = await import('../src/main/sync/collab-model')
    const at = new Date(5000).toISOString()
    const plain = { data: { v: 1 }, owner: 'anna', by: 'anna', at }
    const signed = { ...plain, sig: b64(s.crypto_sign_detached(storeSig.storeSigBytes(s, projectId, artifactId, 'store', 'n/1', plain), anna.signSecret)) }
    const d = new Y.Doc()
    ingest(d, { kind: 'store', title: '', records: { 'n/1': JSON.stringify(plain) } }, 'a')
    ingest(d, { kind: 'store', title: '', records: { 'n/1': JSON.stringify(signed) } }, 'a')
    expect(JSON.parse((render(d) as { records: Record<string, string> }).records['n/1']).sig).toBe(signed.sig)
    ingest(d, { kind: 'store', title: '', records: { 'n/1': JSON.stringify(plain) } }, 'a')
    expect(JSON.parse((render(d) as { records: Record<string, string> }).records['n/1']).sig).toBe(signed.sig)
    const members = (a: string) => (a === 'anna' ? { key: anna.signPublic, role: 'editor' } : undefined)
    const ctx = { projectId, artifactId, scope: 'store', path: 'n/1', rule: 'interact', me: 'carl', complete: true }
    expect(checkIncomingStore(s, ctx, signed, plain, members)).toBe('accept')
    expect(checkIncomingStore(s, ctx, plain, signed, members)).toBe('reject')
    expect(checkIncomingStore(s, ctx, signed, signed, members)).toBe('reject')
  })
})

describe('Deletion as tombstone', () => {
  it('delete leaves a tombstone that reading and queries do not show', async () => {
    await ok({ op: 'store.set', path: 'notizen/n1', data: { a: 1 } })
    expect(await ok({ op: 'store.delete', path: 'notizen/n1' })).toBe(true)
    expect(valueOf('notizen/n1')?.deleted).toBe(true)
    expect(await ok({ op: 'store.get', path: 'notizen/n1' })).toBeNull()
    expect(await ok({ op: 'store.query', collection: 'notizen' })).toEqual([])
    expect(await ok({ op: 'store.delete', path: 'notizen/n1' })).toBe(false)
    // creating anew works, time is after the tombstone
    const t = valueOf('notizen/n1')!.at
    await ok({ op: 'store.set', path: 'notizen/n1', data: { a: 2 } })
    expect(Date.parse(valueOf('notizen/n1')!.at)).toBeGreaterThan(Date.parse(t))
  })
})

describe('Private data per person', () => {
  it('users/<me>/… only for me, never in sync', async () => {
    setCommentAuthority(() => ({ me: 'anna', moderator: false }))
    await ok({ op: 'store.set', path: 'users/anna/notizen/n1', data: { geheim: true } })
    expect((await ok({ op: 'store.get', path: 'users/anna/notizen/n1' })).data).toEqual({ geheim: true })
    // even someone who may only read writes their own private data
    setArtifactGuard(() => 'viewer')
    await ok({ op: 'store.set', path: 'users/anna/notizen/n2', data: { x: 1 } })
    setArtifactGuard(null)
    // admins do not see others' private data
    setCommentAuthority(() => ({ me: 'chef', moderator: true }))
    expect(await call({ op: 'store.get', path: 'users/anna/notizen/n1' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await call({ op: 'store.query', collection: 'users/anna/notizen' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await call({ op: 'store.set', path: 'users/anna/notizen/n3', data: {} })).toMatchObject({ ok: false, code: 'forbidden' })
    // not in the shared state, and it is not smuggled in either
    const repo = getRepo()
    for (const key of [`store:${artifactId}`, `storeadmin:${artifactId}`] as const) {
      const c = readLocal(repo, dataDir, key, projectId) as { records: Record<string, string> }
      expect(Object.keys(c.records).some((p) => p.startsWith('users/'))).toBe(false)
    }
    const evil = JSON.stringify({ data: { x: 1 }, owner: 'chef', by: 'chef', at: new Date(Date.now() + 9000).toISOString() })
    writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { 'users/anna/notizen/n1': evil } })
    expect(valueOf('users/anna/notizen/n1')?.data).toEqual({ geheim: true })
    expect(listLocal(repo, dataDir, projectId).some((l) => String(l.key).startsWith('private'))).toBe(false)
  })
})

const storeSig = await import('../src/main/sync/store-sig')
