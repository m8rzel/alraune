// Anhänge über den Sync-Server: zwei Personen (je eigener App-Kern) und ein zweites Gerät gegen den echten Server aus
// server/dist/server.js. Immer mit Ordner-Speicher (BLOB_STORE=dir); zusätzlich gegen MinIO/S3, wenn
// ALRAUNE_TEST_MINIO (z. B. http://127.0.0.1:55540), ALRAUNE_TEST_MINIO_USER und ALRAUNE_TEST_MINIO_PASSWORD gesetzt sind.
// Geprüft: mehrere MB hin und zurück, im Speicher nur Chiffrat, Wiederaufnahme nach Abbruch, Abbrechen/Wiederholen,
// verändertes Teil wird abgelehnt, Dateien außerhalb des Anhang-Ordners gehen nicht mit.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { joinAttachments } from '@shared/attachments'
import { SyncClient, SyncHttpError } from '../src/main/sync/client'
import { SyncEngine } from '../src/main/sync/engine'
import { PART_OVERHEAD, PART_PLAIN } from '../src/main/sync/files'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const ALICE = 'alice@example.invalid'
const BOB = 'bob@example.invalid'
const MINIO = process.env.ALRAUNE_TEST_MINIO || ''
const MINIO_USER = process.env.ALRAUNE_TEST_MINIO_USER || ''
const MINIO_PASSWORD = process.env.ALRAUNE_TEST_MINIO_PASSWORD || ''

interface Person {
  d: Device
  e: SyncEngine
  share: ShareService
}

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/** Zugang zum Wegwerf-Bucket für die Prüfungen (die App selbst spricht nie mit S3) */
interface S3Test {
  endpoint: string
  bucket: string
  user: string
  password: string
}

const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest()

/** Kleine eigene SigV4 (Path-Style, Region us-east-1) – unabhängig von der Umsetzung im Server */
async function s3Raw(c: S3Test, method: 'PUT' | 'GET', path: string, body?: Uint8Array): Promise<Response> {
  const url = new URL(c.endpoint + path)
  const payloadHash = sha(body ?? new Uint8Array())
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
  const day = amzDate.slice(0, 8)
  const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate }
  const names = Object.keys(headers).sort()
  const canonical = [method, url.pathname, '', names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), payloadHash].join('\n')
  const scope = `${day}/us-east-1/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n')
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${c.password}`, day), 'us-east-1'), 's3'), 'aws4_request')
  const authorization = `AWS4-HMAC-SHA256 Credential=${c.user}/${scope}, SignedHeaders=${names.join(';')}, Signature=${hmac(kSigning, toSign).toString('hex')}`
  const { host: _h, ...send } = headers
  void _h
  return fetch(url, { method, headers: { ...send, authorization }, body: body as RequestInit['body'] })
}

function scenario(mode: 'dir' | 's3'): void {
  const root = tempRoot()
  const port = (mode === 'dir' ? 47000 : 47500) + Math.floor(Math.random() * 500)
  const url = `http://127.0.0.1:${port}`
  const blobDir = join(root, 'blobs')
  const bucket = `alraune-test-${randomBytes(4).toString('hex')}`
  const s3: S3Test = { endpoint: MINIO, bucket, user: MINIO_USER, password: MINIO_PASSWORD }
  let proc: ChildProcess | null = null
  let log = ''
  const people: Person[] = []

  /** Inhalt eines Teils so, wie er im Speicher liegt */
  async function stored(key: string): Promise<Uint8Array | null> {
    if (mode === 's3') {
      const r = await s3Raw(s3, 'GET', `/${bucket}/alraune/${key}`)
      if (r.status === 404) return null
      if (!r.ok) throw new Error(`S3 GET ${r.status}`)
      return new Uint8Array(await r.arrayBuffer())
    }
    const p = join(blobDir, key.slice(0, 2), key)
    return existsSync(p) ? new Uint8Array(readFileSync(p)) : null
  }
  async function overwrite(key: string, data: Uint8Array): Promise<void> {
    if (mode === 's3') expect((await s3Raw(s3, 'PUT', `/${bucket}/alraune/${key}`, data)).ok).toBe(true)
    else writeFileSync(join(blobDir, key.slice(0, 2), key), data)
  }

  async function codeFor(email: string, after: number): Promise<string> {
    for (let i = 0; i < 50; i++) {
      const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
      if (m) return m[1]
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Kein Anmeldecode im Server-Log')
  }

  function person(d: Device): Person {
    const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined })
    const p = { d, e, share: new ShareService(e, { repo: d.repo, emit: () => undefined }) }
    people.push(p)
    return p
  }

  async function signIn(p: Person, email: string): Promise<void> {
    await p.e.setStorage({ mode: 'server', url })
    const at = log.length
    await p.e.requestCode(email)
    await p.e.verifyCode(await codeFor(email, at))
  }
  async function setup(p: Person, email: string): Promise<void> {
    await signIn(p, email)
    const { words } = await p.e.createKey()
    await p.e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
    expect(p.e.status().phase).toBe('ready')
  }
  async function settle(...ps: Person[]): Promise<void> {
    for (let i = 0; i < 3; i++)
      for (const p of ps) {
        await p.e.syncNow()
        await p.share.maintain(true)
      }
  }

  /** Datei als Kopie im Anhang-Ordner ablegen (wie attachments.import) */
  function attach(d: Device, projectId: string, name: string, data: Uint8Array): string {
    const dir = join(d.dataDir, 'attachments', projectId, '2026-12', randomBytes(6).toString('hex'))
    mkdirSync(dir, { recursive: true })
    const p = join(dir, name)
    writeFileSync(p, data)
    return p
  }
  const metaOf = (d: Device, messageId: string): Record<string, unknown> =>
    JSON.parse((d.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(messageId) as { meta: string }).meta) as Record<string, unknown>
  const localOf = (d: Device, messageId: string): { b: string; path: string; name: string }[] =>
    (metaOf(d, messageId).files_local as { b: string; path: string; name: string }[] | undefined) ?? []
  const refsOf = (d: Device, messageId: string): { b: string; n: string; s: number; p: number }[] => (metaOf(d, messageId).files as { b: string; n: string; s: number; p: number }[] | undefined) ?? []

  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    const env: Record<string, string> = { PORT: String(port), HOST: '127.0.0.1', SQLITE_PATH: join(root, 'server.db'), MAIL_MODE: 'log', RATE_LIMITS: 'false' }
    if (mode === 's3') {
      const r = await s3Raw(s3, 'PUT', `/${bucket}`)
      if (!r.ok) throw new Error(`Bucket lässt sich nicht anlegen: HTTP ${r.status}`)
      Object.assign(env, {
        BLOB_STORE: 's3',
        BLOB_S3_ENDPOINT: MINIO,
        BLOB_S3_BUCKET: bucket,
        BLOB_S3_ACCESS_KEY_ID: MINIO_USER,
        BLOB_S3_SECRET_ACCESS_KEY: MINIO_PASSWORD,
        BLOB_S3_PREFIX: 'alraune'
      })
    } else Object.assign(env, { BLOB_STORE: 'dir', BLOB_DIR: blobDir })
    proc = spawn(process.execPath, [SERVER], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${url}/v1/info`).then((r) => r.ok).catch(() => false)) {
        expect(log).toContain(mode === 's3' ? 'File storage: S3' : 'File storage: Directory')
        return
      }
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Server startet nicht:\n' + log)
  })
  afterAll(() => {
    for (const p of people) p.e.stop()
    proc?.kill()
  })

  it(`mehrere MB verschlüsselt hin und zurück (${mode}), Wiederaufnahme, Abbruch, Manipulation`, { timeout: 120_000 }, async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    await setup(a, ALICE)
    await setup(b, BOB)

    // Alice: Projekt mit einer angehängten Datei von 9 MB (3 Teile) und einem Verweis auf eine Datei außerhalb des Anhang-Ordners
    const p = a.d.repo.createProject({ name: 'Anhang-Projekt', path: join(root, 'a-projekt') })
    const t = a.d.repo.createThread({ projectId: p.id, title: 'Faden', harness: 'claude-code' })
    const big = randomBytes(9 * 1024 * 1024)
    const bigPath = attach(a.d, p.id, 'bericht.bin', big)
    const outside = join(root, 'a-projekt-datei.txt')
    writeFileSync(outside, 'liegt im Projektordner und bleibt dort')
    const m1 = a.d.repo.addMessage({
      projectId: p.id,
      threadId: t.id,
      role: 'user',
      content: joinAttachments('Siehe Bericht', [
        { kind: 'file', path: bigPath },
        { kind: 'file', path: outside }
      ])
    })
    await a.e.setProject(p.id, true)
    expect(a.e.status().error).toBeNull()
    // nur die Kopie im Anhang-Ordner ging hoch
    const refs = refsOf(a.d, m1.id)
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({ s: big.length, p: PART_PLAIN })
    expect(a.d.repo.db.prepare('SELECT COUNT(*) AS n FROM sync_files').get()).toEqual({ n: 1 })
    expect(a.e.transfers()).toEqual([])

    // im Speicher: genau drei Teile, nur Chiffrat (kein Stück Klartext, Länge = Klartext + 40)
    const blobId = refs[0].b
    for (let i = 0; i < 3; i++) {
      const part = await stored(`${blobId}_${i}`)
      expect(part).not.toBeNull()
      const plain = big.subarray(i * PART_PLAIN, Math.min(big.length, (i + 1) * PART_PLAIN))
      expect(part!.length).toBe(plain.length + PART_OVERHEAD)
      expect(Buffer.from(part!).indexOf(plain.subarray(1000, 1064))).toBe(-1)
      expect(sha(part!)).not.toBe(sha(plain))
    }
    expect(await stored(`${blobId}_3`)).toBeNull()

    // Teilen mit Bob: er holt, entschlüsselt und prüft die Datei
    expect((await a.share.add(p.id, BOB, 'editor')).scope).toBe('shared')
    await settle(a, b)
    const atBob = localOf(b.d, m1.id)
    expect(atBob).toHaveLength(1)
    expect(atBob[0].name).toBe('bericht.bin')
    expect(atBob[0].path.startsWith(join(b.d.dataDir, 'attachments', p.id, 'sync') + '/')).toBe(true)
    expect(sha(readFileSync(atBob[0].path))).toBe(sha(big))
    // files_local bleibt lokal: Bob schickt die Nachricht nicht als geändert zurück
    await settle(b, a)
    expect(metaOf(a.d, m1.id).files_local).toBeUndefined()

    // Rückweg mit Wiederaufnahme: Bobs Upload bricht nach dem ersten Teil ab (Netz), der nächste Abgleich macht weiter
    const reply = randomBytes(5 * 1024 * 1024 + 123)
    const m2 = b.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: joinAttachments('Zurück', [{ kind: 'file', path: attach(b.d, p.id, 'antwort.pdf', reply) }]) })
    const orig = SyncClient.prototype.putBytes
    const sent: string[] = []
    let failAt = 1
    SyncClient.prototype.putBytes = async function (path, data, signal) {
      const n = Number(path.split('/').pop())
      if (n === failAt) throw new SyncHttpError('Server nicht erreichbar', 0)
      sent.push(path)
      return orig.call(this, path, data, signal)
    }
    try {
      await b.e.syncNow()
      expect(refsOf(b.d, m2.id)).toHaveLength(0) // noch nicht fertig: die Nachricht geht ohne Verweis
      expect(b.e.transfers()).toMatchObject([{ direction: 'up', name: 'antwort.pdf', state: 'pending', done: PART_PLAIN }])
      failAt = -1
      await b.e.syncNow()
    } finally {
      SyncClient.prototype.putBytes = orig
    }
    expect(sent.map((s) => s.split('/').pop())).toEqual(['0', '1']) // Teil 0 nicht doppelt
    expect(refsOf(b.d, m2.id)).toHaveLength(1)
    await settle(a, b)
    const atAlice = localOf(a.d, m2.id)
    expect(atAlice).toHaveLength(1)
    expect(sha(readFileSync(atAlice[0].path))).toBe(sha(reply))

    // Abbrechen während des Hochladens: der Server verwirft den Upload, die Datei bleibt lokal; Wiederholen lädt neu.
    // Zweiter Anhang derselben Nachricht geht durch: Wiederholen muss die schon eingetragenen Verweise ergänzen
    const third = randomBytes(PART_PLAIN + 10)
    const side = randomBytes(500)
    const m3 = a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: joinAttachments('Noch eine', [{ kind: 'image', path: attach(a.d, p.id, 'bild.png', third) }, { kind: 'file', path: attach(a.d, p.id, 'neben.txt', side) }]) })
    let cancelId = ''
    SyncClient.prototype.putBytes = async function (path, data, signal) {
      if (!cancelId) {
        cancelId = path.split('/')[3]
        await a.e.cancelTransfer(cancelId)
      }
      return orig.call(this, path, data, signal)
    }
    try {
      await a.e.syncNow()
    } finally {
      SyncClient.prototype.putBytes = orig
    }
    expect(cancelId).not.toBe('')
    expect(a.e.transfers().find((x) => x.id === cancelId)).toMatchObject({ state: 'cancelled', done: 0 })
    expect(refsOf(a.d, m3.id).map((r) => r.n)).toEqual(['neben.txt'])
    await expect(b.e.http().req('GET', `/v1/blobs/${cancelId}`)).rejects.toMatchObject({ status: 404 })
    expect(a.e.retryTransfer(cancelId)).toBe(true)
    await settle(a, b)
    expect(refsOf(a.d, m3.id).map((r) => r.n).sort()).toEqual(['bild.png', 'neben.txt'])
    const bobM3 = localOf(b.d, m3.id)
    expect(bobM3.map((f) => sha(readFileSync(f.path))).sort()).toEqual([sha(third), sha(side)].sort())

    // Verändertes Teil im Speicher: Bob lehnt die Datei ab (nichts wird abgelegt)
    const evil = randomBytes(1000)
    const m4 = a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: joinAttachments('Klein', [{ kind: 'file', path: attach(a.d, p.id, 'klein.txt', evil) }]) })
    await a.e.syncNow()
    const evilId = refsOf(a.d, m4.id)[0].b
    const part = await stored(`${evilId}_0`)
    const bad = new Uint8Array(part!)
    bad[bad.length - 1] ^= 1
    await overwrite(`${evilId}_0`, bad)
    await settle(b)
    expect(localOf(b.d, m4.id)).toHaveLength(0)
    expect(b.e.transfers()).toMatchObject([{ id: evilId, direction: 'down', state: 'failed' }])
    expect(readdirSync(join(b.d.dataDir, 'attachments', p.id, 'sync', evilId))).toEqual([])

    // Speicher enthält nirgends Klartext der Dateien (Ordner-Speicher: alles durchsuchen)
    if (mode === 'dir') {
      const files = readdirSync(blobDir, { recursive: true }).map(String).filter((f) => statSync(join(blobDir, f)).isFile())
      expect(files.length).toBe(3 + 2 + 2 + 1 + 1) // + neben.txt aus der Nachricht mit Wiederholen
      for (const f of files) {
        const c = readFileSync(join(blobDir, f))
        for (const plain of [big, reply, third]) expect(c.indexOf(plain.subarray(5000, 5064))).toBe(-1)
      }
    }
    const db = readFileSync(join(root, 'server.db')).toString('latin1')
    for (const secret of ['bericht.bin', 'antwort.pdf', 'Siehe Bericht']) expect(db).not.toContain(secret)
  })
}

describe.skipIf(!existsSync(SERVER))('Anhänge über den Sync-Server (Ordner-Speicher)', () => scenario('dir'))
describe.skipIf(!existsSync(SERVER) || !MINIO || !MINIO_USER || !MINIO_PASSWORD)('Anhänge über den Sync-Server (MinIO/S3)', () => scenario('s3'))
