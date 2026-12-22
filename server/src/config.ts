// Configuration exclusively from environment variables.
import { randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { parseVersion } from '@alraune/protocol'
import { loadBillingConfig, type BillingConfig } from './billing/plans'
import { parseBlobConfig, type BlobConfig } from './blob'

export type MailMode = 'log' | 'smtp' | 'off'

export interface Config {
  host: string
  port: number
  name: string
  hosted: boolean
  /** postgres://… – otherwise SQLite */
  databaseUrl: string | null
  sqlitePath: string
  /** Server pepper for sign-in code hashes */
  pepper: string
  pepperIsRandom: boolean
  mailMode: MailMode
  /** MAIL_MODE was not set explicitly (default chosen depending on NODE_ENV) */
  mailModeDefaulted: boolean
  smtpUrl: string | null
  mailFrom: string
  /** allowed sign-in addresses: `name@domain` or `@domain`; empty = all */
  allowedEmails: string[]
  /** Storage upper bound per account in bytes (sum of log sizes in own spaces); 0 = unlimited */
  quotaBytes: number
  /** Upper bound per opaque field (body, meta, wrappedKey, sealedKey, sealed) in bytes */
  maxEntryBytes: number
  /** Upper bound per request in bytes */
  bodyLimit: number
  /**
   * Upper bound for the sealed body of a read link in bytes (links with files: modules, images, models of a
   * page). Applies only to POST/PUT /v1/links; all other fields stay at maxEntryBytes.
   */
  maxLinkBytes: number
  /** Rate limits on/off (tests switch them selectively) */
  rateLimits: boolean
  /** behind a reverse proxy: number of trusted proxy hops or list of trusted addresses (IP/CIDR); false = none */
  trustProxy: false | number | string[]
  /** at most this many not-yet-authenticated WebSockets per IP at the same time */
  liveMaxPendingPerIp: number
  /** a WebSocket may take this long until the auth frame */
  liveAuthTimeoutMs: number
  /** Storage for large files: folder (BLOB_DIR) or S3 (BLOB_S3_*) */
  blob: BlobConfig
  /** largest file (ciphertext) per blob in bytes (BLOB_MAX_BYTES); null = no limit (default) */
  blobMaxBytes: number | null
  /** largest part per request in bytes (BLOB_PART_MAX_BYTES) */
  blobPartMaxBytes: number
  /** Sign-in via the company identity provider (OpenID Connect); null = off */
  oidc: OidcConfig | null
  /** Tiers, prices and payment provider (only effective with HOSTED=true) */
  billing: BillingConfig
  /** oldest app version (x.y.z) that is accepted (MIN_APP_VERSION); null = any */
  minAppVersion: string | null
  /** Grace period for account deletion in days (ACCOUNT_DELETE_GRACE_DAYS, default 14); 0 = delete immediately */
  accountDeleteGraceDays: number
}

export interface OidcConfig {
  /** Issuer, exactly as in the discovery document and in the tokens' `iss` */
  issuer: string
  clientId: string
  /** empty = public client (PKCE only) */
  clientSecret: string | null
  /** Redirect address at the provider: <PUBLIC_URL>/v1/auth/oidc/callback */
  redirectUri: string
  /** allowed email domains (lowercase, without @); empty = any address confirmed by the provider */
  allowedDomains: string[]
  scopes: string
  /** Accept email even without `email_verified: true` (only for providers that never send the field); only with allowedDomains */
  trustUnverifiedEmail: boolean
}

/** Storage per account when self-hosting: no limit by default (0) – your own server should not limit anything artificially;
 *  whoever has several accounts on one server sets QUOTA_BYTES themselves. Hosted, the tier applies anyway. */
export const DEFAULT_QUOTA_BYTES = 0

const bool = (v: string | undefined, d: boolean): boolean => (v === undefined || v === '' ? d : /^(1|true|yes|ja)$/i.test(v))
const int = (v: string | undefined, d: number): number => {
  const n = v ? Number.parseInt(v, 10) : NaN
  return Number.isFinite(n) && n > 0 ? n : d
}

/**
 * BLOB_MAX_BYTES: largest file per upload in bytes. Empty, "none", "keine" or 0 = no limit (default) – the file goes in
 * parts and is never entirely in memory. Hosted, the tiers additionally set their own limit (limits.fileBytes).
 */
export function parseBlobMaxBytes(raw: string | undefined): number | null {
  const v = raw?.trim().toLowerCase() ?? ''
  if (!v || v === 'none' || v === 'keine' || v === '0') return null
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error('BLOB_MAX_BYTES must be an integer in bytes (or "none" for no limit)')
  return Number(v)
}

export const DEFAULT_ACCOUNT_DELETE_GRACE_DAYS = 14

/** ACCOUNT_DELETE_GRACE_DAYS: whole days 0–365; empty = 14, 0 = delete immediately as without grace period */
export function parseGraceDays(raw: string | undefined): number {
  const v = raw?.trim()
  if (!v) return DEFAULT_ACCOUNT_DELETE_GRACE_DAYS
  if (!/^\d{1,3}$/.test(v) || Number(v) > 365) throw new Error(`ACCOUNT_DELETE_GRACE_DAYS must be an integer from 0 to 365, not "${v}"`)
  return Number(v)
}

/** TRUST_PROXY: empty/false/0 = off; number = that many proxy hops; otherwise comma-separated IP/CIDR list. `true` is too broad. */
export function parseTrustProxy(raw: string | undefined): false | number | string[] {
  const v = (raw ?? '').trim()
  if (v === '' || /^(false|no|nein|off|0)$/i.test(v)) return false
  if (/^(true|yes|ja|on)$/i.test(v))
    throw new Error(
      'TRUST_PROXY=true is no longer accepted: it would let any client spoof its address via X-Forwarded-For. ' +
        'Set the number of proxy hops (behind one nginx: TRUST_PROXY=1) or the proxy addresses (e.g. TRUST_PROXY=127.0.0.1,10.0.0.0/8).',
    )
  if (/^\d+$/.test(v)) {
    const n = Number(v)
    if (!Number.isSafeInteger(n) || n < 1 || n > 32) throw new Error(`TRUST_PROXY: invalid number of proxy hops "${v}"`)
    return n
  }
  const list = v.split(',').map((s) => s.trim()).filter(Boolean)
  for (const entry of list) {
    const [addr, prefix, ...rest] = entry.split('/')
    const fam = isIP(addr)
    const max = fam === 4 ? 32 : 128
    const okPrefix = prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= max)
    if (fam === 0 || rest.length > 0 || !okPrefix) throw new Error(`TRUST_PROXY: "${entry}" is neither a number nor an IP address or CIDR range`)
  }
  if (list.length === 0) return false
  return list
}

/** MIN_APP_VERSION: x.y.z or empty */
export function parseMinAppVersion(raw: string | undefined): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  if (!parseVersion(v)) throw new Error(`MIN_APP_VERSION must have the form x.y.z, not "${v}"`)
  return v
}

/** ALLOWED_EMAILS: comma-separated, entries `name@domain` or `@domain` */
export function parseAllowedEmails(raw: string | undefined): string[] {
  const list = (raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  for (const e of list) {
    if (!/^[^\s@,]*@[^\s@,]+\.[^\s@,]+$/.test(e)) throw new Error(`ALLOWED_EMAILS: "${e}" is neither name@domain nor @domain`)
  }
  return list
}

export function isEmailAllowed(allowed: string[], email: string): boolean {
  if (allowed.length === 0) return true
  const e = email.toLowerCase()
  return allowed.some((a) => (a.startsWith('@') ? e.endsWith(a) : e === a))
}

const isLocalHost = (h: string): boolean => h === 'localhost' || h === '127.0.0.1' || h === '[::1]'

/** Read OIDC_*; without OIDC_ISSUER sign-in via the company provider is off */
export function parseOidcConfig(env: NodeJS.ProcessEnv, publicUrl: string | null): OidcConfig | null {
  const issuerRaw = env.OIDC_ISSUER?.trim()
  if (!issuerRaw) return null
  let iss: URL
  try {
    iss = new URL(issuerRaw)
  } catch {
    throw new Error(`OIDC_ISSUER "${issuerRaw}" is not a valid URL`)
  }
  // Discovery and keys only over https – http solely for a provider on the same machine (development, tests)
  if (iss.protocol !== 'https:' && !(iss.protocol === 'http:' && isLocalHost(iss.hostname))) throw new Error('OIDC_ISSUER must use https')
  const clientId = env.OIDC_CLIENT_ID?.trim()
  if (!clientId) throw new Error('OIDC_ISSUER is set but OIDC_CLIENT_ID is missing')
  // Never build the redirect address from the request's Host header (forgeable)
  if (!publicUrl) throw new Error('OIDC_ISSUER requires PUBLIC_URL (public URL of this server, used to build the redirect URL)')
  const domains = (env.OIDC_ALLOWED_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
  for (const d of domains) if (!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d)) throw new Error(`OIDC_ALLOWED_DOMAINS: "${d}" is not a domain`)
  const scopes = env.OIDC_SCOPES?.trim() || 'openid email profile'
  if (!scopes.split(/\s+/).includes('openid')) throw new Error('OIDC_SCOPES must contain "openid"')
  const trustUnverifiedEmail = bool(env.OIDC_TRUST_UNVERIFIED_EMAIL, false)
  // Without a domain list any (unconfirmed) address registered at the provider could take over someone else's account
  if (trustUnverifiedEmail && domains.length === 0)
    throw new Error(
      'OIDC_TRUST_UNVERIFIED_EMAIL=true requires OIDC_ALLOWED_DOMAINS: unverified email addresses are only accepted for the ' +
        'provider\'s own domains (e.g. OIDC_ALLOWED_DOMAINS=company.example)',
    )
  return {
    // we do not compare without the trailing slash: `iss` must match the configured value exactly
    issuer: issuerRaw,
    clientId,
    clientSecret: env.OIDC_CLIENT_SECRET?.trim() || null,
    redirectUri: `${publicUrl}/v1/auth/oidc/callback`,
    allowedDomains: domains,
    scopes,
    trustUnverifiedEmail,
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const smtpUrl = env.SMTP_URL || null
  const production = env.NODE_ENV === 'production'
  const hosted = bool(env.HOSTED, false)
  const mailModeDefaulted = !env.MAIL_MODE
  // without an explicit choice: with SMTP_URL smtp, in production or hosted off (codes never in the log), otherwise log
  const modeRaw = (env.MAIL_MODE || (smtpUrl ? 'smtp' : production || hosted ? 'off' : 'log')).toLowerCase()
  if (modeRaw !== 'log' && modeRaw !== 'smtp' && modeRaw !== 'off') throw new Error(`MAIL_MODE must be log, smtp or off, not "${modeRaw}"`)
  if (modeRaw === 'smtp' && !smtpUrl) throw new Error('MAIL_MODE=smtp requires SMTP_URL')
  if (hosted && modeRaw === 'log') throw new Error('HOSTED=true is incompatible with MAIL_MODE=log: sign-in codes do not belong in the log of a hosted service')
  const maxEntryBytes = int(env.MAX_ENTRY_BYTES, 4 * 1024 * 1024)
  const quotaRaw = env.QUOTA_BYTES?.trim()
  let quotaBytes = DEFAULT_QUOTA_BYTES
  if (quotaRaw) {
    if (!/^\d+$/.test(quotaRaw) || !Number.isSafeInteger(Number(quotaRaw))) throw new Error(`QUOTA_BYTES must be an integer ≥ 0, not "${quotaRaw}"`)
    quotaBytes = Number(quotaRaw)
  }
  const billing = loadBillingConfig(env, { production })
  // Never build return addresses of checkout and portal from the request's Host header (forgeable) – mandatory in production
  if (production && hosted && billing.provider !== 'none' && !billing.publicUrl)
    throw new Error(`HOSTED=true with BILLING_PROVIDER=${billing.provider} requires PUBLIC_URL in production (public URL of the server, e.g. https://sync.example.org)`)
  return {
    host: env.HOST || '0.0.0.0',
    port: int(env.PORT, 8787),
    name: env.SERVER_NAME || 'Alraune Sync',
    hosted,
    databaseUrl: env.DATABASE_URL || null,
    sqlitePath: env.SQLITE_PATH || './data/alraune.db',
    pepper: env.AUTH_PEPPER || randomBytes(32).toString('hex'),
    pepperIsRandom: !env.AUTH_PEPPER,
    mailMode: modeRaw,
    mailModeDefaulted,
    smtpUrl,
    mailFrom: env.MAIL_FROM || 'Alraune <alraune@localhost>',
    allowedEmails: parseAllowedEmails(env.ALLOWED_EMAILS),
    quotaBytes,
    maxEntryBytes,
    bodyLimit: int(env.BODY_LIMIT, Math.max(16 * 1024 * 1024, maxEntryBytes * 2)),
    maxLinkBytes: Math.max(maxEntryBytes, int(env.MAX_LINK_BYTES, 64 * 1024 * 1024)),
    rateLimits: bool(env.RATE_LIMITS, true),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    liveMaxPendingPerIp: int(env.LIVE_MAX_PENDING_PER_IP, 50),
    liveAuthTimeoutMs: int(env.LIVE_AUTH_TIMEOUT_MS, 10_000),
    blob: parseBlobConfig(env),
    blobMaxBytes: parseBlobMaxBytes(env.BLOB_MAX_BYTES),
    blobPartMaxBytes: int(env.BLOB_PART_MAX_BYTES, 8 * 1024 * 1024),
    oidc: parseOidcConfig(env, billing.publicUrl),
    billing,
    minAppVersion: parseMinAppVersion(env.MIN_APP_VERSION),
    accountDeleteGraceDays: parseGraceDays(env.ACCOUNT_DELETE_GRACE_DAYS),
  }
}
