// Krypto- und Protokoll-Bausteine (packages/protocol): Testvektoren, Rundläufe, Manipulation.
import { describe, expect, test } from 'vitest'
import {
  b64, certifyDevice, createDeviceKeys, createRecovery, decodeOffer, deriveIdentity, exportIdentity, importIdentity, newKey,
  open, openForPerson, openJson, openPairing, pairingCode, publicIdentity, recoveryToEntropy, safetyCode, seal, sealForPerson,
  sealJson, sealPairing, startPairing, unb64, utf8, verifyDeviceCertificate, pairingNonce, verifyReveal, privateSpaceOf
} from '@protocol'

// Testvektor: Entropie 00 01 02 … 1f. Ändert sich einer dieser Werte, können bestehende Nutzer ihre Schlüssel
// nicht mehr wiederherstellen – dann ist die Ableitung kaputt, nicht der Test.
const VECTOR = {
  words: 'abandon amount liar amount expire adjust cage candy arch gather drum bullet absurd math era live bid rhythm alien crouch range attend journey unaware',
  id: '68G1vRe2gccPWY7ZuMhp6A',
  boxPublic: 'AlXU1dcNQNmEzJMxe5gEkH8TVLX1pj5kWphuGnQxhEg',
  signPublic: 'mj3CtrOxpGdAKgP2PqWs2pfYTB6bw42UCKjbyluRCxM'
}

describe('Wiederherstellung und Personen-Schlüssel', () => {
  test('Testvektor: Wörter und Schlüssel sind stabil', async () => {
    const entropy = new Uint8Array(32).map((_, i) => i)
    expect(b64(recoveryToEntropy(VECTOR.words))).toBe(b64(entropy))
    const pub = await publicIdentity(await deriveIdentity(entropy))
    expect(pub).toEqual({ id: VECTOR.id, boxPublic: VECTOR.boxPublic, signPublic: VECTOR.signPublic })
  })

  test('neuer Schlüssel: 24 Wörter, Rundlauf, Groß-/Leerzeichen egal', async () => {
    const r = await createRecovery()
    expect(r.words.split(' ')).toHaveLength(24)
    const messy = '  ' + r.words.toUpperCase().replace(/ /g, '   \n') + ' '
    expect(b64(recoveryToEntropy(messy))).toBe(b64(r.entropy))
    const a = await publicIdentity(await deriveIdentity(r.entropy))
    const b = await publicIdentity(await deriveIdentity(recoveryToEntropy(r.words)))
    expect(a).toEqual(b)
  })

  test('Tippfehler und falsche Länge werden erkannt', async () => {
    const w = VECTOR.words.split(' ')
    w[3] = w[3] === 'zoo' ? 'abandon' : 'zoo'
    expect(() => recoveryToEntropy(w.join(' '))).toThrow(/Tippfehler/)
    expect(() => recoveryToEntropy(VECTOR.words.split(' ').slice(0, 12).join(' '))).toThrow()
  })

  test('Export/Import prüft, dass die Teile zusammengehören', async () => {
    const a = await deriveIdentity((await createRecovery()).entropy)
    const b = await deriveIdentity((await createRecovery()).entropy)
    const again = await importIdentity(exportIdentity(a))
    expect(b64(again.signPublic)).toBe(b64(a.signPublic))
    const mixed = JSON.parse(exportIdentity(a))
    mixed.bp = b64(b.boxPublic)
    await expect(importIdentity(JSON.stringify(mixed))).rejects.toThrow(/zusammen/)
  })
})

describe('Hüllen', () => {
  test('Rundlauf, Zusatzdaten binden, Manipulation fällt auf', async () => {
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

  test('gleicher Inhalt ergibt verschiedene Hüllen (zufällige Nonce)', async () => {
    const k = await newKey()
    expect(await seal(k, utf8('x'), 'a')).not.toBe(await seal(k, utf8('x'), 'a'))
  })

  test('für eine Person verschlossen: nur sie öffnet', async () => {
    const a = await deriveIdentity((await createRecovery()).entropy)
    const b = await deriveIdentity((await createRecovery()).entropy)
    const k = await newKey()
    const sealed = await sealForPerson(a.boxPublic, k)
    expect(b64(await openForPerson(a, sealed))).toBe(b64(k))
    await expect(openForPerson(b, sealed)).rejects.toThrow()
  })
})

describe('Geräte, Kopplung, Sicherheitscode', () => {
  test('Geräte-Zertifikat: gültig, verändert ungültig', async () => {
    const id = await deriveIdentity((await createRecovery()).entropy)
    const dev = await createDeviceKeys()
    const c = await certifyDevice(id, dev.signPublic, 'MacBook')
    expect(await verifyDeviceCertificate(c)).toBe(true)
    expect(await verifyDeviceCertificate({ ...c, name: 'Anderes' })).toBe(false)
    const other = await deriveIdentity((await createRecovery()).entropy)
    expect(await verifyDeviceCertificate({ ...c, person: b64(other.signPublic) })).toBe(false)
  })

  test('privater Bereich: aus dem Personen-Schlüssel abgeleitet, stabil, je Person verschieden', async () => {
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

  test('Kopplung: Code auf beiden Seiten gleich, Austausch fällt auf, Rundlauf', async () => {
    const neu = await startPairing('http://localhost:8787')
    const seen = decodeOffer(neu.text)
    const nonceO = await pairingNonce()
    const nonceN = b64(neu.secret.nonce)
    expect(await verifyReveal(seen, nonceN)).toBe(true)
    expect(await verifyReveal(seen, await pairingNonce())).toBe(false)
    const code = await pairingCode(seen, nonceN, nonceO)
    expect(code).toBe(await pairingCode(neu.offer, nonceN, nonceO))
    expect(code).toMatch(/^\d{3} \d{3}$/)
    // Ausgetauschtes Angebot: anderer Code, und ohne passendes nonceN lässt sich die Festlegung nicht erfüllen
    const fake = await startPairing('http://localhost:8787')
    expect(await pairingCode(fake.offer, b64(fake.secret.nonce), nonceO)).not.toBe(code)
    expect(await verifyReveal({ ...seen, pub: fake.offer.pub }, nonceN)).toBe(false)
    const sealed = await sealPairing(seen, { identity: 'x', token: 'tttttttttttttttttttttttt', account: { id: 'a', email: 'test@example.invalid' } })
    expect((await openPairing(neu.secret, sealed)).token).toBe('tttttttttttttttttttttttt')
    await expect(openPairing(fake.secret, sealed)).rejects.toThrow()
    await expect(openPairing(neu.secret, await sealPairing(seen, { identity: 'x' } as never))).rejects.toThrow(/unvollständig/)
    expect(() => decodeOffer('irgendwas')).toThrow(/Kopplungs-Code/)
  })

  test('Sicherheitscode: symmetrisch, 12 Fünfergruppen, je Paar verschieden', async () => {
    const keys = async () => {
      const i = await deriveIdentity((await createRecovery()).entropy)
      return { signPublic: b64(i.signPublic), boxPublic: b64(i.boxPublic) }
    }
    const [a, b, c] = await Promise.all([keys(), keys(), keys()])
    const ab = await safetyCode(a, b)
    expect(ab).toBe(await safetyCode(b, a))
    expect(ab).toMatch(/^(\d{5} ){11}\d{5}$/)
    expect(ab).not.toBe(await safetyCode(a, c))
    // Untergeschobener Box-Schlüssel bei echtem Signatur-Schlüssel ändert den Code
    expect(await safetyCode(a, { ...b, boxPublic: c.boxPublic })).not.toBe(ab)
  })
})
