// "Storage only" end-to-end: two or three SyncEngines sync via a shared folder (tmp) – and, if
// ALRAUNE_TEST_S3 is set (local MinIO), via an S3 bucket. No server. Setup, pairing (code), 24 words,
// concurrent changes, docs (Yjs), attachments, long offline + compaction, aborted write, conflict copy,
// placeholders, migration, and: whoever only has the folder reads nothing.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { joinAttachments } from '@shared/attachments'
import type { StoreTargetInput } from '@shared/api/sync'
import { readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import { SyncEngine } from '../src/main/sync/engine'
import { STORE_DIR } from '../src/main/sync/storage/format'
import { peerLabel } from '../src/main/sync/storage/sync'
import type { Peer } from '../src/main/sync/storage/store'
import { signV4 } from '../src/main/sync/storage/s3'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

interface Dev { d: Device; e: SyncEngine; applied: string[] }

function dev(root: string, name: string): Dev {
  const d = makeDevice(root, name)
  const applied: string[] = []
  const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${name}`, emitStatus: () => undefined, emitApplied: (pid) => void applied.push(pid) })
  e.store.compactAfter = 1000
  return { d, e, applied }
}

const msgs = (x: Dev, projectId: string): string[] =>
  (x.d.repo.db.prepare('SELECT content FROM messages WHERE project_id = ? ORDER BY created_at, id').all(projectId) as { content: string }[]).map((m) => m.content).sort()

async function sync(...xs: Dev[]): Promise<void> {
  for (let i = 0; i < 2; i++)
    for (const x of xs) {
      await x.e.syncNow()
      expect(x.e.status().error).toBeNull()
    }
}

/** Pairing as in the UI: new device shows text, old one pastes it, both compare the code */
async function pair(oldDev: Dev, newDev: Dev): Promise<void> {
  const { text } = await newDev.e.pairStart()
  const first = await oldDev.e.pairInspect(text)
  expect(first.code).toBeNull()
  const n1 = await newDev.e.pairPoll()
  expect(n1.code).toMatch(/^\d{3} \d{3}$/)
  const o2 = await oldDev.e.pairInspect(text)
  expect(o2.code).toBe(n1.code)
  // without confirmation on the new device no answer is taken over
  expect((await newDev.e.pairPoll()).done).toBe(false)
  newDev.e.pairConfirm()
  expect(await oldDev.e.pairApprove(text)).toBe(true)
  expect((await newDev.e.pairPoll()).done).toBe(true)
  expect(newDev.e.status().phase).toBe('ready')
}

function scenario(label: string, makeTarget: (root: string) => Promise<StoreTargetInput> | StoreTargetInput, opts: { folder: boolean }) {
  describe(label, () => {
    const root = tempRoot()
    const devs: Dev[] = []
    let target: StoreTargetInput
    let storeRoot = ''
    let words: string[] = []
    beforeAll(async () => {
      setVaultCipher(testVaultCipher)
      target = await makeTarget(root)
      if (target.kind === 'folder') storeRoot = target.path
    })
    afterAll(() => {
      for (const x of devs) x.e.stop()
    })

    it('set up, pair a second device, a third with the words; project, messages, doc and attachment arrive', async () => {
      const a = dev(root, 'a')
      const b = dev(root, 'b')
      const c = dev(root, 'c')
      devs.push(a, b, c)
      await a.e.storeConnect(target)
      expect(a.e.status().phase).toBe('needs_setup')
      words = (await a.e.createKey()).words
      await a.e.confirmKey({ 1: words[1], 7: words[7], 20: words[20] })
      expect(a.e.status()).toMatchObject({ phase: 'ready', storage: { mode: 'storage' }, email: null })
      a.e.stop()

      const p = a.d.repo.createProject({ name: 'Projekt Kranich', path: join(root, 'kranich') })
      const t = a.d.repo.createThread({ projectId: p.id, title: 'Faden Reiher', harness: 'claude-code' })
      a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Hallo von A' })
      const DOC: DocKey = 'doc:doc_spec1'
      expect(writeLocal(a.d.repo, a.d.dataDir, DOC, p.id, { kind: 'doc', title: 'Spec Storch', text: 'Zeile 1\nZeile 2\n' }, { author: 'Du' })).toBe(true)
      // Attachment (copy in the attachments folder)
      const adir = join(a.d.dataDir, 'attachments', p.id, '2026-12', randomBytes(4).toString('hex'))
      mkdirSync(adir, { recursive: true })
      const data = randomBytes(300_000)
      writeFileSync(join(adir, 'bericht.bin'), data)
      const withFile = a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: joinAttachments('Mit Anhang', [{ kind: 'file', path: join(adir, 'bericht.bin') }]) })
      await a.e.setProject(p.id, true)
      expect(a.e.status().error).toBeNull()

      // Device B: same folder, pairing via code
      await b.e.storeConnect(target)
      expect(b.e.status().phase).toBe('needs_key')
      await pair(a, b)
      b.e.stop()
      await sync(b)
      expect(b.d.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toEqual({ name: 'Projekt Kranich' })
      expect(msgs(b, p.id)).toContain('Hallo von A')
      expect(readLocal(b.d.repo, b.d.dataDir, DOC, p.id)).toEqual({ kind: 'doc', title: 'Spec Storch', text: 'Zeile 1\nZeile 2\n' })
      const local = JSON.parse((b.d.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(withFile.id) as { meta: string }).meta).files_local as { path: string }[]
      expect(local).toHaveLength(1)
      expect(Buffer.compare(readFileSync(local[0].path), data)).toBe(0)

      // Design with image: the file goes along via the storage (blob path like attachments), only ciphertext in the folder
      const KEYD: DocKey = 'design:art_bild'
      const html = '<!DOCTYPE html><html><body><img src="hero.png"></body></html>'
      expect(writeLocal(a.d.repo, a.d.dataDir, KEYD, p.id, { kind: 'design', title: 'Mit Bild', mode: null, boards: [{ id: 'start', name: 'Start', group: null, width: 800, height: 600 }], notes: [], html: { start: html } }, { author: 'Du' })).toBe(true)
      const vdir = (x: Dev): string => join(x.d.dataDir, 'artifacts', (x.d.repo.db.prepare('SELECT path FROM artifacts WHERE id = ?').get('art_bild') as { path: string }).path.replace(/\/index\.html$/, ''))
      const marker = Buffer.from('BILD-KLARTEXT-MUSTER-0123456789')
      const img = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'binary'), marker, randomBytes(200_000)])
      writeFileSync(join(vdir(a), 'boards', 'hero.png'), img)
      await sync(a, b)
      const bd = readLocal(b.d.repo, b.d.dataDir, KEYD, p.id) as { html: Record<string, string>; assets?: Record<string, unknown> }
      expect(bd.html.start).toBe(html)
      expect(Object.keys(bd.assets ?? {})).toEqual(['boards/hero.png'])
      expect(Buffer.compare(readFileSync(join(vdir(b), 'boards', 'hero.png')), img)).toBe(0)
      if (opts.folder) {
        const all = (d: string): Buffer[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : [readFileSync(join(d, e.name))]))
        expect(all(storeRoot).some((b2) => b2.includes(marker))).toBe(false)
      }

      // Device C: with the 24 words (wrong words do not fit)
      await c.e.storeConnect(target)
      const wrong = (await import('@protocol')).entropyToWords(randomBytes(32))
      await expect(c.e.restore(wrong)).rejects.toThrow(/gehören nicht zu diesem Speicher/)
      await c.e.restore(words.join(' '))
      c.e.stop()
      await sync(c)
      expect(msgs(c, p.id)).toContain('Hallo von A')
      expect((await a.e.devices()).map((x) => x.name).sort()).toEqual(['Gerät a', 'Gerät b', 'Gerät c'])
    })

    it('concurrent changes on two devices (messages and the same doc) – afterwards everyone has everything', async () => {
      const [a, b, c] = devs
      const p = a.d.repo.db.prepare("SELECT local_id AS id FROM sync_objects WHERE local_kind = 'project'").get() as { id: string }
      const t = a.d.repo.db.prepare('SELECT id FROM threads WHERE project_id = ?').get(p.id) as { id: string }
      const DOC: DocKey = 'doc:doc_spec1'
      a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'A gleichzeitig' })
      b.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'B gleichzeitig' })
      expect(writeLocal(a.d.repo, a.d.dataDir, DOC, p.id, { kind: 'doc', title: 'Spec Storch', text: 'Zeile 1 von A\nZeile 2\n' }, { author: 'Du' })).toBe(true)
      expect(writeLocal(b.d.repo, b.d.dataDir, DOC, p.id, { kind: 'doc', title: 'Spec Storch', text: 'Zeile 1\nZeile 2 von B\n' }, { author: 'Du' })).toBe(true)
      // Comment on the doc (own devices, without author): arrives, resolved by B comes back
      a.d.repo.db
        .prepare('INSERT INTO hub_doc_comments (id, doc_id, version, quote, body, resolved, thread_id, sent_at, created_at) VALUES (?, ?, 1, ?, ?, 0, NULL, NULL, ?)')
        .run('dcm_speicher1', 'doc_spec1', 'Zeile 2', 'Kommentar über den Speicher', new Date().toISOString())
      await sync(a, b, c)
      for (const x of [a, b, c]) {
        expect(x.d.repo.db.prepare('SELECT body, quote, resolved FROM hub_doc_comments WHERE id = ?').get('dcm_speicher1')).toEqual({ body: 'Kommentar über den Speicher', quote: 'Zeile 2', resolved: 0 })
        expect(msgs(x, p.id)).toEqual(expect.arrayContaining(['A gleichzeitig', 'B gleichzeitig', 'Hallo von A']))
        expect(readLocal(x.d.repo, x.d.dataDir, DOC, p.id)).toEqual({ kind: 'doc', title: 'Spec Storch', text: 'Zeile 1 von A\nZeile 2 von B\n' })
      }
    })

    it('comment resolved on one device: everyone sees it', async () => {
      const [a, b, c] = devs
      b.d.repo.db.prepare('UPDATE hub_doc_comments SET resolved = 1, state_at = ? WHERE id = ?').run(new Date().toISOString(), 'dcm_speicher1')
      await sync(b, a, c)
      for (const x of [a, c]) expect(x.d.repo.db.prepare('SELECT resolved FROM hub_doc_comments WHERE id = ?').get('dcm_speicher1')).toEqual({ resolved: 1 })
    })

    it('device offline for a long time, compaction in between: it gets everything; segments stay until it has read', async () => {
      const [a, b, c] = devs
      const p = a.d.repo.db.prepare("SELECT local_id AS id FROM sync_objects WHERE local_kind = 'project'").get() as { id: string }
      const t = a.d.repo.db.prepare('SELECT id FROM threads WHERE project_id = ?').get(p.id) as { id: string }
      a.e.store.compactAfter = 3
      for (let i = 0; i < 8; i++) {
        a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: `Während C offline ${i}` })
        await sync(a, b)
      }
      if (opts.folder) {
        // Snapshot exists, segments that C has not read yet are still there
        const segs = readdirSync(join(storeRoot, STORE_DIR, 'devices', a.e.store.state().deviceId!, 'seg'))
        const snaps = readdirSync(join(storeRoot, STORE_DIR, 'devices', a.e.store.state().deviceId!, 'snap'))
        expect(snaps.length).toBe(1)
        const cRead = c.e.store.state().read[a.e.store.state().deviceId!]?.seq ?? 0
        expect(segs.map((n) => Number(n.slice(0, 12))).filter((n) => n > cRead).length).toBe(a.e.store.state().head.seq - cRead)
      }
      await sync(c)
      for (let i = 0; i < 8; i++) expect(msgs(c, p.id)).toContain(`Während C offline ${i}`)
      // now everyone has read: after A's next pass the old segments are gone
      await sync(a)
      if (opts.folder) {
        const segs = readdirSync(join(storeRoot, STORE_DIR, 'devices', a.e.store.state().deviceId!, 'seg'))
        expect(segs.every((n) => Number(n.slice(0, 12)) > a.e.store.state().snap!.seq)).toBe(true)
      }
      // New device D after compaction: snapshot + rest
      const d = dev(root, 'd')
      devs.push(d)
      await d.e.storeConnect(target)
      await d.e.restore(words.join(' '))
      d.e.stop()
      await sync(d)
      for (let i = 0; i < 8; i++) expect(msgs(d, p.id)).toContain(`Während C offline ${i}`)
      expect(msgs(d, p.id)).toEqual(expect.arrayContaining(['A gleichzeitig', 'B gleichzeitig', 'Hallo von A']))
      a.e.store.compactAfter = 1000
    })

    it.runIf(opts.folder)('aborted write, conflict copy, iCloud placeholder: nothing wrong, nothing lost', async () => {
      const [a, b] = devs
      const p = a.d.repo.db.prepare("SELECT local_id AS id FROM sync_objects WHERE local_kind = 'project'").get() as { id: string }
      const t = a.d.repo.db.prepare('SELECT id FROM threads WHERE project_id = ?').get(p.id) as { id: string }
      const aDev = a.e.store.state().deviceId!
      const segDir = join(storeRoot, STORE_DIR, 'devices', aDev, 'seg')
      a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Halb angekommen' })
      await a.e.syncNow()
      const seq = a.e.store.state().head.seq
      const f = join(segDir, `${String(seq).padStart(12, '0')}.seg`)
      const full = readFileSync(f)
      // half written (cloud folder still loading)
      writeFileSync(f, full.subarray(0, 100))
      await sync(b)
      expect(msgs(b, p.id)).not.toContain('Halb angekommen')
      // only a placeholder
      renameSync(f, join(segDir, `.${String(seq).padStart(12, '0')}.seg.icloud`))
      await sync(b)
      expect(msgs(b, p.id)).not.toContain('Halb angekommen')
      renameSync(join(segDir, `.${String(seq).padStart(12, '0')}.seg.icloud`), f)
      writeFileSync(f, full)
      // Conflict copy next to it
      copyFileSync(f, join(segDir, `${String(seq).padStart(12, '0')} (1).seg`))
      await sync(b)
      expect(msgs(b, p.id)).toContain('Halb angekommen')
      expect(b.e.store.status().warnings).toEqual([])
      // A cleans up the copy in its own folder
      await a.e.syncNow()
      expect(readdirSync(segDir).some((n) => n.includes('(1)'))).toBe(false)
    })

    it.runIf(opts.folder)('whoever only has the folder reads nothing', () => {
      const all: string[] = []
      const walk = (d: string): void => {
        for (const n of readdirSync(d)) {
          const f = join(d, n)
          if (statSync(f).isDirectory()) walk(f)
          else all.push(readFileSync(f).toString('latin1'))
        }
      }
      walk(join(storeRoot, STORE_DIR))
      const blob = all.join('\n')
      for (const secret of ['Kranich', 'Reiher', 'Storch', 'Hallo von A', 'Gerät a', 'bericht.bin', 'Zeile 1']) expect(blob).not.toContain(secret)
      // File and folder names: only random IDs and numbers
      const names: string[] = []
      const walkNames = (d: string): void => {
        for (const n of readdirSync(d)) {
          names.push(n)
          if (statSync(join(d, n)).isDirectory()) walkNames(join(d, n))
        }
      }
      walkNames(join(storeRoot, STORE_DIR))
      for (const n of names) expect(n).toMatch(/^(store\.json|devices|pairing|d[A-Za-z0-9_-]{16}|device\.json|manifest\.json|read\.json|seg|snap|blobs|[A-Za-z0-9_-]{16,64}|\d{12}\.(seg|snap)|\d+\.part|done\.json)$/)
    })

    it.runIf(opts.folder)('migration: storage only → local only → new storage; data stays, old storage emptied only on request', async () => {
      const b = devs[1]
      const before = b.d.repo.db.prepare('SELECT COUNT(*) AS n FROM messages').get()
      const projectId = (b.d.repo.db.prepare("SELECT local_id AS id FROM sync_objects WHERE local_kind = 'project'").get() as { id: string }).id
      await b.e.setStorage({ mode: 'local', url: null })
      expect(b.e.status()).toMatchObject({ phase: 'off', migration: { from: 'storage', projects: 1, canClearOld: true } })
      expect(b.d.repo.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual(before)
      // the old storage is still there unchanged
      expect(readdirSync(join(storeRoot, STORE_DIR))).toContain('store.json')
      // new, empty folder: the carried-over project switches on as soon as the new location is ready
      const fresh = mkdtempSync(join(tmpdir(), 'alraune-umzug-'))
      await b.e.storeConnect({ kind: 'folder', path: fresh })
      const { words: w2 } = await b.e.createKey()
      await b.e.confirmKey({ 0: w2[0], 1: w2[1], 2: w2[2] })
      // start() syncs right away and switches the project on (runs in the background)
      for (let i = 0; i < 50 && !b.e.status().projects.length; i++) await new Promise((r) => setTimeout(r, 100))
      b.e.stop()
      await b.e.syncNow()
      expect(b.e.status().projects.map((x) => x.id)).toEqual([projectId])
      expect(b.e.status().migration).toMatchObject({ canClearOld: true })
      expect(readdirSync(join(fresh, STORE_DIR, 'devices')).length).toBe(1)
      // only now, on request: old storage emptied, new one stays
      await b.e.migrationClearOld()
      expect(readdirSync(storeRoot)).not.toContain(STORE_DIR)
      expect(readdirSync(join(fresh, STORE_DIR))).toContain('store.json')
      expect(b.e.status().migration).toBeNull()
    })
  })
}

scenario('Nur Speicher über einen gemeinsamen Ordner', (root) => {
  const dir = join(root, 'gemeinsam')
  mkdirSync(dir, { recursive: true })
  return { kind: 'folder', path: dir }
}, { folder: true })

// Found in app test instances: a new device C read B's log before A's log. B's messages belong to A's project, which C
// only gets from A's log – they were discarded, yet the read position advanced. Now: parked and caught up later.
describe('storage only: order of the device logs', () => {
  it('entries whose project comes from a log not yet read are not lost', async () => {
    setVaultCipher(testVaultCipher)
    const root = tempRoot()
    const dir = join(root, 'gemeinsam')
    mkdirSync(dir, { recursive: true })
    const [a, b, c] = [dev(root, 'a'), dev(root, 'b'), dev(root, 'c')]
    try {
      await a.e.storeConnect({ kind: 'folder', path: dir })
      const words = (await a.e.createKey()).words
      await a.e.confirmKey({ 1: words[1], 7: words[7], 20: words[20] })
      a.e.stop()
      const p = a.d.repo.createProject({ name: 'Projekt Kiebitz', path: join(root, 'kiebitz') })
      a.d.repo.addMessage({ projectId: p.id, role: 'user', content: 'Von A' })
      await a.e.setProject(p.id, true)
      await b.e.storeConnect({ kind: 'folder', path: dir })
      await pair(a, b)
      b.e.stop()
      await sync(a, b)
      b.d.repo.addMessage({ projectId: p.id, role: 'user', content: 'Von B' })
      await sync(b)
      // C joins, but does not see A's folder yet (cloud service has not delivered it yet)
      const devices = join(dir, STORE_DIR, 'devices')
      const aDir = a.e.store.state().deviceId!
      await c.e.storeConnect({ kind: 'folder', path: dir })
      await c.e.restore(words.join(' '))
      c.e.stop()
      renameSync(join(devices, aDir), join(devices, `.${aDir}`))
      await sync(c)
      expect(msgs(c, p.id)).toEqual([])
      renameSync(join(devices, `.${aDir}`), join(devices, aDir))
      await sync(c)
      expect(msgs(c, p.id)).toEqual(['Von A', 'Von B'])
      // nothing is parked afterwards
      expect(c.d.repo.getSetting('sync.store.parked', null)).toBeNull()
    } finally {
      for (const x of [a, b, c]) x.e.stop()
    }
  })
})

// Found in app test instances: a device that had only selected a foreign storage folder (never paired) and then
// went to "Local only" was offered "Empty old storage" – and would have deleted the other devices' data.
describe('storage only: empty old storage only if this device was registered there', () => {
  it('only selected folder (key still missing) → no migration with emptying, storage stays', async () => {
    setVaultCipher(testVaultCipher)
    const root = tempRoot()
    const dir = join(root, 'gemeinsam')
    mkdirSync(dir, { recursive: true })
    const [a, x] = [dev(root, 'a'), dev(root, 'x')]
    try {
      await a.e.storeConnect({ kind: 'folder', path: dir })
      const words = (await a.e.createKey()).words
      await a.e.confirmKey({ 1: words[1], 7: words[7], 20: words[20] })
      a.e.stop()
      await x.e.storeConnect({ kind: 'folder', path: dir })
      expect(x.e.status().phase).toBe('needs_key')
      await x.e.setStorage({ mode: 'local', url: null })
      expect(x.e.status().migration?.canClearOld ?? false).toBe(false)
      await expect(x.e.migrationClearOld()).rejects.toThrow(/keinen alten Speicher/)
      expect(readdirSync(join(dir, STORE_DIR))).toContain('store.json')
      // a registered device still gets the offer
      await a.e.setStorage({ mode: 'local', url: null })
      expect(a.e.status().migration).toMatchObject({ canClearOld: true })
    } finally {
      a.e.stop()
      x.e.stop()
    }
  })
})

describe('storage only: identical device names', () => {
  it('become distinguishable by the end of the ID, unique ones stay unchanged', () => {
    const peer = (dev: string, name: string) => ({ dev, name }) as Peer
    const peers = [peer('dAAAAAAAAAAAAAAAA', 'Laptop'), peer('dBBBBBBBBBBBBBBBB', 'Laptop'), peer('dCCCCCCCCCCCCCCCC', 'Büro')]
    expect(peers.map((p) => peerLabel(p, peers))).toEqual(['Laptop (…AAAA)', 'Laptop (…BBBB)', 'Büro'])
  })
})

// Local MinIO: ALRAUNE_TEST_S3=http://127.0.0.1:<port>|<bucket>|<access>|<secret>
const S3 = process.env.ALRAUNE_TEST_S3
describe.skipIf(!S3)('S3', () => {
  beforeAll(async () => {
    // Create bucket (MinIO starts empty); already existing is fine too
    const [endpoint, bucket, accessKeyId, secretAccessKey] = S3!.split('|')
    const url = new URL(`${endpoint}/${bucket}`)
    const payloadHash = createHash('sha256').update('').digest('hex')
    const date = new Date()
    const headers = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': date.toISOString().replace(/[:-]|\.\d{3}/g, '') }
    const { authorization } = signV4({ method: 'PUT', url, headers, payloadHash, date, region: 'us-east-1', accessKeyId, secretAccessKey })
    const res = await fetch(url, { method: 'PUT', headers: { ...headers, authorization } })
    expect([200, 409]).toContain(res.status)
  })
  scenario('Nur Speicher über einen S3-Bucket (MinIO)', () => {
    const [endpoint, bucket, accessKeyId, secretAccessKey] = S3!.split('|')
    return { kind: 's3', endpoint, region: 'us-east-1', bucket, prefix: `lauf-${randomBytes(4).toString('hex')}`, pathStyle: true, accessKeyId, secretAccessKey }
  }, { folder: false })
})
