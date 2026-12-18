// Protokoll-Bausteine für das Teilen: signierte Freigaben und Link-Hüllen (ohne Server).
import { randomBytes } from 'node:crypto'
import { b64, deriveIdentity, linkKey, linkUrl, newKey, openLink, sealForPerson, sealLink, signGrant, unb64, verifyGrant, type LinkSnapshot } from '@alraune/protocol'
import { describe, expect, it } from 'vitest'

const snapshot: LinkSnapshot = {
  v: 1,
  title: 'Projekt <b>Alpha</b>',
  createdAt: '2026-12-18T10:00:00.000Z',
  threads: [{ id: 't1', title: 'Erster Faden', messages: [{ role: 'user', text: 'Hallo?', at: '2026-12-18T10:00:00.000Z' }, { role: 'assistant', text: 'Hallo!', at: '2026-12-18T10:00:01.000Z' }] }],
}

describe('Freigaben (MemberGrant)', () => {
  async function setup() {
    const anna = await deriveIdentity(randomBytes(32))
    const ben = await deriveIdentity(randomBytes(32))
    const sealedKey = await sealForPerson(ben.boxPublic, await newKey())
    const g = await signGrant(anna, { space: 'spc_1', account: 'acc-ben', role: 'editor', keyVersion: 2, sealedKey })
    return { anna, ben, g }
  }

  it('ist mit gültiger Signatur für genau diesen Bereich gültig', async () => {
    const { g } = await setup()
    expect(g).toMatchObject({ account: 'acc-ben', role: 'editor', keyVersion: 2 })
    expect(await verifyGrant(g, 'spc_1')).toBe(true)
  })

  it('wird bei falschem Bereich ungültig', async () => {
    const { g } = await setup()
    expect(await verifyGrant(g, 'spc_2')).toBe(false)
  })

  it('wird bei jeder Veränderung ungültig', async () => {
    const { g, ben } = await setup()
    expect(await verifyGrant({ ...g, role: 'owner' }, 'spc_1')).toBe(false)
    expect(await verifyGrant({ ...g, account: 'acc-eve' }, 'spc_1')).toBe(false)
    expect(await verifyGrant({ ...g, keyVersion: 3 }, 'spc_1')).toBe(false)
    expect(await verifyGrant({ ...g, sealedKey: await sealForPerson(ben.boxPublic, await newKey()) }, 'spc_1')).toBe(false)
    const sig = unb64(g.sig)
    sig[0] ^= 1
    expect(await verifyGrant({ ...g, sig: b64(sig) }, 'spc_1')).toBe(false)
    // fremder Signatur-Schlüssel, aber Kennung des Gewährenden behalten
    const eve = await deriveIdentity(randomBytes(32))
    const forged = await signGrant(eve, { space: 'spc_1', account: g.account, role: g.role, keyVersion: g.keyVersion, sealedKey: g.sealedKey })
    expect(await verifyGrant({ ...forged, grantedBy: g.grantedBy }, 'spc_1')).toBe(false)
    expect(await verifyGrant({ ...g, grantedBySign: forged.grantedBySign }, 'spc_1')).toBe(false)
    // Unsinn statt Freigabe
    expect(await verifyGrant({ ...g, role: 'gott' as never }, 'spc_1')).toBe(false)
    expect(await verifyGrant({ ...g, grantedBySign: '!!' }, 'spc_1')).toBe(false)
    expect(await verifyGrant(null as never, 'spc_1')).toBe(false)
  })
})

describe('Links', () => {
  it('verschließt und öffnet eine Momentaufnahme nur mit Schlüssel und passender ID', async () => {
    const key = await linkKey()
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const body = await sealLink(key, 'link-0123456789abcdef', snapshot)
    expect(body.startsWith('a1.')).toBe(true)
    expect(body).not.toContain('Alpha')
    expect(await openLink(key, 'link-0123456789abcdef', body)).toEqual(snapshot)
    await expect(openLink(key, 'link-anders-0123456789', body)).rejects.toThrow()
    await expect(openLink(await linkKey(), 'link-0123456789abcdef', body)).rejects.toThrow()
    await expect(openLink('zu-kurz', 'link-0123456789abcdef', body)).rejects.toThrow()
  })

  it('lehnt Momentaufnahmen in fremdem Format ab und baut die Adresse mit Schlüssel im Fragment', async () => {
    const key = await linkKey()
    const bad = await sealLink(key, 'link-0123456789abcdef', { v: 2 } as never)
    await expect(openLink(key, 'link-0123456789abcdef', bad)).rejects.toThrow('Unbekanntes Format')
    expect(linkUrl('https://sync.example.org/', 'abc', key)).toBe(`https://sync.example.org/l/abc#${key}`)
  })
})
