// Live artifacts (stage 2): store (paths, rules per collection, queries, limits), saving files and end to end
// via the real runtime script (use("store") with onSnapshot, use("downloads")).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Y from 'yjs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {}, app: { on: () => undefined } }))

const { getRepo, initContext } = await import('../src/main/context')
const { declareArtifactForTool, publishArtifact } = await import('../src/main/mcp/tools')
const { ManifestError, validateManifest } = await import('../src/main/runtime/manifest')
const { runtimeCall, runtimeInfo, resetDownloadLimits, safeDownloadName, LIMITS } = await import('../src/main/runtime/broker')
const { initDatastore, resetStoreLimits } = await import('../src/main/runtime/datastore')
const { STORE_LIMITS, checkQuery, mergePatch, rulePattern, runQuery } = await import('../src/main/runtime/store-model')
const { RUNTIME_SCRIPT } = await import('../src/main/runtime/page-script')
const { setArtifactGuard, setCommentAuthority } = await import('../src/main/sync/artifact-guard')
const { listLocal, readLocal, writeLocal } = await import('../src/main/sync/collab-local')
const { ingest, render } = await import('../src/main/sync/collab-model')
const { readLog } = await import('../src/main/runtime/store')

let projectId: string
let artifactId: string
let dataDir: string
const saved: { name: string; data: Uint8Array }[] = []
const deps = {
  listTools: async () => [],
  callTool: async () => ({}),
  now: () => Date.now(),
  saveFile: async (name: string, data: Uint8Array) => {
    saved.push({ name, data })
    return `/tmp/${name}`
  }
}
const call = (body: unknown) => runtimeCall(artifactId, getRepo().getArtifact(artifactId)!.version, body, deps)
const ok = async (body: unknown) => {
  const r = await call(body)
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  return r.result as any
}

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'leitstand-store-'))
  initContext({ dataDir, deviceName: 'Test' })
  initDatastore()
  projectId = getRepo().createProject({ name: 'Live', path: '/tmp' }).id
  artifactId = publishArtifact({ projectId, threadId: null }, { title: 'Board', html: '<!doctype html><html><head></head><body></body></html>' }).id
  declareArtifactForTool({ projectId, threadId: null }, artifactId, {
    capabilities: {
      store: { rules: { ankuendigungen: { read: 'view', write: 'admin' }, 'raeume/*/nachrichten': { read: 'view', write: 'owner' }, privat: { read: 'owner', write: 'owner' } } },
      downloads: true
    }
  })
})
beforeEach(() => {
  resetStoreLimits()
  resetDownloadLimits()
  saved.length = 0
})
afterEach(() => {
  setArtifactGuard(null)
  setCommentAuthority(null)
})

describe('Manifest with store and files', () => {
  it('accepts store and downloads, also without mcp', () => {
    const m = validateManifest({ runtime: 1, capabilities: { store: { rules: { 'a/*/b': { read: 'view', write: 'owner' } } }, downloads: true } })
    expect(m.capabilities).toEqual({ store: { rules: { 'a/*/b': { read: 'view', write: 'owner' } } }, downloads: {} })
    expect(validateManifest({ runtime: 1, capabilities: { store: {} } }).capabilities.store).toEqual({})
  })
  it('rejects empty capabilities, wrong rule keys and levels', () => {
    const bad = [
      { runtime: 1, capabilities: {} },
      { runtime: 1, capabilities: { store: { rules: { 'a/b': { read: 'view', write: 'view' } } } } },
      { runtime: 1, capabilities: { store: { rules: { 'a/*': { read: 'view', write: 'view' } } } } },
      { runtime: 1, capabilities: { store: { rules: { a: { read: 'alle', write: 'view' } } } } },
      { runtime: 1, capabilities: { store: { rules: { a: { read: 'view' } } } } },
      { runtime: 1, capabilities: { store: { extra: 1 } } },
      { runtime: 1, capabilities: { downloads: 'ja' } }
    ]
    for (const m of bad) expect(() => validateManifest(m), JSON.stringify(m)).toThrow(ManifestError)
  })
  it('runtimeInfo reports store, files and user.id', () => {
    expect(runtimeInfo(artifactId, getRepo().getArtifact(artifactId)!.version)).toMatchObject({ servers: [], downloads: true, userId: 'local', store: { rules: { privat: { read: 'owner', write: 'owner' } } } })
  })
})

describe('Queries (pure)', () => {
  const rows = [
    { id: 'a/1', rec: { data: { n: 3, tags: ['x'], who: { ort: 'Berlin' } }, owner: 'o', by: 'o', at: '1' } },
    { id: 'a/2', rec: { data: { n: 1, tags: ['y'], who: { ort: 'Köln' } }, owner: 'o', by: 'o', at: '1' } },
    { id: 'a/3', rec: { data: { n: 2, tags: ['x', 'y'] }, owner: 'o', by: 'o', at: '1' } }
  ]
  it('where, orderBy, limit and nested fields', () => {
    const ids = (q: unknown) => runQuery(rows, checkQuery(q)).map((r) => r.id)
    expect(ids({ orderBy: [['n', 'desc']] })).toEqual(['a/1', 'a/3', 'a/2'])
    expect(ids({ where: [['tags', 'array-contains', 'x']], orderBy: [['n', 'asc']] })).toEqual(['a/3', 'a/1'])
    expect(ids({ where: [['n', 'in', [1, 3]]] })).toEqual(['a/1', 'a/2'])
    expect(ids({ where: [['who.ort', '==', 'Köln']] })).toEqual(['a/2'])
    expect(ids({ where: [['n', '>=', 2]], limit: 1 })).toEqual(['a/1'])
    expect(ids({ where: [['n', '!=', 2]] })).toEqual(['a/1', 'a/2'])
    expect(() => checkQuery({ where: [['n', 'like', 1]] })).toThrow()
    expect(checkQuery({ limit: 10_000 }).limit).toBe(STORE_LIMITS.maxResults)
  })
  it('rule keys and partial update', () => {
    expect(rulePattern('raeume/r1/nachrichten')).toBe('raeume/*/nachrichten')
    expect(mergePatch({ a: 1, b: { c: 1, d: 2 } }, { 'b.c': 5, e: 1 })).toEqual({ a: 1, b: { c: 5, d: 2 }, e: 1 })
  })
})

describe('Store through the broker', () => {
  it('create, read, query, change, delete', async () => {
    const a = await ok({ op: 'store.add', collection: 'aufgaben', data: { titel: 'Eins', prio: 2 } })
    expect(a).toMatchObject({ path: `aufgaben/${a.id}`, data: { titel: 'Eins', prio: 2 }, owner: 'local' })
    await ok({ op: 'store.set', path: 'aufgaben/zwei', data: { titel: 'Zwei', prio: 1 } })
    await ok({ op: 'store.set', path: 'aufgaben/zwei', data: { erledigt: true }, merge: true })
    expect((await ok({ op: 'store.get', path: 'aufgaben/zwei' })).data).toEqual({ titel: 'Zwei', prio: 1, erledigt: true })
    const list = await ok({ op: 'store.query', collection: 'aufgaben', query: { orderBy: [['prio', 'asc']] } })
    expect(list.map((d: { data: { titel: string } }) => d.data.titel)).toEqual(['Zwei', 'Eins'])
    // sub-collections do not belong to the query of the parent collection
    await ok({ op: 'store.set', path: 'aufgaben/zwei/kommentare/k1', data: { text: 'x' } })
    expect(await ok({ op: 'store.query', collection: 'aufgaben' })).toHaveLength(2)
    expect(await ok({ op: 'store.query', collection: 'aufgaben/zwei/kommentare' })).toHaveLength(1)
    expect(await ok({ op: 'store.delete', path: 'aufgaben/zwei' })).toBe(true)
    expect(await ok({ op: 'store.get', path: 'aufgaben/zwei' })).toBeNull()
  })
  it('checks paths, data and limits', async () => {
    expect(await call({ op: 'store.set', path: 'aufgaben', data: {} })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(await call({ op: 'store.set', path: '../x/y', data: {} })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(await call({ op: 'store.query', collection: 'a/b' })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(await call({ op: 'store.set', path: 'a/b', data: [1] })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(await call({ op: 'store.set', path: 'a/b', data: { x: 'y'.repeat(STORE_LIMITS.maxRecordBytes) } })).toMatchObject({ ok: false, code: 'too_large' })
    let last: unknown
    for (let i = 0; i <= STORE_LIMITS.writesPerMinute; i++) last = await call({ op: 'store.set', path: 'zaehler/z', data: { i } })
    expect(last).toMatchObject({ ok: false, code: 'rate_limited' })
  })
  it('rules: read only, admin, owner', async () => {
    // locally without account: admin
    await ok({ op: 'store.set', path: 'ankuendigungen/a1', data: { text: 'Hallo' } })
    const scope = (getRepo().db.prepare('SELECT scope FROM artifact_store WHERE artifact_id = ? AND path = ?').get(artifactId, 'ankuendigungen/a1') as { scope: string }).scope
    expect(scope).toBe('storeadmin')

    // Bob creates a message
    setCommentAuthority(() => ({ me: 'bob', moderator: false }))
    await ok({ op: 'store.set', path: 'raeume/r1/nachrichten/n1', data: { text: 'von Bob' } })
    await ok({ op: 'store.set', path: 'privat/p1', data: { text: 'nur Bob' } })
    expect(await call({ op: 'store.set', path: 'ankuendigungen/a2', data: {} })).toMatchObject({ ok: false, code: 'forbidden' })

    // Anna may read Bob's message, not change or delete it; she does not see Bob's private entry
    setCommentAuthority(() => ({ me: 'anna', moderator: false }))
    expect((await ok({ op: 'store.get', path: 'raeume/r1/nachrichten/n1' })).owner).toBe('bob')
    expect(await call({ op: 'store.set', path: 'raeume/r1/nachrichten/n1', data: { text: 'überschrieben' } })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await call({ op: 'store.delete', path: 'raeume/r1/nachrichten/n1' })).toMatchObject({ ok: false, code: 'forbidden' })
    await ok({ op: 'store.set', path: 'raeume/r1/nachrichten/n2', data: { text: 'von Anna' } })
    expect(await call({ op: 'store.get', path: 'privat/p1' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await ok({ op: 'store.query', collection: 'privat' })).toEqual([])
    expect(runtimeInfo(artifactId, getRepo().getArtifact(artifactId)!.version)?.userId).toBe('anna')

    // read only on the artifact: reading yes, writing no
    setArtifactGuard(() => 'viewer')
    expect(await ok({ op: 'store.query', collection: 'raeume/r1/nachrichten' })).toHaveLength(2)
    expect(await call({ op: 'store.add', collection: 'aufgaben', data: { x: 1 } })).toMatchObject({ ok: false, code: 'forbidden' })

    // sync does not carry the store (role in the space): read only
    setArtifactGuard((_p, doc) => (doc.startsWith('store') ? 'commenter' : null))
    expect(await call({ op: 'store.add', collection: 'aufgaben', data: { x: 1 } })).toMatchObject({ ok: false, code: 'forbidden' })

    // owner/admin may do everything
    setArtifactGuard(null)
    setCommentAuthority(() => ({ me: 'chef', moderator: true }))
    expect(await ok({ op: 'store.delete', path: 'raeume/r1/nachrichten/n1' })).toBe(true)
    expect(await ok({ op: 'store.query', collection: 'privat' })).toHaveLength(1)
  })
  it('no prototype keys (not even via update with a dot path)', async () => {
    await ok({ op: 'store.set', path: 'proto/p1', data: {} })
    for (const data of [{ '__proto__.x': 1 }, { 'a.constructor.y': 1 }, JSON.parse('{"__proto__": {"x": 1}}'), { a: { prototype: 1 } }]) {
      expect(await call({ op: 'store.set', path: 'proto/p1', data, merge: true })).toMatchObject({ ok: false, code: 'invalid_request' })
    }
    expect(({} as Record<string, unknown>).x).toBeUndefined()
    expect(({} as Record<string, unknown>).y).toBeUndefined()
  })
  it('without declared store: not_declared', async () => {
    const other = publishArtifact({ projectId, threadId: null }, { title: 'Nur Dateien', html: '<p>x</p>' }).id
    declareArtifactForTool({ projectId, threadId: null }, other, { capabilities: { downloads: true } })
    const v = getRepo().getArtifact(other)!.version
    expect(await runtimeCall(other, v, { op: 'store.query', collection: 'a' }, deps)).toMatchObject({ ok: false, code: 'not_declared' })
    expect(await runtimeCall(other, v - 1, { op: 'download', filename: 'a.txt', data: 'x' }, deps)).toMatchObject({ ok: false, code: 'no_manifest' })
  })
})

describe('Saving files', () => {
  it('via the dialog, only allowed extensions, limits, logged', async () => {
    expect(await ok({ op: 'download', filename: 'bericht.csv', data: 'a;b\n1;2\n' })).toEqual({ saved: true })
    expect(Buffer.from(saved[0].data).toString('utf8')).toBe('a;b\n1;2\n')
    expect(await ok({ op: 'download', filename: 'bild.png', data: new Uint8Array([137, 80, 78, 71]) })).toEqual({ saved: true })
    expect(saved[1].data).toHaveLength(4)
    expect(await call({ op: 'download', filename: 'tool.command', data: 'rm -rf ~' })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(await call({ op: 'download', filename: 'seite.html', data: '<script>' })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(await call({ op: 'download', filename: 'paket.zip', data: 'PK' })).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(safeDownloadName('../../etc/x.txt')).toBe('x.txt')
    expect(safeDownloadName('.txt')).toBeNull()
    expect(await call({ op: 'download', filename: 'gross.txt', data: new Uint8Array(LIMITS.maxDownloadBytes + 1) })).toMatchObject({ ok: false, code: 'too_large' })
    for (let i = 0; i < LIMITS.downloadsPerMinute - 2; i++) await ok({ op: 'download', filename: `n${i}.txt`, data: 'x' })
    expect(await call({ op: 'download', filename: 'zu-viel.txt', data: 'x' })).toMatchObject({ ok: false, code: 'rate_limited' })
    expect(readLog(artifactId).some((e) => e.server === 'downloads' && e.tool === 'bericht.csv' && e.status === 'ok')).toBe(true)
  })
  it('cancelled dialog: saved false', async () => {
    const r = await runtimeCall(artifactId, getRepo().getArtifact(artifactId)!.version, { op: 'download', filename: 'a.txt', data: 'x' }, { ...deps, saveFile: async () => null })
    expect(r).toEqual({ ok: true, result: { saved: false } })
  })
})

describe('Sync: Yjs document per store', () => {
  it('listLocal/readLocal/writeLocal and two Yjs states merge', () => {
    const repo = getRepo()
    const keys = listLocal(repo, dataDir, projectId).map((l) => l.key)
    expect(keys).toContain(`store:${artifactId}`)
    expect(keys).toContain(`storeadmin:${artifactId}`)
    const c = readLocal(repo, dataDir, `store:${artifactId}`, projectId)
    expect(c?.kind).toBe('store')

    // two devices change different entries without syncing
    const a = new Y.Doc()
    ingest(a, c!, 'local')
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const rec = (text: string) => JSON.stringify({ data: { text }, owner: 'local', by: 'local', at: new Date().toISOString() })
    const ca = render(a) as { kind: 'store'; title: string; records: Record<string, string> }
    ingest(a, { ...ca, records: { ...ca.records, 'notizen/a': rec('von A') } }, 'local')
    const cb = render(b) as typeof ca
    // deletion is a tombstone; mere absence deletes nothing
    const tomb = JSON.stringify({ data: {}, owner: 'local', by: 'local', at: new Date(Date.now() + 1000).toISOString(), deleted: true })
    const { 'notizen/x': _none, ...rest } = cb.records
    ingest(b, { ...cb, records: { ...rest, 'aufgaben/zwei/kommentare/k1': tomb, 'notizen/b': rec('von B') } }, 'local')
    ingest(b, { ...cb, records: {} }, 'local')
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const merged = render(a) as typeof ca
    expect(render(b)).toEqual(merged)
    expect(Object.keys(merged.records)).toEqual(expect.arrayContaining(['notizen/a', 'notizen/b']))
    expect(JSON.parse(merged.records['aufgaben/zwei/kommentare/k1']).deleted).toBe(true)

    // arrived state lands in the database, invalid data does not
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { ...merged, records: { ...merged.records, '../boese/x': rec('x'), 'kaputt/1': '{' } })).toBe(true)
    const paths = (repo.db.prepare("SELECT path FROM artifact_store WHERE artifact_id = ? AND scope = 'store'").all(artifactId) as { path: string }[]).map((r) => r.path)
    expect(paths).toEqual(expect.arrayContaining(['notizen/a', 'notizen/b']))
    expect(paths).not.toContain('../boese/x')
    expect(paths).not.toContain('kaputt/1')
    expect(paths).toContain('aufgaben/zwei/kommentare/k1')
    // admin collection smuggled in via store:: discarded (belongs in storeadmin:)
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { ...merged, records: { ...merged.records, 'ankuendigungen/boese': rec('übernommen?') } })).toBe(true)
    expect(repo.db.prepare('SELECT 1 FROM artifact_store WHERE artifact_id = ? AND path = ?').get(artifactId, 'ankuendigungen/boese')).toBeUndefined()
    expect(repo.db.prepare("SELECT scope FROM artifact_store WHERE artifact_id = ? AND path = 'ankuendigungen/a1'").get(artifactId)).toEqual({ scope: 'storeadmin' })
    // foreign project: do not take over
    const other = repo.createProject({ name: 'Fremd', path: '/tmp' }).id
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, other, merged)).toBe(false)
  })
  it('rule change: entries in the previous area are not lost', () => {
    const repo = getRepo()
    declareArtifactForTool({ projectId, threadId: null }, artifactId, { capabilities: { store: { rules: { ankuendigungen: { read: 'view', write: 'interact' } } }, downloads: true } })
    const admin = readLocal(repo, dataDir, `storeadmin:${artifactId}`, projectId) as { kind: 'store'; title: string; records: Record<string, string> }
    expect(Object.keys(admin.records)).toContain('ankuendigungen/a1')
    // under the new rules belongs in store: – is not taken over, but not deleted either
    expect(writeLocal(repo, dataDir, `storeadmin:${artifactId}`, projectId, admin)).toBe(true)
    expect(repo.db.prepare("SELECT scope FROM artifact_store WHERE artifact_id = ? AND path = 'ankuendigungen/a1'").get(artifactId)).toEqual({ scope: 'storeadmin' })
    // the new rule applies: via store: the entry is now accepted
    expect(writeLocal(repo, dataDir, `store:${artifactId}`, projectId, { kind: 'store', title: '', records: { 'ankuendigungen/a1': admin.records['ankuendigungen/a1'] } })).toBe(true)
    expect(repo.db.prepare("SELECT scope FROM artifact_store WHERE artifact_id = ? AND path = 'ankuendigungen/a1'").get(artifactId)).toEqual({ scope: 'store' })
  })
  it('deleting the artifact deletes the store', () => {
    const repo = getRepo()
    const tmp = publishArtifact({ projectId, threadId: null }, { title: 'Weg', html: '<p>x</p>' }).id
    declareArtifactForTool({ projectId, threadId: null }, tmp, { capabilities: { store: {} } })
    repo.db.prepare("INSERT INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, 'a/b', 'store', '{}', 'x')").run(tmp)
    repo.db.prepare('DELETE FROM artifacts WHERE id = ?').run(tmp)
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM artifact_store WHERE artifact_id = ?').get(tmp)).toEqual({ n: 0 })
  })
})

describe('End to end: page → UI → broker (store, files)', () => {
  function page(onRequest: (body: unknown) => Promise<unknown>) {
    const opened: MessagePort[] = []
    const win: Record<string, unknown> = {
      parent: {
        postMessage(msg: { __ls?: number; type?: string }, _origin: string, transfer?: MessagePort[]) {
          const port = transfer?.[0]
          if (!port || msg.__ls !== 1 || msg.type !== 'runtime') return
          opened.push(port)
          port.postMessage({ type: 'hello', capabilities: ['store', 'downloads'], userId: 'local' })
          port.onmessage = async (ev: MessageEvent) => {
            const m = ev.data as { type: string; id: number; body: unknown }
            if (m.type === 'request') port.postMessage({ type: 'reply', id: m.id, reply: await onRequest(m.body) })
          }
        }
      }
    }
    new Function('window', 'MessageChannel', RUNTIME_SCRIPT)(win, MessageChannel)
    return {
      win: win as { alraune: { use: (n: string) => Promise<any> } },
      /** UI reports "store changed" */
      changed: () => opened.forEach((p) => p.postMessage({ type: 'event', topic: 'store' })),
      close: () => opened.forEach((p) => p.close())
    }
  }

  it('use("store"): add, where/orderBy, onSnapshot reports changes; use("downloads").save', async () => {
    const { win, changed, close } = page((body) => call(body))
    try {
      const db = await win.alraune.use('store')
      expect(await win.alraune.use('mcp')).toBeNull()
      expect(db.user.id()).toBe('local')
      const col = db.collection('e2e')
      await col.add({ titel: 'B', n: 2 })
      const snaps: string[][] = []
      let resolveSecond: () => void = () => undefined
      const second = new Promise<void>((r) => (resolveSecond = r))
      const stop = col.orderBy('n', 'asc').onSnapshot((docs: { data: { titel: string } }[]) => {
        snaps.push(docs.map((d) => d.data.titel))
        if (snaps.length === 2) resolveSecond()
      })
      await vi.waitFor(() => expect(snaps).toHaveLength(1))
      await col.doc('a').set({ titel: 'A', n: 1 })
      changed()
      await second
      stop()
      expect(snaps).toEqual([['B'], ['A', 'B']])
      expect((await col.where('n', '>', 1).get()).map((d: { data: { titel: string } }) => d.data.titel)).toEqual(['B'])
      await col.doc('a').update({ n: 5 })
      expect((await col.doc('a').get()).data).toEqual({ titel: 'A', n: 5 })
      await expect(db.collection('ankuendigungen').doc('x').set({})).resolves.toBeTruthy() // locally: admin
      await expect(col.doc('../x').set({})).rejects.toMatchObject({ code: 'invalid_request' })

      const dl = await win.alraune.use('downloads')
      expect(await dl.save('liste.json', { a: 1 })).toEqual({ saved: true })
      expect(JSON.parse(Buffer.from(saved.at(-1)!.data).toString('utf8'))).toEqual({ a: 1 })
    } finally {
      close()
    }
  })
})
