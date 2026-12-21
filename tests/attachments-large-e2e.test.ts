// Große Anhänge ohne feste Grenze der App, gegen den echten Server-Prozess (server/dist/server.js; SQLite, mit
// ALRAUNE_TEST_PG zusätzlich Postgres) und gegen „Nur Speicher“ über einen Ordner.
// Immer: ein Anhang über der früheren Grenze (40 MB > 30 MB) geht zum zweiten Gerät und kommt mit gleicher Prüfsumme an;
// gehostet lehnt die Free-Stufe eine Datei über 100 MB ab und die App zeigt das verständlich mit dem Weg zum Abo.
// Nur mit ALRAUNE_TEST_HUGE=1: eine Datei deutlich über 100 MB (Standard 250 MB, ALRAUNE_TEST_HUGE_MB) hin und zurück,
// dabei wird die Speicherspitze (RSS) des Testprozesses gemessen – sie darf nicht mit der Dateigröße wachsen.
// Messwerte: ALRAUNE_TEST_HUGE_OUT (JSON-Datei, wird ergänzt), sonst nur im Log. Große Dateien entstehen als Strom
// (nie ganz im Speicher) im Temp-Ordner (TMPDIR) und werden danach gelöscht.
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { joinAttachments } from '@shared/attachments'
import { transferStatus } from '@shared/transfers'
import type { SyncEngine } from '../src/main/sync/engine'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'
import { engineFor, pair, PG_URL, SERVER, setupAccount, TestServer } from './robust-fixture'

const HUGE = process.env.ALRAUNE_TEST_HUGE === '1'
const HUGE_MB = Number(process.env.ALRAUNE_TEST_HUGE_MB || 250)
const OUT = process.env.ALRAUNE_TEST_HUGE_OUT || ''
const MB = 1024 * 1024
const DBS: ('sqlite' | 'postgres')[] = PG_URL ? ['sqlite', 'postgres'] : ['sqlite']
/** nach der Übertragung (und GC) darf so gut wie nichts im JS-Speicher bleiben */
const RETAINED_MAX_MB = 64
const mb = (n: number): number => Math.round((n / MB) * 10) / 10

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256')
  for await (const c of createReadStream(path)) h.update(c as Buffer)
  return h.digest('hex')
}

/** Zufallsdatei als Strom schreiben (4 MB je Schritt) – liefert die Prüfsumme */
function writeRandom(path: string, bytes: number): string {
  const h = createHash('sha256')
  const fd = openSync(path, 'w')
  try {
    for (let at = 0; at < bytes; at += 4 * MB) {
      const chunk = randomBytes(Math.min(4 * MB, bytes - at))
      h.update(chunk)
      writeSync(fd, chunk)
    }
  } finally {
    closeSync(fd)
  }
  return h.digest('hex')
}

/** Ablageort einer Anhang-Kopie (wie attachments.import) */
function attachDir(d: Device, projectId: string): string {
  const dir = join(d.dataDir, 'attachments', projectId, '2026-12', randomBytes(6).toString('hex'))
  mkdirSync(dir, { recursive: true })
  return dir
}

/** GC von Hand (für einen ruhigen Ausgangswert vor der Messung; im Test-Worker sonst nicht freigegeben) */
setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc') as () => void

/** Speicherspitze (RSS) dieses Prozesses während fn, dazu der Stand davor (nach GC, ohne Reste vom Erzeugen der Datei) */
async function measure<T>(fn: () => Promise<T>): Promise<{ result: T; ms: number; rssBeforeMb: number; rssPeakMb: number; afterGc: Record<string, number> }> {
  gc()
  await new Promise((r) => setTimeout(r, 200))
  gc()
  const before = process.memoryUsage().rss
  let peak = before
  const t = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20)
  const t0 = Date.now()
  try {
    const result = await fn()
    peak = Math.max(peak, process.memoryUsage().rss)
    gc()
    const after = process.memoryUsage()
    return { result, ms: Date.now() - t0, rssBeforeMb: mb(before), rssPeakMb: mb(peak), afterGc: { rssMb: mb(after.rss), heapMb: mb(after.heapUsed), externalMb: mb(after.external), arrayBuffersMb: mb(after.arrayBuffers) } }
  } finally {
    clearInterval(t)
  }
}

/**
 * Teil für Teil statt ganzer Datei: Wer die Datei ganz liest, wächst um mindestens die Dateigröße (Klartext, beim Hochladen
 * dazu das Chiffrat). Die Spitze bleibt darunter; was sie trotzdem steigen lässt, ist Müll aus den 4-MB-Teilen, bis der GC
 * läuft – nach dem GC ist im JS-Speicher (Heap, ArrayBuffer) nichts mehr übrig.
 */
function expectStreamed(...runs: { rssBeforeMb: number; rssPeakMb: number; afterGc: Record<string, number> }[]): void {
  for (const r of runs) {
    expect(r.rssPeakMb - r.rssBeforeMb).toBeLessThan(HUGE_MB)
    expect(r.afterGc.heapMb + r.afterGc.arrayBuffersMb).toBeLessThan(RETAINED_MAX_MB)
  }
}

function record(entry: Record<string, unknown>): void {
  console.log('[große Anhänge]', JSON.stringify(entry))
  if (!OUT) return
  const list = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as unknown[]) : []
  list.push(entry)
  writeFileSync(OUT, JSON.stringify(list, null, 2))
}

const metaOf = (d: Device, id: string): Record<string, unknown> =>
  JSON.parse((d.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(id) as { meta: string }).meta) as Record<string, unknown>
const localOf = (d: Device, id: string): { path: string; name: string }[] => (metaOf(d, id).files_local as { path: string; name: string }[] | undefined) ?? []

async function syncAll(...es: SyncEngine[]): Promise<void> {
  for (let i = 0; i < 2; i++)
    for (const e of es) {
      await e.syncNow()
      expect(e.status().error).toBeNull()
    }
}

/** Projekt mit einer Nachricht samt Anhang auf Gerät A; liefert Nachricht und Prüfsumme */
function projectWithFile(A: Device, root: string, name: string, write: (path: string) => string): { projectId: string; messageId: string; sha: string; path: string } {
  const p = A.repo.createProject({ name: 'Große Dateien', path: join(root, `projekt-${randomBytes(3).toString('hex')}`) })
  const t = A.repo.createThread({ projectId: p.id, title: 'Faden', harness: 'claude-code' })
  const path = join(attachDir(A, p.id), name)
  const sha = write(path)
  const m = A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: joinAttachments('Große Datei', [{ kind: 'file', path }]) })
  return { projectId: p.id, messageId: m.id, sha, path }
}

describe.skipIf(!existsSync(SERVER)).each(DBS)('Große Anhänge über den Sync-Server (%s)', (db) => {
  const root = tempRoot()
  // Standard-Einstellungen des Selbstbetriebs: keine BLOB_MAX_BYTES, Kontingent je Konto wie ausgeliefert (QUOTA_BYTES 1 GiB) –
  // nur für Läufe, die zusammen darüber liegen, ist das Kontingent aus (eigene Grenze, nicht die Größe je Datei)
  const server = new TestServer(root, db, HUGE && HUGE_MB > 900 ? { QUOTA_BYTES: '0' } : {})
  const engines: SyncEngine[] = []
  let A: Device
  let B: Device
  let a: SyncEngine
  let b: SyncEngine

  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    await server.start()
    A = makeDevice(root, 'gross-a')
    B = makeDevice(root, 'gross-b')
    a = engineFor(A)
    b = engineFor(B)
    engines.push(a, b)
    await setupAccount(a, server, 'gross@example.invalid')
    await pair(a, b, server, 'gross@example.invalid')
    a.stop()
    b.stop()
  }, 60_000)
  afterAll(async () => {
    for (const e of engines) e.stop()
    await server.stop()
    rmSync(root, { recursive: true, force: true })
  })

  it('Anhang über 30 MB wird angenommen und abgeglichen (gleiche Prüfsumme)', { timeout: 120_000 }, async () => {
    const f = projectWithFile(A, root, 'aufnahme.mov', (p) => writeRandom(p, 40 * MB))
    await a.setProject(f.projectId, true)
    expect(a.status().error).toBeNull()
    const refs = metaOf(A, f.messageId).files as { s: number; h: string }[]
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({ s: 40 * MB, h: f.sha })
    expect(a.transfers()).toEqual([]) // nichts übersprungen oder fehlgeschlagen
    await syncAll(b)
    const got = localOf(B, f.messageId)
    expect(got).toHaveLength(1)
    expect(await sha256File(got[0].path)).toBe(f.sha)
  })

  it.skipIf(!HUGE)(`${HUGE_MB} MB hin und zurück, Speicher bleibt im Rahmen`, { timeout: 20 * 60_000 }, async () => {
    const bytes = HUGE_MB * MB
    const f = projectWithFile(A, root, 'riesig.bin', (p) => writeRandom(p, bytes))
    const up = await measure(() => a.setProject(f.projectId, true))
    expect(a.status().error).toBeNull()
    expect(a.transfers()).toEqual([])
    expect((metaOf(A, f.messageId).files as { s: number }[])[0].s).toBe(bytes)
    const down = await measure(() => syncAll(b))
    const got = localOf(B, f.messageId)
    expect(got).toHaveLength(1)
    expect(await sha256File(got[0].path)).toBe(f.sha)
    record({ store: `server/${db}`, fileMb: HUGE_MB, upload: { ...up, result: undefined }, download: { ...down, result: undefined } })
    expectStreamed(up, down)
    rmSync(f.path, { force: true })
    rmSync(got[0].path, { force: true })
  })
})

/**
 * Kleiner SMTP-Empfänger nur für diesen Test: Gehostet schreibt der Server Anmeldecodes nie ins Log (MAIL_MODE=log ist
 * gesperrt), also kommen sie per Mail – hier an 127.0.0.1, nichts geht nach draußen.
 */
async function smtpSink(): Promise<{ url: string; codeFor(email: string): Promise<string>; close(): void }> {
  const mails: string[] = []
  const srv = createServer((sock) => {
    let buf = ''
    let data = false
    sock.write('220 test\r\n')
    sock.on('data', (c) => {
      buf += c.toString('utf8')
      for (;;) {
        if (data) {
          const end = buf.indexOf('\r\n.\r\n')
          if (end < 0) return
          mails.push(buf.slice(0, end))
          buf = buf.slice(end + 5)
          data = false
          sock.write('250 ok\r\n')
          continue
        }
        const nl = buf.indexOf('\r\n')
        if (nl < 0) return
        const line = buf.slice(0, nl).toUpperCase()
        buf = buf.slice(nl + 2)
        if (line.startsWith('DATA')) {
          data = true
          sock.write('354 weiter\r\n')
        } else if (line.startsWith('QUIT')) sock.end('221 tschüss\r\n')
        else sock.write('250 ok\r\n')
      }
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as AddressInfo).port
  return {
    url: `smtp://127.0.0.1:${port}`,
    async codeFor(email) {
      for (let i = 0; i < 100; i++) {
        const m = mails.filter((x) => x.includes(email)).map((x) => /(?:Your sign-in code|Anmeldecode): (\d{6,10})/.exec(x)).filter(Boolean).pop()
        if (m) return m[1]
        await new Promise((r) => setTimeout(r, 100))
      }
      throw new Error('Kein Anmeldecode per Mail')
    },
    close: () => srv.close()
  }
}

describe.skipIf(!existsSync(SERVER))('Größengrenze der Free-Stufe (gehostet)', () => {
  const root = tempRoot()
  let server: TestServer
  let smtp: Awaited<ReturnType<typeof smtpSink>>
  let a: SyncEngine | null = null

  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    smtp = await smtpSink()
    server = new TestServer(root, 'sqlite', {
      HOSTED: 'true', BILLING_PROVIDER: 'mock', BILLING_MOCK_SECRET: 'test-mock-secret-0123456789abcdef', MAIL_MODE: 'smtp', SMTP_URL: smtp.url
    })
    await server.start()
  }, 30_000)
  afterAll(async () => {
    a?.stop()
    await server.stop()
    smtp.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('Free lehnt eine Datei über 100 MB ab; die App sagt es ohne Fachwörter und zeigt den Weg zum Abo', { timeout: 120_000 }, async () => {
    const A = makeDevice(root, 'free-a')
    a = engineFor(A)
    await a.setStorage({ mode: 'server', url: server.url })
    await a.requestCode('free@example.invalid')
    await a.verifyCode(await smtp.codeFor('free@example.invalid'))
    const { words } = await a.createKey()
    await a.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
    expect(a.status().phase).toBe('ready')
    a.stop()
    // 101 MB als dünn belegte Datei (nur Nullen, kaum Platz auf der Platte); der Server lehnt schon die Ankündigung ab
    const f = projectWithFile(A, root, 'zu-gross.mov', (p) => {
      writeFileSync(p, '')
      truncateSync(p, 101 * MB)
      return ''
    })
    await a.setProject(f.projectId, true)
    const list = a.transfers()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ direction: 'up', state: 'failed', error: 'Free erlaubt Dateien bis 100 MB – Upgrade unter Abo' })
    const st = transferStatus(list[0])
    expect(st.detail).toBe('Die Datei ist größer, als das Abo erlaubt (bis 100 MB je Datei). Größere Dateien gibt es unter Einstellungen → Abo.')
    expect(metaOf(A, f.messageId).files).toBeUndefined() // kein Verweis auf eine Datei, die es beim Server nicht gibt
    // nichts davon liegt beim Server
    const blobs = join(root, 'blobs')
    expect(existsSync(blobs) ? readdirSync(blobs, { recursive: true }).length : 0).toBe(0)
  })
})

describe.skipIf(!HUGE)('Große Anhänge über „Nur Speicher“ (Ordner)', () => {
  const root = tempRoot()
  const store = join(root, 'speicher')
  const engines: SyncEngine[] = []

  afterAll(() => {
    for (const e of engines) e.stop()
    rmSync(root, { recursive: true, force: true })
  })

  it(`${HUGE_MB} MB über den Ordner, Speicher bleibt im Rahmen`, { timeout: 20 * 60_000 }, async () => {
    setVaultCipher(testVaultCipher)
    mkdirSync(store, { recursive: true })
    const A = makeDevice(root, 'ordner-a')
    const B = makeDevice(root, 'ordner-b')
    const a = engineFor(A)
    const b = engineFor(B)
    engines.push(a, b)
    await a.storeConnect({ kind: 'folder', path: store })
    const words = (await a.createKey()).words
    await a.confirmKey({ 1: words[1], 7: words[7], 20: words[20] })
    a.stop()
    await b.storeConnect({ kind: 'folder', path: store })
    const { text } = await b.pairStart()
    await a.pairInspect(text)
    await b.pairPoll()
    await a.pairInspect(text)
    b.pairConfirm()
    expect(await a.pairApprove(text)).toBe(true)
    expect((await b.pairPoll()).done).toBe(true)
    b.stop()

    const bytes = HUGE_MB * MB
    const f = projectWithFile(A, root, 'riesig.bin', (p) => writeRandom(p, bytes))
    const up = await measure(() => a.setProject(f.projectId, true))
    expect(a.status().error).toBeNull()
    const down = await measure(() => syncAll(b))
    const got = localOf(B, f.messageId)
    expect(got).toHaveLength(1)
    expect(await sha256File(got[0].path)).toBe(f.sha)
    record({ store: 'nur-speicher/ordner', fileMb: HUGE_MB, upload: { ...up, result: undefined }, download: { ...down, result: undefined } })
    expectStreamed(up, down)
  })
})
