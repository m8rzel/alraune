// Gemeinsame HTTP-Bausteine der Routen: Fehler (→ ErrorWire) und Eingabeprüfung.
import { createHash, randomBytes } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import { DEFAULT_ARTIFACT_CONNECTORS, ROLE_RANK, parseArtifactConnectors, unb64, type ErrorWire, type ObjectWire, type OrgPolicies, type OrgRole, type SpaceRole, type Tier } from '@alraune/protocol'
import type { Config } from './config'
import type { LiveHub } from './live'
import type { Mailer } from './mailer'
import type { MembershipRow, ObjectRow, Store } from './store/types'

export const ID = /^[A-Za-z0-9_-]{1,128}$/
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Fehler mit HTTP-Status und Code; auch für Abhängigkeiten wie die Stufen-Grenzen (402, code 'limit') */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: NonNullable<ErrorWire['code']>,
    message: string,
    /** zusätzliche Felder der Antwort (z. B. deleteAt bei deletion_pending) */
    readonly extra?: Pick<ErrorWire, 'deleteAt' | 'undoUrl'>,
  ) {
    super(message)
  }
}
export const invalid = (msg: string): HttpError => new HttpError(400, 'invalid', msg)
export const notFound = (msg = 'Not found'): HttpError => new HttpError(404, 'not_found', msg)
/** Link abgelaufen (410): die Web-Ansicht unterscheidet so „abgelaufen“ von „gelöscht/unbekannt“ (404) */
export const expired = (msg = 'Link expired'): HttpError => new HttpError(410, 'expired', msg)
export const forbidden = (msg = 'Permission denied'): HttpError => new HttpError(403, 'forbidden', msg)
export const conflict = (msg: string): HttpError => new HttpError(409, 'conflict', msg)
export const limited = (): HttpError => new HttpError(429, 'limit', 'Too many requests – please wait a moment')
export const unauth = (msg = 'Not signed in'): HttpError => new HttpError(401, 'auth', msg)

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
export const token32 = (): string => randomBytes(32).toString('base64url')
export const iso = (ms: number | null): string | null => (ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString())
export const isoReq = (ms: number): string => new Date(Number(ms)).toISOString()

// ---------- Eingaben prüfen ----------
export type Body = Record<string, unknown>
export function bodyOf(req: FastifyRequest): Body {
  const b = req.body
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw invalid('JSON object expected')
  return b as Body
}
export function str(b: Body, key: string, max = 1024): string {
  const v = b[key]
  if (typeof v !== 'string' || v.length === 0) throw invalid(`Field "${key}" is missing or empty`)
  if (v.length > max) throw invalid(`Field "${key}" is too long`)
  return v
}
export function id(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ID.test(v)) throw invalid(`Invalid ${what}`)
  return v
}
export function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw invalid(`Invalid ${what}`)
  return v as T
}
export function intParam(v: unknown, def: number, min: number, max: number): number {
  if (v === undefined || v === '') return def
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < min) throw invalid('Invalid number in request')
  return Math.min(n, max)
}
export function key32(v: string, what: string): void {
  let ok = false
  try {
    ok = unb64(v).length === 32
  } catch {
    ok = false
  }
  if (!ok) throw invalid(`${what} is not a valid key`)
}

/** Stufen-Grenze erreicht (HTTP 402) – für den Haken `limits` */
export const limitReached = (msg: string): HttpError => new HttpError(402, 'limit', msg)

// ---------- Gemeinsamer Zusammenhang der Routen-Module ----------

/** Stellen, an denen Stufen-Grenzen greifen (Phase 3, Umsetzung liefert billing) */
export type LimitKind = 'shareMembers' | 'links' | 'orgs' | 'seats'
export interface LimitsHook {
  /** wirft bei überschrittener Grenze (402, code 'limit', z. B. limitReached()); spaceOrOrgId je nach Art Bereich oder Organisation */
  check(accountId: string, kind: LimitKind, spaceOrOrgId: string): Promise<void>
  /** Stufe einer Organisation (Standard: 'enterprise', selbst gehostet) */
  orgTier?(orgId: string): Promise<Tier>
  /** Plätze je Organisation (Standard: unbegrenzt) */
  seats?(orgId: string): Promise<number | null>
}

export interface Ctx {
  accountId: string
  deviceId: string | null
  tokenHash: string
}

export interface RouteContext {
  config: Config
  store: Store
  mailer: Mailer
  hub: LiveHub
  now: () => number
  limits: LimitsHook | undefined
  webDir: string
  requireAuth: (req: FastifyRequest) => Promise<void>
  ctx: (req: FastifyRequest) => Ctx
  rate: (key: string, max: number, windowMs: number) => void
  /** Fehlversuche zählen (hit) und bei zu vielen ablehnen (check, 429) – ohne erfolgreiche Anfragen mitzuzählen */
  strikes: { check(key: string, max: number): void; hit(key: string, max: number, windowMs: number): void }
  ip: (req: FastifyRequest) => string
  /** Pflichtfeld als Text; max: eigene Obergrenze in Byte (Standard maxEntryBytes) */
  opaque: (b: Body, key: string, max?: number) => string
  membership: (spaceId: string, accountId: string) => Promise<MembershipRow>
  objectFor: (objectId: string, accountId: string) => Promise<{ o: ObjectRow; m: MembershipRow }>
  /** wirksame Rolle eines Kontos in einem Bereich (Org-Bereiche: gedeckelt durch die Org-Rolle, siehe capRole) */
  effectiveRole: (space: { org_id: string | null }, role: SpaceRole, accountId: string) => Promise<SpaceRole>
}

/** Bereichsrolle, die eine Org-Rolle hergibt (wie im Client, src/main/sync/orgs.ts) */
export function spaceRoleFor(role: OrgRole): SpaceRole {
  return role === 'owner' ? 'owner' : role === 'admin' ? 'admin' : 'editor'
}
/** S-2: In Org-Bereichen gilt min(Rolle im Bereich, Rolle aus der Org-Rolle). Herabgestufte Org-Admins behalten so keine
 *  Verwaltungsrechte über eine veraltete space_members.role. Externe (nach außen geteilt, ohne Org-Mitgliedschaft) schreiben höchstens, verwalten nie. */
export function capRole(role: SpaceRole, orgId: string | null, orgRole: OrgRole | null): SpaceRole {
  if (!orgId) return role
  const cap: SpaceRole = orgRole ? spaceRoleFor(orgRole) : 'editor'
  return ROLE_RANK[role] <= ROLE_RANK[cap] ? role : cap
}

export const objectWire = (o: ObjectRow): ObjectWire => ({
  id: o.id,
  space: o.space_id,
  kind: o.kind,
  wrappedKey: o.wrapped_key,
  meta: o.meta,
  createdAt: isoReq(o.created_at),
  deleted: Boolean(Number(o.deleted)),
})

// ---------- Organisationen: gemeinsame Teile ----------

/** Konto der Notfall-Identität einer Organisation (ohne E-Mail, nicht anmeldbar) */
export const RECOVERY_PREFIX = 'org-recovery:'
export const recoveryAccount = (orgId: string): string => RECOVERY_PREFIX + orgId
/** E-Mail für die Ausgabe: Pseudo-Konten haben keine */
export const publicEmail = (accountId: string, email: string): string => (accountId.startsWith(RECOVERY_PREFIX) ? '' : email)

export const DEFAULT_POLICIES: OrgPolicies = { requireSafetyCode: true, allowLinks: true, allowExternalSharing: false, allowedHarnesses: null, artifactConnectors: DEFAULT_ARTIFACT_CONNECTORS }
/** Kennung einer Harness in der Richtlinie (der Server kennt die Liste der Harnesses nicht, nur die Form) */
export const HARNESS_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const harnessList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length > 0 && v.length <= 32 && v.every((x) => typeof x === 'string' && HARNESS_ID.test(x)) ? [...new Set(v as string[])] : null
export function policiesOf(json: string | null | undefined): OrgPolicies {
  let p: Partial<OrgPolicies> = {}
  try {
    p = json ? (JSON.parse(json) as Partial<OrgPolicies>) : {}
  } catch {
    p = {}
  }
  return {
    requireSafetyCode: typeof p.requireSafetyCode === 'boolean' ? p.requireSafetyCode : DEFAULT_POLICIES.requireSafetyCode,
    allowLinks: typeof p.allowLinks === 'boolean' ? p.allowLinks : DEFAULT_POLICIES.allowLinks,
    allowExternalSharing: typeof p.allowExternalSharing === 'boolean' ? p.allowExternalSharing : DEFAULT_POLICIES.allowExternalSharing,
    allowedHarnesses: harnessList(p.allowedHarnesses),
    artifactConnectors: parseArtifactConnectors(p.artifactConnectors) ?? DEFAULT_ARTIFACT_CONNECTORS,
  }
}
