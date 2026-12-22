// Permissions per artifact (doc, design, whiteboard) within a shared project. Contract: packages/protocol/src/wire-share.ts
// (section "Permissions per artifact"). The server only sees the artifact tag in the Yjs identifier, never which artifact.
// Only writing is enforced – reading cannot be restricted within a project (same key).
import type { FastifyInstance } from 'fastify'
import {
  ARTIFACT_ALL,
  COMPACTABLE_PREFIX,
  ROLE_RANK,
  commentTagOf,
  crdtTagOf,
  storeAdminTagOf,
  isArtifactTag,
  type ArtifactRightWire,
  type ArtifactRole,
  type SpaceRole,
} from '@alraune/protocol'
import { bodyOf, forbidden, id, invalid, notFound, oneOf, type RouteContext } from './http'
import type { ObjectRightRow, Store } from './store/types'

const ARTIFACT_ROLES: ArtifactRole[] = ['viewer', 'commenter']
const ACCOUNT = /^[A-Za-z0-9_:-]{1,160}$/
/** Maximum number of restrictions per object (protection against bloat) */
const MAX_RIGHTS = 2000

const wire = (r: ObjectRightRow): ArtifactRightWire => ({ tag: r.tag, account: r.account_id, role: r.role })

/** owner and admin manage the permissions and cannot be restricted themselves */
const exempt = (role: SpaceRole): boolean => ROLE_RANK[role] >= ROLE_RANK.admin

/** Roles in the space that may only write comment entries (wire-share.ts, COMMENT_ENTRY_PREFIX) */
const COMMENT_ONLY_ROLES: SpaceRole[] = ['commenter', 'guest']

/**
 * May this role in the space append at all? owner/admin/editor everything; commenter/guest only comment entries (with
 * tag); viewer nothing. Throws 403.
 */
export function checkSpaceWrite(role: SpaceRole, entryIds: string[]): void {
  if (ROLE_RANK[role] >= ROLE_RANK.editor) return
  if (!COMMENT_ONLY_ROLES.includes(role)) throw forbidden('Read-only access in this space')
  if (entryIds.some((e) => commentTagOf(e) === null)) throw forbidden('You may only comment in this space')
}

/**
 * Storage of live pages that belongs to admins only (yjs-s, wire-share.ts): append and compact only owner/admin.
 * Throws 403.
 */
export function checkStoreAdminWrite(role: SpaceRole, entryIds: string[]): void {
  if (exempt(role)) return
  // exactly the form with tag: older Yjs identifiers ('yjs-' + 22 characters) may also start with 'yjs-s' by chance
  if (entryIds.some((e) => storeAdminTagOf(e) !== null)) throw forbidden('Only owners and admins may change this storage')
}

/**
 * May this account append these entries or compact these identifiers? Throws 403 if a Yjs identifier carries the tag
 * of an artifact on which the account (or '*') may only read/comment – or if a Yjs identifier has no tag
 * while the account is restricted on any artifact of the object (otherwise the lock could be bypassed with an
 * untagged identifier). Comment identifiers: rejected only on tags with 'viewer' ("Read only").
 * Ordinary records (project, thread, message) are not affected.
 */
export async function checkArtifactWrite(store: Store, objectId: string, accountId: string, role: SpaceRole, entryIds: string[]): Promise<void> {
  if (exempt(role)) return
  const rows = (await store.listObjectRights(objectId)).filter((r) => r.account_id === accountId || r.account_id === ARTIFACT_ALL)
  if (rows.length === 0) return
  const restricted = new Set(rows.map((r) => r.tag))
  const readOnly = new Set(rows.filter((r) => r.role === 'viewer').map((r) => r.tag))
  for (const e of entryIds) {
    const ctag = commentTagOf(e)
    if (ctag !== null) {
      if (readOnly.has(ctag)) throw forbidden('You only have read access to this artifact – commenting is not allowed')
      continue
    }
    if (!e.startsWith(COMPACTABLE_PREFIX)) continue
    const tag = crdtTagOf(e)
    if (tag === null) throw forbidden('Changes to docs and designs require an up-to-date app version (artifact permissions in this project)')
    if (restricted.has(tag)) throw forbidden('You only have read or comment access to this artifact')
  }
}

export function registerRightsRoutes(app: FastifyInstance, rc: RouteContext): void {
  const { store, hub } = rc
  const auth = { preHandler: rc.requireAuth }

  app.get<{ Params: { id: string } }>('/v1/objects/:id/rights', auth, async (req) => {
    const accountId = rc.ctx(req).accountId
    const { o, m } = await rc.objectFor(id(req.params.id, 'object ID'), accountId)
    const rows = await store.listObjectRights(o.id)
    // Whoever does not manage only sees what concerns them (no account identifiers of other members)
    const visible = exempt(m.role) ? rows : rows.filter((r) => r.account_id === accountId || r.account_id === ARTIFACT_ALL)
    return visible.map(wire)
  })

  app.put<{ Params: { id: string } }>('/v1/objects/:id/rights', auth, async (req) => {
    const accountId = rc.ctx(req).accountId
    const { o, m } = await rc.objectFor(id(req.params.id, 'object ID'), accountId)
    if (!exempt(m.role)) throw forbidden('Only owner and admin set permissions on individual artifacts')
    if (m.kind === 'private') throw forbidden('Private spaces have no other members')
    const b = bodyOf(req)
    if (!isArtifactTag(b.tag)) throw invalid('Invalid artifact tag')
    const tag = b.tag
    const target = typeof b.account === 'string' && (b.account === ARTIFACT_ALL || ACCOUNT.test(b.account)) ? b.account : null
    if (!target) throw invalid('Invalid account ID')
    const role = b.role === null ? null : oneOf(b.role, ARTIFACT_ROLES, 'role')
    const members = await store.listMembers(o.space_id)
    if (target !== ARTIFACT_ALL) {
      const t = members.find((x) => x.account_id === target)
      if (!t) throw notFound('Not a member of this space')
      if (role !== null && exempt(await rc.effectiveRole(m, t.role, t.account_id))) throw forbidden('owner and admin cannot be restricted on individual artifacts')
    }
    if (role !== null && (await store.listObjectRights(o.id)).length >= MAX_RIGHTS) throw invalid('Too many restrictions on this project')
    await store.setObjectRight(o.id, tag, target, role)
    hub.push(members.map((x) => x.account_id), { type: 'spaces', reason: 'rights' })
    const rows = await store.listObjectRights(o.id)
    return rows.map(wire)
  })
}
