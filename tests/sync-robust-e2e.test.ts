// Robustness of sync against a real server process (server/dist, SQLite; with ALRAUNE_TEST_PG also Postgres) and
// via "storage only" (folder): hard abort of the app in the middle of upload and download (SIGKILL of a dedicated
// sync process), server restart with live channel, wrong clock, full disk (SQLite limit, test switch
// ENOSPC). Skipped without a built server: cd server && npm install && npm run build
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { joinAttachments } from '@shared/attachments'
import { openDatabase } from '../src/main/db/db'
import { Repo } from '../src/main/db/repo'
import { SyncEngine } from '../src/main/sync/engine'
import { noSpaceMessage } from '../src/main/sync/disk'
import { s3Backend } from '../src/main/sync/storage/s3'
import { DeviceStore } from '../src/main/sync/storage/store'
import { setVaultCipher, testVaultCipher, vaultSet } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'
import { attach, bundleWorker, engineFor, pair, PG_URL, runWorker, SERVER, setupAccount, TestServer } from './robust-fixture'

const EMAIL = 'robust@example.invalid'
const DAY = 86_400_000
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const count = (d: Device, sql: string, ...args: unknown[]): number => (d.repo.db.prepare(sql).get(...args) as { n: number }).n

function reopen(d: Device): void {
  d.repo = new Repo(openDatabase(join(d.dataDir, 'leitstand.db')))
}

function close(d: Device): void {
  d.repo.db.close()
}

/** Many messages in one go (threads × per thread), like a long history */
function bulk(d: Device, projectId: string, threads: number, perThread: number, tag: string): void {
  d.repo.db.transaction(() => {
    for (let t = 0; t < threads; t++) {
      const th = d.repo.createThread({ projectId, title: `${tag} Faden ${t}`, harness: 'claude-code' })
      for (let m = 0; m < perThread; m++) d.repo.addMessage({ projectId, threadId: th.id, role: m % 2 ? 'thread' : 'user', content: `${tag} ${t}/${m} ${'x'.repeat(m % 7 * 40)}` })
    }
  })()
}

const filesLocal = (d: Device, messageId: string): { path: string }[] =>
  (JSON.parse((d.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(messageId) as { meta: string }).meta).files_local as { path: string }[] | undefined) ?? []

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
}

beforeAll(() => setVaultCipher(testVaultCipher))

const DBS: ('sqlite' | 'postgres')[] = PG_URL ? ['sqlite', 'postgres'] : ['sqlite']

describe.skipIf(!existsSync(SERVER)).each(DBS)('robustness against the server (%s)', (db) => {
  const root = tempRoot()
  const server = new TestServer(root, db)
  const engines: SyncEngine[] = []
  let bundle = ''
  beforeAll(async () => {
    await server.start()
    mkdirSync(join(root, 'bin'), { recursive: true })
    bundle = await bundleWorker(join(root, 'bin'))
  })
  afterAll(async () => {
    for (const e of engines) e.stop()
    await server.stop()
    rmSync(root, { recursive: true, force: true })
  })

  it('app killed hard in the middle of upload and download: nothing twice, nothing lost, sync continues', { timeout: 240_000 }, async () => {
    const A = makeDevice(root, 'kill-a')
    const B = makeDevice(root, 'kill-b')
    const a = engineFor(A)
    const b = engineFor(B)
    await setupAccount(a, server, EMAIL)
    const p = A.repo.createProject({ name: 'Projekt Absturz', path: join(root, 'absturz') })
    const t0 = A.repo.createThread({ projectId: p.id, title: 'Erster Faden', harness: 'claude-code' })
    A.repo.addMessage({ projectId: p.id, threadId: t0.id, role: 'user', content: 'Start' })
    await a.setProject(p.id, true)
    expect(a.status().error).toBeNull()
    await pair(a, b, server, EMAIL)
    await b.syncNow()
    expect(b.status().error).toBeNull()
    a.stop()
    b.stop()

    // Lots of new things on A: 2000 messages in 40 threads, three attachments of 6 MB each (2 parts each)
    bulk(A, p.id, 40, 50, 'Absturz')
    const files = [0, 1, 2].map(() => randomBytes(6 * 1024 * 1024 + 1234))
    const withFiles = files.map((f, i) =>
      A.repo.addMessage({ projectId: p.id, threadId: t0.id, role: 'user', content: joinAttachments(`Anhang ${i}`, [{ kind: 'file', path: attach(A, p.id, `datei-${i}.bin`, f) }]) })
    )
    const total = count(A, 'SELECT COUNT(*) AS n FROM messages')
    expect(total).toBe(2004)
    close(A)
    close(B)

    // A: 1st abort in the middle of uploading the attachments
    let w = runWorker(bundle, A)
    expect(await w.until((x) => x.up >= 2)).toBe(true)
    await w.kill()
    // 2nd abort while the messages go to the server in batches
    const before = await server.logCount()
    w = runWorker(bundle, A)
    let killedMidPush = false
    for (let i = 0; i < 20_000 && w.proc.exitCode === null; i++) {
      const n = await server.logCount()
      if (n > before && n < before + total) {
        await w.kill()
        killedMidPush = true
        break
      }
      await sleep(2)
    }
    expect(killedMidPush).toBe(true)
    expect(await server.logCount()).toBeLessThan(before + total)
    // 3rd restart: runs to completion
    w = runWorker(bundle, A)
    expect(await w.done).toBe(0)
    expect(w.out).toContain('DONE')
    expect(w.out).not.toMatch(/"error":"/)

    reopen(A)
    // every file uploaded exactly once, all done
    expect(count(A, "SELECT COUNT(*) AS n FROM sync_files WHERE direction = 'up'")).toBe(3)
    expect(count(A, "SELECT COUNT(*) AS n FROM sync_files WHERE state <> 'done'")).toBe(0)
    close(A)

    // B: abort in the middle of downloading the attachments, then in the middle of fetching the messages (if not done yet)
    w = runWorker(bundle, B)
    const startMsgs = 1
    const midDown = await w.until((x) => x.down >= 1)
    await w.kill()
    w = runWorker(bundle, B)
    const midPull = await w.until((x) => x.msgs > startMsgs && x.msgs < total, 60_000)
    await w.kill()
    w = runWorker(bundle, B)
    expect(await w.done).toBe(0)
    expect(w.out).not.toMatch(/"error":"/)
    console.log(`[robust] ${db}: Abbruch beim Herunterladen ${midDown ? 'getroffen' : 'verpasst'}, beim Holen ${midPull ? 'getroffen' : 'verpasst'}`)

    reopen(A)
    reopen(B)
    // nothing lost, nothing twice
    const all = (d: Device): string[] => (d.repo.db.prepare("SELECT id || ':' || content AS x FROM messages ORDER BY id").all() as { x: string }[]).map((r) => r.x)
    expect(count(B, 'SELECT COUNT(*) AS n FROM messages')).toBe(total)
    expect(all(B)).toEqual(all(A))
    expect(count(B, 'SELECT COUNT(*) AS n FROM (SELECT content FROM messages GROUP BY content, thread_id HAVING COUNT(*) > 1)')).toBe(0)
    expect(count(B, 'SELECT COUNT(*) AS n FROM threads')).toBe(41)
    // Attachments complete and verified, no half files
    for (const [i, m] of withFiles.entries()) {
      const local = filesLocal(B, m.id)
      expect(local).toHaveLength(1)
      expect(sha(readFileSync(local[0].path))).toBe(sha(files[i]))
    }
    expect(walk(join(B.dataDir, 'attachments')).filter((f) => f.endsWith('.teil'))).toEqual([])
    expect(count(B, "SELECT COUNT(*) AS n FROM sync_files WHERE direction = 'down' AND state = 'done'")).toBe(3)
    close(A)
    close(B)
  })

  it('server restarts during sync: calm message, sync and live channel recover, no endless loop', { timeout: 120_000 }, async () => {
    const A = makeDevice(root, 'restart-a')
    const B = makeDevice(root, 'restart-b')
    const a = engineFor(A)
    const b = engineFor(B)
    engines.push(a, b)
    const email = 'neustart@example.invalid'
    await setupAccount(a, server, email)
    const p = A.repo.createProject({ name: 'Projekt Neustart', path: join(root, 'neustart') })
    const t = A.repo.createThread({ projectId: p.id, title: 'Faden', harness: 'claude-code' })
    await a.setProject(p.id, true)
    await pair(a, b, server, email)
    await b.syncNow()
    // A without live channel (otherwise it would count toward B's connection attempts); syncing happens via call
    a.stop()

    // Many changes, server dies in the middle
    bulk(A, p.id, 15, 100, 'Neustart')
    const total = count(A, 'SELECT COUNT(*) AS n FROM messages')
    const before = await server.logCount()
    const running = a.syncNow()
    for (let i = 0; i < 5000 && (await server.logCount()) === before; i++) await sleep(2)
    await server.kill()
    const st = await running
    // Message without jargon and without stack; data stays
    expect(st.error).toMatch(/^Server nicht erreichbar/)
    expect(st.online).toBe(false)
    expect(count(A, 'SELECT COUNT(*) AS n FROM messages')).toBe(total)

    // B's live channel: short intervals for the test; counts connection attempts while the server is gone
    let attempts = 0
    const Orig = globalThis.WebSocket
    globalThis.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        attempts++
      }
    } as typeof WebSocket
    try {
      b.liveRetryMs = { min: 150, max: 800 }
      b.start()
      await sleep(3000)
      // growing interval: at most a handful of attempts in 3 s (without an interval there would be hundreds)
      expect(attempts).toBeGreaterThanOrEqual(2)
      expect(attempts).toBeLessThanOrEqual(9)
      expect(b.status().online).toBe(false)

      // Server back: A continues, B reconnects and fetches what it missed
      b.liveRetryMs = { min: 1500, max: 1500 }
      await server.start()
      await a.syncNow()
      expect(a.status().error).toBeNull()
      const t1 = Date.now()
      while (Date.now() - t1 < 15_000 && count(B, 'SELECT COUNT(*) AS n FROM messages') < total) await sleep(100)
      // without its own syncNow in the test: reconnecting catches up (live message "hello" after an abort)
      expect(count(B, 'SELECT COUNT(*) AS n FROM messages')).toBe(total)
      expect(b.status().error).toBeNull()

      // Live afterwards: a new message arrives without intervention
      const m = A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Nach dem Neustart' })
      await a.syncNow()
      const t2 = Date.now()
      while (Date.now() - t2 < 5000 && !B.repo.db.prepare('SELECT 1 FROM messages WHERE id = ?').get(m.id)) await sleep(50)
      expect(B.repo.db.prepare('SELECT content FROM messages WHERE id = ?').get(m.id)).toEqual({ content: 'Nach dem Neustart' })

      // Rejected login on the live channel (session ended): no endless retrying
      b.stop()
      vaultSet(B.repo, 'token', 'ungueltig-' + randomBytes(8).toString('hex'))
      b.liveRetryMs = { min: 100, max: 200 }
      attempts = 0
      b.start()
      await sleep(2000)
      expect(attempts).toBe(1)
      expect(b.status().error).toMatch(/Anmeldung abgelaufen/)
    } finally {
      globalThis.WebSocket = Orig
      b.stop()
    }
  })

  it('clock runs days ahead or behind: last wins everywhere, no discarded own changes', { timeout: 60_000 }, async () => {
    const email = 'uhr@example.invalid'
    const A = makeDevice(root, 'uhr-a')
    const B = makeDevice(root, 'uhr-b')
    const C = makeDevice(root, 'uhr-c')
    const a = engineFor(A)
    const b = engineFor(B, () => Date.now() - 2 * DAY) // runs two days behind
    const c = engineFor(C, () => Date.now() + 3 * DAY) // runs three days ahead
    engines.push(a, b, c)
    await setupAccount(a, server, email)
    const p = A.repo.createProject({ name: 'Projekt Uhr', path: join(root, 'uhr') })
    const t = A.repo.createThread({ projectId: p.id, title: 'A1', harness: 'claude-code' })
    await a.setProject(p.id, true)
    await pair(a, b, server, email)
    await pair(a, c, server, email)
    const title = (d: Device): string => (d.repo.db.prepare('SELECT title FROM threads WHERE id = ?').get(t.id) as { title: string }).title
    const round = async (): Promise<void> => {
      for (const e of [a, b, c, a, b, c]) {
        await e.syncNow()
        expect(e.status().error).toBeNull()
      }
    }
    await round()
    expect([title(A), title(B), title(C)]).toEqual(['A1', 'A1', 'A1'])

    // B (clock behind) renames: must win everywhere and stay at B
    B.repo.updateThread(t.id, { title: 'B1' })
    await round()
    expect([title(A), title(B), title(C)]).toEqual(['B1', 'B1', 'B1'])

    // C (clock ahead) renames, then A (correct clock, but "earlier" than C's timestamp): A wins because it is later
    C.repo.updateThread(t.id, { title: 'C1' })
    await round()
    expect([title(A), title(B), title(C)]).toEqual(['C1', 'C1', 'C1'])
    A.repo.updateThread(t.id, { title: 'A2' })
    await round()
    expect([title(A), title(B), title(C)]).toEqual(['A2', 'A2', 'A2'])
    B.repo.updateThread(t.id, { title: 'B2' })
    await round()
    expect([title(A), title(B), title(C)]).toEqual(['B2', 'B2', 'B2'])

    // Offset to the server is known (Date header), for hints and links
    expect(Math.abs(c.clockSkew()! - 3 * DAY)).toBeLessThan(5000)
    expect(Math.abs(b.clockSkew()! + 2 * DAY)).toBeLessThan(5000)
    expect(Math.abs(c.serverNow() - Date.now())).toBeLessThan(5000)
  })

  it('disk full when fetching: SQLite limit and attachment (ENOSPC) – clear message, nothing half-done, continues after space is freed', { timeout: 120_000 }, async () => {
    const email = 'platte@example.invalid'
    const A = makeDevice(root, 'voll-a')
    const B = makeDevice(root, 'voll-b')
    const a = engineFor(A)
    const b = engineFor(B)
    engines.push(a, b)
    await setupAccount(a, server, email)
    const p = A.repo.createProject({ name: 'Projekt Platte', path: join(root, 'platte') })
    const t = A.repo.createThread({ projectId: p.id, title: 'Faden', harness: 'claude-code' })
    await a.setProject(p.id, true)
    await pair(a, b, server, email)
    // without live channel: B only fetches when the test says so
    a.stop()
    b.stop()
    await b.syncNow()
    expect(b.status().error).toBeNull()

    // 1. Database full: B may only grow by a few pages (1000 messages of ~1 KB each need much more)
    bulk(A, p.id, 10, 100, 'Platte')
    A.repo.db.prepare("UPDATE messages SET content = content || ? WHERE content LIKE 'Platte %'").run('p'.repeat(1000))
    const big = randomBytes(5 * 1024 * 1024)
    const fm = A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: joinAttachments('Großer Anhang', [{ kind: 'file', path: attach(A, p.id, 'gross.bin', big) }]) })
    await a.syncNow()
    expect(a.status().error).toBeNull()
    const total = count(A, 'SELECT COUNT(*) AS n FROM messages')
    const pages = (B.repo.db.pragma('page_count', { simple: true }) as number) + 8
    B.repo.db.pragma(`max_page_count = ${pages}`)
    await b.syncNow()
    expect(b.status().error).toBe(noSpaceMessage())
    expect(B.repo.db.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(count(B, 'SELECT COUNT(*) AS n FROM messages')).toBeLessThan(total)

    // 2. Database free again, but the disk (attachments folder) full: messages arrive, the file waits
    B.repo.db.pragma('max_page_count = 1073741823')
    const flag = join(root, 'voll-b-flag')
    writeFileSync(flag, join(B.dataDir, 'attachments'))
    vi.stubEnv('LEITSTAND_TEST_DISK_FULL', flag)
    try {
      await b.syncNow()
      expect(b.status().error).toBe(noSpaceMessage())
      expect(count(B, 'SELECT COUNT(*) AS n FROM messages')).toBe(total)
      expect(filesLocal(B, fm.id)).toEqual([])
      // keeps waiting (not "failed"), no finished file at the target
      expect(B.repo.db.prepare("SELECT state FROM sync_files WHERE direction = 'down'").all()).toEqual([{ state: 'pending' }])
      expect(walk(join(B.dataDir, 'attachments')).filter((f) => !f.endsWith('.teil'))).toEqual([])
      // Space free again: continues by itself
      rmSync(flag)
      await b.syncNow()
      expect(b.status().error).toBeNull()
      const local = filesLocal(B, fm.id)
      expect(local).toHaveLength(1)
      expect(sha(readFileSync(local[0].path))).toBe(sha(big))
      expect(walk(join(B.dataDir, 'attachments')).filter((f) => f.endsWith('.teil'))).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('abort after the last part, before renaming: file gets finished instead of "Prüfsumme stimmt nicht"', { timeout: 60_000 }, async () => {
    const email = 'umbenennen@example.invalid'
    const A = makeDevice(root, 'ren-a')
    const B = makeDevice(root, 'ren-b')
    const a = engineFor(A)
    const b = engineFor(B)
    engines.push(a, b)
    await setupAccount(a, server, email)
    const p = A.repo.createProject({ name: 'Projekt Umbenennen', path: join(root, 'umbenennen') })
    const t = A.repo.createThread({ projectId: p.id, title: 'Faden', harness: 'claude-code' })
    // last part shorter than 4 MB: exactly there lay the bug (file was extended to full parts)
    const data = randomBytes(4 * 1024 * 1024 + 777)
    const m = A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: joinAttachments('Anhang', [{ kind: 'file', path: attach(A, p.id, 'rest.bin', data) }]) })
    await a.setProject(p.id, true)
    await pair(a, b, server, email)
    await b.syncNow()
    const [local] = filesLocal(B, m.id)
    expect(sha(readFileSync(local.path))).toBe(sha(data))
    // Recreate the state after a hard abort between the last part and renaming
    const row = B.repo.db.prepare("SELECT blob_id, parts FROM sync_files WHERE direction = 'down'").get() as { blob_id: string; parts: number }
    renameSync(local.path, `${local.path}.teil`)
    B.repo.db.prepare("UPDATE sync_files SET state = 'pending', done_parts = parts WHERE blob_id = ?").run(row.blob_id)
    const meta = JSON.parse((B.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(m.id) as { meta: string }).meta) as Record<string, unknown>
    delete meta.files_local
    B.repo.db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify(meta), m.id)
    await b.syncNow()
    expect(b.status().error).toBeNull()
    expect(B.repo.db.prepare('SELECT state, error FROM sync_files WHERE blob_id = ?').get(row.blob_id)).toEqual({ state: 'done', error: null })
    const [again] = filesLocal(B, m.id)
    expect(sha(readFileSync(again.path))).toBe(sha(data))
  })

  it('login via the company account with a clock running ahead: no premature "abgelaufen"', async () => {
    // Small replica of the OIDC endpoints; /v1/info from the real server (protocol version matches)
    const info = await fetch(`${server.url}/v1/info`).then((r) => r.text())
    let begun = 0
    const fake: Server = createServer((req, res) => {
      const url = req.url ?? ''
      res.setHeader('content-type', 'application/json')
      if (url === '/v1/info') return void res.end(info)
      if (url === '/v1/auth/oidc/begin') {
        begun = Date.now()
        return void res.end(JSON.stringify({ url: `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1/auth/oidc/start`, userCode: 'ABCD-EFGH', poll: 'p'.repeat(32), expiresAt: new Date(begun + 10 * 60_000).toISOString() }))
      }
      if (url === '/v1/auth/oidc/poll') return void res.end(JSON.stringify({ status: 'pending' }))
      res.statusCode = 404
      res.end('{}')
    })
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()))
    try {
      const D = makeDevice(root, 'oidc-vor')
      let offset = 60 * 60_000 // one hour ahead
      const e = new SyncEngine({ repo: D.repo, dataDir: D.dataDir, deviceName: 'Uhr vor', emitStatus: () => undefined, emitApplied: () => undefined, openExternal: async () => undefined, now: () => Date.now() + offset })
      await e.setStorage({ mode: 'server', url: `http://127.0.0.1:${(fake.address() as { port: number }).port}` })
      await e.oidcStart()
      expect(await e.oidcPoll()).toEqual({ done: false })
      // really expired (server clock + 10 min): clear message with a hint about the clock
      offset += 11 * 60_000
      await expect(e.oidcPoll()).rejects.toThrow(/abgelaufen.*Uhr dieses Geräts geht etwa \d+ (Stunden|Minuten) vor/)
    } finally {
      fake.close()
    }
  })
})

// ---------- Storage only (folder) ----------

interface StoreDev { d: Device; e: SyncEngine }

describe('robustness of "storage only" (folder)', () => {
  const root = tempRoot()
  const devs: StoreDev[] = []
  afterAll(() => {
    for (const x of devs) x.e.stop()
    rmSync(root, { recursive: true, force: true })
  })

  function dev(name: string, now?: () => number): StoreDev {
    const d = makeDevice(root, name)
    const e = engineFor(d, now)
    e.store.compactAfter = 1000
    const x = { d, e }
    devs.push(x)
    return x
  }

  async function pairStore(oldDev: StoreDev, newDev: StoreDev): Promise<void> {
    const { text } = await newDev.e.pairStart()
    await oldDev.e.pairInspect(text)
    await newDev.e.pairPoll()
    await oldDev.e.pairInspect(text)
    newDev.e.pairConfirm()
    expect(await oldDev.e.pairApprove(text)).toBe(true)
    expect((await newDev.e.pairPoll()).done).toBe(true)
  }

  async function setup(prefix: string, bNow?: () => number): Promise<{ a: StoreDev; b: StoreDev; folder: string; p: string; t: string }> {
    const folder = join(root, `${prefix}-speicher`)
    mkdirSync(folder, { recursive: true })
    const a = dev(`${prefix}-a`)
    const b = dev(`${prefix}-b`, bNow)
    await a.e.storeConnect({ kind: 'folder', path: folder })
    const { words } = await a.e.createKey()
    await a.e.confirmKey({ 1: words[1], 7: words[7], 20: words[20] })
    a.e.stop()
    const p = a.d.repo.createProject({ name: `Projekt ${prefix}`, path: join(root, prefix) })
    const t = a.d.repo.createThread({ projectId: p.id, title: 'A1', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Hallo' })
    await a.e.setProject(p.id, true)
    await b.e.storeConnect({ kind: 'folder', path: folder })
    await pairStore(a, b)
    b.e.stop()
    await b.e.syncNow()
    expect(b.e.status().error).toBeNull()
    return { a, b, folder, p: p.id, t: t.id }
  }

  it('folder full (ENOSPC): clear message, no half files in the folder, continues after space is freed', async () => {
    const { a, b, folder, p, t } = await setup('voll')
    const flag = join(root, 'speicher-voll-flag')
    writeFileSync(flag, folder)
    vi.stubEnv('LEITSTAND_TEST_DISK_FULL', flag)
    try {
      const m = a.d.repo.addMessage({ projectId: p, threadId: t, role: 'user', content: 'Während die Platte voll ist' })
      await a.e.syncNow()
      expect(a.e.status().error).toBe(noSpaceMessage())
      // Writing is atomic: no leftover temp files (they would occupy the scarce space)
      expect(walk(folder).filter((f) => /\/\.tmp-/.test(f))).toEqual([])
      rmSync(flag)
      await a.e.syncNow()
      expect(a.e.status().error).toBeNull()
      await b.e.syncNow()
      expect(b.d.repo.db.prepare('SELECT content FROM messages WHERE id = ?').get(m.id)).toEqual({ content: 'Während die Platte voll ist' })
      expect(b.e.status().store?.warnings ?? []).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('hard abort between manifest and own state: same device, no double chain, nothing lost', async () => {
    const { a, b, p, t } = await setup('manifest')
    const id = a.e.store.state().deviceId
    const devicesBefore = (await a.e.devices()).length
    // Crash exactly after writing the manifest (own state no longer saved)
    const orig = DeviceStore.prototype.writeManifest
    const spy = vi.spyOn(DeviceStore.prototype, 'writeManifest').mockImplementationOnce(async function (this: DeviceStore, ...args) {
      await orig.apply(this, args)
      throw new Error('Absturz (Test)')
    })
    const m = a.d.repo.addMessage({ projectId: p, threadId: t, role: 'user', content: 'Kurz vor dem Absturz' })
    await a.e.syncNow()
    expect(a.e.status().error).not.toBeNull()
    spy.mockRestore()
    // Restart: takes over its own manifest
    await a.e.syncNow()
    expect(a.e.status().error).toBeNull()
    expect(a.e.store.state().deviceId).toBe(id)
    expect((await a.e.devices()).length).toBe(devicesBefore)
    const m2 = a.d.repo.addMessage({ projectId: p, threadId: t, role: 'user', content: 'Nach dem Absturz' })
    await a.e.syncNow()
    await b.e.syncNow()
    expect(b.e.status().error).toBeNull()
    expect(b.e.status().store?.warnings ?? []).toEqual([])
    for (const x of [m, m2]) expect(b.d.repo.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE id = ?').get(x.id)).toEqual({ n: 1 })
  })

  it('clock runs two days behind: own rename also wins via the storage', async () => {
    const { a, b, t } = await setup('uhr', () => Date.now() - 2 * DAY)
    const title = (x: StoreDev): string => (x.d.repo.db.prepare('SELECT title FROM threads WHERE id = ?').get(t) as { title: string }).title
    expect(title(b)).toBe('A1')
    b.d.repo.updateThread(t, { title: 'B1' })
    for (const x of [b, a, b]) await x.e.syncNow()
    expect([title(a), title(b)]).toEqual(['B1', 'B1'])
    a.d.repo.updateThread(t, { title: 'A2' })
    for (const x of [a, b, a]) await x.e.syncNow()
    expect([title(a), title(b)]).toEqual(['A2', 'A2'])
  })
})

// ---------- Storage only: hard abort of the process ----------

describe('"storage only": app killed hard in the middle of writing', () => {
  it('restart continues writing, the other device gets everything exactly once', { timeout: 180_000 }, async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'bin'), { recursive: true })
    const bundle = await bundleWorker(join(root, 'bin'))
    const folder = join(root, 'speicher')
    mkdirSync(folder)
    const A = makeDevice(root, 'sk-a')
    const B = makeDevice(root, 'sk-b')
    const a = engineFor(A)
    const b = engineFor(B)
    a.store.compactAfter = 1000
    await a.storeConnect({ kind: 'folder', path: folder })
    const { words } = await a.createKey()
    await a.confirmKey({ 1: words[1], 7: words[7], 20: words[20] })
    a.stop()
    const p = A.repo.createProject({ name: 'Projekt Speicher-Absturz', path: join(root, 'p') })
    const t = A.repo.createThread({ projectId: p.id, title: 'Faden', harness: 'claude-code' })
    A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Start' })
    await a.setProject(p.id, true)
    await b.storeConnect({ kind: 'folder', path: folder })
    const { text } = await b.pairStart()
    await a.pairInspect(text)
    await b.pairPoll()
    await a.pairInspect(text)
    b.pairConfirm()
    await a.pairApprove(text)
    expect((await b.pairPoll()).done).toBe(true)
    b.stop()
    await b.syncNow()
    const devId = a.store.state().deviceId!
    bulk(A, p.id, 30, 100, 'Speicher')
    const total = (A.repo.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n
    close(A)

    const segsBefore = walk(folder).filter((f) => f.includes(devId) && f.endsWith('.seg')).length
    let w = runWorker(bundle, A)
    let killed = false
    for (let i = 0; i < 20_000 && w.proc.exitCode === null; i++) {
      if (walk(folder).filter((f) => f.includes(devId) && f.endsWith('.seg')).length > segsBefore) {
        await w.kill()
        killed = true
        break
      }
      await sleep(2)
    }
    expect(killed).toBe(true)
    w = runWorker(bundle, A)
    expect(await w.done).toBe(0)
    expect(w.out).not.toMatch(/"error":"/)
    reopen(A)
    expect(engineFor(A).store.state().deviceId).toBe(devId)
    await b.syncNow()
    expect(b.status().error).toBeNull()
    expect(b.status().store?.warnings ?? []).toEqual([])
    expect((B.repo.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBe(total)
    expect((await b.devices()).length).toBe(2)
    b.stop()
    close(A)
    rmSync(root, { recursive: true, force: true })
  })
})

// ---------- S3 with a wrong clock (replicated storage, only checks the signature time) ----------

describe('"storage only" via S3 with a wrong clock', () => {
  it('learns the storage\'s clock from the rejection (RequestTimeTooSkewed) and re-signs; otherwise a clear message', async () => {
    const serverNow = Date.now()
    const seen: string[] = []
    let honest = true
    const fakeFetch = (async (_url: URL, init: RequestInit) => {
      const amz = (init.headers as Record<string, string>)['x-amz-date']
      seen.push(amz)
      const t = Date.parse(amz.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'))
      const headers = { date: new Date(serverNow).toUTCString() }
      if (!honest || Math.abs(t - serverNow) > 15 * 60_000) {
        return new Response('<?xml version="1.0"?><Error><Code>RequestTimeTooSkewed</Code></Error>', { status: 403, headers: honest ? headers : {} })
      }
      return new Response('inhalt', { status: 200, headers })
    }) as unknown as typeof fetch
    const target = { kind: 's3' as const, endpoint: 'http://127.0.0.1:1', bucket: `uhr-${randomBytes(3).toString('hex')}`, region: 'us-east-1', prefix: '', accessKeyId: 'test', pathStyle: true }
    const b = s3Backend(target, 'geheim', { fetch: fakeFetch, now: () => Date.now() + 2 * DAY })
    expect(Buffer.from((await b.get('a/b.json'))!).toString()).toBe('inhalt')
    expect(seen).toHaveLength(2)
    // second attempt with the storage's clock; afterwards right straight away
    await b.get('a/c.json')
    expect(seen).toHaveLength(3)
    // cannot be saved without a Date header: message names the clock instead of "Zugangsdaten prüfen"
    honest = false
    const c = s3Backend({ ...target, bucket: `${target.bucket}-2` }, 'geheim', { fetch: fakeFetch, now: () => Date.now() + 2 * DAY })
    await expect(c.put('a/d.json', new Uint8Array([1]))).rejects.toThrow(/Uhrzeit dieses Geräts weicht/)
  })
})
