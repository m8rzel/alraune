// Teilen (Phase 2): signierte Freigaben von Bereichs-Schlüsseln und verschlossene Link-Momentaufnahmen.
// Nur Bausteine aus sodium.ts/envelope.ts/keys.ts – keine eigene Krypto. Vertrag: wire-share.ts.
import { newKey, openJson, sealJson, signBytes, verifyBytes } from './envelope'
import { identityId, type Identity } from './keys'
import { b64, sodium, unb64, utf8 } from './sodium'
import type { SpaceRole } from './wire'
import type { LinkSnapshot, MemberGrant } from './wire-share'

const ROLES: SpaceRole[] = ['owner', 'admin', 'editor', 'commenter', 'viewer']

/**
 * Bytes, über die der Gewährende signiert:
 * "alraune-grant-v1\n" + space + "\n" + account + "\n" + role + "\n" + keyVersion + "\n" + base64url(BLAKE2b-256(sealedKey))
 */
export async function grantBytes(space: string, account: string, role: SpaceRole, keyVersion: number, sealedKey: string): Promise<Uint8Array> {
  const s = await sodium()
  const digest = b64(s.crypto_generichash(32, utf8(sealedKey), null))
  return utf8(['alraune-grant-v1', space, account, role, String(keyVersion), digest].join('\n'))
}

/** Freigabe für ein Mitglied ausstellen; sealedKey = sealForPerson(boxPublic des Mitglieds, Bereichs-Schlüssel) */
export async function signGrant(
  identity: Identity,
  g: { space: string; account: string; role: SpaceRole; keyVersion: number; sealedKey: string },
): Promise<MemberGrant> {
  const bytes = await grantBytes(g.space, g.account, g.role, g.keyVersion, g.sealedKey)
  return {
    account: g.account,
    role: g.role,
    keyVersion: g.keyVersion,
    sealedKey: g.sealedKey,
    grantedBy: await identityId(identity.signPublic),
    grantedBySign: b64(identity.signPublic),
    sig: await signBytes(identity.signSecret, bytes),
  }
}

/**
 * Prüft Form und Signatur einer Freigabe für genau diesen Bereich. Ob der Gewährende dort Schlüssel vergeben darf,
 * entscheidet der Aufrufer (Server: angemeldetes Konto, App: bekannte Identität eines owner/admin).
 */
export async function verifyGrant(g: MemberGrant, space: string): Promise<boolean> {
  try {
    if (!g || typeof g !== 'object') return false
    for (const k of ['account', 'sealedKey', 'grantedBy', 'grantedBySign', 'sig'] as const) if (typeof g[k] !== 'string' || g[k].length === 0) return false
    if (!ROLES.includes(g.role) || !Number.isSafeInteger(g.keyVersion) || g.keyVersion < 1) return false
    const signPublic = unb64(g.grantedBySign)
    if (signPublic.length !== 32) return false
    if ((await identityId(signPublic)) !== g.grantedBy) return false
    return await verifyBytes(signPublic, await grantBytes(space, g.account, g.role, g.keyVersion, g.sealedKey), g.sig)
  } catch {
    return false
  }
}

// ---------- Links ----------

const linkAad = (id: string): string => `link/${id}`

/** Neuer Link-Schlüssel (32 Byte) als base64url – gehört nur ins Fragment der Adresse, nie zum Server */
export async function linkKey(): Promise<string> {
  return b64(await newKey())
}

function linkKeyBytes(key: string): Uint8Array {
  const k = unb64(key)
  if (k.length !== 32) throw new Error('Link-Schlüssel hat die falsche Länge')
  return k
}

/** Momentaufnahme verschließen (AAD `link/<id>`) */
export async function sealLink(key: string, id: string, snapshot: LinkSnapshot): Promise<string> {
  return sealJson(linkKeyBytes(key), snapshot, linkAad(id))
}

/** Momentaufnahme öffnen und grob auf Form prüfen (sie kommt von außen) */
export async function openLink(key: string, id: string, body: string): Promise<LinkSnapshot> {
  const snap = await openJson<LinkSnapshot>(linkKeyBytes(key), body, linkAad(id))
  if (!snap || snap.v !== 1 || typeof snap.title !== 'string' || !Array.isArray(snap.threads)) throw new Error('Unbekanntes Format der Momentaufnahme')
  for (const t of snap.threads) {
    if (!t || typeof t.title !== 'string' || !Array.isArray(t.messages)) throw new Error('Unbekanntes Format der Momentaufnahme')
    for (const m of t.messages) if (!m || typeof m.text !== 'string' || (m.role !== 'user' && m.role !== 'assistant')) throw new Error('Unbekanntes Format der Momentaufnahme')
  }
  return snap
}

/** Vollständige Link-Adresse: https://<server>/l/<id>#<schlüssel> */
export function linkUrl(server: string, id: string, key: string): string {
  return `${server.replace(/\/+$/, '')}/l/${encodeURIComponent(id)}#${key}`
}
