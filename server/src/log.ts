// Structured JSON logs (pino via Fastify) without contents, tokens and email addresses.
// Three layers: (1) fixed fields are removed (redact), (2) requests appear only as method + path, in which
// secret or personal path segments are replaced, (3) every text message and every error message goes through
// scrubText – including error texts of dependencies (SMTP, Postgres, S3) that like to quote addresses.

/** Replacement for removed values */
export const REDACTED = '[redacted]'

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const BEARER_RE = /\b(Bearer|Basic)\s+[^\s,;"']+/gi
/** long random values (32-byte tokens base64url = 43 characters, SHA-256 hex = 64): UUIDs (36) stay readable */
const SECRET_RE = /[A-Za-z0-9_-]{40,}/g
/** Credentials in connection addresses (postgres://user:pass@host, smtp://…) */
const URL_CRED_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi

export function scrubText(s: string): string {
  return s
    .replace(URL_CRED_RE, `$1${REDACTED}@`)
    .replace(EMAIL_RE, '[email]')
    .replace(BEARER_RE, `$1 ${REDACTED}`)
    .replace(SECRET_RE, REDACTED)
}

/** Path without query and without secret/attributable identifiers (pairing, links, company account sign-in) */
export function safeUrl(url: string): string {
  return url
    .split('?')[0]
    .replace(/\/pairing\/[^/]+/, '/pairing/:id')
    .replace(/\/links\/[^/]+/, '/links/:id')
    .replace(/^\/l\/(?!assets\/)[^/]+/, '/l/:id')
    .replace(SECRET_RE, ':geheim')
}

/** Fields that must never appear in the log (pino redact, any depth up to 2) */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-device"]',
  'email',
  'token',
  'password',
  'body',
  '*.email',
  '*.token',
  '*.password',
  '*.body',
]

/** Marker for the deliberately intended code delivery to the log (MAIL_MODE=log, only development/single-instance operation) */
export const DEV_MAIL = 'devMail'

type LogArgs = unknown[]
type LogFn = (...args: LogArgs) => void

function scrubDeep(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return scrubText(v)
  if (depth > 4 || v === null || typeof v !== 'object') return v
  if (v instanceof Error) return { message: scrubText(v.message), stack: v.stack ? scrubText(v.stack) : undefined }
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, depth + 1))
  // leave request/response objects from Fastify etc. unchanged – the serializers above make them safe
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return v
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) out[k] = scrubDeep(x, depth + 1)
  return out
}

/** Options for Fastify's pino logger. `extra` (e.g. stream in tests) is taken over. */
export function logOptions(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    level: 'info',
    ...extra,
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    serializers: {
      req: (r: { method: string; url: string }) => ({ method: r.method, url: safeUrl(r.url) }),
      res: (r: { statusCode: number }) => ({ statusCode: r.statusCode }),
      err: (e: Error & { code?: string }) => ({ type: e.name, code: e.code, message: scrubText(e.message ?? ''), stack: e.stack ? scrubText(e.stack) : undefined }),
    },
    hooks: {
      logMethod(this: unknown, args: LogArgs, method: LogFn): void {
        const first = args[0]
        // explicitly intended code in the log (MAIL_MODE=log): unchanged, but without the marker
        if (first && typeof first === 'object' && (first as Record<string, unknown>)[DEV_MAIL] === true) {
          method.apply(this, args.slice(1))
          return
        }
        method.apply(this, args.map((a) => scrubDeep(a)))
      },
    },
  }
}
