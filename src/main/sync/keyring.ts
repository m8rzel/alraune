// Schlüssel-Bund für geteilte Bereiche (Phase 2–4): Bereichs-Schlüssel je Version, Inhalts-Schlüssel je Version,
// Prüfung der Freigaben (MemberGrant) und Rotation. Reine Logik ohne Netz – die Engine und die Dienste rufen sie auf.
import {
  b64, fromUtf8, newKey, open, openForPerson, ROLE_RANK, seal, sealForPerson, signGrant, unb64, utf8, verifyGrant,
  type Identity, type MemberGrant, type SpaceRole, type SpaceRotation
} from '@protocol'
import { t } from '@shared/i18n'

/**
 * Inhalts-Schlüssel in der Hülle `<objekt>/key`. Ohne Vorgänger: die rohen 32 Byte (wie Phase 1). Nach einem
 * Schlüsselwechsel trägt der neue Schlüssel die früheren Versionen mit, damit Mitglieder (auch später aufgenommene)
 * die ältere Geschichte lesen können; wer entfernt wurde, kommt ohne neuen Bereichs-Schlüssel nicht an die Hülle.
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

/** Wer eine Freigabe ausstellen darf, um als „bekannt“ zu gelten */
export interface GrantTrust {
  /** eigene Personen-Kennung */
  self: string
  /** am Gerät bestätigte Personen: Kennung → signPublic */
  verified: Map<string, string>
  /**
   * Auf diesem Gerät für den Bereich festgehaltene Aussteller (signPublic). null = noch keiner: die erste gültig
   * signierte Freigabe wird angenommen und ihr Aussteller festgehalten (wie beim ersten SSH-Kontakt). Danach nimmt das
   * Gerät neue Versionen nur noch von festgehaltenen oder bestätigten Ausstellern an – eine Serverliste zählt nie.
   */
  pinned: Set<string> | null
}

/**
 * Freigabe für dieses Konto prüfen und den Bereichs-Schlüssel öffnen. null = nicht annehmen.
 * Angenommen wird nur, wenn: Signatur gültig, für genau dieses Konto, Bereich und diese Version, sealedKey identisch
 * mit dem gelieferten, und der Aussteller ist man selbst, eine bestätigte Person oder für diesen Bereich festgehalten.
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
 * Schlüsselwechsel vorbereiten: neuer Bereichs-Schlüssel (Version + 1), je verbleibendem Mitglied eine signierte
 * Freigabe, je Objekt ein neuer Inhalts-Schlüssel, der die bisherigen Versionen mitträgt.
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

/** Schreibt die Rolle in den Abgleich? viewer/commenter lesen nur */
export const canWrite = (role: SpaceRole | null | undefined): boolean => !!role && ROLE_RANK[role] >= ROLE_RANK.editor
export const canManage = (role: SpaceRole | null | undefined): boolean => !!role && ROLE_RANK[role] >= ROLE_RANK.admin
