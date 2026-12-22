// Person keys, recovery (24 words, BIP39) and device keys.
// Structure and derivations: docs/CRYPTO.md. Not yet externally audited.
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { b64, sodium, unb64, utf8, wipe } from './sodium'

/** Context of the key derivation (crypto_kdf: exactly 8 characters) */
export const KDF_CONTEXT = 'AlrauneP'
/** Subkey numbers from the recovery key – never renumber */
export const SUBKEY = { box: 1, sign: 2 } as const

export interface Identity {
  boxPublic: Uint8Array
  boxSecret: Uint8Array
  signPublic: Uint8Array
  signSecret: Uint8Array
}

export interface PublicIdentity {
  /** base64url(BLAKE2b-128(signPublic)) – stable, short ID of the person */
  id: string
  boxPublic: string
  signPublic: string
}

/** New recovery key: 256 bits of randomness as 24 English BIP39 words */
export async function createRecovery(): Promise<{ words: string; entropy: Uint8Array }> {
  const s = await sodium()
  const entropy = s.randombytes_buf(32)
  return { words: entropyToMnemonic(entropy, wordlist), entropy }
}

export function normalizeWords(words: string): string {
  return words.toLowerCase().trim().split(/\s+/).join(' ')
}

/** 32 bytes → 24 words (also for one part of an organization's split recovery words) */
export function entropyToWords(entropy: Uint8Array): string {
  if (entropy.length !== 32) throw new Error('Wiederherstellungs-Schlüssel hat die falsche Länge')
  return entropyToMnemonic(entropy, wordlist)
}

/** Words → 32 bytes; throws on typos (checksum) */
export function recoveryToEntropy(words: string): Uint8Array {
  const w = normalizeWords(words)
  if (w.split(' ').length !== 24 || !validateMnemonic(w, wordlist)) throw new Error('Die Wörter passen nicht zusammen – bitte Tippfehler prüfen')
  return mnemonicToEntropy(w, wordlist)
}

/** Person keys deterministically from the recovery key */
export async function deriveIdentity(entropy: Uint8Array): Promise<Identity> {
  if (entropy.length !== 32) throw new Error('Wiederherstellungs-Schlüssel hat die falsche Länge')
  const s = await sodium()
  const boxSeed = s.crypto_kdf_derive_from_key(32, SUBKEY.box, KDF_CONTEXT, entropy)
  const signSeed = s.crypto_kdf_derive_from_key(32, SUBKEY.sign, KDF_CONTEXT, entropy)
  const box = s.crypto_box_seed_keypair(boxSeed)
  const sign = s.crypto_sign_seed_keypair(signSeed)
  wipe(boxSeed, signSeed)
  return { boxPublic: box.publicKey, boxSecret: box.privateKey, signPublic: sign.publicKey, signSecret: sign.privateKey }
}

export async function identityId(signPublic: Uint8Array): Promise<string> {
  const s = await sodium()
  return b64(s.crypto_generichash(16, signPublic, null))
}

export async function publicIdentity(id: Identity): Promise<PublicIdentity> {
  return { id: await identityId(id.signPublic), boxPublic: b64(id.boxPublic), signPublic: b64(id.signPublic) }
}

/** Secret part for storing in the keychain or for handing over during pairing */
export function exportIdentity(id: Identity): string {
  return JSON.stringify({ v: 1, bp: b64(id.boxPublic), bs: b64(id.boxSecret), sp: b64(id.signPublic), ss: b64(id.signSecret) })
}

export async function importIdentity(stored: string): Promise<Identity> {
  const o = JSON.parse(stored) as { v: number; bp: string; bs: string; sp: string; ss: string }
  if (o.v !== 1) throw new Error('Unbekanntes Schlüsselformat')
  const id = { boxPublic: unb64(o.bp), boxSecret: unb64(o.bs), signPublic: unb64(o.sp), signSecret: unb64(o.ss) }
  // Check that they belong together, so no foreign public part is slipped in
  const s = await sodium()
  if (s.to_base64(s.crypto_scalarmult_base(id.boxSecret)) !== s.to_base64(id.boxPublic)) throw new Error('Schlüssel passen nicht zusammen')
  if (s.to_base64(s.crypto_sign_ed25519_sk_to_pk(id.signSecret)) !== s.to_base64(id.signPublic)) throw new Error('Schlüssel passen nicht zusammen')
  return id
}

// ---------- Devices ----------

export interface DeviceKeys {
  signPublic: Uint8Array
  signSecret: Uint8Array
}

export interface DeviceCertificate {
  v: 1
  person: string
  device: string
  name: string
  createdAt: string
  /** Ed25519 signature of the person over certBytes() */
  sig: string
}

export async function createDeviceKeys(): Promise<DeviceKeys> {
  const s = await sodium()
  const k = s.crypto_sign_keypair()
  return { signPublic: k.publicKey, signSecret: k.privateKey }
}

const certBytes = (c: Omit<DeviceCertificate, 'sig'>): Uint8Array => utf8(['alraune-device-v1', c.person, c.device, c.name, c.createdAt].join('\n'))

/** The person confirms a device (its public signing key) */
export async function certifyDevice(id: Identity, device: Uint8Array, name: string, createdAt = new Date().toISOString()): Promise<DeviceCertificate> {
  const s = await sodium()
  const c = { v: 1 as const, person: b64(id.signPublic), device: b64(device), name, createdAt }
  return { ...c, sig: b64(s.crypto_sign_detached(certBytes(c), id.signSecret)) }
}

export async function verifyDeviceCertificate(c: DeviceCertificate): Promise<boolean> {
  const s = await sodium()
  try {
    return c.v === 1 && s.crypto_sign_verify_detached(unb64(c.sig), certBytes(c), unb64(c.person))
  } catch {
    return false
  }
}

/**
 * Private space of a person: ID and room key are derived from the person key instead of being fetched from the
 * server. That way a server cannot slip in a room key of its own (crypto_box_seal does not authenticate the
 * sender) and cannot put forward a second "private" space.
 */
export async function privateSpaceOf(id: Identity): Promise<{ id: string; key: Uint8Array }> {
  const s = await sodium()
  const key = s.crypto_generichash(32, utf8('alraune-private-space-key-v1'), id.boxSecret)
  const sid = 'spc_' + b64(s.crypto_generichash(16, utf8('alraune-private-space-id-v1'), id.signSecret)).slice(0, 16)
  return { id: sid, key }
}

/** Proof that a sign-in belongs to a device: the device signs the token with its device key */
const bindBytes = (token: string): Uint8Array => utf8(`alraune-device-bind-v1\n${token}`)

export async function deviceBindProof(deviceSignSecret: Uint8Array, token: string): Promise<string> {
  return b64((await sodium()).crypto_sign_detached(bindBytes(token), deviceSignSecret))
}

export async function verifyDeviceBindProof(device: string, token: string, proof: string): Promise<boolean> {
  try {
    return (await sodium()).crypto_sign_verify_detached(unb64(proof), bindBytes(token), unb64(device))
  } catch {
    return false
  }
}
