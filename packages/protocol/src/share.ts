// Teilen (Phase 2): signierte Freigaben von Bereichs-Schlüsseln und verschlossene Link-Momentaufnahmen.
// Nur Bausteine aus sodium.ts/envelope.ts/keys.ts – keine eigene Krypto. Vertrag: wire-share.ts.
import { newKey, open, openJson, seal, sealJson, signBytes, verifyBytes } from './envelope'
import { identityId, type Identity } from './keys'
import { b64, fromUtf8, sodium, unb64, utf8, wipe } from './sodium'
import type { PublicIdentityWire, SpaceRole } from './wire'
import type { LinkSnapshot, MemberGrant, RecoveryEndorsement } from './wire-share'

const ROLES: SpaceRole[] = ['owner', 'admin', 'editor', 'commenter', 'guest', 'viewer']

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

// ---------- Notfall-Zugang einer Organisation ----------

/** Bytes, über die der Besitzer die Notfall-Identität signiert: "alraune-org-recovery-v1\n" + org + "\n" + id + "\n" + boxPublic + "\n" + signPublic */
export function recoveryEndorsementBytes(org: string, identity: PublicIdentityWire): Uint8Array {
  return utf8(['alraune-org-recovery-v1', org, identity.id, identity.boxPublic, identity.signPublic].join('\n'))
}

/** Besitzer bestätigt mit seinem Identitäts-Schlüssel: Diese Notfall-Identität gehört zu genau dieser Organisation */
export async function endorseRecovery(owner: Identity, org: string, identity: PublicIdentityWire): Promise<RecoveryEndorsement> {
  return {
    by: await identityId(owner.signPublic),
    bySign: b64(owner.signPublic),
    sig: await signBytes(owner.signSecret, recoveryEndorsementBytes(org, identity)),
  }
}

/** Form und Signatur prüfen. Ob der Unterzeichner vertrauenswürdig ist, entscheidet der Aufrufer. */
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
 * Nachweis „ich habe die Notfall-Wörter“: signiert mit dem Schlüssel der Notfall-Identität, gebunden an Organisation,
 * anfragendes Konto und Zeitpunkt (ms). Bytes: "alraune-org-recovery-claim-v1\n" + org + "\n" + account + "\n" + at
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

/**
 * Momentaufnahme öffnen und grob auf Form prüfen (sie kommt von außen). Links ohne Passwort („a1.“) wie bisher;
 * Passwort-Links („p1.“) brauchen zusätzlich das Passwort, sonst LinkPasswordError('required'|'wrong').
 */
export async function openLink(key: string, id: string, body: string, password?: string): Promise<LinkSnapshot> {
  if (!isPasswordLink(body)) return checkSnapshot(await openJson<LinkSnapshot>(linkKeyBytes(key), body, linkAad(id)))
  const f = linkKeyBytes(key)
  const h = parseHeader(body)
  if (!password) throw new LinkPasswordError('required')
  // Außen F: ohne die Adresse lässt sich kein Passwort-Versuch prüfen (auch nicht vom Server mit dem Rumpf)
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

/** Vollständige Link-Adresse: https://<server>/l/<id>#<schlüssel> */
export function linkUrl(server: string, id: string, key: string): string {
  return `${server.replace(/\/+$/, '')}/l/${encodeURIComponent(id)}#${key}`
}

// ---------- Links mit Passwort ----------
// Format "p1." + base64url(JSON LinkPasswordHeader). Der Inhalt liegt unter einem zufälligen Inhalts-Schlüssel C
// (data = seal(C, Momentaufnahme, AAD `link/<id>`)). C ist doppelt verschlossen: innen mit dem Passwort-Schlüssel
// P = Argon2id(Passwort, salt) (AAD `link/<id>/pw`), außen mit dem Fragment-Schlüssel F (AAD `link/<id>/key`).
// Wer nur das Fragment hat, kommt nicht an C; wer nur das Passwort hat, ebenso nicht. Weil F außen liegt, kann der
// Server (er kennt den Rumpf, nicht F) Passwörter nicht offline durchprobieren.

export const LINK_PASSWORD_PREFIX = 'p1.'
/** Obergrenzen für Parameter aus einem fremden Rumpf (schützt die Web-Ansicht vor absichtlich teuren Werten) */
const PW_MAX_OPS = 10
const PW_MAX_MEM = 256 * 1024 * 1024

export interface LinkPasswordHeader {
  v: 1
  alg: 'argon2id13'
  salt: string
  ops: number
  mem: number
  /** C, innen mit P, außen mit F verschlossen */
  key: string
  data: string
}

/** Fehler beim Öffnen eines Passwort-Links: 'required' = Passwort fehlt, 'wrong' = Passwort falsch */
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
 * Momentaufnahme mit Passwort verschließen. Liefert den Rumpf und den Inhalts-Schlüssel C (base64url) –
 * C bleibt im Tresor des Geräts, damit „Aktualisieren“ ohne erneute Passwort-Eingabe geht (resealPasswordLink).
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

/** Neue Momentaufnahme in einen bestehenden Passwort-Link legen (Salt, Parameter und verschlossenes C bleiben) */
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
  // Dateien: Pfad ohne „..“ und ohne führenden „/“, MIME-Typ und base64-Inhalt als Text
  const filesOk = (f: unknown): boolean =>
    f === undefined ||
    (!!f &&
      typeof f === 'object' &&
      !Array.isArray(f) &&
      Object.entries(f as Record<string, unknown>).every(([k, v]) => {
        const e = v as { t?: unknown; d?: unknown } | null
        return k !== '' && !k.startsWith('/') && !k.split('/').includes('..') && !!e && str(e.t) && str(e.d)
      }))
  // 'artifact' kennen ältere Apps und Web-Ansichten nicht: dort endet es hier mit „Unbekanntes Format“ statt leer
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
    // nur Bildtypen bzw. PDF: die Web-Ansicht baut daraus data:- und blob:-Adressen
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
        if (!b || !str(b.id) || !str(b.name) || !str(b.html) || !num(b.width) || !num(b.height) || (b.group !== null && !str(b.group)) || (b.path !== undefined && !str(b.path))) bad()
    }
  }
  return snap
}
