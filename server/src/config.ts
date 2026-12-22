// Konfiguration ausschließlich aus Umgebungsvariablen.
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
  /** postgres://… – sonst SQLite */
  databaseUrl: string | null
  sqlitePath: string
  /** Server-Pepper für Anmeldecode-Hashes */
  pepper: string
  pepperIsRandom: boolean
  mailMode: MailMode
  /** MAIL_MODE war nicht ausdrücklich gesetzt (Standard je nach NODE_ENV gewählt) */
  mailModeDefaulted: boolean
  smtpUrl: string | null
  mailFrom: string
  /** erlaubte Anmelde-Adressen: `name@domain` oder `@domain`; leer = alle */
  allowedEmails: string[]
  /** Speicher-Obergrenze je Konto in Byte (Summe der Log-Größen in eigenen Bereichen); 0 = unbegrenzt */
  quotaBytes: number
  /** Obergrenze je undurchsichtigem Feld (body, meta, wrappedKey, sealedKey, sealed) in Byte */
  maxEntryBytes: number
  /** Obergrenze je Anfrage in Byte */
  bodyLimit: number
  /**
   * Obergrenze für den verschlossenen Rumpf eines Lese-Links in Byte (Links mit Dateien: Module, Bilder, Modelle einer
   * Seite). Gilt nur für POST/PUT /v1/links; alle anderen Felder bleiben bei maxEntryBytes.
   */
  maxLinkBytes: number
  /** Rate-Limits ein/aus (Tests schalten sie gezielt) */
  rateLimits: boolean
  /** hinter einem Reverse-Proxy: Zahl der vertrauten Proxy-Stufen oder Liste vertrauter Adressen (IP/CIDR); false = keiner */
  trustProxy: false | number | string[]
  /** höchstens so viele noch nicht angemeldete WebSockets je IP gleichzeitig */
  liveMaxPendingPerIp: number
  /** so lange darf ein WebSocket bis zum Anmelde-Frame brauchen */
  liveAuthTimeoutMs: number
  /** Speicher für große Dateien: Ordner (BLOB_DIR) oder S3 (BLOB_S3_*) */
  blob: BlobConfig
  /** größte Datei (Chiffrat) je Blob in Byte (BLOB_MAX_BYTES); null = keine Grenze (Standard) */
  blobMaxBytes: number | null
  /** größtes Teilstück je Anfrage in Byte (BLOB_PART_MAX_BYTES) */
  blobPartMaxBytes: number
  /** Anmeldung über den Firmen-Identitätsanbieter (OpenID Connect); null = aus */
  oidc: OidcConfig | null
  /** Stufen, Preise und Zahlungsanbieter (nur wirksam mit HOSTED=true) */
  billing: BillingConfig
  /** älteste App-Version (x.y.z), die angenommen wird (MIN_APP_VERSION); null = jede */
  minAppVersion: string | null
  /** Karenzzeit beim Konto löschen in Tagen (ACCOUNT_DELETE_GRACE_DAYS, Standard 14); 0 = sofort löschen */
  accountDeleteGraceDays: number
}

export interface OidcConfig {
  /** Aussteller, genau wie im Discovery-Dokument und im `iss` der Tokens */
  issuer: string
  clientId: string
  /** leer = öffentlicher Client (nur PKCE) */
  clientSecret: string | null
  /** Rücksprung-Adresse beim Anbieter: <PUBLIC_URL>/v1/auth/oidc/callback */
  redirectUri: string
  /** erlaubte Domains der E-Mail (klein, ohne @); leer = jede vom Anbieter bestätigte Adresse */
  allowedDomains: string[]
  scopes: string
  /** E-Mail auch ohne `email_verified: true` übernehmen (nur für Anbieter, die das Feld nie liefern); nur mit allowedDomains */
  trustUnverifiedEmail: boolean
}

/** Speicher je Konto im Selbstbetrieb: standardmäßig keine Grenze (0) – der eigene Server soll nichts künstlich begrenzen;
 *  wer mehrere Konten auf einem Server hat, setzt QUOTA_BYTES selbst. Gehostet gilt ohnehin die Stufe. */
export const DEFAULT_QUOTA_BYTES = 0

const bool = (v: string | undefined, d: boolean): boolean => (v === undefined || v === '' ? d : /^(1|true|yes|ja)$/i.test(v))
const int = (v: string | undefined, d: number): number => {
  const n = v ? Number.parseInt(v, 10) : NaN
  return Number.isFinite(n) && n > 0 ? n : d
}

/**
 * BLOB_MAX_BYTES: größte Datei je Upload in Byte. Leer, „none“, „keine“ oder 0 = keine Grenze (Standard) – die Datei geht in
 * Teilen und liegt nie ganz im Speicher. Gehostet setzen die Stufen ihre eigene Grenze (limits.fileBytes) zusätzlich.
 */
export function parseBlobMaxBytes(raw: string | undefined): number | null {
  const v = raw?.trim().toLowerCase() ?? ''
  if (!v || v === 'none' || v === 'keine' || v === '0') return null
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error('BLOB_MAX_BYTES must be an integer in bytes (or "none" for no limit)')
  return Number(v)
}

export const DEFAULT_ACCOUNT_DELETE_GRACE_DAYS = 14

/** ACCOUNT_DELETE_GRACE_DAYS: ganze Tage 0–365; leer = 14, 0 = sofort löschen wie ohne Karenzzeit */
export function parseGraceDays(raw: string | undefined): number {
  const v = raw?.trim()
  if (!v) return DEFAULT_ACCOUNT_DELETE_GRACE_DAYS
  if (!/^\d{1,3}$/.test(v) || Number(v) > 365) throw new Error(`ACCOUNT_DELETE_GRACE_DAYS must be an integer from 0 to 365, not "${v}"`)
  return Number(v)
}

/** TRUST_PROXY: leer/false/0 = aus; Zahl = so viele Proxy-Stufen; sonst kommagetrennte IP/CIDR-Liste. `true` ist zu weit. */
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

/** MIN_APP_VERSION: x.y.z oder leer */
export function parseMinAppVersion(raw: string | undefined): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  if (!parseVersion(v)) throw new Error(`MIN_APP_VERSION must have the form x.y.z, not "${v}"`)
  return v
}

/** ALLOWED_EMAILS: kommagetrennt, Einträge `name@domain` oder `@domain` */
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

/** OIDC_* lesen; ohne OIDC_ISSUER ist die Anmeldung über den Firmenanbieter aus */
export function parseOidcConfig(env: NodeJS.ProcessEnv, publicUrl: string | null): OidcConfig | null {
  const issuerRaw = env.OIDC_ISSUER?.trim()
  if (!issuerRaw) return null
  let iss: URL
  try {
    iss = new URL(issuerRaw)
  } catch {
    throw new Error(`OIDC_ISSUER "${issuerRaw}" is not a valid URL`)
  }
  // Discovery und Schlüssel nur über https – http allein für einen Anbieter auf demselben Rechner (Entwicklung, Tests)
  if (iss.protocol !== 'https:' && !(iss.protocol === 'http:' && isLocalHost(iss.hostname))) throw new Error('OIDC_ISSUER must use https')
  const clientId = env.OIDC_CLIENT_ID?.trim()
  if (!clientId) throw new Error('OIDC_ISSUER is set but OIDC_CLIENT_ID is missing')
  // Die Rücksprung-Adresse nie aus dem Host-Kopf der Anfrage bauen (fälschbar)
  if (!publicUrl) throw new Error('OIDC_ISSUER requires PUBLIC_URL (public URL of this server, used to build the redirect URL)')
  const domains = (env.OIDC_ALLOWED_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
  for (const d of domains) if (!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d)) throw new Error(`OIDC_ALLOWED_DOMAINS: "${d}" is not a domain`)
  const scopes = env.OIDC_SCOPES?.trim() || 'openid email profile'
  if (!scopes.split(/\s+/).includes('openid')) throw new Error('OIDC_SCOPES must contain "openid"')
  const trustUnverifiedEmail = bool(env.OIDC_TRUST_UNVERIFIED_EMAIL, false)
  // Ohne Domain-Liste könnte jede beim Anbieter eingetragene (unbestätigte) Adresse ein fremdes Konto übernehmen
  if (trustUnverifiedEmail && domains.length === 0)
    throw new Error(
      'OIDC_TRUST_UNVERIFIED_EMAIL=true requires OIDC_ALLOWED_DOMAINS: unverified email addresses are only accepted for the ' +
        'provider\'s own domains (e.g. OIDC_ALLOWED_DOMAINS=company.example)',
    )
  return {
    // ohne abschließenden Schrägstrich vergleichen wir nicht: `iss` muss exakt dem konfigurierten Wert entsprechen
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
  // ohne ausdrückliche Wahl: mit SMTP_URL smtp, in Produktion oder gehostet aus (Codes nie ins Log), sonst log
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
  // Rücksprung-Adressen von Checkout und Portal nie aus dem Host-Kopf der Anfrage bauen (fälschbar) – in Produktion Pflicht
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
