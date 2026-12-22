// Shared HTTP building blocks of the routes: errors (→ ErrorWire) and input validation.
import { createHash, randomBytes } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import { DEFAULT_ARTIFACT_CONNECTORS, ROLE_RANK, parseArtifactConnectors, unb64, type ErrorWire, type ObjectWire, type OrgPolicies, type OrgRole, type SpaceRole, type Tier } from '@alraune/protocol'
import type { Config } from './config'
import type { LiveHub } from './live'
import type { Mailer } from './mailer'
import type { MembershipRow, ObjectRow, Store } from './store/types'

export const ID = /^[A-Za-z0-9_-]{1,128}$/
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Error with HTTP status and code; also for dependencies such as the tier limits (402, code 'limit') */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: NonNullable<ErrorWire['code']>,
    message: string,
    /** additional fields of the response (e.g. deleteAt for deletion_pending) */
    readonly extra?: Pick<ErrorWire, 'deleteAt' | 'undoUrl'>,
  ) {
    super(message)
  }
}
export const invalid = (msg: string): HttpError => new HttpError(400, 'invalid', msg)
export const notFound = (msg = 'Not found'): HttpError => new HttpError(404, 'not_found', msg)
/** Link expired (410): this way the web view distinguishes "expired" from "deleted/unknown" (404) */
export const expired = (msg = 'Link expired'): HttpError => new HttpError(410, 'expired', msg)
export const forbidden = (msg = 'Permission denied'): HttpError => new HttpError(403, 'forbidden', msg)
export const conflict = (msg: string): HttpError => new HttpError(409, 'conflict', msg)
export const limited = (): HttpError => new HttpError(429, 'limit', 'Too many requests – please wait a moment')
export const unauth = (msg = 'Not signed in'): HttpError => new HttpError(401, 'auth', msg)

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
export const token32 = (): string => randomBytes(32).toString('base64url')
export const iso = (ms: number | null): string | null => (ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString())
export const isoReq = (ms: number): string => new Date(Number(ms)).toISOString()

// ---------- Validate input ----------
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

/** Tier limit reached (HTTP 402) – for the `limits` hook */
export const limitReached = (msg: string): HttpError => new HttpError(402, 'limit', msg)

// ---------- Shared context of the route modules ----------

/** Points where tier limits apply (phase 3, implementation provided by billing) */
export type LimitKind = 'shareMembers' | 'links' | 'orgs' | 'seats'
export interface LimitsHook {
  /** throws when a limit is exceeded (402, code 'limit', e.g. limitReached()); spaceOrOrgId is a space or an organization depending on kind */
  check(accountId: string, kind: LimitKind, spaceOrOrgId: string): Promise<void>
  /** Tier of an organization (default: 'enterprise', self-hosted) */
  orgTier?(orgId: string): Promise<Tier>
  /** Seats per organization (default: unlimited) */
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
  /** count failed attempts (hit) and reject when there are too many (check, 429) – without counting successful requests */
  strikes: { check(key: string, max: number): void; hit(key: string, max: number, windowMs: number): void }
  ip: (req: FastifyRequest) => string
  /** Required field as text; max: own upper bound in bytes (default maxEntryBytes) */
  opaque: (b: Body, key: string, max?: number) => string
  membership: (spaceId: string, accountId: string) => Promise<MembershipRow>
  objectFor: (objectId: string, accountId: string) => Promise<{ o: ObjectRow; m: MembershipRow }>
  /** effective role of an account in a space (org spaces: capped by the org role, see capRole) */
  effectiveRole: (space: { org_id: string | null }, role: SpaceRole, accountId: string) => Promise<SpaceRole>
}

/** Space role granted by an org role (as in the client, src/main/sync/orgs.ts) */
export function spaceRoleFor(role: OrgRole): SpaceRole {
  return role === 'owner' ? 'owner' : role === 'admin' ? 'admin' : 'editor'
}
/** S-2: In org spaces min(role in the space, role from the org role) applies. Demoted org admins thus keep no
 *  management rights via a stale space_members.role. Externals (shared outside, without org membership) write at most, never manage. */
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

// ---------- Organizations: shared parts ----------

/** Account of an organization's emergency identity (without email, cannot sign in) */
export const RECOVERY_PREFIX = 'org-recovery:'
export const recoveryAccount = (orgId: string): string => RECOVERY_PREFIX + orgId
/** Email for output: pseudo accounts have none */
export const publicEmail = (accountId: string, email: string): string => (accountId.startsWith(RECOVERY_PREFIX) ? '' : email)

export const DEFAULT_POLICIES: OrgPolicies = { requireSafetyCode: true, allowLinks: true, allowExternalSharing: false, allowedHarnesses: null, artifactConnectors: DEFAULT_ARTIFACT_CONNECTORS }
/** Identifier of a harness in the policy (the server does not know the list of harnesses, only the shape) */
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
