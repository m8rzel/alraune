// Live-Artefakte (Stufe 3, Team): signierte Speicher-Einträge, Prüfung beim Eintreffen (owner, admin, Rolle,
// Wiedereinspielen), Grabsteine statt Fehlen, Grenzen beim Eintreffen und private Daten je Person.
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

describe('Signaturen und Prüfung beim Eintreffen', () => {
  it('eigene Einträge werden signiert; fremde, gefälschte und alte werden verworfen', async () => {
    const s = await sodium()
    setCommentAuthority(() => ({ me: 'anna', moderator: false }))
    await ok({ op: 'store.set', path: 'posts/p1', data: { text: 'von Anna' } })
    expect(stampStoreRecords(s, getRepo(), projectId, 'anna', anna.signSecret)).toBe(1)
    const signed = valueOf('posts/p1')!
    expect(verifyStoreSig(s, anna.signPublic, projectId, artifactId, 'store', 'posts/p1', signed)).toBe(true)
    // anderer Bereich, anderer Pfad: passt nicht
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

    // Bob überschreibt Annas Eintrag (gültig signiert von Bob): verworfen (owner-Sammlung)
    const bobs = sign(bob, { data: { text: 'überschrieben' }, owner: 'anna', by: 'bob', at: later })
    expect(checkIncomingStore(s, ctx, bobs, signed, (a) => members.get(a))).toBe('reject')
    // Bob übernimmt den Eintrag (owner = bob): verworfen
    expect(checkIncomingStore(s, ctx, sign(bob, { data: {}, owner: 'bob', by: 'bob', at: later }), signed, (a) => members.get(a))).toBe('reject')
    // Bob löscht Annas Eintrag per Grabstein: verworfen
    expect(checkIncomingStore(s, ctx, sign(bob, { data: {}, owner: 'anna', by: 'bob', at: later, deleted: true }), signed, (a) => members.get(a))).toBe('reject')
    // Anna ändert ihren eigenen: angenommen
    expect(checkIncomingStore(s, ctx, sign(anna, { data: { text: 'neu' }, owner: 'anna', by: 'anna', at: later }), signed, (a) => members.get(a))).toBe('accept')
    // gefälscht: „by: anna“, aber von Bob signiert
    expect(checkIncomingStore(s, ctx, sign(bob, { data: { text: 'neu' }, owner: 'anna', by: 'anna', at: later }), signed, (a) => members.get(a))).toBe('reject')
    // Wiedereinspielen einer älteren, gültig signierten Fassung
    expect(checkIncomingStore(s, ctx, signed, { ...signed, at: later }, (a) => members.get(a))).toBe('reject')
    // ohne Signatur: Überschreiben nie
    expect(checkIncomingStore(s, ctx, { data: {}, owner: 'anna', by: 'anna', at: later }, signed, (a) => members.get(a))).toBe('reject')
    // unbekannter Signierer: später erneut, solange die Mitgliederliste unvollständig ist – sonst verworfen
    expect(checkIncomingStore(s, ctx, sign(bob, { data: {}, owner: 'x', by: 'x', at: later }), null, (a) => members.get(a))).toBe('later')
    expect(checkIncomingStore(s, { ...ctx, complete: true }, sign(bob, { data: {}, owner: 'x', by: 'x', at: later }), null, (a) => members.get(a))).toBe('reject')
    // unsigniert unter eigenem Namen oder „local“: nie (sonst signierte dieses Gerät fremde Einträge)
    const ictx = { ...ctx, rule: 'interact', path: 'posts/neu' }
    expect(checkIncomingStore(s, ictx, { data: {}, owner: 'carl', by: 'carl', at: later }, null, (a) => members.get(a))).toBe('reject')
    expect(checkIncomingStore(s, ictx, { data: {}, owner: 'local', by: 'local', at: later }, null, (a) => members.get(a))).toBe('reject')
    expect(checkIncomingStore(s, ictx, { data: {}, owner: 'bob', by: 'bob', at: later }, null, (a) => members.get(a))).toBe('accept')
    // Zeit weit in der Zukunft: verworfen
    const far = new Date(Date.now() + 3 * 86_400_000).toISOString()
    expect(checkIncomingStore(s, ctx, sign(anna, { data: {}, owner: 'anna', by: 'anna', at: far }), signed, (a) => members.get(a))).toBe('reject')
    // Lesende schreiben nicht
    const ctx2 = { ...ctx, rule: 'interact', path: 'posts/p1' }
    expect(checkIncomingStore(s, ctx2, sign(bob, { data: {}, owner: 'viewer', by: 'viewer', at: later }), null, (a) => members.get(a))).toBe('reject')
    // admin-Sammlung: nur owner/admin
    const actx = { projectId, artifactId, scope: 'storeadmin', path: 'info/i1', rule: 'admin', me: 'carl', complete: true }
    const asig = (who: Identity, by: string) => {
      const r: Rec = { data: { t: 1 }, owner: by, by, at: later }
      return { ...r, sig: b64(s.crypto_sign_detached(storeSig.storeSigBytes(s, projectId, artifactId, 'storeadmin', 'info/i1', r), who.signSecret)) }
    }
    expect(checkIncomingStore(s, actx, asig(bob, 'bob'), null, (a) => members.get(a))).toBe('reject')
    expect(checkIncomingStore(s, actx, asig(bob, 'bob'), null, (a) => (a === 'bob' ? { key: bob.signPublic, role: 'admin' } : undefined))).toBe('accept')
  })

  it('writeLocal übernimmt nur, was die Prüfung annimmt; Fehlen löscht nichts', () => {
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
    // leerer Stand: nichts gelöscht
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: {} })).toBe(true)
    expect(valueOf('posts/p1')).toEqual(before)
    // „later“: false, damit der Stand erneut geschrieben wird
    const other = JSON.stringify({ data: {}, owner: 'x', by: 'x', at: new Date().toISOString() })
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { 'posts/px': other } }, { storeCheck: () => 'later' })).toBe(false)
  })

  it('Grenzen beim Eintreffen: älteste zuerst, auf allen Geräten gleich', () => {
    const repo = getRepo()
    const used = repo.db.prepare("SELECT COUNT(*) AS n FROM artifact_store WHERE artifact_id = ? AND scope <> 'private'").get(artifactId) as { n: number }
    const records: Record<string, string> = {}
    const base = Date.now()
    for (let i = 0; i < 10_010 - used.n; i++) records[`viel/${String(i).padStart(5, '0')}`] = JSON.stringify({ data: {}, owner: 'x', by: 'x', at: new Date(base + i).toISOString() })
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records })).toBe(true)
    const n = repo.db.prepare("SELECT COUNT(*) AS n FROM artifact_store WHERE artifact_id = ? AND scope <> 'private'").get(artifactId) as { n: number }
    expect(n.n).toBe(10_000)
    // die jüngsten fehlen
    expect(valueOf(`viel/${String(10_009 - used.n).padStart(5, '0')}`)).toBeNull()
    expect(valueOf('viel/00000')).not.toBeNull()
    repo.db.prepare("DELETE FROM artifact_store WHERE artifact_id = ? AND path LIKE 'viel/%'").run(artifactId)
  })
})

describe('Zurückschreiben ins gemeinsame Dokument', () => {
  it('ein nicht übernommener, neuerer Eintrag wird vom alten lokalen Stand nicht überschrieben', async () => {
    const Y = await import('yjs')
    const { ingest, render } = await import('../src/main/sync/collab-model')
    const old = JSON.stringify({ data: { v: 1 }, owner: 'anna', by: 'anna', at: new Date(1000).toISOString() })
    const neu = JSON.stringify({ data: { v: 2 }, owner: 'anna', by: 'anna', at: new Date(2000).toISOString() })
    const d = new Y.Doc()
    ingest(d, { kind: 'store', title: '', records: { 'a/1': neu } }, 'remote')
    // lokal steht noch die alte Fassung (z. B. „later“), daneben eine neue eigene Änderung
    const mine = JSON.stringify({ data: {}, owner: 'me', by: 'me', at: new Date(3000).toISOString() })
    ingest(d, { kind: 'store', title: '', records: { 'a/1': old, 'b/1': mine } }, 'local')
    const r = render(d) as { records: Record<string, string> }
    expect(r.records['a/1']).toBe(neu)
    expect(r.records['b/1']).toBe(mine)
  })
})

describe('Kein Einfrieren von Pfaden', () => {
  it('Zeit weit in der Zukunft oder verworfene Fassung: der eigene Stand gewinnt beim Zurückschreiben', async () => {
    const Y = await import('yjs')
    const { ingest, render } = await import('../src/main/sync/collab-model')
    const { storeRejected, storeValueHash } = await import('../src/main/sync/collab-local')
    const future = JSON.stringify({ data: { v: 'eingefroren' }, owner: 'x', by: 'x', at: new Date(Date.now() + 5 * 86_400_000).toISOString() })
    const soon = JSON.stringify({ data: { v: 'fremd' }, owner: 'x', by: 'x', at: new Date(Date.now() + 3_600_000).toISOString() })
    const mine = JSON.stringify({ data: { v: 'meins' }, owner: 'me', by: 'me', at: new Date().toISOString() })
    const d = new Y.Doc()
    ingest(d, { kind: 'store', title: '', records: { 'a/1': future, 'a/2': soon } }, 'remote')
    // verworfene Fassung merken (wie writeStore bei „reject“)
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
    // eine neuere, andere Fassung am gemerkten Pfad wird nicht überschrieben
    const newer = JSON.stringify({ data: { v: 'neuer' }, owner: 'x', by: 'x', at: new Date(Date.now() + 7_200_000).toISOString() })
    ingest(d, { kind: 'store', title: '', records: { 'a/2': newer } }, 'remote')
    ingest(d, { kind: 'store', title: '', records: { 'a/2': mine } }, 'local', over())
    expect((render(d) as { records: Record<string, string> }).records['a/2']).toBe(newer)
    // angenommen: nicht mehr gemerkt
    writeLocal(repo, dataDir, key, projectId, { kind: 'store', title: '', records: { 'a/2': soon } }, { storeCheck: () => 'accept' })
    expect(storeRejected(repo, key).has('a/2')).toBe(false)
    repo.db.prepare("DELETE FROM artifact_store WHERE artifact_id = ? AND path LIKE 'a/%'").run(artifactId)
  })
})

describe('Grenzen und gleiche Zeit', () => {
  it('Änderungen zählen mit ihrem Zuwachs gegen 5 MB; schrumpfende gehen durch', () => {
    const repo = getRepo()
    const base = new Date(Date.now() - 60_000).getTime()
    const big = (i: number, n: number, t: number) => JSON.stringify({ data: { x: 'y'.repeat(n) }, owner: 'x', by: 'x', at: new Date(t).toISOString(), i })
    // 80 Einträge à ~68 KB ≈ 5,4 MB → nur so viele, wie unter 5 MB passen (Rest frei < 68 KB)
    const records: Record<string, string> = {}
    for (let i = 0; i < 80; i++) records[`gross/${String(i).padStart(3, '0')}`] = big(i, 68_000, base + i)
    writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records })
    const size = () => (repo.db.prepare("SELECT COALESCE(SUM(LENGTH(value)), 0) AS n FROM artifact_store WHERE artifact_id = ? AND scope <> 'private'").get(artifactId) as { n: number }).n
    expect(size()).toBeLessThanOrEqual(5 * 1024 * 1024)
    const first = 'gross/000'
    const small = JSON.stringify({ data: { x: 'kurz' }, owner: 'x', by: 'x', at: new Date(base + 1000).toISOString() })
    // wächst ein kleiner Eintrag über die Grenze: nicht übernommen
    const smallPath = 'gross/klein'
    repo.db.prepare("INSERT OR REPLACE INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, ?, 'store', ?, 'x')").run(artifactId, smallPath, small)
    const before = size()
    const free = 5 * 1024 * 1024 - before
    writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { [smallPath]: big(0, Math.min(free + 1000, 69_000), base + 2000) } })
    expect(free + 1000).toBeLessThan(69_000)
    expect(valueOf(smallPath)).toEqual(JSON.parse(small))
    // schrumpfen geht immer
    writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { [first]: JSON.stringify({ data: {}, owner: 'x', by: 'x', at: new Date(base + 3000).toISOString() }) } })
    expect(valueOf(first)?.data).toEqual({})
    repo.db.prepare("DELETE FROM artifact_store WHERE artifact_id = ? AND path LIKE 'gross/%'").run(artifactId)
  })

  it('gleiche Zeit: die signierte Fassung ersetzt die unsignierte, nicht umgekehrt', async () => {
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

describe('Löschen als Grabstein', () => {
  it('delete hinterlässt einen Grabstein, den Lesen und Abfragen nicht zeigen', async () => {
    await ok({ op: 'store.set', path: 'notizen/n1', data: { a: 1 } })
    expect(await ok({ op: 'store.delete', path: 'notizen/n1' })).toBe(true)
    expect(valueOf('notizen/n1')?.deleted).toBe(true)
    expect(await ok({ op: 'store.get', path: 'notizen/n1' })).toBeNull()
    expect(await ok({ op: 'store.query', collection: 'notizen' })).toEqual([])
    expect(await ok({ op: 'store.delete', path: 'notizen/n1' })).toBe(false)
    // neu anlegen geht, Zeit liegt nach dem Grabstein
    const t = valueOf('notizen/n1')!.at
    await ok({ op: 'store.set', path: 'notizen/n1', data: { a: 2 } })
    expect(Date.parse(valueOf('notizen/n1')!.at)).toBeGreaterThan(Date.parse(t))
  })
})

describe('Private Daten je Person', () => {
  it('users/<ich>/… nur für mich, nie im Abgleich', async () => {
    setCommentAuthority(() => ({ me: 'anna', moderator: false }))
    await ok({ op: 'store.set', path: 'users/anna/notizen/n1', data: { geheim: true } })
    expect((await ok({ op: 'store.get', path: 'users/anna/notizen/n1' })).data).toEqual({ geheim: true })
    // auch wer nur lesen darf, schreibt seine eigenen privaten Daten
    setArtifactGuard(() => 'viewer')
    await ok({ op: 'store.set', path: 'users/anna/notizen/n2', data: { x: 1 } })
    setArtifactGuard(null)
    // Admins sehen fremde private Daten nicht
    setCommentAuthority(() => ({ me: 'chef', moderator: true }))
    expect(await call({ op: 'store.get', path: 'users/anna/notizen/n1' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await call({ op: 'store.query', collection: 'users/anna/notizen' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await call({ op: 'store.set', path: 'users/anna/notizen/n3', data: {} })).toMatchObject({ ok: false, code: 'forbidden' })
    // nicht im gemeinsamen Stand, eingeschleust wird es auch nicht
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
