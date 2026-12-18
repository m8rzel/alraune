// Blob-Speicher: SigV4 gegen die veröffentlichten Beispielwerte von AWS, S3-Umsetzung gegen einen kleinen
// Fake-S3 (HTTP, im Test), Konfiguration. Optional gegen echtes S3/MinIO: BLOB_S3_TEST_ENDPOINT, …_BUCKET, …_KEY, …_SECRET.
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dirBlobStore, parseBlobConfig, s3BlobStore, signV4, type BlobStore, type S3Config } from '../src/blob'

const AKID = 'AKIAIOSFODNN7EXAMPLE'
const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const DATE = new Date('2013-05-24T00:00:00Z')

describe('SigV4 (Beispiele aus der AWS-Dokumentation „Signature Calculations for the Authorization Header“)', () => {
  it('GET Object mit Range', () => {
    const { authorization } = signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: { range: 'bytes=0-9', 'x-amz-content-sha256': EMPTY, 'x-amz-date': '20130524T000000Z' },
      payloadHash: EMPTY,
      date: DATE,
      region: 'us-east-1',
      accessKeyId: AKID,
      secretAccessKey: SECRET,
    })
    expect(authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    )
  })

  it('GET Bucket mit Abfrage (Sortierung der Parameter)', () => {
    const { authorization } = signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/?prefix=J&max-keys=2'),
      headers: { 'x-amz-content-sha256': EMPTY, 'x-amz-date': '20130524T000000Z' },
      payloadHash: EMPTY,
      date: DATE,
      region: 'us-east-1',
      accessKeyId: AKID,
      secretAccessKey: SECRET,
    })
    expect(authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7')
  })
})

/** Fake-S3: prüft Pfad, Inhalts-Hash, Zeitstempel und Signatur jeder Anfrage; speichert im Speicher */
async function fakeS3(cfg: { bucket: string; region: string; accessKeyId: string; secretAccessKey: string }) {
  const objects = new Map<string, Buffer>()
  const seen: { method: string; path: string; host: string }[] = []
  const read = (req: IncomingMessage): Promise<Buffer> =>
    new Promise((res, rej) => {
      const parts: Buffer[] = []
      req.on('data', (c: Buffer) => parts.push(c))
      req.on('end', () => res(Buffer.concat(parts)))
      req.on('error', rej)
    })
  const server: Server = createServer(async (req, res) => {
    const body = await read(req)
    const url = new URL(req.url!, `http://${req.headers.host}`)
    seen.push({ method: req.method!, path: url.pathname, host: req.headers.host! })
    const deny = (code: string): void => {
      res.writeHead(403, { 'content-type': 'application/xml' }).end(`<Error><Code>${code}</Code></Error>`)
    }
    const hash = createHash('sha256').update(body).digest('hex')
    if (req.headers['x-amz-content-sha256'] !== hash) return deny('XAmzContentSHA256Mismatch')
    const auth = String(req.headers.authorization ?? '')
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(auth)
    if (!m || m[1] !== cfg.accessKeyId || m[3] !== cfg.region) return deny('InvalidAccessKeyId')
    const amzDate = String(req.headers['x-amz-date'])
    const date = new Date(`${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`)
    if (Math.abs(date.getTime() - Date.now()) > 15 * 60_000) return deny('RequestTimeTooSkewed')
    const headers: Record<string, string> = {}
    for (const h of m[4].split(';')) if (h !== 'host') headers[h] = String(req.headers[h])
    const expected = signV4({ method: req.method!, url, headers, payloadHash: hash, date, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey })
    if (expected.authorization !== auth) return deny('SignatureDoesNotMatch')
    const [, bucket, ...rest] = url.pathname.split('/')
    if (bucket !== cfg.bucket) return res.writeHead(404, { 'content-type': 'application/xml' }).end('<Error><Code>NoSuchBucket</Code></Error>')
    const key = rest.join('/')
    if (req.method === 'PUT') {
      objects.set(key, body)
      return res.writeHead(200).end()
    }
    if (req.method === 'GET') {
      const o = objects.get(key)
      if (!o) return res.writeHead(404, { 'content-type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>')
      return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(o)
    }
    if (req.method === 'DELETE') {
      objects.delete(key)
      return res.writeHead(204).end()
    }
    res.writeHead(405).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return { url: `http://127.0.0.1:${port}`, objects, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

async function roundTrip(store: BlobStore): Promise<void> {
  const data = new Uint8Array(70_000).map((_, i) => (i * 31) % 256)
  expect(await store.get('fehlt_1')).toBeNull()
  await store.put('blob_Abc-123', data)
  expect(Buffer.from((await store.get('blob_Abc-123'))!).equals(Buffer.from(data))).toBe(true)
  await store.put('blob_Abc-123', new Uint8Array([1, 2, 3]))
  expect([...(await store.get('blob_Abc-123'))!]).toEqual([1, 2, 3])
  await store.delete('blob_Abc-123')
  expect(await store.get('blob_Abc-123')).toBeNull()
  await store.delete('blob_Abc-123') // zweimal löschen ist kein Fehler
  await expect(store.put('../ausbruch', data)).rejects.toThrow(/Blob-Schlüssel/)
}

describe('S3-Blob-Speicher gegen Fake-S3', () => {
  const base = { bucket: 'alraune-test', region: 'eu-central-1', accessKeyId: 'TESTKEY', secretAccessKey: 'testsecret/only+for+tests' }
  let s3: Awaited<ReturnType<typeof fakeS3>>
  let cfg: S3Config
  beforeAll(async () => {
    s3 = await fakeS3(base)
    cfg = { ...base, endpoint: s3.url, sessionToken: null, pathStyle: true, prefix: 'blobs' }
  })
  afterAll(async () => s3.close())

  it('legt ab, liest, überschreibt und löscht (Path-Style, Präfix)', async () => {
    await roundTrip(s3BlobStore(cfg))
    expect(s3.seen.every((r) => r.path.startsWith('/alraune-test/blobs/'))).toBe(true)
    expect(s3.objects.size).toBe(0)
  })

  it('falsches Geheimnis → klare Meldung ohne Geheimnis', async () => {
    const bad = s3BlobStore({ ...cfg, secretAccessKey: 'falsch' })
    await expect(bad.put('x1', new Uint8Array([1]))).rejects.toThrow('S3 PUT fehlgeschlagen: HTTP 403 SignatureDoesNotMatch')
    await expect(bad.get('x1')).rejects.not.toThrow(/falsch/)
  })

  it('Virtual-Host-Style setzt den Bucket in den Hostnamen', async () => {
    const calls: string[] = []
    const store = s3BlobStore(
      { ...cfg, endpoint: 'https://s3.eu-central-1.amazonaws.com', pathStyle: false, prefix: '' },
      { fetch: (async (u: URL) => (calls.push(String(u)), new Response(null, { status: 404 }))) as unknown as typeof fetch },
    )
    expect(await store.get('k1')).toBeNull()
    expect(calls).toEqual(['https://alraune-test.s3.eu-central-1.amazonaws.com/k1'])
  })
})

describe('Ordner-Speicher', () => {
  it('Rundlauf', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'alraune-blob-'))
    try {
      await roundTrip(dirBlobStore(dir))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('Konfiguration BLOB_STORE', () => {
  it('Standard ist der Ordner', () => {
    expect(parseBlobConfig({})).toEqual({ kind: 'dir', dir: './data/blobs' })
  })
  it('s3 mit eigenem Endpunkt: Path-Style als Standard', () => {
    const c = parseBlobConfig({
      BLOB_STORE: 's3', BLOB_S3_ENDPOINT: 'https://minio.example.invalid:9000/', BLOB_S3_BUCKET: 'alraune', BLOB_S3_ACCESS_KEY_ID: 'a', BLOB_S3_SECRET_ACCESS_KEY: 'b',
    })
    expect(c).toMatchObject({ kind: 's3', s3: { endpoint: 'https://minio.example.invalid:9000', pathStyle: true, region: 'us-east-1', prefix: '' } })
  })
  const s3env = (extra: Record<string, string>) => ({ BLOB_STORE: 's3', BLOB_S3_BUCKET: 'alraune', BLOB_S3_ACCESS_KEY_ID: 'a', BLOB_S3_SECRET_ACCESS_KEY: 'b', ...extra })
  it('Endpunkt nur https; http allein für localhost, 127.0.0.1 und [::1]', () => {
    for (const bad of ['http://minio:9000', 'http://s3.example.invalid', 'http://10.0.0.5:9000', 'http://localhost.example.invalid', 'ftp://s3.example.invalid'])
      expect(() => parseBlobConfig(s3env({ BLOB_S3_ENDPOINT: bad })), bad).toThrow(/https/)
    expect(() => parseBlobConfig(s3env({ BLOB_S3_ENDPOINT: 'https://user:pw@s3.example.invalid' }))).toThrow(/Zugangsdaten/)
    for (const ok of ['http://localhost:9000', 'http://127.0.0.1:9000', 'http://[::1]:9000', 'https://s3.example.invalid'])
      expect(parseBlobConfig(s3env({ BLOB_S3_ENDPOINT: ok })).kind, ok).toBe('s3')
  })
  it('http im privaten Netz nur mit ausdrücklichem BLOB_S3_ALLOW_HTTP=true', () => {
    expect(() => parseBlobConfig(s3env({ BLOB_S3_ENDPOINT: 'http://minio:9000', BLOB_S3_ALLOW_HTTP: 'false' }))).toThrow(/https/)
    expect(parseBlobConfig(s3env({ BLOB_S3_ENDPOINT: 'http://minio:9000', BLOB_S3_ALLOW_HTTP: 'true' }))).toMatchObject({ s3: { endpoint: 'http://minio:9000' } })
    expect(() => parseBlobConfig(s3env({ BLOB_S3_ENDPOINT: 'ftp://minio:9000', BLOB_S3_ALLOW_HTTP: 'true' }))).toThrow(/https/)
  })
  it('Präfix: ohne „..“, ohne führenden Schrägstrich, nur erlaubte Zeichen', () => {
    for (const bad of ['../x', 'a/../b', 'a/..', '..', './a', 'a/./b', '/alraune', '//alraune', 'a//b', 'a b', 'a\\b', 'ä', 'a?b', 'a%2e%2e', 'x'.repeat(201)])
      expect(() => parseBlobConfig(s3env({ BLOB_S3_PREFIX: bad })), bad).toThrow(/BLOB_S3_PREFIX/)
    const c = parseBlobConfig(s3env({ BLOB_S3_PREFIX: 'alraune/blobs.v1_x-y/' }))
    expect(c).toMatchObject({ s3: { prefix: 'alraune/blobs.v1_x-y' } })
    expect(parseBlobConfig(s3env({ BLOB_S3_PREFIX: '' }))).toMatchObject({ s3: { prefix: '' } })
  })
  it('s3 ohne Endpunkt: AWS der Region, virtuelle Hosts', () => {
    const c = parseBlobConfig({ BLOB_STORE: 's3', BLOB_S3_REGION: 'eu-central-1', BLOB_S3_BUCKET: 'alraune', BLOB_S3_ACCESS_KEY_ID: 'a', BLOB_S3_SECRET_ACCESS_KEY: 'b' })
    expect(c).toMatchObject({ s3: { endpoint: 'https://s3.eu-central-1.amazonaws.com', pathStyle: false } })
  })
  it('fehlende Angaben und Unsinn werden abgelehnt', () => {
    expect(() => parseBlobConfig({ BLOB_STORE: 's3' })).toThrow(/BLOB_S3_BUCKET/)
    expect(() => parseBlobConfig({ BLOB_STORE: 's3', BLOB_S3_BUCKET: 'alraune' })).toThrow(/BLOB_S3_ACCESS_KEY_ID/)
    expect(() => parseBlobConfig({ BLOB_STORE: 'ftp' })).toThrow(/dir oder s3/)
    expect(() => parseBlobConfig({ BLOB_STORE: 's3', BLOB_S3_BUCKET: 'A_B', BLOB_S3_ACCESS_KEY_ID: 'a', BLOB_S3_SECRET_ACCESS_KEY: 'b' })).toThrow(/Bucket/)
  })
})

// Gegen echtes S3/MinIO nur auf ausdrücklichen Wunsch (Umgebungsvariablen), sonst übersprungen
const real = process.env.BLOB_S3_TEST_ENDPOINT
describe.skipIf(!real)('S3-Blob-Speicher gegen echten Dienst (BLOB_S3_TEST_*)', () => {
  it('Rundlauf', async () => {
    const c = parseBlobConfig({
      BLOB_STORE: 's3',
      BLOB_S3_ENDPOINT: real,
      BLOB_S3_BUCKET: process.env.BLOB_S3_TEST_BUCKET,
      BLOB_S3_ACCESS_KEY_ID: process.env.BLOB_S3_TEST_KEY,
      BLOB_S3_SECRET_ACCESS_KEY: process.env.BLOB_S3_TEST_SECRET,
      BLOB_S3_PREFIX: `test-${Date.now()}`,
    })
    if (c.kind !== 's3') throw new Error('unerwartet')
    await roundTrip(s3BlobStore(c.s3))
  })
})
