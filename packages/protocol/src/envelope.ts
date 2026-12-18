// Verschlüsselte Hüllen: XChaCha20-Poly1305 (IETF) mit zufälliger 24-Byte-Nonce, Zusatzdaten (AAD) binden
// die Hülle an ihren Platz (Objekt, Eintrag). Format: "a1." + base64url(nonce ‖ chiffrat).
import { b64, fromUtf8, sodium, unb64, utf8 } from './sodium'
import type { Identity } from './keys'

export const ENVELOPE_PREFIX = 'a1.'

export async function newKey(): Promise<Uint8Array> {
  return (await sodium()).crypto_aead_xchacha20poly1305_ietf_keygen()
}

export async function seal(key: Uint8Array, plain: Uint8Array, aad: string): Promise<string> {
  const s = await sodium()
  const nonce = s.randombytes_buf(s.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES)
  const c = s.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, utf8(aad), null, nonce, key)
  const out = new Uint8Array(nonce.length + c.length)
  out.set(nonce)
  out.set(c, nonce.length)
  return ENVELOPE_PREFIX + b64(out)
}

export async function open(key: Uint8Array, envelope: string, aad: string): Promise<Uint8Array> {
  const s = await sodium()
  if (!envelope.startsWith(ENVELOPE_PREFIX)) throw new Error('Unbekanntes Hüllenformat')
  const raw = unb64(envelope.slice(ENVELOPE_PREFIX.length))
  const n = s.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES
  if (raw.length < n + s.crypto_aead_xchacha20poly1305_ietf_ABYTES) throw new Error('Hülle zu kurz')
  try {
    return s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, raw.subarray(n), utf8(aad), raw.subarray(0, n), key)
  } catch {
    throw new Error('Entschlüsseln fehlgeschlagen (falscher Schlüssel oder verändert)')
  }
}

export async function sealJson(key: Uint8Array, value: unknown, aad: string): Promise<string> {
  return seal(key, utf8(JSON.stringify(value)), aad)
}

export async function openJson<T>(key: Uint8Array, envelope: string, aad: string): Promise<T> {
  return JSON.parse(fromUtf8(await open(key, envelope, aad))) as T
}

/** Schlüssel für eine Person verschließen (crypto_box_seal an ihren X25519-Schlüssel) */
export async function sealForPerson(boxPublic: Uint8Array, key: Uint8Array): Promise<string> {
  const s = await sodium()
  return 's1.' + b64(s.crypto_box_seal(key, boxPublic))
}

export async function openForPerson(id: Identity, sealed: string): Promise<Uint8Array> {
  const s = await sodium()
  if (!sealed.startsWith('s1.')) throw new Error('Unbekanntes Format')
  try {
    return s.crypto_box_seal_open(unb64(sealed.slice(3)), id.boxPublic, id.boxSecret)
  } catch {
    throw new Error('Schlüssel ist nicht für diese Person verschlossen')
  }
}

export async function signBytes(secret: Uint8Array, bytes: Uint8Array): Promise<string> {
  return b64((await sodium()).crypto_sign_detached(bytes, secret))
}

export async function verifyBytes(publicKey: Uint8Array, bytes: Uint8Array, sig: string): Promise<boolean> {
  try {
    return (await sodium()).crypto_sign_verify_detached(unb64(sig), bytes, publicKey)
  } catch {
    return false
  }
}
