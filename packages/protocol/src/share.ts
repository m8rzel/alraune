// Sharing (phase 2): signed grants of space keys and sealed link snapshots.
// Only building blocks from sodium.ts/envelope.ts/keys.ts – no crypto of our own. Contract: wire-share.ts.
import { newKey, open, openJson, seal, sealJson, signBytes, verifyBytes } from './envelope'
import { identityId, type Identity } from './keys'
import { b64, fromUtf8, sodium, unb64, utf8, wipe } from './sodium'
import type { PublicIdentityWire, SpaceRole } from './wire'
import type { LinkSnapshot, MemberGrant, RecoveryEndorsement } from './wire-share'

const ROLES: SpaceRole[] = ['owner', 'admin', 'editor', 'commenter', 'guest', 'viewer']

/**
 * Bytes the granter signs over:
 * "alraune-grant-v1\n" + space + "\n" + account + "\n" + role + "\n" + keyVersion + "\n" + base64url(BLAKE2b-256(sealedKey))
 */
export async function grantBytes(space: string, account: string, role: SpaceRole, keyVersion: number, sealedKey: string): Promise<Uint8Array> {
  const s = await sodium()
  const digest = b64(s.crypto_generichash(32, utf8(sealedKey), null))
  return utf8(['alraune-grant-v1', space, account, role, String(keyVersion), digest].join('\n'))
}

/** Issue a grant for a member; sealedKey = sealForPerson(member's boxPublic, space key) */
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
 * Checks form and signature of a grant for exactly this space. Whether the granter may hand out keys there
 * is decided by the caller (server: signed-in account, app: known identity of an owner/admin).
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

// ---------- Recovery access of an organization ----------

/** Bytes over which the owner signs the recovery identity: "alraune-org-recovery-v1\n" + org + "\n" + id + "\n" + boxPublic + "\n" + signPublic */
export function recoveryEndorsementBytes(org: string, identity: PublicIdentityWire): Uint8Array {
  return utf8(['alraune-org-recovery-v1', org, identity.id, identity.boxPublic, identity.signPublic].join('\n'))
}

/** Owner confirms with their identity key: this recovery identity belongs to exactly this organization */
export async function endorseRecovery(owner: Identity, org: string, identity: PublicIdentityWire): Promise<RecoveryEndorsement> {
  return {
    by: await identityId(owner.signPublic),
    bySign: b64(owner.signPublic),
    sig: await signBytes(owner.signSecret, recoveryEndorsementBytes(org, identity)),
  }
}

/** Check form and signature. Whether the signer is trustworthy is decided by the caller. */
export async function verifyRecoveryEndorsement(e: RecoveryEndorsement | null | undefined, org: string, identity: PublicIdentityWire): Promise<boolean> {
  try {
    if (!e || typeof e !== 'object') return false
    for (const k of ['by', 'bySign', 'sig'] as const) if (typeof e[k] !== 'string' || e[k].length === 0) return false
    const signPublic = unb64(e.bySign)
    if (signPublic.length !== 32) return false
    if ((await identityId(signPublic)) !== e.by) return false
    if ((await identityId(unb64(identity.signPublic))) !== identity.id) return false
    return await verifyBytes(signPublic, recoveryEndorsementBytes(org, identity), e.sig)
  } catch {
    return false
  }
}

/**
 * Proof "I have the recovery words": signed with the key of the recovery identity, bound to organization,
 * requesting account and time (ms). Bytes: "alraune-org-recovery-claim-v1\n" + org + "\n" + account + "\n" + at
 */
export function recoveryClaimBytes(org: string, account: string, at: number): Uint8Array {
  return utf8(['alraune-org-recovery-claim-v1', org, account, String(at)].join('\n'))
}

export async function signRecoveryClaim(recovery: Identity, org: string, account: string, at: number): Promise<string> {
  return signBytes(recovery.signSecret, recoveryClaimBytes(org, account, at))
}

export async function verifyRecoveryClaim(signPublic: string, org: string, account: string, at: number, sig: string): Promise<boolean> {
  try {
    if (!Number.isSafeInteger(at) || typeof sig !== 'string') return false
    const pk = unb64(signPublic)
    return pk.length === 32 && (await verifyBytes(pk, recoveryClaimBytes(org, account, at), sig))
  } catch {
    return false
  }
}

// ---------- Links ----------

const linkAad = (id: string): string => `link/${id}`

/** New link key (32 bytes) as base64url – belongs only in the fragment of the address, never to the server */
export async function linkKey(): Promise<string> {
  return b64(await newKey())
}

function linkKeyBytes(key: string): Uint8Array {
  const k = unb64(key)
  if (k.length !== 32) throw new Error('Link-Schlüssel hat die falsche Länge')
  return k
}

/** Seal a snapshot (AAD `link/<id>`) */
export async function sealLink(key: string, id: string, snapshot: LinkSnapshot): Promise<string> {
  return sealJson(linkKeyBytes(key), snapshot, linkAad(id))
}

/**
 * Open a snapshot and roughly check its form (it comes from outside). Links without a password ("a1.") as before;
 * password links ("p1.") additionally need the password, otherwise LinkPasswordError('required'|'wrong').
 */
export async function openLink(key: string, id: string, body: string, password?: string): Promise<LinkSnapshot> {
  if (!isPasswordLink(body)) return checkSnapshot(await openJson<LinkSnapshot>(linkKeyBytes(key), body, linkAad(id)))
  const f = linkKeyBytes(key)
  const h = parseHeader(body)
  if (!password) throw new LinkPasswordError('required')
  // Outer F: without the address no password attempt can be checked (not even by the server with the body)
  const inner = await open(f, h.key, `link/${id}/key`)
  const p = await passwordKey(password, unb64(h.salt), h.ops, h.mem)
  let c: Uint8Array
  try {
    c = await open(p, fromUtf8(inner), `link/${id}/pw`)
  } catch {
    throw new LinkPasswordError('wrong')
  } finally {
    wipe(p)
  }
  try {
    return checkSnapshot(await openJson<LinkSnapshot>(c, h.data, linkAad(id)))
  } finally {
    wipe(c)
  }
}

/** Full link address: https://<server>/l/<id>#<key> */
export function linkUrl(server: string, id: string, key: string): string {
  return `${server.replace(/\/+$/, '')}/l/${encodeURIComponent(id)}#${key}`
}

// ---------- Links with a password ----------
// Format "p1." + base64url(JSON LinkPasswordHeader). The content lies under a random content key C
// (data = seal(C, snapshot, AAD `link/<id>`)). C is sealed twice: inside with the password key
// P = Argon2id(password, salt) (AAD `link/<id>/pw`), outside with the fragment key F (AAD `link/<id>/key`).
// Whoever has only the fragment cannot get at C; neither can whoever has only the password. Because F is outside, the
// server (it knows the body, not F) cannot brute-force passwords offline.

export const LINK_PASSWORD_PREFIX = 'p1.'
/** Upper bounds for parameters from a foreign body (protects the web view from deliberately expensive values) */
const PW_MAX_OPS = 10
const PW_MAX_MEM = 256 * 1024 * 1024

export interface LinkPasswordHeader {
  v: 1
  alg: 'argon2id13'
  salt: string
  ops: number
  mem: number
  /** C, sealed inside with P, outside with F */
  key: string
  data: string
}

/** Error when opening a password link: 'required' = password missing, 'wrong' = password wrong */
export class LinkPasswordError extends Error {
  constructor(readonly reason: 'required' | 'wrong') {
    super(reason === 'required' ? 'Dieser Link ist mit einem Passwort geschützt' : 'Das Passwort ist falsch')
    this.name = 'LinkPasswordError'
  }
}

export const isPasswordLink = (body: string): boolean => body.startsWith(LINK_PASSWORD_PREFIX)

function parseHeader(body: string): LinkPasswordHeader {
  let h: LinkPasswordHeader
  try {
    h = JSON.parse(fromUtf8(unb64(body.slice(LINK_PASSWORD_PREFIX.length)))) as LinkPasswordHeader
  } catch {
    throw new Error('Unbekanntes Format des Links')
  }
  if (!h || h.v !== 1 || h.alg !== 'argon2id13' || typeof h.salt !== 'string' || typeof h.key !== 'string' || typeof h.data !== 'string')
    throw new Error('Unbekanntes Format des Links')
  if (!Number.isSafeInteger(h.ops) || h.ops < 1 || h.ops > PW_MAX_OPS || !Number.isSafeInteger(h.mem) || h.mem < 8192 || h.mem > PW_MAX_MEM)
    throw new Error('Unzulässige Parameter im Link')
  return h
}

async function passwordKey(password: string, salt: Uint8Array, ops: number, mem: number): Promise<Uint8Array> {
  const s = await sodium()
  if (salt.length !== s.crypto_pwhash_SALTBYTES) throw new Error('Salt hat die falsche Länge')
  return s.crypto_pwhash(32, utf8(password.normalize('NFC')), salt, ops, mem, s.crypto_pwhash_ALG_ARGON2ID13)
}

/**
 * Seal a snapshot with a password. Returns the body and the content key C (base64url) –
 * C stays in the device's vault so that "Update" works without entering the password again (resealPasswordLink).
 */
export async function sealLinkWithPassword(
  key: string,
  id: string,
  snapshot: LinkSnapshot,
  password: string,
): Promise<{ body: string; contentKey: string }> {
  if (!password) throw new Error('Passwort fehlt')
  const s = await sodium()
  const f = linkKeyBytes(key)
  const c = await newKey()
  const salt = s.randombytes_buf(s.crypto_pwhash_SALTBYTES)
  const ops = s.crypto_pwhash_OPSLIMIT_INTERACTIVE
  const mem = s.crypto_pwhash_MEMLIMIT_INTERACTIVE
  const p = await passwordKey(password, salt, ops, mem)
  const inner = await seal(p, c, `link/${id}/pw`)
  const header: LinkPasswordHeader = {
    v: 1,
    alg: 'argon2id13',
    salt: b64(salt),
    ops,
    mem,
    key: await seal(f, utf8(inner), `link/${id}/key`),
    data: await sealJson(c, snapshot, linkAad(id)),
  }
  wipe(p)
  const contentKey = b64(c)
  wipe(c)
  return { body: LINK_PASSWORD_PREFIX + b64(utf8(JSON.stringify(header))), contentKey }
}

/** Put a new snapshot into an existing password link (salt, parameters and sealed C stay) */
export async function resealPasswordLink(previousBody: string, contentKey: string, id: string, snapshot: LinkSnapshot): Promise<string> {
  const h = parseHeader(previousBody)
  const header: LinkPasswordHeader = { ...h, data: await sealJson(linkKeyBytes(contentKey), snapshot, linkAad(id)) }
  return LINK_PASSWORD_PREFIX + b64(utf8(JSON.stringify(header)))
}

function checkSnapshot(snap: LinkSnapshot): LinkSnapshot {
  if (!snap || snap.v !== 1 || typeof snap.title !== 'string' || !Array.isArray(snap.threads)) throw new Error('Unbekanntes Format der Momentaufnahme')
  if (snap.copy !== undefined && snap.copy !== true) throw new Error('Unbekanntes Format der Momentaufnahme')
  for (const t of snap.threads) {
    if (!t || typeof t.title !== 'string' || !Array.isArray(t.messages)) throw new Error('Unbekanntes Format der Momentaufnahme')
    for (const m of t.messages)
      if (!m || typeof m.text !== 'string' || typeof m.at !== 'string' || (m.role !== 'user' && m.role !== 'assistant')) throw new Error('Unbekanntes Format der Momentaufnahme')
  }
  const bad = (): never => {
    throw new Error('Unbekanntes Format der Momentaufnahme')
  }
  const str = (v: unknown): boolean => typeof v === 'string'
  const num = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v)
  // Files: path without ".." and without leading "/", MIME type and base64 content as text
  const filesOk = (f: unknown): boolean =>
    f === undefined ||
    (!!f &&
      typeof f === 'object' &&
      !Array.isArray(f) &&
      Object.entries(f as Record<string, unknown>).every(([k, v]) => {
        const e = v as { t?: unknown; d?: unknown } | null
        return k !== '' && !k.startsWith('/') && !k.split('/').includes('..') && !!e && str(e.t) && str(e.d)
      }))
  // Older apps and web views do not know 'artifact': there it ends here with 'Unbekanntes Format' instead of empty
  if (snap.scope !== undefined && !['project', 'thread', 'doc', 'design', 'artifact'].includes(snap.scope)) bad()
  if (snap.artifact !== undefined || snap.scope === 'artifact') {
    const a = snap.artifact
    if (!a || snap.scope !== 'artifact' || !str(a.id) || !str(a.title) || !['html', 'markdown', 'pdf', 'image', 'text'].includes(a.type)) bad()
    const opt = (v: unknown): boolean => v === undefined || str(v)
    if (!opt(a!.html) || !opt(a!.text) || !opt(a!.data) || !opt(a!.mime) || !opt(a!.fileName) || !opt(a!.renderedAt)) bad()
    if (a!.source !== undefined && !['page', 'rendered', 'source'].includes(a!.source)) bad()
    if (a!.imagesOmitted !== undefined && !num(a!.imagesOmitted)) bad()
    if (a!.type === 'html' && !str(a!.html)) bad()
    if ((a!.type === 'markdown' || a!.type === 'text') && !str(a!.text)) bad()
    if ((a!.type === 'pdf' || a!.type === 'image') && (!str(a!.data) || !str(a!.mime))) bad()
    // only image types or PDF: the web view builds data: and blob: addresses from them
    if (a!.type === 'image' && !/^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(a!.mime!)) bad()
    if (a!.type === 'pdf' && a!.mime !== 'application/pdf') bad()
    if (!opt(a!.path) || (a!.filesOmitted !== undefined && !num(a!.filesOmitted)) || !filesOk(a!.files)) bad()
  }
  if (snap.docs !== undefined) {
    if (!Array.isArray(snap.docs)) bad()
    for (const d of snap.docs) if (!d || !str(d.id) || !str(d.title) || !str(d.markdown) || !str(d.updatedAt)) bad()
  }
  if (snap.designs !== undefined) {
    if (!Array.isArray(snap.designs)) bad()
    for (const d of snap.designs) {
      if (!d || !str(d.id) || !str(d.title) || !Array.isArray(d.boards)) bad()
      if (d.mode !== undefined && d.mode !== 'slides' && d.mode !== 'canvas' && d.mode !== 'whiteboard') bad()
      if ((d.notes !== undefined && !Array.isArray(d.notes)) || (d.whiteboard !== undefined && !str(d.whiteboard))) bad()
      if (d.imagesOmitted !== undefined && !num(d.imagesOmitted)) bad()
      if ((d.filesOmitted !== undefined && !num(d.filesOmitted)) || !filesOk(d.files)) bad()
      for (const b of d.boards)
        if (!b || !str(b.id) || !str(b.name) || !str(b.html) || !num(b.width) || !num(b.height) || (b.group !== null && !str(b.group)) || (b.path !== undefined && !str(b.path)) || (b.fill !== undefined && b.fill !== true) || (b.interactive !== undefined && b.interactive !== true)) bad()
    }
  }
  return snap
}
