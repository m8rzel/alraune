// Pairing of the user's computers for handing over keys and sign-ins. Every installation has its own keys (sealing and signing,
// encrypted with the keychain). The public ones come with /leitstand/hello, but count only once the user has compared the safety
// code and confirmed it, on both computers (hub/connector-outbox.ts). Everything sent is then sealed for the one and signed by the
// other, whoever else answers under that address. Building blocks and code: packages/protocol.
import { b64, createRecovery, deriveIdentity, exportIdentity, importIdentity, newKey, openForPerson, openJson, safetyCode, sealForPerson, sealJson, signBytes, unb64, utf8, verifyBytes, type Identity } from '@protocol'
import { getRepo } from '../context'
import { secretCipher } from '../hub/connectors'

const OWN_KEY = 'devices.key'

/** key = one-time content key for the receiver, sig = by the sender over everything */
export interface Sealed {
  key: string
  box: string
  sig: string
}

/** "<signing key>.<sealing key>" */
const publicText = (id: Identity): string => `${b64(id.signPublic)}.${b64(id.boxPublic)}`
const parts = (text: string): { signPublic: string; boxPublic: string } => {
  const [signPublic, boxPublic] = text.split('.')
  return { signPublic, boxPublic }
}

async function ownIdentity(): Promise<Identity> {
  const stored = () => getRepo().getSetting<string | null>(OWN_KEY, null)
  const before = stored()
  if (before) return importIdentity(secretCipher().decrypt(before))
  const fresh = await deriveIdentity((await createRecovery()).entropy)
  // Asked for twice at the same time: the first one counts
  const meanwhile = stored()
  if (meanwhile) return importIdentity(secretCipher().decrypt(meanwhile))
  getRepo().setSetting(OWN_KEY, secretCipher().encrypt(exportIdentity(fresh)))
  return fresh
}

/** Public keys of this installation, created on first use. Throws if the keychain cannot be read. */
export const ownDeviceKey = async (): Promise<string> => publicText(await ownIdentity())

/** The same on both computers if nobody is in between. */
export const pairingCode = async (other: string): Promise<string> => safetyCode(parts(await ownDeviceKey()), parts(other))

const context = (kind: 'request' | 'answer', sender: string, receiver: string): string => `alraune-connector-v1|${kind}|${sender}|${receiver}`
const signed = (sender: string, receiver: string, s: Pick<Sealed, 'key' | 'box'>): Uint8Array => utf8(`${context('request', sender, receiver)}|${s.key}|${s.box}`)

/** For the computer with these public keys. openAnswer throws if the answer is not from it. */
export async function sealFor(receiver: string, value: unknown): Promise<{ sealed: Sealed; openAnswer: (box: unknown) => Promise<unknown> }> {
  const own = await ownIdentity()
  const sender = publicText(own)
  const content = await newKey()
  const message = { key: await sealForPerson(unb64(parts(receiver).boxPublic), content), box: await sealJson(content, value, context('request', sender, receiver)) }
  return {
    sealed: { ...message, sig: await signBytes(own.signSecret, signed(sender, receiver, message)) },
    openAnswer: (box) => openJson(content, String(box), context('answer', sender, receiver))
  }
}

/** Throws if it was not sealed for this computer by the one with these public keys. */
export async function openFrom(sender: string, sealed: unknown): Promise<{ value: unknown; sealAnswer: (value: unknown) => Promise<string> }> {
  const s = (sealed ?? {}) as Sealed
  const own = await ownIdentity()
  const receiver = publicText(own)
  if (!(await verifyBytes(unb64(parts(sender).signPublic), signed(sender, receiver, s), String(s.sig)))) throw new Error('not from the paired computer')
  const content = await openForPerson(own, s.key)
  return {
    value: await openJson(content, s.box, context('request', sender, receiver)),
    sealAnswer: (v) => sealJson(content, v, context('answer', sender, receiver))
  }
}
