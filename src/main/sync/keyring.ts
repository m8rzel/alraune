// Keyring for shared spaces (phase 2–4): space keys per version, content keys per version,
// verification of grants (MemberGrant) and rotation. Pure logic without network – the engine and the services call it.
import {
  b64, fromUtf8, newKey, open, openForPerson, ROLE_RANK, seal, sealForPerson, signGrant, unb64, utf8, verifyGrant,
  type Identity, type MemberGrant, type SpaceRole, type SpaceRotation
} from '@protocol'
import { t } from '@shared/i18n'

/**
 * Content key in the envelope `<object>/key`. Without predecessor: the raw 32 bytes (like phase 1). After a
 * key change the new key carries the earlier versions along, so that members (including ones added later)
 * can read the older history; whoever was removed cannot get at the envelope without a new space key.
 */
export interface ContentKeyBundle { key: Uint8Array; prev: Record<number, Uint8Array> }

export function encodeContentKey(b: ContentKeyBundle): Uint8Array {
  const versions = Object.keys(b.prev)
  if (!versions.length) return b.key
  const prev: Record<string, string> = {}
  for (const v of versions) prev[v] = b64(b.prev[Number(v)])
  return utf8(JSON.stringify({ v: 1, k: b64(b.key), prev }))
}

export function decodeContentKey(raw: Uint8Array): ContentKeyBundle {
  if (raw.length === 32) return { key: raw, prev: {} }
  const o = JSON.parse(fromUtf8(raw)) as { v: number; k: string; prev?: Record<string, string> }
  if (o.v !== 1) throw new Error(t('Unknown key format'))
  const key = unb64(o.k)
  if (key.length !== 32) throw new Error(t('Key has the wrong length'))
  const prev: Record<number, Uint8Array> = {}
  for (const [v, k] of Object.entries(o.prev ?? {})) {
    const n = Number(v)
    const kk = unb64(k)
    if (Number.isInteger(n) && n > 0 && kk.length === 32) prev[n] = kk
  }
  return { key, prev }
}

export async function wrapContentKey(spaceKey: Uint8Array, objectId: string, b: ContentKeyBundle): Promise<string> {
  return seal(spaceKey, encodeContentKey(b), `${objectId}/key`)
}

export async function unwrapContentKey(spaceKey: Uint8Array, objectId: string, wrapped: string): Promise<ContentKeyBundle> {
  return decodeContentKey(await open(spaceKey, wrapped, `${objectId}/key`))
}

/** Who may issue a grant in order to count as "known" */
export interface GrantTrust {
  /** own person identifier */
  self: string
  /** people confirmed on the device: identifier → signPublic */
  verified: Map<string, string>
  /**
   * Issuers pinned on this device for the space (signPublic). null = none yet: the first validly
   * signed grant is accepted and its issuer pinned (like the first SSH contact). After that the
   * device only accepts new versions from pinned or confirmed issuers – a server list never counts.
   */
  pinned: Set<string> | null
}

/**
 * Verify a grant for this account and open the space key. null = do not accept.
 * Accepted only if: signature valid, for exactly this account, space and this version, sealedKey identical
 * to the delivered one, and the issuer is oneself, a confirmed person or pinned for this space.
 */
export async function acceptGrant(
  me: Identity, account: string, space: { id: string; keyVersion: number; sealedKey: string }, grant: MemberGrant | null, trust: GrantTrust
): Promise<Uint8Array | null> {
  if (!grant) return null
  if (grant.account !== account || grant.keyVersion !== space.keyVersion || grant.sealedKey !== space.sealedKey) return null
  if (!(await verifyGrant(grant, space.id))) return null
  const known =
    grant.grantedBy === trust.self ||
    trust.verified.get(grant.grantedBy) === grant.grantedBySign ||
    trust.pinned === null ||
    trust.pinned.has(grant.grantedBySign)
  if (!known) return null
  try {
    const key = await openForPerson(me, grant.sealedKey)
    return key.length === 32 ? key : null
  } catch {
    return null
  }
}

export interface RotationMember { account: string; role: SpaceRole; boxPublic: string }

/**
 * Prepare a key change: new space key (version + 1), one signed grant per remaining member,
 * per object a new content key that carries the previous versions along.
 */
export async function buildRotation(
  me: Identity, spaceId: string, currentVersion: number, members: RotationMember[], objects: { id: string; keys: Record<number, Uint8Array> }[]
): Promise<{ rotation: SpaceRotation; spaceKey: Uint8Array; contentKeys: Map<string, Uint8Array> }> {
  const keyVersion = currentVersion + 1
  const spaceKey = await newKey()
  const grants: MemberGrant[] = []
  for (const m of members) {
    const sealedKey = await sealForPerson(unb64(m.boxPublic), spaceKey)
    grants.push(await signGrant(me, { space: spaceId, account: m.account, role: m.role, keyVersion, sealedKey }))
  }
  const contentKeys = new Map<string, Uint8Array>()
  const objs: { id: string; wrappedKey: string }[] = []
  for (const o of objects) {
    const key = await newKey()
    contentKeys.set(o.id, key)
    objs.push({ id: o.id, wrappedKey: await wrapContentKey(spaceKey, o.id, { key, prev: o.keys }) })
  }
  return { rotation: { keyVersion, members: grants, objects: objs }, spaceKey, contentKeys }
}

/** Does the role write into the sync? viewer/commenter only read */
export const canWrite = (role: SpaceRole | null | undefined): boolean => !!role && ROLE_RANK[role] >= ROLE_RANK.editor
export const canManage = (role: SpaceRole | null | undefined): boolean => !!role && ROLE_RANK[role] >= ROLE_RANK.admin
