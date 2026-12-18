// Strukturierte JSON-Logs (pino über Fastify) ohne Inhalte, Tokens und E-Mail-Adressen.
// Drei Schichten: (1) feste Felder werden entfernt (redact), (2) Anfragen erscheinen nur als Methode + Pfad, in dem
// geheime oder personenbezogene Pfadteile ersetzt sind, (3) jede Textmeldung und jede Fehlermeldung läuft durch
// scrubText – auch Fehlertexte von Abhängigkeiten (SMTP, Postgres, S3), die gern Adressen zitieren.

/** Ersatz für entfernte Werte */
export const REDACTED = '[entfernt]'

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const BEARER_RE = /\b(Bearer|Basic)\s+[^\s,;"']+/gi
/** lange Zufallswerte (32-Byte-Tokens base64url = 43 Zeichen, SHA-256 hex = 64): UUIDs (36) bleiben lesbar */
const SECRET_RE = /[A-Za-z0-9_-]{40,}/g
/** Zugangsdaten in Verbindungs-Adressen (postgres://nutzer:pass@host, smtp://…) */
const URL_CRED_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi

export function scrubText(s: string): string {
  return s
    .replace(URL_CRED_RE, `$1${REDACTED}@`)
    .replace(EMAIL_RE, '[E-Mail]')
    .replace(BEARER_RE, `$1 ${REDACTED}`)
    .replace(SECRET_RE, REDACTED)
}

/** Pfad ohne Query und ohne geheime/zuordenbare Kennungen (Kopplung, Links, Firmenkonto-Anmeldung) */
export function safeUrl(url: string): string {
  return url
    .split('?')[0]
    .replace(/\/pairing\/[^/]+/, '/pairing/:id')
    .replace(/\/links\/[^/]+/, '/links/:id')
    .replace(/^\/l\/(?!assets\/)[^/]+/, '/l/:id')
    .replace(SECRET_RE, ':geheim')
}

/** Felder, die nie im Log stehen dürfen (pino redact, beliebige Tiefe bis 2) */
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

/** Kennzeichen für den bewusst gewollten Code-Versand ins Log (MAIL_MODE=log, nur Entwicklung/Einzelbetrieb) */
export const DEV_MAIL = 'devMail'

type LogArgs = unknown[]
type LogFn = (...args: LogArgs) => void

function scrubDeep(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return scrubText(v)
  if (depth > 4 || v === null || typeof v !== 'object') return v
  if (v instanceof Error) return { message: scrubText(v.message), stack: v.stack ? scrubText(v.stack) : undefined }
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, depth + 1))
  // Anfrage-/Antwort-Objekte von Fastify u. Ä. unverändert lassen – die Serializer oben machen sie sicher
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return v
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) out[k] = scrubDeep(x, depth + 1)
  return out
}

/** Optionen für Fastifys pino-Logger. `extra` (z. B. stream in Tests) wird übernommen. */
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
        // ausdrücklich gewollter Code im Log (MAIL_MODE=log): unverändert, aber ohne das Kennzeichen
        if (first && typeof first === 'object' && (first as Record<string, unknown>)[DEV_MAIL] === true) {
          method.apply(this, args.slice(1))
          return
        }
        method.apply(this, args.map((a) => scrubDeep(a)))
      },
    },
  }
}
