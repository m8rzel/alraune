// Personen-Schlüssel, Wiederherstellung (24 Wörter, BIP39) und Geräte-Schlüssel.
// Aufbau und Ableitungen: docs/KRYPTO.md. Noch nicht extern geprüft.
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { b64, sodium, unb64, utf8, wipe } from './sodium'

/** Kontext der Schlüssel-Ableitung (crypto_kdf: genau 8 Zeichen) */
export const KDF_CONTEXT = 'AlrauneP'
/** Unterschlüssel-Nummern aus dem Wiederherstellungs-Schlüssel – nie umnummerieren */
export const SUBKEY = { box: 1, sign: 2 } as const

export interface Identity {
  boxPublic: Uint8Array
  boxSecret: Uint8Array
  signPublic: Uint8Array
  signSecret: Uint8Array
}

export interface PublicIdentity {
  /** base64url(BLAKE2b-128(signPublic)) – stabile, kurze Kennung der Person */
  id: string
  boxPublic: string
  signPublic: string
}

/** Neuer Wiederherstellungs-Schlüssel: 256 Bit Zufall als 24 englische BIP39-Wörter */
export async function createRecovery(): Promise<{ words: string; entropy: Uint8Array }> {
  const s = await sodium()
  const entropy = s.randombytes_buf(32)
  return { words: entropyToMnemonic(entropy, wordlist), entropy }
}

export function normalizeWords(words: string): string {
  return words.toLowerCase().trim().split(/\s+/).join(' ')
}

/** 32 Byte → 24 Wörter (auch für einen Teil der aufgeteilten Notfall-Wörter einer Organisation) */
export function entropyToWords(entropy: Uint8Array): string {
  if (entropy.length !== 32) throw new Error('Wiederherstellungs-Schlüssel hat die falsche Länge')
  return entropyToMnemonic(entropy, wordlist)
}

/** Wörter → 32 Byte; wirft bei Tippfehlern (Prüfsumme) */
export function recoveryToEntropy(words: string): Uint8Array {
  const w = normalizeWords(words)
  if (w.split(' ').length !== 24 || !validateMnemonic(w, wordlist)) throw new Error('Die Wörter passen nicht zusammen – bitte Tippfehler prüfen')
  return mnemonicToEntropy(w, wordlist)
}

/** Personen-Schlüssel deterministisch aus dem Wiederherstellungs-Schlüssel */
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

/** Geheimer Teil zum Ablegen im Schlüsselbund bzw. zur Übergabe bei der Kopplung */
export function exportIdentity(id: Identity): string {
  return JSON.stringify({ v: 1, bp: b64(id.boxPublic), bs: b64(id.boxSecret), sp: b64(id.signPublic), ss: b64(id.signSecret) })
}

export async function importIdentity(stored: string): Promise<Identity> {
  const o = JSON.parse(stored) as { v: number; bp: string; bs: string; sp: string; ss: string }
  if (o.v !== 1) throw new Error('Unbekanntes Schlüsselformat')
  const id = { boxPublic: unb64(o.bp), boxSecret: unb64(o.bs), signPublic: unb64(o.sp), signSecret: unb64(o.ss) }
  // Zusammengehörigkeit prüfen, damit kein fremder öffentlicher Teil untergeschoben wird
  const s = await sodium()
  if (s.to_base64(s.crypto_scalarmult_base(id.boxSecret)) !== s.to_base64(id.boxPublic)) throw new Error('Schlüssel passen nicht zusammen')
  if (s.to_base64(s.crypto_sign_ed25519_sk_to_pk(id.signSecret)) !== s.to_base64(id.signPublic)) throw new Error('Schlüssel passen nicht zusammen')
  return id
}

// ---------- Geräte ----------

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
  /** Ed25519-Signatur der Person über certBytes() */
  sig: string
}

export async function createDeviceKeys(): Promise<DeviceKeys> {
  const s = await sodium()
  const k = s.crypto_sign_keypair()
  return { signPublic: k.publicKey, signSecret: k.privateKey }
}

const certBytes = (c: Omit<DeviceCertificate, 'sig'>): Uint8Array => utf8(['alraune-device-v1', c.person, c.device, c.name, c.createdAt].join('\n'))

/** Die Person bestätigt ein Gerät (dessen öffentlichen Signatur-Schlüssel) */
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
 * Privater Bereich einer Person: Kennung und Raum-Schlüssel werden aus dem Personen-Schlüssel abgeleitet statt vom
 * Server geholt. So kann ein Server keinen eigenen Raum-Schlüssel unterschieben (crypto_box_seal authentifiziert den
 * Absender nicht) und keinen zweiten „privaten“ Bereich vorschieben.
 */
export async function privateSpaceOf(id: Identity): Promise<{ id: string; key: Uint8Array }> {
  const s = await sodium()
  const key = s.crypto_generichash(32, utf8('alraune-private-space-key-v1'), id.boxSecret)
  const sid = 'spc_' + b64(s.crypto_generichash(16, utf8('alraune-private-space-id-v1'), id.signSecret)).slice(0, 16)
  return { id: sid, key }
}

/** Nachweis, dass eine Anmeldung zu einem Gerät gehört: das Gerät signiert das Token mit seinem Geräte-Schlüssel */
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
