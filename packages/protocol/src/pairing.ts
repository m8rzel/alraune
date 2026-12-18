// Kopplung eines neuen Geräts: Das neue Gerät zeigt einen QR-Code bzw. Kopplungs-Text mit einem Einmal-Schlüssel
// (X25519) und einer Festlegung commit = H(pairingId, pub, nonceN). Das alte Gerät schickt danach über den Server
// seine Zufallszahl nonceO, erst dann deckt das neue Gerät nonceN auf. Den sechsstelligen Code bilden beide aus
// (Angebot, nonceN, nonceO): Wer das Angebot austauscht, kann ihn nicht mehr passend rechnen, weil er sich festlegen
// muss, bevor er nonceO kennt (Commit, dann Aufdecken – wie Bluetooth „Numeric Comparison“). Danach verschließt das
// alte Gerät den Personen-Schlüssel plus eine neue Anmeldung am Einmal-Schlüssel; der Server reicht nur Verschlossenes durch.
import { b64, fromUtf8, sodium, unb64, utf8 } from './sodium'

export const PAIRING_PREFIX = 'alraune-pair:'
/** Gültigkeit eines Angebots auf dem Server */
export const PAIRING_TTL_MS = 10 * 60_000

export interface PairingOffer {
  v: 2
  server: string
  pairingId: string
  pub: string
  /** H(pairingId, pub, nonceN) – nonceN deckt das neue Gerät erst nach der Zufallszahl des alten Geräts auf */
  commit: string
}

export interface PairingSecret {
  publicKey: Uint8Array
  secretKey: Uint8Array
  /** nonceN, 32 Byte */
  nonce: Uint8Array
}

export interface PairingPayload {
  identity: string
  token: string
  account: { id: string; email: string }
}

const B64_32 = /^[A-Za-z0-9_-]{43}$/

async function commitOf(pairingId: string, pub: string, nonce: Uint8Array): Promise<string> {
  const s = await sodium()
  return b64(s.crypto_generichash(32, utf8(`alraune-pair-commit-v2\n${pairingId}\n${pub}\n${b64(nonce)}`), null))
}

export async function startPairing(server: string): Promise<{ offer: PairingOffer; secret: PairingSecret; text: string }> {
  const s = await sodium()
  const k = s.crypto_box_keypair()
  const pairingId = b64(s.randombytes_buf(16))
  const pub = b64(k.publicKey)
  const nonce = s.randombytes_buf(32)
  const offer: PairingOffer = { v: 2, server, pairingId, pub, commit: await commitOf(pairingId, pub, nonce) }
  return { offer, secret: { publicKey: k.publicKey, secretKey: k.privateKey, nonce }, text: encodeOffer(offer) }
}

/** Zufallszahl des alten Geräts (als base64url für den Server) */
export async function pairingNonce(): Promise<string> {
  return b64((await sodium()).randombytes_buf(32))
}

export function encodeOffer(o: PairingOffer): string {
  return PAIRING_PREFIX + b64(utf8(JSON.stringify(o)))
}

export function decodeOffer(text: string): PairingOffer {
  const t = text.trim()
  if (!t.startsWith(PAIRING_PREFIX)) throw new Error('Das ist kein Kopplungs-Code')
  let o: PairingOffer
  try {
    o = JSON.parse(fromUtf8(unb64(t.slice(PAIRING_PREFIX.length)))) as PairingOffer
  } catch {
    throw new Error('Kopplungs-Code ist beschädigt')
  }
  if (o.v !== 2 || typeof o.server !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(o.pairingId) || !B64_32.test(o.pub) || !B64_32.test(o.commit)) {
    throw new Error('Kopplungs-Code ist beschädigt oder von einer älteren Version')
  }
  return o
}

/** Altes Gerät: passt das aufgedeckte nonceN zur Festlegung im Angebot? */
export async function verifyReveal(o: PairingOffer, nonceN: string): Promise<boolean> {
  if (!B64_32.test(nonceN)) return false
  const s = await sodium()
  return s.memcmp(unb64(await commitOf(o.pairingId, o.pub, unb64(nonceN))), unb64(o.commit))
}

/** Sechsstelliger Vergleichscode; erst berechenbar, wenn beide Zufallszahlen vorliegen */
export async function pairingCode(o: PairingOffer, nonceN: string, nonceO: string): Promise<string> {
  if (!B64_32.test(nonceN) || !B64_32.test(nonceO)) throw new Error('Kopplung unvollständig')
  const s = await sodium()
  const h = s.crypto_generichash(8, utf8(`alraune-pair-v2\n${o.server}\n${o.pairingId}\n${o.pub}\n${o.commit}\n${nonceN}\n${nonceO}`), null)
  const n = new DataView(h.buffer, h.byteOffset, 8).getBigUint64(0) % 1_000_000n
  return n.toString().padStart(6, '0').replace(/^(\d{3})/, '$1 ')
}

export async function sealPairing(o: PairingOffer, payload: PairingPayload): Promise<string> {
  const s = await sodium()
  return b64(s.crypto_box_seal(utf8(JSON.stringify(payload)), unb64(o.pub)))
}

export async function openPairing(secret: PairingSecret, sealed: string): Promise<PairingPayload> {
  const s = await sodium()
  const p = JSON.parse(fromUtf8(s.crypto_box_seal_open(unb64(sealed), secret.publicKey, secret.secretKey))) as PairingPayload
  if (
    !p || typeof p.identity !== 'string' || typeof p.token !== 'string' || !/^[A-Za-z0-9_-]{20,200}$/.test(p.token) ||
    !p.account || typeof p.account.id !== 'string' || typeof p.account.email !== 'string'
  ) throw new Error('Antwort des anderen Geräts ist unvollständig')
  return p
}
