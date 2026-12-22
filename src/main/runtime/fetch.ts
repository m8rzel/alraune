// Network access for live pages (stage 5): the broker only fetches https addresses from the list in the manifest (host +
// path prefix), inserts secrets from the viewer's vault ({{secret:NAME}}) only here and redacts them in the
// response. SSRF protection: only public addresses, the checked IP is pinned for the connection (no DNS
// rebinding), redirects only within the list and each one checked anew. Pure except for doFetch (network) and resolve (DNS).
import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import type { RuntimeFetchEntry } from '@shared/api/runtime'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

export const FETCH_LIMITS = {
  /** Request body */
  maxBodyBytes: 64 * 1024,
  /** Response (as with mcp) */
  maxResultBytes: 256 * 1024,
  timeoutMs: 15_000,
  maxRedirects: 5,
  maxHeaders: 20,
  maxUrlLength: 2048
}

export const FETCH_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type FetchMethod = (typeof FETCH_METHODS)[number]
export const READ_METHODS: readonly FetchMethod[] = ['GET', 'HEAD']

export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,39}$/
const PLACEHOLDER_RE = /\{\{secret:([A-Z][A-Z0-9_]{0,39})\}\}/g
export const REDACTED = '[redacted]'

/** Headers the page may not set (connection, cookies, proxy, browser-owned) */
const FORBIDDEN_HEADERS = new Set(['host', 'cookie', 'cookie2', 'connection', 'content-length', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'keep-alive', 'expect', 'origin', 'referer', 'via', 'accept-encoding', 'range', 'if-range'])
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
/** Response headers the page sees (no cookies, nothing about the connection) */
const RESPONSE_HEADERS = ['content-type', 'content-language', 'etag', 'last-modified', 'cache-control', 'link', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'x-total-count']

export class FetchError extends Error {
  constructor(
    readonly code: 'not_declared' | 'blocked' | 'invalid_request' | 'too_large' | 'timeout' | 'unavailable' | 'secret_missing',
    message: string
  ) {
    super(message)
  }
}

// ---------- List in the manifest ----------

/** Address from the manifest: https, host (without port, without credentials), path prefix; returns the normal form */
export function normalizeEntryUrl(raw: string): { host: string; prefix: string } | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash) return null
  const host = u.hostname.toLowerCase()
  if (!host.includes('.') || isIP(host.replace(/^\[|\]$/g, '')) || host.endsWith('.local') || host.endsWith('.localhost') || host === 'localhost') return null
  return { host, prefix: u.pathname }
}

/** Does the address match an entry? Path prefix at a boundary (/v1 matches /v1 and /v1/x, not /v10) */
export function entryFor(entries: readonly RuntimeFetchEntry[], url: URL): RuntimeFetchEntry | null {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  const host = url.hostname.toLowerCase()
  const path = url.pathname
  // encoded slashes/backslashes: the server could read them as path separators and break out of the prefix
  if (/%2f|%5c|\\/i.test(path)) return null
  for (const e of entries) {
    const n = normalizeEntryUrl(e.url)
    if (!n || n.host !== host) continue
    const p = n.prefix
    const ok = p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(p + '/')
    if (ok) return e
  }
  return null
}

// ---------- SSRF: only public addresses ----------

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((n, p) => (n << 8) + Number(p), 0) >>> 0
}
const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT, also Tailscale
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
]

/** Is the IP publicly reachable (no localhost, no private network, no link-local, no multicast …)? */
export function isPublicIp(ip: string): boolean {
  const kind = isIP(ip)
  if (kind === 4) {
    const n = v4ToInt(ip)
    return !V4_BLOCKED.some(([base, bits]) => (n >>> (32 - bits)) === (v4ToInt(base) >>> (32 - bits)))
  }
  if (kind !== 6) return false
  const s = ip.toLowerCase()
  // IPv4 in IPv6 (::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d): judge by the IPv4
  const v4 = /(?:^::ffff:|^::|^64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (v4) return isPublicIp(v4[1])
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s)
  if (hex) {
    const a = parseInt(hex[1], 16)
    const b = parseInt(hex[2], 16)
    return isPublicIp(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`)
  }
  if (s === '::' || s === '::1') return false
  const first = parseInt(s.split(':')[0] || '0', 16)
  if ((first & 0xfe00) === 0xfc00) return false // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return false // fe80::/10 Link-Local
  if ((first & 0xffc0) === 0xfec0) return false // fec0::/10 alt
  if ((first & 0xff00) === 0xff00) return false // Multicast
  if (s.startsWith('2001:db8') || s.startsWith('2001:0db8')) return false // Dokumentation
  if (s.startsWith('64:ff9b:1:')) return false
  if (s.startsWith('2002:')) {
    // 6to4: check the embedded IPv4
    const p = s.split(':')
    const a = parseInt(p[1] || '0', 16)
    const b = parseInt(p[2] || '0', 16)
    return isPublicIp(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`)
  }
  return true
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>
const realResolve: Resolver = (host) => dnsLookup(host, { all: true, verbatim: true })

/** Resolve the host; all addresses must be public (otherwise blocked), the first is used for the connection */
export async function resolvePublic(host: string, resolve: Resolver = realResolve): Promise<{ address: string; family: number }> {
  let list: { address: string; family: number }[]
  try {
    list = await resolve(host)
  } catch {
    throw new FetchError('unavailable', t('“{host}” isn’t reachable (name not found)', { host }))
  }
  if (!list.length) throw new FetchError('unavailable', t('“{host}” isn’t reachable', { host }))
  if (!list.every((a) => isPublicIp(a.address))) throw new FetchError('blocked', t('“{host}” points to an internal address. That’s blocked for live pages', { host }))
  return list[0]
}

// ---------- Geheimnisse ----------

export interface SecretSource {
  /** Value if the secret exists and may go to this host; otherwise null */
  valueFor(name: string, host: string): string | null
  /** all values (for redaction) */
  allValues(): string[]
}

/** Platzhalter in einem Text: Namen */
export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1])
}

/**
 * Insert placeholders. Only allows secrets that the entry declares and that are released in the vault for this host;
 * otherwise secret_missing or blocked. Returns the text and the inserted values (for redaction).
 */
export function fillSecrets(text: string, entry: RuntimeFetchEntry, host: string, secrets: SecretSource, used: Set<string>): string {
  return text.replace(PLACEHOLDER_RE, (_m, name: string) => {
    if (!(entry.secrets ?? []).includes(name)) throw new FetchError('not_declared', t('Secret “{name}” isn’t declared for this address in the manifest', { name }))
    const v = secrets.valueFor(name, host)
    if (v === null) throw new FetchError('secret_missing', t('Secret “{name}” is missing or not allowed for “{host}”. Add it in Settings under “Live pages”', { name, host }))
    used.add(v)
    return v
  })
}

/** All forms of a value that can show up in a response */
function forms(v: string): string[] {
  const out = new Set([v, encodeURIComponent(v), Buffer.from(v, 'utf8').toString('base64'), JSON.stringify(v).slice(1, -1)])
  return [...out].filter((x) => x.length >= 4)
}

/** Redact secrets in a text (inserted ones and all from the vault; longest first) */
export function redact(text: string, values: Iterable<string>): { text: string; hits: number } {
  const all = [...new Set([...values].filter((v) => v.length >= 4).flatMap(forms))].sort((a, b) => b.length - a.length)
  let hits = 0
  let out = text
  for (const v of all) {
    if (!out.includes(v)) continue
    const parts = out.split(v)
    hits += parts.length - 1
    out = parts.join(REDACTED)
  }
  return { text: out, hits }
}

// ---------- Request from the page ----------

export interface FetchRequestInit {
  url: string
  method: FetchMethod
  headers: Record<string, string>
  body?: string
}

/** Headers from the page: allowed names, text values, at most 20 */
export function cleanHeaders(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, string> = {}
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > FETCH_LIMITS.maxHeaders) return null
  for (const [k, v] of entries) {
    if (!HEADER_NAME_RE.test(k) || typeof v !== 'string' || v.length > 8192 || /[\r\n\0]/.test(v)) return null
    const name = k.toLowerCase()
    if (FORBIDDEN_HEADERS.has(name) || name.startsWith('proxy-') || name.startsWith('sec-')) return null
    out[name] = v
  }
  return out
}

// ---------- Execution ----------

export interface FetchResult {
  status: number
  statusText: string
  url: string
  headers: Record<string, string>
  body: string
  /** text: UTF-8; base64: binary data */
  encoding: 'text' | 'base64'
  redacted: number
}

export interface FetchDeps {
  resolve?: Resolver
  /** Network (replaceable for tests): sends the request to the checked IP */
  send?: (req: { url: URL; method: string; headers: Record<string, string>; body?: Buffer; address: string; family: number; timeoutMs: number }) => Promise<{
    status: number
    statusText: string
    headers: Record<string, string | string[] | undefined>
    body: Buffer
  }>
}

const isText = (type: string | undefined) => !type || /^(text\/|application\/([a-z0-9.+-]*\+)?(json|xml|javascript|x-www-form-urlencoded)|application\/(ld\+json|geo\+json))/i.test(type)

/**
 * Run the request. Checks every hop (list, method, SSRF), inserts secrets anew per hop (a redirect
 * to another host only gets secrets that are released for it too) and redacts the response.
 * hostCheck: additional check per hop (consent per host, org hosts) – returns a reason if the host
 * is blocked. Also applies to every redirect.
 */
export async function doFetch(
  entries: readonly RuntimeFetchEntry[],
  init: FetchRequestInit,
  secrets: SecretSource,
  deps: FetchDeps = {},
  hostCheck?: (host: string) => string | null
): Promise<FetchResult> {
  const send = deps.send ?? realSend
  let url: URL
  try {
    url = new URL(init.url)
  } catch {
    throw new FetchError('invalid_request', t('Invalid address'))
  }
  let method: string = init.method
  let bodyTemplate = init.body
  const used = new Set<string>()
  for (let hop = 0; hop <= FETCH_LIMITS.maxRedirects; hop++) {
    const entry = entryFor(entries, url)
    if (!entry) throw new FetchError(hop ? 'blocked' : 'not_declared', hop ? t('Redirect to “{url}” isn’t in the page’s list', { url: `${url.host}${url.pathname}` }) : t('“{name}” isn’t declared in the manifest', { name: `${url.host}${url.pathname}` }))
    if (!(entry.methods ?? ['GET']).includes(method as FetchMethod)) throw new FetchError('not_declared', t('{method} isn’t declared for this address in the manifest', { method }))
    const host = url.hostname.toLowerCase()
    const denied = hostCheck?.(host)
    if (denied) throw new FetchError('blocked', hop ? `Weiterleitung: ${denied}` : denied)
    // Placeholders only in header values and body – never in the address (ends up in logs and redirects)
    if (/\{\{secret:|%7B%7Bsecret:/i.test(url.toString())) throw new FetchError('invalid_request', t('Secrets belong in headers or the body, not in the address'))
    const target = url
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(init.headers)) {
      const before = used.size
      headers[k] = fillSecrets(v, entry, host, secrets, used)
      // redact inserted headers in full and in parts (e.g. "Basic <base64(user:value)>")
      if (used.size > before || placeholdersIn(v).length) {
        used.add(headers[k])
        for (const part of headers[k].split(/\s+/)) if (part.length >= 8) used.add(part)
      }
    }
    const body = bodyTemplate === undefined ? undefined : Buffer.from(fillSecrets(bodyTemplate, entry, host, secrets, used), 'utf8')
    const { address, family } = await resolvePublic(host, deps.resolve)
    const res = await send({ url: target, method, headers, body, address, family, timeoutMs: FETCH_LIMITS.timeoutMs })
    const loc = res.headers.location
    if ([301, 302, 303, 307, 308].includes(res.status) && typeof loc === 'string') {
      const from = url.hostname
      try {
        url = new URL(loc, url)
      } catch {
        throw new FetchError('unavailable', t('Invalid redirect', undefined, 'fetch'))
      }
      // what was confirmed is sending to this host: with a body never on to another one
      if (res.status >= 307 && !READ_METHODS.includes(method as FetchMethod) && url.hostname !== from)
        throw new FetchError('blocked', t('Redirect to “{host}”. Requests only go to the confirmed host', { host: url.hostname }))
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET'
        bodyTemplate = undefined
      }
      continue
    }
    const type = typeof res.headers['content-type'] === 'string' ? (res.headers['content-type'] as string) : undefined
    const all = new Set([...used, ...secrets.allValues()])
    const headersOut: Record<string, string> = {}
    let hits = 0
    for (const h of RESPONSE_HEADERS) {
      const v = res.headers[h]
      if (typeof v !== 'string') continue
      const r = redact(v, all)
      hits += r.hits
      headersOut[h] = r.text
    }
    let out: string
    let encoding: 'text' | 'base64'
    if (isText(type)) {
      const r = redact(res.body.toString('utf8'), all)
      hits += r.hits
      out = r.text
      encoding = 'text'
    } else {
      // Binary data can't be redacted safely: rejected with an inserted secret or a match
      if (used.size || redact(res.body.toString('latin1'), all).hits) throw new FetchError('blocked', t('The response isn’t text. With secrets, only text responses are allowed'))
      out = res.body.toString('base64')
      encoding = 'base64'
    }
    const finalUrl = redact(url.toString(), all).text
    return { status: res.status, statusText: redact(res.statusText, all).text, url: finalUrl, headers: headersOut, body: out, encoding, redacted: hits }
  }
  throw new FetchError('unavailable', t('Too many redirects (at most {count})', { count: FETCH_LIMITS.maxRedirects }))
}

/** Real request to the checked IP (SNI and certificate for the host name), size and time limited */
const realSend: NonNullable<FetchDeps['send']> = (r) =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        protocol: 'https:',
        hostname: r.url.hostname,
        servername: r.url.hostname,
        port: 443,
        path: r.url.pathname + r.url.search,
        method: r.method,
        headers: {
          ...r.headers,
          'user-agent': r.headers['user-agent'] ?? `${PRODUCT_NAME}-Live-Page`,
          // uncompressed: otherwise redaction only sees packed bytes
          'accept-encoding': 'identity',
          ...(r.body ? { 'content-length': String(r.body.length) } : {})
        },
        family: r.family,
        // fixed, previously checked address: no second resolution (DNS rebinding). Node 20+ asks with all: true (autoSelectFamily)
        lookup: (_h, opts, cb) => {
          const done = cb as (e: Error | null, a: string | { address: string; family: number }[], f?: number) => void
          if ((opts as { all?: boolean }).all) done(null, [{ address: r.address, family: r.family }])
          else done(null, r.address, r.family)
        },
        agent: false,
        timeout: r.timeoutMs
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size > FETCH_LIMITS.maxResultBytes) {
            req.destroy()
            reject(new FetchError('too_large', t('Response is too large (at most {max} KB)', { max: FETCH_LIMITS.maxResultBytes / 1024 })))
            return
          }
          chunks.push(c)
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '', headers: res.headers, body: Buffer.concat(chunks) }))
        res.on('error', (e) => reject(new FetchError('unavailable', e.message)))
      }
    )
    const timer = setTimeout(() => {
      req.destroy()
      reject(new FetchError('timeout', t('No response after {seconds} s', { seconds: r.timeoutMs / 1000 })))
    }, r.timeoutMs)
    req.on('close', () => clearTimeout(timer))
    req.on('timeout', () => {
      req.destroy()
      reject(new FetchError('timeout', t('No response after {seconds} s', { seconds: r.timeoutMs / 1000 })))
    })
    req.on('error', (e) => reject(e instanceof FetchError ? e : new FetchError('unavailable', e.message)))
    if (r.body) req.write(r.body)
    req.end()
  })
