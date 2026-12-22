// Crypto and protocol building blocks (packages/protocol): test vectors, round trips, tampering.
import { describe, expect, test } from 'vitest'
import {
  b64, certifyDevice, createDeviceKeys, createRecovery, decodeOffer, deriveIdentity, exportIdentity, importIdentity, newKey,
  open, openForPerson, openJson, openPairing, pairingCode, publicIdentity, recoveryToEntropy, safetyCode, seal, sealForPerson,
  sealJson, sealPairing, startPairing, unb64, utf8, verifyDeviceCertificate, pairingNonce, verifyReveal, privateSpaceOf
} from '@protocol'

// Test vector: entropy 00 01 02 … 1f. If one of these values changes, existing users can no longer restore their
// keys – then the derivation is broken, not the test.
const VECTOR = {
  words: 'abandon amount liar amount expire adjust cage candy arch gather drum bullet absurd math era live bid rhythm alien crouch range attend journey unaware',
  id: '68G1vRe2gccPWY7ZuMhp6A',
  boxPublic: 'AlXU1dcNQNmEzJMxe5gEkH8TVLX1pj5kWphuGnQxhEg',
  signPublic: 'mj3CtrOxpGdAKgP2PqWs2pfYTB6bw42UCKjbyluRCxM'
}

describe('recovery and person keys', () => {
  test('test vector: words and keys are stable', async () => {
    const entropy = new Uint8Array(32).map((_, i) => i)
    expect(b64(recoveryToEntropy(VECTOR.words))).toBe(b64(entropy))
    const pub = await publicIdentity(await deriveIdentity(entropy))
    expect(pub).toEqual({ id: VECTOR.id, boxPublic: VECTOR.boxPublic, signPublic: VECTOR.signPublic })
  })

  test('new key: 24 words, round trip, case/spaces do not matter', async () => {
    const r = await createRecovery()
    expect(r.words.split(' ')).toHaveLength(24)
    const messy = '  ' + r.words.toUpperCase().replace(/ /g, '   \n') + ' '
    expect(b64(recoveryToEntropy(messy))).toBe(b64(r.entropy))
    const a = await publicIdentity(await deriveIdentity(r.entropy))
    const b = await publicIdentity(await deriveIdentity(recoveryToEntropy(r.words)))
    expect(a).toEqual(b)
  })

  test('typos and wrong length are detected', async () => {
    const w = VECTOR.words.split(' ')
    w[3] = w[3] === 'zoo' ? 'abandon' : 'zoo'
    expect(() => recoveryToEntropy(w.join(' '))).toThrow(/Tippfehler/)
    expect(() => recoveryToEntropy(VECTOR.words.split(' ').slice(0, 12).join(' '))).toThrow()
  })

  test('export/import checks that the parts belong together', async () => {
    const a = await deriveIdentity((await createRecovery()).entropy)
    const b = await deriveIdentity((await createRecovery()).entropy)
    const again = await importIdentity(exportIdentity(a))
    expect(b64(again.signPublic)).toBe(b64(a.signPublic))
    const mixed = JSON.parse(exportIdentity(a))
    mixed.bp = b64(b.boxPublic)
    await expect(importIdentity(JSON.stringify(mixed))).rejects.toThrow(/zusammen/)
  })
})

describe('envelopes', () => {
  test('round trip, binding additional data, tampering is noticed', async () => {
    const k = await newKey()
    const env = await sealJson(k, { title: 'Geheim' }, 'obj_1/e1')
    expect(env.startsWith('a1.')).toBe(true)
    expect(env).not.toContain('Geheim')
    expect(await openJson(k, env, 'obj_1/e1')).toEqual({ title: 'Geheim' })
    await expect(open(k, env, 'obj_2/e1')).rejects.toThrow(/Entschlüsseln/)
    await expect(open(await newKey(), env, 'obj_1/e1')).rejects.toThrow()
    const raw = unb64(env.slice(3))
    raw[raw.length - 1] ^= 1
    await expect(open(k, 'a1.' + b64(raw), 'obj_1/e1')).rejects.toThrow()
  })

  test('same content yields different envelopes (random nonce)', async () => {
    const k = await newKey()
    expect(await seal(k, utf8('x'), 'a')).not.toBe(await seal(k, utf8('x'), 'a'))
  })

  test('sealed for one person: only they can open it', async () => {
    const a = await deriveIdentity((await createRecovery()).entropy)
    const b = await deriveIdentity((await createRecovery()).entropy)
    const k = await newKey()
    const sealed = await sealForPerson(a.boxPublic, k)
    expect(b64(await openForPerson(a, sealed))).toBe(b64(k))
    await expect(openForPerson(b, sealed)).rejects.toThrow()
  })
})

describe('devices, pairing, security code', () => {
  test('device certificate: valid, invalid when modified', async () => {
    const id = await deriveIdentity((await createRecovery()).entropy)
    const dev = await createDeviceKeys()
    const c = await certifyDevice(id, dev.signPublic, 'MacBook')
    expect(await verifyDeviceCertificate(c)).toBe(true)
    expect(await verifyDeviceCertificate({ ...c, name: 'Anderes' })).toBe(false)
    const other = await deriveIdentity((await createRecovery()).entropy)
    expect(await verifyDeviceCertificate({ ...c, person: b64(other.signPublic) })).toBe(false)
  })

  test('private space: derived from the person key, stable, different per person', async () => {
    const r = await createRecovery()
    const a1 = await privateSpaceOf(await deriveIdentity(r.entropy))
    const a2 = await privateSpaceOf(await deriveIdentity(r.entropy))
    const b = await privateSpaceOf(await deriveIdentity((await createRecovery()).entropy))
    expect(a1.id).toBe(a2.id)
    expect(b64(a1.key)).toBe(b64(a2.key))
    expect(a1.id).toMatch(/^spc_[A-Za-z0-9_-]{16}$/)
    expect(a1.id).not.toBe(b.id)
    expect(b64(a1.key)).not.toBe(b64(b.key))
  })

  test('pairing: code equal on both sides, swap is noticed, round trip', async () => {
    const neu = await startPairing('http://localhost:8787')
    const seen = decodeOffer(neu.text)
    const nonceO = await pairingNonce()
    const nonceN = b64(neu.secret.nonce)
    expect(await verifyReveal(seen, nonceN)).toBe(true)
    expect(await verifyReveal(seen, await pairingNonce())).toBe(false)
    const code = await pairingCode(seen, nonceN, nonceO)
    expect(code).toBe(await pairingCode(neu.offer, nonceN, nonceO))
    expect(code).toMatch(/^\d{3} \d{3}$/)
    // Swapped offer: different code, and without a matching nonceN the commitment cannot be fulfilled
    const fake = await startPairing('http://localhost:8787')
    expect(await pairingCode(fake.offer, b64(fake.secret.nonce), nonceO)).not.toBe(code)
    expect(await verifyReveal({ ...seen, pub: fake.offer.pub }, nonceN)).toBe(false)
    const sealed = await sealPairing(seen, { identity: 'x', token: 'tttttttttttttttttttttttt', account: { id: 'a', email: 'test@example.invalid' } })
    expect((await openPairing(neu.secret, sealed)).token).toBe('tttttttttttttttttttttttt')
    await expect(openPairing(fake.secret, sealed)).rejects.toThrow()
    await expect(openPairing(neu.secret, await sealPairing(seen, { identity: 'x' } as never))).rejects.toThrow(/unvollständig/)
    expect(() => decodeOffer('irgendwas')).toThrow(/Kopplungs-Code/)
  })

  test('security code: symmetric, 12 groups of five, different per pair', async () => {
    const keys = async () => {
      const i = await deriveIdentity((await createRecovery()).entropy)
      return { signPublic: b64(i.signPublic), boxPublic: b64(i.boxPublic) }
    }
    const [a, b, c] = await Promise.all([keys(), keys(), keys()])
    const ab = await safetyCode(a, b)
    expect(ab).toBe(await safetyCode(b, a))
    expect(ab).toMatch(/^(\d{5} ){11}\d{5}$/)
    expect(ab).not.toBe(await safetyCode(a, c))
    // A slipped-in box key with a real signing key changes the code
    expect(await safetyCode(a, { ...b, boxPublic: c.boxPublic })).not.toBe(ab)
  })
})
