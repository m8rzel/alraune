// Protokoll-Bausteine für das Teilen: signierte Freigaben und Link-Hüllen (ohne Server).
import { randomBytes } from 'node:crypto'
import {
  LinkPasswordError,
  b64,
  deriveIdentity,
  fromUtf8,
  isPasswordLink,
  linkKey,
  linkUrl,
  newKey,
  openLink,
  resealPasswordLink,
  sealForPerson,
  sealLink,
  sealLinkWithPassword,
  signGrant,
  unb64,
  utf8,
  verifyGrant,
  type LinkSnapshot,
} from '@alraune/protocol'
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

describe('Links mit Passwort', () => {
  const id = 'link-0123456789abcdef'
  const header = (body: string) => JSON.parse(fromUtf8(unb64(body.slice(3))))
  const withHeader = (h: object) => 'p1.' + b64(utf8(JSON.stringify(h)))

  it('Rundlauf: Fragment-Schlüssel und Passwort zusammen öffnen, jedes allein nicht', async () => {
    const key = await linkKey()
    const { body, contentKey } = await sealLinkWithPassword(key, id, snapshot, 'Korrekt Pferd 7')
    expect(isPasswordLink(body)).toBe(true)
    expect(body).not.toContain('Alpha')
    expect(contentKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const h = header(body)
    expect(h).toMatchObject({ v: 1, alg: 'argon2id13' })
    expect(unb64(h.salt)).toHaveLength(16)
    expect(await openLink(key, id, body, 'Korrekt Pferd 7')).toEqual(snapshot)
    // ohne Passwort / mit falschem
    await expect(openLink(key, id, body)).rejects.toMatchObject({ reason: 'required' })
    await expect(openLink(key, id, body, 'falsch-falsch')).rejects.toBeInstanceOf(LinkPasswordError)
    await expect(openLink(key, id, body, 'falsch-falsch')).rejects.toMatchObject({ reason: 'wrong' })
    // richtiges Passwort, aber falscher Fragment-Schlüssel (z. B. der Server, der nur den Rumpf kennt)
    await expect(openLink(await linkKey(), id, body, 'Korrekt Pferd 7')).rejects.toThrow()
    // Inhalts-Schlüssel ist nicht der Fragment-Schlüssel: das Fragment allein öffnet den Inhalt nicht
    expect(contentKey).not.toBe(key)
    await expect(openLink(key, id, h.data)).rejects.toThrow()
    // andere Link-ID
    await expect(openLink(key, 'link-anders-0123456789', body, 'Korrekt Pferd 7')).rejects.toThrow()
  }, 30_000)

  it('Aktualisieren behält Passwort und Salt; Links ohne Passwort bleiben wie bisher lesbar', async () => {
    const key = await linkKey()
    const first = await sealLinkWithPassword(key, id, snapshot, 'geheim-geheim')
    const next = await resealPasswordLink(first.body, first.contentKey, id, { ...snapshot, title: 'Beta' })
    expect(header(next).salt).toBe(header(first.body).salt)
    expect(header(next).key).toBe(header(first.body).key)
    expect((await openLink(key, id, next, 'geheim-geheim')).title).toBe('Beta')
    // altes Format (a1.) ohne Passwort, Passwort wird dort ignoriert
    const plain = await sealLink(key, id, snapshot)
    expect(isPasswordLink(plain)).toBe(false)
    expect(await openLink(key, id, plain)).toEqual(snapshot)
    expect(await openLink(key, id, plain, 'egal')).toEqual(snapshot)
  }, 30_000)

  it('lehnt übertriebene oder kaputte Parameter ab, bevor gerechnet wird', async () => {
    const key = await linkKey()
    const { body } = await sealLinkWithPassword(key, id, snapshot, 'geheim-geheim')
    const h = header(body)
    await expect(openLink(key, id, withHeader({ ...h, mem: 4 * 1024 * 1024 * 1024 }), 'geheim-geheim')).rejects.toThrow('Unzulässige Parameter')
    await expect(openLink(key, id, withHeader({ ...h, ops: 1000 }), 'geheim-geheim')).rejects.toThrow('Unzulässige Parameter')
    await expect(openLink(key, id, withHeader({ ...h, alg: 'md5' }), 'geheim-geheim')).rejects.toThrow('Unbekanntes Format')
    await expect(openLink(key, id, 'p1.kaputt', 'geheim-geheim')).rejects.toThrow('Unbekanntes Format')
    await expect(sealLinkWithPassword(key, id, snapshot, '')).rejects.toThrow('Passwort fehlt')
  }, 30_000)
})
