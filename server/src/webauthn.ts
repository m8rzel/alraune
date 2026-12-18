// Passkeys (WebAuthn Level 2) ohne Bibliothek: nur was der Server für „attestation: none“ braucht – CBOR lesen,
// Authenticator-Daten zerlegen, COSE-Schlüssel in SPKI umwandeln, Signaturen mit node:crypto prüfen.
// Bewusst ohne Attestierung (kein Hersteller-Nachweis): wir wollen nur wissen, dass derselbe Schlüssel wiederkommt.
import { createHash, createPublicKey, verify as cryptoVerify, type KeyObject } from 'node:crypto'

export class WebAuthnError extends Error {}
const fail = (msg: string): never => {
  throw new WebAuthnError(msg)
}

// ---------- CBOR (RFC 8949, nur definite Längen; reicht für attestationObject und COSE-Schlüssel) ----------
type Cbor = number | bigint | string | Uint8Array | boolean | null | undefined | Cbor[] | Map<Cbor, Cbor>
const MAX_DEPTH = 8

export function decodeCbor(buf: Uint8Array, offset = 0): { value: Cbor; end: number } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let pos = offset
  const need = (k: number): void => {
    if (pos + k > buf.length) fail('CBOR: unerwartetes Ende')
  }
  const readLen = (info: number): number => {
    if (info < 24) return info
    if (info === 24) {
      need(1)
      return buf[pos++]
    }
    if (info === 25) {
      need(2)
      pos += 2
      return view.getUint16(pos - 2)
    }
    if (info === 26) {
      need(4)
      pos += 4
      return view.getUint32(pos - 4)
    }
    if (info === 27) {
      need(8)
      const v = view.getBigUint64(pos)
      pos += 8
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail('CBOR: Zahl zu groß')
      return Number(v)
    }
    return fail('CBOR: unbestimmte Längen werden nicht unterstützt')
  }
  const item = (depth: number): Cbor => {
    if (depth > MAX_DEPTH) fail('CBOR: zu tief verschachtelt')
    need(1)
    const b = buf[pos++]
    const major = b >> 5
    const info = b & 31
    switch (major) {
      case 0:
        return readLen(info)
      case 1:
        return -1 - readLen(info)
      case 2: {
        const len = readLen(info)
        need(len)
        pos += len
        return buf.subarray(pos - len, pos)
      }
      case 3: {
        const len = readLen(info)
        need(len)
        pos += len
        return new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(pos - len, pos))
      }
      case 4: {
        const len = readLen(info)
        if (len > 1024) fail('CBOR: Liste zu lang')
        const out: Cbor[] = []
        for (let i = 0; i < len; i++) out.push(item(depth + 1))
        return out
      }
      case 5: {
        const len = readLen(info)
        if (len > 1024) fail('CBOR: Tabelle zu lang')
        const out = new Map<Cbor, Cbor>()
        for (let i = 0; i < len; i++) {
          const k = item(depth + 1)
          out.set(k, item(depth + 1))
        }
        return out
      }
      case 7:
        if (info === 20) return false
        if (info === 21) return true
        if (info === 22) return null
        if (info === 23) return undefined
        return fail('CBOR: Gleitkommazahlen werden nicht unterstützt')
      default:
        return fail('CBOR: Tags werden nicht unterstützt')
    }
  }
  const value = item(0)
  return { value, end: pos }
}

// ---------- base64url ----------
export const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')
export function unb64u(s: unknown, what: string): Buffer {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length > 16_384) fail(`${what}: kein base64url`)
  return Buffer.from(s as string, 'base64url')
}
const sha256 = (b: Uint8Array | string): Buffer => createHash('sha256').update(b).digest()

// ---------- Authenticator-Daten ----------
export interface AuthData {
  rpIdHash: Buffer
  userPresent: boolean
  userVerified: boolean
  signCount: number
  credential: { id: Buffer; publicKey: Map<Cbor, Cbor> } | null
}

export function parseAuthData(raw: Uint8Array): AuthData {
  const b = Buffer.from(raw)
  if (b.length < 37) fail('Authenticator-Daten zu kurz')
  const flags = b[32]
  const out: AuthData = {
    rpIdHash: b.subarray(0, 32),
    userPresent: (flags & 0x01) !== 0,
    userVerified: (flags & 0x04) !== 0,
    signCount: b.readUInt32BE(33),
    credential: null,
  }
  if (flags & 0x40) {
    if (b.length < 55) fail('Authenticator-Daten ohne Anmeldedaten')
    const len = b.readUInt16BE(53)
    if (len < 16 || len > 1023 || b.length < 55 + len) fail('Ungültige Anmeldedaten-ID')
    const id = b.subarray(55, 55 + len)
    const { value } = decodeCbor(b, 55 + len)
    if (!(value instanceof Map)) fail('Öffentlicher Schlüssel fehlt')
    out.credential = { id, publicKey: value as Map<Cbor, Cbor> }
  }
  return out
}

// ---------- COSE → SPKI ----------
export const ALGS = [-7, -8, -257] as const
export type CoseAlg = (typeof ALGS)[number]

function bytes(m: Map<Cbor, Cbor>, k: number, len?: number): Buffer {
  const v = m.get(k)
  if (!(v instanceof Uint8Array) || (len !== undefined && v.length !== len)) fail('COSE-Schlüssel unvollständig')
  return Buffer.from(v as Uint8Array)
}

/** COSE-Schlüssel (RFC 9053) in einen öffentlichen Schlüssel; nur ES256 (P-256), EdDSA (Ed25519), RS256 */
export function coseToKey(cose: Map<Cbor, Cbor>): { key: KeyObject; alg: CoseAlg } {
  const kty = cose.get(1)
  const alg = cose.get(3)
  if (kty === 2 && alg === -7) {
    if (cose.get(-1) !== 1) fail('Nur die Kurve P-256 wird unterstützt')
    const jwk = { kty: 'EC', crv: 'P-256', x: b64u(bytes(cose, -2, 32)), y: b64u(bytes(cose, -3, 32)) }
    return { key: createPublicKey({ key: jwk, format: 'jwk' }), alg: -7 }
  }
  if (kty === 1 && alg === -8) {
    if (cose.get(-1) !== 6) fail('Nur Ed25519 wird unterstützt')
    return { key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64u(bytes(cose, -2, 32)) }, format: 'jwk' }), alg: -8 }
  }
  if (kty === 3 && alg === -257) {
    const nBytes = bytes(cose, -1)
    if (nBytes.length < 256) fail('RSA-Schlüssel zu kurz')
    return { key: createPublicKey({ key: { kty: 'RSA', n: b64u(nBytes), e: b64u(bytes(cose, -2)) }, format: 'jwk' }), alg: -257 }
  }
  return fail('Schlüsseltyp wird nicht unterstützt (ES256, EdDSA oder RS256)')
}

// ---------- Client-Daten ----------
interface ClientData {
  type: string
  challenge: string
  origin: string
  crossOrigin?: boolean
}
function checkClientData(raw: Buffer, type: 'webauthn.create' | 'webauthn.get', challenge: string, origin: string): void {
  let cd: ClientData
  try {
    cd = JSON.parse(raw.toString('utf8')) as ClientData
  } catch {
    return fail('Client-Daten sind kein JSON')
  }
  if (cd.type !== type) fail('Falscher Vorgang')
  if (typeof cd.challenge !== 'string' || cd.challenge !== challenge) fail('Herausforderung passt nicht')
  if (cd.origin !== origin) fail('Herkunft passt nicht')
  if (cd.crossOrigin === true) fail('Eingebettete Anmeldung wird nicht unterstützt')
}

export interface RpInfo {
  /** Relying-Party-ID: Hostname der öffentlichen Adresse (ohne Port) */
  id: string
  /** erwartete Herkunft, z. B. https://cloud.example.org */
  origin: string
}

export function rpFromPublicUrl(publicUrl: string): RpInfo {
  const u = new URL(publicUrl)
  return { id: u.hostname, origin: u.origin }
}

/** Registrierung prüfen; liefert ID und öffentlichen Schlüssel (SPKI DER, base64url) */
export function verifyRegistration(
  input: { clientDataJSON: unknown; attestationObject: unknown },
  expect: { challenge: string; rp: RpInfo },
): { id: string; publicKey: string; alg: CoseAlg; signCount: number } {
  const clientData = unb64u(input.clientDataJSON, 'clientDataJSON')
  checkClientData(clientData, 'webauthn.create', expect.challenge, expect.rp.origin)
  const { value } = decodeCbor(unb64u(input.attestationObject, 'attestationObject'))
  if (!(value instanceof Map)) fail('attestationObject ist keine Tabelle')
  const authDataRaw = (value as Map<Cbor, Cbor>).get('authData')
  if (!(authDataRaw instanceof Uint8Array)) fail('authData fehlt')
  const ad = parseAuthData(authDataRaw as Uint8Array)
  if (!ad.rpIdHash.equals(sha256(expect.rp.id))) fail('Passkey gehört zu einer anderen Adresse')
  if (!ad.userPresent) fail('Keine Bestätigung am Gerät')
  if (!ad.credential) fail('Keine Anmeldedaten in der Antwort')
  const { key, alg } = coseToKey(ad.credential!.publicKey)
  return { id: b64u(ad.credential!.id), publicKey: b64u(key.export({ format: 'der', type: 'spki' })), alg, signCount: ad.signCount }
}

/** Anmeldung prüfen; liefert den neuen Signaturzähler */
export function verifyAssertion(
  input: { clientDataJSON: unknown; authenticatorData: unknown; signature: unknown },
  expect: { challenge: string; rp: RpInfo; publicKey: string; alg: number },
): { signCount: number; userVerified: boolean } {
  const clientData = unb64u(input.clientDataJSON, 'clientDataJSON')
  checkClientData(clientData, 'webauthn.get', expect.challenge, expect.rp.origin)
  const authData = unb64u(input.authenticatorData, 'authenticatorData')
  const ad = parseAuthData(authData)
  if (!ad.rpIdHash.equals(sha256(expect.rp.id))) fail('Passkey gehört zu einer anderen Adresse')
  if (!ad.userPresent) fail('Keine Bestätigung am Gerät')
  const key = createPublicKey({ key: Buffer.from(expect.publicKey, 'base64url'), format: 'der', type: 'spki' })
  const signed = Buffer.concat([authData, sha256(clientData)])
  const sig = unb64u(input.signature, 'signature')
  let ok = false
  try {
    if (expect.alg === -7) ok = cryptoVerify('sha256', signed, { key, dsaEncoding: 'der' }, sig)
    else if (expect.alg === -8) ok = cryptoVerify(null, signed, key, sig)
    else if (expect.alg === -257) ok = cryptoVerify('sha256', signed, key, sig)
  } catch {
    ok = false
  }
  if (!ok) fail('Signatur ungültig')
  return { signCount: ad.signCount, userVerified: ad.userVerified }
}
