// Sehr großes Projekt teilen (nur mit ALRAUNE_TEST_LARGE=1, nicht im normalen Lauf): 300 Fäden, 20 000 Nachrichten,
// drei Anhänge zu je 29 MB (früher knapp unter der damaligen Grenze der App; Dateien deutlich über 100 MB prüft
// tests/attachments-large-e2e.test.ts) über einen echten Server-Prozess (SQLite; mit ALRAUNE_TEST_PG
// Postgres; mit ALRAUNE_TEST_MINIO die Dateien in MinIO). Misst Zeit und Speicher, prüft Fortschritt und Vollständigkeit.
// Messwerte: ALRAUNE_TEST_LARGE_OUT (JSON-Datei), sonst nur im Log.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { joinAttachments } from '@shared/attachments'
import type { SyncProgress } from '@shared/api/sync'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot } from './handoff-fixture'
import { attach, engineFor, PG_URL, SERVER, setupAccount, TestServer } from './robust-fixture'

const LARGE = process.env.ALRAUNE_TEST_LARGE === '1'
const MINIO = process.env.ALRAUNE_TEST_MINIO || ''
const THREADS = 300
const MESSAGES = 20_000
const FILES = 3
/** Größe je Anhang (unverändert gegenüber den früheren Messungen, damit die Zahlen vergleichbar bleiben) */
const FILE_BYTES = 29 * 1024 * 1024
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')
const mb = (n: number): number => Math.round((n / 1024 / 1024) * 10) / 10

/** Speicherspitze dieses Prozesses (RSS) während fn läuft */
async function measure<T>(fn: () => Promise<T>): Promise<{ result: T; ms: number; rssPeakMb: number; heapPeakMb: number }> {
  let rss = process.memoryUsage().rss
  let heap = process.memoryUsage().heapUsed
  const t = setInterval(() => {
    const m = process.memoryUsage()
    rss = Math.max(rss, m.rss)
    heap = Math.max(heap, m.heapUsed)
  }, 50)
  const t0 = Date.now()
  try {
    const result = await fn()
    return { result, ms: Date.now() - t0, rssPeakMb: mb(rss), heapPeakMb: mb(heap) }
  } finally {
    clearInterval(t)
  }
}

const DBS: ('sqlite' | 'postgres')[] = PG_URL ? ['sqlite', 'postgres'] : ['sqlite']

describe.skipIf(!LARGE || !existsSync(SERVER)).each(DBS)('Sehr großes Projekt teilen (%s)', (db) => {
  const root = tempRoot()
  // Bucket legt der Aufrufer an (ALRAUNE_TEST_MINIO_BUCKET)
  const bucket = process.env.ALRAUNE_TEST_MINIO_BUCKET || 'alraune-test'
  const server = new TestServer(
    root,
    db,
    MINIO
      ? {
          BLOB_STORE: 's3', BLOB_S3_ENDPOINT: MINIO, BLOB_S3_BUCKET: bucket, BLOB_S3_ACCESS_KEY_ID: process.env.ALRAUNE_TEST_MINIO_USER ?? '',
          BLOB_S3_SECRET_ACCESS_KEY: process.env.ALRAUNE_TEST_MINIO_PASSWORD ?? '', BLOB_S3_PREFIX: 'alraune'
        }
      : {}
  )
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    await server.start()
  })
  afterAll(async () => {
    await server.stop()
    // große Testdaten (Anhänge, Datenbanken) nicht liegen lassen
    rmSync(root, { recursive: true, force: true })
  })

  it(`${THREADS} Fäden, ${MESSAGES} Nachrichten, ${FILES} Anhänge zu ${mb(FILE_BYTES)} MB`, { timeout: 30 * 60_000 }, async () => {
    const A = makeDevice(root, 'gross-alice')
    const B = makeDevice(root, 'gross-bob')
    // Fortschritt beim Abgleich der Datensätze (gedrosselt, über der Schwelle): Meldungen mitschreiben
    const progA: { at: number; items: SyncProgress[] }[] = []
    const progB: { at: number; items: SyncProgress[] }[] = []
    const a = engineFor(A, undefined, { emitProgress: (items) => void progA.push({ at: Date.now(), items }) })
    const b = engineFor(B, undefined, { emitProgress: (items) => void progB.push({ at: Date.now(), items }) })
    const sa = new ShareService(a, { repo: A.repo, emit: () => undefined })
    const sb = new ShareService(b, { repo: B.repo, emit: () => undefined })
    await setupAccount(a, server, 'alice@example.invalid')
    await setupAccount(b, server, 'bob@example.invalid')
    a.stop()
    b.stop()

    // Projekt anlegen: 300 Fäden, zusammen 20 000 Nachrichten (unterschiedlich lang), dazu drei große Anhänge
    const p = A.repo.createProject({ name: 'Großes Projekt', path: join(root, 'gross') })
    const per = Math.floor(MESSAGES / THREADS)
    let made = 0
    let firstThread = ''
    A.repo.db.transaction(() => {
      for (let t = 0; t < THREADS; t++) {
        const th = A.repo.createThread({ projectId: p.id, title: `Faden ${t}`, harness: 'claude-code' })
        if (!firstThread) firstThread = th.id
        const n = t < MESSAGES % THREADS ? per + 1 : per
        for (let m = 0; m < n; m++) {
          A.repo.addMessage({ projectId: p.id, threadId: th.id, role: m % 2 ? 'thread' : 'user', content: `Nachricht ${t}/${m} ${'Text '.repeat((m * 13) % 120)}` })
          made++
        }
      }
    })()
    const files = Array.from({ length: FILES }, () => randomBytes(FILE_BYTES))
    const fileMsgs = files.map((f, i) =>
      A.repo.addMessage({ projectId: p.id, threadId: firstThread, role: 'user', content: joinAttachments(`Großer Anhang ${i}`, [{ kind: 'file', path: attach(A, p.id, `gross-${i}.bin`, f) }]) })
    )
    expect(made).toBe(MESSAGES)
    const total = MESSAGES + FILES

    // Alice schaltet den Abgleich ein (erstes Hochladen von allem) und beobachtet dabei die Übertragungen
    const progress: string[] = []
    const watch = setInterval(() => {
      for (const x of a.transfers().filter((y) => y.state === 'running')) progress.push(`${x.name}:${Math.round((x.done / x.size) * 100)}`)
    }, 50)
    const up = await measure(async () => {
      await a.setProject(p.id, true)
      for (let i = 0; i < 3 && a.status().error === null; i++) await a.syncNow()
    }).finally(() => clearInterval(watch))
    expect(a.status().error).toBeNull()
    expect(A.repo.db.prepare("SELECT COUNT(*) AS n FROM sync_files WHERE direction = 'up' AND state = 'done'").get()).toEqual({ n: FILES })
    // Fortschritt war sichtbar (laufende Übertragung mit wachsendem Anteil)
    expect(new Set(progress).size).toBeGreaterThan(2)
    const entries = await server.logCount()

    // Teilen mit Bob; Bob holt alles
    expect((await sa.add(p.id, 'bob@example.invalid', 'editor')).scope).toBe('shared')
    await sa.maintain(true)
    const share = await measure(async () => {
      await a.syncNow()
      await sa.maintain(true)
    })
    const down = await measure(async () => {
      for (let i = 0; i < 4; i++) {
        await b.syncNow()
        await sb.maintain(true)
      }
    })
    expect(b.status().error).toBeNull()
    expect(B.repo.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE project_id = ?').get(p.id)).toEqual({ n: total })
    expect(B.repo.db.prepare('SELECT COUNT(*) AS n FROM threads WHERE project_id = ?').get(p.id)).toEqual({ n: THREADS })
    const contents = (d: typeof A): string[] => (d.repo.db.prepare('SELECT id || char(9) || content AS x FROM messages WHERE project_id = ? ORDER BY id').all(p.id) as { x: string }[]).map((r) => r.x)
    expect(contents(B).length).toBe(total)
    for (const [i, m] of fileMsgs.entries()) {
      const local = JSON.parse((B.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(m.id) as { meta: string }).meta).files_local as { path: string }[]
      expect(local).toHaveLength(1)
      expect(sha(readFileSync(local[0].path))).toBe(sha(files[i]))
    }
    // Inhalt bei Bob: geteilte Fassung (Text gleich, Autor gestempelt)
    const plain = (d: typeof A): string[] => (d.repo.db.prepare("SELECT id || char(9) || content AS x FROM messages WHERE project_id = ? AND content NOT LIKE 'Großer Anhang%' ORDER BY id").all(p.id) as { x: string }[]).map((r) => r.x)
    expect(plain(B)).toEqual(plain(A))

    // Zweiter Abgleich ohne Änderungen: schnell, nichts geht doppelt hinaus
    const beforeIdle = await server.logCount()
    const idle = await measure(() => a.syncNow())
    expect(await server.logCount()).toBe(beforeIdle)
    // Fortschritt der Datensätze: bei Alice (Hochladen) und Bob (Empfang) sichtbar, Anzahl steigt bis zur Gesamtzahl,
    // höchstens vier Meldungen je Sekunde (zwei Meldungen nie näher als 250 ms)
    const recordProgress = (list: typeof progA, dir: 'up' | 'down') => {
      const seen = list.flatMap((x) => x.items.filter((i) => i.direction === dir))
      for (let i = 1; i < list.length; i++) expect(list[i].at - list[i - 1].at).toBeGreaterThanOrEqual(240)
      return { events: list.length, steps: [...new Set(seen.map((i) => `${i.done}/${i.total}`))] }
    }
    const progUp = recordProgress(progA, 'up')
    const progDown = recordProgress(progB, 'down')
    expect(progUp.steps.length).toBeGreaterThan(1)
    expect(progDown.steps.length).toBeGreaterThan(1)
    expect(progB.flatMap((x) => x.items).some((i) => i.projectId === p.id && i.total !== null && i.total >= MESSAGES)).toBe(true)
    const report = {
      db, blobs: MINIO ? 'minio' : 'ordner', threads: THREADS, messages: total, files: FILES, fileMb: mb(files[0].length), serverEntries: entries,
      upload: { ms: up.ms, rssPeakMb: up.rssPeakMb, heapPeakMb: up.heapPeakMb, progress: [...new Set(progress)] },
      share: { ms: share.ms },
      download: { ms: down.ms, rssPeakMb: down.rssPeakMb, heapPeakMb: down.heapPeakMb },
      idleSync: { ms: idle.ms },
      recordProgress: { up: progUp, down: progDown }
    }
    console.log('[gross]', JSON.stringify(report))
    if (process.env.ALRAUNE_TEST_LARGE_OUT) writeFileSync(process.env.ALRAUNE_TEST_LARGE_OUT.replace('%s', db), JSON.stringify(report, null, 2))
    a.stop()
    b.stop()
  })
})
