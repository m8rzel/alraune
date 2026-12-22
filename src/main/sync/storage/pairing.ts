// Pairing a new device with "Storage only": the same procedure as via the server (commit, then reveal,
// six-digit comparison code, response sealed to the one-time key), only random numbers and response travel as
// short-lived files via the shared storage. Whoever only sees the folder sees random numbers and sealed data.
import { randomBytes } from 'node:crypto'
import {
  b64, decodeOffer, exportIdentity, importIdentity, openPairing, pairingCode, pairingNonce, sealPairing, startPairing, verifyReveal, wipe,
  type Identity, type PairingOffer, type PairingSecret
} from '@protocol'
import type { StoreBackend } from './backend'
import { pairDelete, pairGet, pairPut } from './store'
import { t } from '@shared/i18n'

/** Identifier in the offer instead of a server address: offers only match exactly this storage */
export const storeLocator = (storeId: string): string => `store:${storeId}`

export interface NewDevicePairing { secret: PairingSecret; offer: PairingOffer; code: string | null; confirmed: boolean }

export async function storePairStart(storeId: string): Promise<{ state: NewDevicePairing; text: string }> {
  const p = await startPairing(storeLocator(storeId))
  return { state: { secret: p.secret, offer: p.offer, code: null, confirmed: false }, text: p.text }
}

/** New device: wait for the old device's random number, reveal own (→ code); after confirmation open the response */
export async function storePairPoll(b: StoreBackend, p: NewDevicePairing): Promise<{ code: string | null; identity: Identity | null }> {
  const id = p.offer.pairingId
  if (!p.code) {
    const ch = await pairGet(b, id, 'challenge')
    if (!ch?.nonce) return { code: null, identity: null }
    if (!(await pairGet(b, id, 'reveal'))) await pairPut(b, id, 'reveal', { nonce: b64(p.secret.nonce) })
    p.code = await pairingCode(p.offer, b64(p.secret.nonce), ch.nonce)
    return { code: p.code, identity: null }
  }
  // The human confirms the code before a response is accepted (otherwise someone with folder access could slip in their own)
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

/** Old device: check the offer, store random number, wait for the reveal → code */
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

/** Old device: after the code comparison store the personal key sealed to the new device's one-time key */
export async function storePairApprove(b: StoreBackend, storeId: string, text: string, ins: OldDeviceInspect | null, identity: Identity): Promise<void> {
  const o = decodeOffer(text)
  if (o.server !== storeLocator(storeId)) throw new Error(t('The other device uses a different storage'))
  if (!ins || ins.offer.pairingId !== o.pairingId || ins.offer.commit !== o.commit || !ins.code) throw new Error(t('Compare the codes on both devices first'))
  // Without a server there is no sign-in: the field only carries randomness (the format requires it)
  const sealed = await sealPairing(o, { identity: exportIdentity(identity), token: randomBytes(24).toString('base64url'), account: { id: storeId, email: '' } })
  await pairPut(b, o.pairingId, 'answer', { sealed })
}
