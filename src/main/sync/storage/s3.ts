// S3-kompatibler Bucket als Ziel für „Nur Speicher“ (AWS S3, MinIO, Hetzner, Wasabi, R2 …). Eigene schlanke
// Signatur (AWS Signature Version 4) statt SDK – dieselbe Rechnung wie server/src/blob.ts, ergänzt um das Auflisten
// (ListObjectsV2). Keine Umleitungen: Zugangsdaten gehen nie an einen anderen Host.
import { createHash, createHmac } from 'node:crypto'
import { checkKey, type StoreBackend, type StoreEntry } from './backend'

export interface S3Target {
  endpoint: string
  region: string
  bucket: string
  /** Ordner im Bucket ohne führenden/abschließenden Schrägstrich, leer = Wurzel */
  prefix: string
  /** Pfad-Stil (https://host/bucket/key), Standard für MinIO und die meisten Nachbauten */
  pathStyle: boolean
  accessKeyId: string
}

const sha256hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')
const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest()
/** RFC 3986 wie von SigV4 verlangt (encodeURIComponent lässt !'()* stehen) */
const uriEncode = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

export interface SignInput {
  method: string
  url: URL
  headers: Record<string, string>
  payloadHash: string
  date: Date
  region: string
  accessKeyId: string
  secretAccessKey: string
}

/** AWS Signature Version 4 (Dienst s3): Authorization-Kopf */
export function signV4(input: SignInput): { authorization: string; amzDate: string } {
  const amzDate = input.date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const day = amzDate.slice(0, 8)
  const headers: Record<string, string> = { host: input.url.host }
  for (const [k, v] of Object.entries(input.headers)) headers[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ')
  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join('')
  const signedHeaders = names.join(';')
  const query = [...input.url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const canonicalRequest = [input.method, input.url.pathname || '/', query, canonicalHeaders, signedHeaders, input.payloadHash].join('\n')
  const scope = `${day}/${input.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n')
  const kDate = hmac(`AWS4${input.secretAccessKey}`, day)
  const kSigning = hmac(hmac(hmac(kDate, input.region), 's3'), 'aws4_request')
  const signature = hmac(kSigning, stringToSign).toString('hex')
  return { authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`, amzDate }
}

const xmlDecode = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&')

/** Eingaben prüfen und vereinheitlichen (Adresse, Bucket-Name, Ordner) */
export function normalizeS3Target(t: S3Target): S3Target {
  let u: URL
  try {
    u = new URL(t.endpoint.trim())
  } catch {
    throw new Error('Bitte eine gültige Adresse des Speichers eintragen (https://…)')
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
    throw new Error('Der Speicher braucht https (http nur für localhost)')
  const bucket = t.bucket.trim()
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('Ungültiger Bucket-Name')
  const prefix = t.prefix.trim().replace(/^\/+|\/+$/g, '')
  if (prefix) checkKey(prefix)
  const region = t.region.trim() || 'us-east-1'
  if (!/^[a-z0-9-]{2,40}$/.test(region)) throw new Error('Ungültige Region')
  if (!t.accessKeyId.trim()) throw new Error('Bitte die Zugangs-Kennung eintragen')
  return { endpoint: u.origin + u.pathname.replace(/\/+$/, ''), region, bucket, prefix, pathStyle: t.pathStyle !== false, accessKeyId: t.accessKeyId.trim() }
}

export function s3Backend(cfg: S3Target, secretAccessKey: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): StoreBackend {
  const doFetch = opts.fetch ?? fetch
  const timeoutMs = opts.timeoutMs ?? 30_000
  const base = new URL(cfg.endpoint)
  const keyOf = (key: string): string => (cfg.prefix ? `${cfg.prefix}/` : '') + key
  const urlFor = (objectKey: string | null, query: Record<string, string> = {}): URL => {
    const u = new URL(base.toString())
    const basePath = u.pathname.replace(/\/+$/, '')
    const path = objectKey === null ? '' : objectKey.split('/').map(uriEncode).join('/')
    if (cfg.pathStyle) u.pathname = `${basePath}/${uriEncode(cfg.bucket)}${objectKey === null ? '' : '/' + path}`
    else {
      u.hostname = `${cfg.bucket}.${u.hostname}`
      u.pathname = `${basePath}/${path}`
    }
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v)
    return u
  }
  async function send(method: 'GET' | 'PUT' | 'DELETE', url: URL, body?: Uint8Array): Promise<Response> {
    const payloadHash = sha256hex(body ?? new Uint8Array())
    const date = new Date()
    const headers: Record<string, string> = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': date.toISOString().replace(/[:-]|\.\d{3}/g, '') }
    const { authorization } = signV4({ method, url, headers, payloadHash, date, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey })
    const reqHeaders: Record<string, string> = { ...headers, authorization }
    if (body) reqHeaders['content-type'] = 'application/octet-stream'
    try {
      return await doFetch(url, { method, headers: reqHeaders, body: body ? Buffer.from(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    } catch (e) {
      throw new Error(`Speicher nicht erreichbar (${(e as Error).message})`)
    }
  }
  /** Fehlertext ohne Geheimnisse: nur Status und S3-Fehlercode */
  async function fail(op: string, res: Response): Promise<never> {
    const text = await res.text().catch(() => '')
    const code = /<Code>([^<]{1,64})<\/Code>/.exec(text)?.[1] ?? ''
    if (res.status === 403) throw new Error(`Zugriff auf den Bucket verweigert (${code || 'HTTP 403'}) – Zugangsdaten prüfen`)
    if (code === 'NoSuchBucket') throw new Error('Diesen Bucket gibt es nicht')
    throw new Error(`Speicher: ${op} fehlgeschlagen (HTTP ${res.status}${code ? ` ${code}` : ''})`)
  }
  async function listRaw(prefix: string, delimiter: boolean): Promise<{ keys: string[]; prefixes: string[] }> {
    const keys: string[] = []
    const prefixes: string[] = []
    let token: string | null = null
    for (let guard = 0; guard < 1000; guard++) {
      const q: Record<string, string> = { 'list-type': '2', prefix, 'max-keys': '1000' }
      if (delimiter) q.delimiter = '/'
      if (token) q['continuation-token'] = token
      const res = await send('GET', urlFor(null, q))
      if (!res.ok) return fail('Auflisten', res)
      const xml = await res.text()
      for (const m of xml.matchAll(/<Contents>[\s\S]*?<Key>([^<]*)<\/Key>[\s\S]*?<\/Contents>/g)) keys.push(xmlDecode(m[1]))
      for (const m of xml.matchAll(/<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>\s*<\/CommonPrefixes>/g)) prefixes.push(xmlDecode(m[1]))
      if (!/<IsTruncated>true<\/IsTruncated>/.test(xml)) break
      token = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? null
      if (!token) break
      token = xmlDecode(token)
    }
    return { keys, prefixes }
  }
  return {
    kind: 's3',
    async list(dir) {
      checkKey(dir, true)
      const p = keyOf(dir ? dir.replace(/\/?$/, '/') : '')
      const r = await listRaw(p, true)
      const out: StoreEntry[] = []
      for (const k of r.keys) if (k.startsWith(p) && k.length > p.length) out.push({ name: k.slice(p.length), pending: false })
      for (const k of r.prefixes) if (k.startsWith(p) && k.length > p.length) out.push({ name: k.slice(p.length), pending: false })
      return out
    },
    async get(key) {
      checkKey(key)
      const res = await send('GET', urlFor(keyOf(key)))
      if (res.status === 404) {
        await res.arrayBuffer().catch(() => undefined)
        return null
      }
      if (!res.ok) return fail('Lesen', res)
      return new Uint8Array(await res.arrayBuffer())
    },
    async put(key, data) {
      checkKey(key)
      const res = await send('PUT', urlFor(keyOf(key)), data)
      if (!res.ok) return fail('Schreiben', res)
      await res.arrayBuffer().catch(() => undefined)
    },
    async delete(key) {
      checkKey(key)
      const res = await send('DELETE', urlFor(keyOf(key)))
      if (!res.ok && res.status !== 404) return fail('Löschen', res)
      await res.arrayBuffer().catch(() => undefined)
    },
    async deleteTree(dir) {
      checkKey(dir)
      const r = await listRaw(keyOf(dir.replace(/\/?$/, '/')), false)
      for (const k of r.keys) {
        const res = await send('DELETE', urlFor(k))
        if (!res.ok && res.status !== 404) return fail('Löschen', res)
        await res.arrayBuffer().catch(() => undefined)
      }
    }
  }
}
