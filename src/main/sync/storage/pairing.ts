// Kopplung eines neuen Geräts bei „Nur Speicher“: dasselbe Verfahren wie über den Server (Commit, dann Aufdecken,
// sechsstelliger Vergleichscode, Antwort am Einmal-Schlüssel verschlossen), nur laufen Zufallszahlen und Antwort als
// kurzlebige Dateien über den gemeinsamen Speicher. Wer nur den Ordner sieht, sieht Zufallszahlen und Verschlossenes.
import { randomBytes } from 'node:crypto'
import {
  b64, decodeOffer, exportIdentity, importIdentity, openPairing, pairingCode, pairingNonce, sealPairing, startPairing, verifyReveal, wipe,
  type Identity, type PairingOffer, type PairingSecret
} from '@protocol'
import type { StoreBackend } from './backend'
import { pairDelete, pairGet, pairPut } from './store'
import { t } from '@shared/i18n'

/** Kennung im Angebot statt einer Server-Adresse: Angebote passen nur zu genau diesem Speicher */
export const storeLocator = (storeId: string): string => `store:${storeId}`

export interface NewDevicePairing { secret: PairingSecret; offer: PairingOffer; code: string | null; confirmed: boolean }

export async function storePairStart(storeId: string): Promise<{ state: NewDevicePairing; text: string }> {
  const p = await startPairing(storeLocator(storeId))
  return { state: { secret: p.secret, offer: p.offer, code: null, confirmed: false }, text: p.text }
}

/** Neues Gerät: Zufallszahl des alten Geräts abwarten, eigene aufdecken (→ Code); nach Bestätigung die Antwort öffnen */
export async function storePairPoll(b: StoreBackend, p: NewDevicePairing): Promise<{ code: string | null; identity: Identity | null }> {
  const id = p.offer.pairingId
  if (!p.code) {
    const ch = await pairGet(b, id, 'challenge')
    if (!ch?.nonce) return { code: null, identity: null }
    if (!(await pairGet(b, id, 'reveal'))) await pairPut(b, id, 'reveal', { nonce: b64(p.secret.nonce) })
    p.code = await pairingCode(p.offer, b64(p.secret.nonce), ch.nonce)
    return { code: p.code, identity: null }
  }
  // Der Mensch bestätigt den Code, bevor eine Antwort übernommen wird (sonst könnte jemand mit Ordnerzugriff eine eigene unterschieben)
  if (!p.confirmed) return { code: p.code, identity: null }
  const ans = await pairGet(b, id, 'answer')
  if (!ans?.sealed) return { code: p.code, identity: null }
  const payload = await openPairing(p.secret, ans.sealed).catch(() => {
    throw new Error(t('The other device\'s answer could not be opened'))
  })
  const identity = await importIdentity(payload.identity).catch(() => {
    throw new Error(t('The key from the other device is damaged'))
  })
  await pairDelete(b, id).catch(() => undefined)
  return { code: p.code, identity }
}

export function storePairWipe(p: NewDevicePairing | null): void {
  if (p) wipe(p.secret.secretKey, p.secret.nonce)
}

export interface OldDeviceInspect { offer: PairingOffer; nonce: string; code: string | null }

/** Altes Gerät: Angebot prüfen, Zufallszahl ablegen, auf das Aufdecken warten → Code */
export async function storePairInspect(b: StoreBackend, storeId: string, text: string, prev: OldDeviceInspect | null): Promise<OldDeviceInspect> {
  const o = decodeOffer(text)
  if (o.server !== storeLocator(storeId)) throw new Error(t('The other device uses a different storage'))
  let ins = prev
  if (!ins || ins.offer.pairingId !== o.pairingId || ins.offer.commit !== o.commit) {
    if (await pairGet(b, o.pairingId, 'challenge')) throw new Error(t('This pairing has already been started – please start again on the new device'))
    const nonce = await pairingNonce()
    await pairPut(b, o.pairingId, 'challenge', { nonce })
    ins = { offer: o, nonce, code: null }
  }
  if (ins.code) return ins
  const rev = await pairGet(b, o.pairingId, 'reveal')
  if (!rev?.nonce) return ins
  if (!(await verifyReveal(o, rev.nonce))) throw new Error(t('The pairing was modified on the way – please don\'t approve it and start again on the new device'))
  ins.code = await pairingCode(o, rev.nonce, ins.nonce)
  return ins
}

/** Altes Gerät: nach dem Code-Vergleich den Personen-Schlüssel am Einmal-Schlüssel des neuen Geräts verschlossen ablegen */
export async function storePairApprove(b: StoreBackend, storeId: string, text: string, ins: OldDeviceInspect | null, identity: Identity): Promise<void> {
  const o = decodeOffer(text)
  if (o.server !== storeLocator(storeId)) throw new Error(t('The other device uses a different storage'))
  if (!ins || ins.offer.pairingId !== o.pairingId || ins.offer.commit !== o.commit || !ins.code) throw new Error(t('Compare the codes on both devices first'))
  // Ohne Server gibt es keine Anmeldung: das Feld trägt nur Zufall (das Format verlangt es)
  const sealed = await sealPairing(o, { identity: exportIdentity(identity), token: randomBytes(24).toString('base64url'), account: { id: storeId, email: '' } })
  await pairPut(b, o.pairingId, 'answer', { sealed })
}
