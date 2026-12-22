// Storage for large files (phase 2: attachments, artifacts): interface, folder implementation and S3 (also MinIO,
// Ceph, R2 …). Not yet connected to endpoints. S3 speaks AWS Signature V4 directly via fetch – without SDK.
// Like all contents, the blobs are encrypted by the client; the storage only sees opaque bytes.
import { createHash, createHmac } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface BlobStore {
  readonly kind: 'dir' | 's3'
  put(key: string, data: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
  /** Storage reachable and writable or access valid (for /readyz); throws otherwise */
  ping?(): Promise<void>
}

/** Key for the readiness check (never exists; 404 means "access valid") */
const PROBE_KEY = '_readyz-probe'

const KEY = /^[A-Za-z0-9_-]{1,128}$/

function checkKey(key: string): void {
  if (!KEY.test(key)) throw new Error('Invalid blob key')
}

export function dirBlobStore(dir: string): BlobStore {
  const path = (key: string): string => {
    checkKey(key)
    return join(dir, key.slice(0, 2), key)
  }
  return {
    kind: 'dir',
    async put(key, data) {
      const p = path(key)
      await mkdir(join(dir, key.slice(0, 2)), { recursive: true })
      await writeFile(p, data)
    },
    async ping() {
      await mkdir(dir, { recursive: true })
      await access(dir, fsConstants.W_OK)
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(path(key)))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    async delete(key) {
      await rm(path(key), { force: true })
    },
  }
}

// ---------- S3 ----------

export interface S3Config {
  /** e.g. https://s3.eu-central-1.amazonaws.com or https://minio.example.org; http only for localhost. Default: AWS endpoint of the region */
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /** for temporary credentials (STS) */
  sessionToken: string | null
  /** true: https://endpoint/bucket/key (MinIO, most replicas); false: https://bucket.endpoint/key */
  pathStyle: boolean
  /** optional folder in the bucket, without leading/trailing slash */
  prefix: string
}

const hex = (b: Buffer): string => b.toString('hex')
const sha256hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')
const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest()

/** RFC 3986 as required by SigV4 (encodeURIComponent leaves !'()* alone) */
const uriEncode = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

export interface SignInput {
  method: string
  url: URL
  /** Headers that are signed (host is added) */
  headers: Record<string, string>
  payloadHash: string
  date: Date
  region: string
  service?: string
  accessKeyId: string
  secretAccessKey: string
}

/** AWS Signature Version 4: returns the Authorization header. Exported for the test against AWS's example values. */
export function signV4(input: SignInput): { authorization: string; amzDate: string } {
  const service = input.service ?? 's3'
  const amzDate = input.date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const day = amzDate.slice(0, 8)
  const headers: Record<string, string> = { host: input.url.host }
  for (const [k, v] of Object.entries(input.headers)) headers[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ')
  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join('')
  const signedHeaders = names.join(';')
  // Path is already encoded per segment (S3: no double encoding)
  const query = [...input.url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const canonicalRequest = [input.method, input.url.pathname || '/', query, canonicalHeaders, signedHeaders, input.payloadHash].join('\n')
  const scope = `${day}/${input.region}/${service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n')
  const kDate = hmac(`AWS4${input.secretAccessKey}`, day)
  const kSigning = hmac(hmac(hmac(kDate, input.region), service), 'aws4_request')
  const signature = hex(hmac(kSigning, stringToSign))
  return { authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`, amzDate }
}

export function s3BlobStore(cfg: S3Config, opts: { fetch?: typeof fetch; now?: () => Date; timeoutMs?: number } = {}): BlobStore {
  const doFetch = opts.fetch ?? fetch
  const now = opts.now ?? (() => new Date())
  const timeoutMs = opts.timeoutMs ?? 60_000
  const base = new URL(cfg.endpoint)
  const urlFor = (key: string): URL => {
    checkKey(key)
    const objectKey = (cfg.prefix ? `${cfg.prefix}/` : '') + key
    const path = objectKey.split('/').map(uriEncode).join('/')
    const u = new URL(base.toString())
    const basePath = u.pathname.replace(/\/+$/, '')
    if (cfg.pathStyle) u.pathname = `${basePath}/${uriEncode(cfg.bucket)}/${path}`
    else {
      u.hostname = `${cfg.bucket}.${u.hostname}`
      u.pathname = `${basePath}/${path}`
    }
    return u
  }
  async function send(method: 'GET' | 'PUT' | 'DELETE', key: string, body?: Uint8Array): Promise<Response> {
    const url = urlFor(key)
    const payloadHash = sha256hex(body ?? new Uint8Array())
    const headers: Record<string, string> = { 'x-amz-content-sha256': payloadHash }
    if (cfg.sessionToken) headers['x-amz-security-token'] = cfg.sessionToken
    const date = now()
    headers['x-amz-date'] = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
    const { authorization } = signV4({ method, url, headers, payloadHash, date, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey })
    const reqHeaders: Record<string, string> = { ...headers, authorization }
    if (body) reqHeaders['content-type'] = 'application/octet-stream'
    try {
      // no redirects: the session token would otherwise go along to another host (and https could become http)
      return await doFetch(url, { method, headers: reqHeaders, body: body as BodyInit | undefined, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    } catch (e) {
      throw new Error(`S3 not reachable (${(e as Error).message})`)
    }
  }
  /** Error text without secrets: only status and S3 error code */
  async function fail(op: string, res: Response): Promise<never> {
    const text = await res.text().catch(() => '')
    const code = /<Code>([^<]{1,64})<\/Code>/.exec(text)?.[1] ?? ''
    throw new Error(`S3 ${op} failed: HTTP ${res.status}${code ? ` ${code}` : ''}`)
  }
  return {
    kind: 's3',
    async put(key, data) {
      const res = await send('PUT', key, data)
      if (!res.ok) return fail('PUT', res)
      await res.arrayBuffer().catch(() => undefined)
    },
    async get(key) {
      const res = await send('GET', key)
      if (res.status === 404) {
        await res.arrayBuffer().catch(() => undefined)
        return null
      }
      if (!res.ok) return fail('GET', res)
      return new Uint8Array(await res.arrayBuffer())
    },
    async ping() {
      const res = await send('GET', PROBE_KEY)
      await res.arrayBuffer().catch(() => undefined)
      if (res.status !== 404 && !res.ok) throw new Error(`S3 readiness: HTTP ${res.status}`)
    },
    async delete(key) {
      const res = await send('DELETE', key)
      // S3 reports 204 on delete even for missing objects; some replicas 404 – both mean "gone"
      if (!res.ok && res.status !== 404) return fail('DELETE', res)
      await res.arrayBuffer().catch(() => undefined)
    },
  }
}

export type BlobConfig = { kind: 'dir'; dir: string } | { kind: 's3'; s3: S3Config }

/** BLOB_S3_PREFIX: folder in the bucket. Segments of A–Z, a–z, 0–9, "_", "-", ".", separated by "/"; no leading
 *  slash, no empty segments, no "."/".." segments (no escape from the folder). A trailing
 *  slash is dropped. */
export function parseS3Prefix(raw: string | undefined): string {
  const v = (raw ?? '').trim().replace(/\/+$/, '')
  if (!v) return ''
  if (v.startsWith('/')) throw new Error('BLOB_S3_PREFIX must not start with "/"')
  if (v.length > 200) throw new Error('BLOB_S3_PREFIX is too long (at most 200 characters)')
  for (const seg of v.split('/')) {
    if (seg === '') throw new Error('BLOB_S3_PREFIX contains "//"')
    if (seg === '.' || seg === '..') throw new Error('BLOB_S3_PREFIX must not contain "." or ".." segments')
    if (!/^[A-Za-z0-9_.-]+$/.test(seg)) throw new Error('BLOB_S3_PREFIX contains invalid characters (allowed: A–Z, a–z, 0–9, _ - . /)')
  }
  return v
}

/** BLOB_STORE=dir (default, BLOB_DIR) or s3 (BLOB_S3_*) */
export function parseBlobConfig(env: NodeJS.ProcessEnv): BlobConfig {
  const kind = (env.BLOB_STORE || 'dir').toLowerCase()
  if (kind === 'dir') return { kind: 'dir', dir: env.BLOB_DIR || './data/blobs' }
  if (kind !== 's3') throw new Error(`BLOB_STORE must be dir or s3, not "${kind}"`)
  const need = (name: string): string => {
    const v = env[name]?.trim()
    if (!v) throw new Error(`BLOB_STORE=s3 requires ${name}`)
    return v
  }
  const region = env.BLOB_S3_REGION?.trim() || 'us-east-1'
  const endpointRaw = env.BLOB_S3_ENDPOINT?.trim() || ''
  const endpoint = endpointRaw || `https://s3.${region}.amazonaws.com`
  let u: URL
  try {
    u = new URL(endpoint)
  } catch {
    throw new Error(`BLOB_S3_ENDPOINT "${endpoint}" is not a valid URL`)
  }
  // Credentials and signatures go over this connection: https only; http solely for a service on the same machine
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
  // BLOB_S3_ALLOW_HTTP=true: explicitly for a service in the same private Docker network (e.g. MinIO in the cloud profile),
  // never over foreign networks – the contents are ciphertext, but the signatures are replayable
  const allowHttp = /^(1|true|yes|ja)$/i.test(env.BLOB_S3_ALLOW_HTTP?.trim() ?? '')
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (local || allowHttp)))
    throw new Error('BLOB_S3_ENDPOINT must use https:// (http:// only for localhost, 127.0.0.1, [::1] or with BLOB_S3_ALLOW_HTTP=true on a private network)')
  if (u.username || u.password) throw new Error('BLOB_S3_ENDPOINT must not contain credentials (use BLOB_S3_ACCESS_KEY_ID/…_SECRET_ACCESS_KEY instead)')
  if (u.search || u.hash) throw new Error('BLOB_S3_ENDPOINT must not contain a query (?…) or fragment (#…)')
  const bucket = need('BLOB_S3_BUCKET')
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error(`BLOB_S3_BUCKET "${bucket}" is not a valid bucket name`)
  const ps = env.BLOB_S3_PATH_STYLE?.trim()
  // own endpoint (MinIO etc.): default path style; AWS: virtual hosts
  const pathStyle = ps ? /^(1|true|yes|ja)$/i.test(ps) : !!endpointRaw
  const prefix = parseS3Prefix(env.BLOB_S3_PREFIX)
  return {
    kind: 's3',
    s3: {
      endpoint: u.toString().replace(/\/+$/, ''),
      region,
      bucket,
      accessKeyId: need('BLOB_S3_ACCESS_KEY_ID'),
      secretAccessKey: need('BLOB_S3_SECRET_ACCESS_KEY'),
      sessionToken: env.BLOB_S3_SESSION_TOKEN?.trim() || null,
      pathStyle,
      prefix,
    },
  }
}

export function openBlobStore(cfg: BlobConfig): BlobStore {
  return cfg.kind === 's3' ? s3BlobStore(cfg.s3) : dirBlobStore(cfg.dir)
}

/** for the startup log: without credentials */
export function describeBlobConfig(cfg: BlobConfig): string {
  return cfg.kind === 's3' ? `S3 (${cfg.s3.endpoint}, bucket ${cfg.s3.bucket}${cfg.s3.pathStyle ? ', path-style' : ''})` : `Directory (${cfg.dir})`
}
