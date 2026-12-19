// Teilen-Symbol an Projektzeilen: Tooltip-Text („Geteilt mit …“, „Geteilt von …“, „Organisation …“) und die Zuordnung
// Bereich → Projekte aus den Sync-Daten, inklusive Zwischenspeicher (kein Abruf je Zeile).
import { describe, expect, it, vi } from 'vitest'
import type { MemberWire } from '@protocol'
import { nameList, shareBadgeText } from '../src/shared/share-badge'
import { buildBadges, ShareBadges, type BadgeSource } from '../src/main/sync/share-badges'
import type { SpaceView } from '../src/main/sync/engine'

const member = (account: string, email: string, sign = 'sig-' + account): MemberWire =>
  ({ account, email, role: 'editor', keyVersion: 1, identity: { id: 'id-' + account, signPublic: sign, boxPublic: 'box' }, grant: null, rotationDue: false }) as unknown as MemberWire
const me = { account: 'acc-me', identityId: 'id-me' }
const space = (p: Partial<SpaceView> & { id: string; kind: SpaceView['kind'] }): SpaceView =>
  ({ role: 'owner', sealedKey: '', keyVersion: 1, createdAt: '2026-01-01T00:00:00Z', ...p }) as SpaceView

describe('Tooltip-Text', () => {
  it('kürzt Namenslisten', () => {
    expect(nameList(['bert@example.invalid'])).toBe('bert@example.invalid')
    expect(nameList(['bert', 'carol'])).toBe('bert und carol')
    expect(nameList(['bert', 'carol', 'dave'])).toBe('bert, carol und dave')
    expect(nameList(['bert', 'carol', 'dave', 'erin'], 4)).toBe('bert, carol und 2 weiteren')
    expect(nameList(['bert', 'carol', 'dave', 'erin'], 9)).toBe('bert, carol und 7 weiteren')
    expect(nameList(['bert'], 2)).toBe('bert und 1 weiteren Person')
    expect(nameList([], 3)).toBe('3 Personen')
    expect(nameList(['  ', ''], 1)).toBe('einer Person')
  })
  it('geteilt mit, geteilt von, Organisation', () => {
    expect(shareBadgeText({ kind: 'mine', names: ['bert', 'carol', 'dave', 'erin'], total: 4 })).toBe('Geteilt mit bert, carol und 2 weiteren')
    expect(shareBadgeText({ kind: 'from', names: [], total: 0, from: 'bert@example.invalid' })).toBe('Geteilt von bert@example.invalid')
    expect(shareBadgeText({ kind: 'from', names: ['carol'], total: 1, from: 'bert' })).toBe('Geteilt von bert · auch mit carol')
    expect(shareBadgeText({ kind: 'from', names: [], total: 0, from: null })).toBe('Mit dir geteilt')
    expect(shareBadgeText({ kind: 'org', names: [], total: 5, orgName: 'Beispiel GmbH' })).toBe('Organisation „Beispiel GmbH“ · 5 Mitglieder')
    expect(shareBadgeText({ kind: 'org', names: [], total: 0, orgName: null })).toBe('Organisation')
  })
})

describe('Zuordnung aus den Sync-Daten', () => {
  it('ich teile, mir geteilt, Organisation, privat und leer', () => {
    const out = buildBadges(
      [
        { space: space({ id: 's-priv', kind: 'private' }), projectIds: ['p-priv'], members: null },
        { space: space({ id: 's-mine', kind: 'shared', grant: null }), projectIds: ['p-mine'], members: [member('acc-me', 'me@example.invalid'), member('acc-b', 'bert@example.invalid'), member('org-recovery:o1', '')] },
        { space: space({ id: 's-alone', kind: 'shared', grant: null }), projectIds: ['p-alone'], members: [member('acc-me', 'me@example.invalid')] },
        {
          space: space({ id: 's-from', kind: 'shared', grant: { grantedBy: 'id-b', grantedBySign: 'sig-acc-b' } as SpaceView['grant'] }),
          projectIds: ['p-from'],
          members: [member('acc-me', 'me@example.invalid'), member('acc-b', 'bert@example.invalid'), member('acc-c', 'carol@example.invalid')]
        },
        { space: space({ id: 's-org', kind: 'org', org: 'o1', memberCount: 4 }), projectIds: ['p-org1', 'p-org2'], members: null }
      ],
      me,
      { o1: 'Beispiel GmbH' }
    )
    expect(out['p-priv']).toBeUndefined()
    expect(out['p-alone']).toBeUndefined()
    expect(out['p-mine']).toEqual({ kind: 'mine', names: ['bert@example.invalid'], total: 1 })
    expect(out['p-from']).toEqual({ kind: 'from', names: ['carol@example.invalid'], total: 1, from: 'bert@example.invalid' })
    expect(out['p-org1']).toEqual({ kind: 'org', names: [], total: 3, orgName: 'Beispiel GmbH' })
    expect(out['p-org2']).toBe(out['p-org1'])
  })

  it('ein Abruf für alle Zeilen, Mitglieder zwischengespeichert, forget() holt neu', async () => {
    let t = 1_000_000
    const spaces = [space({ id: 's1', kind: 'shared', memberCount: 2 })]
    const src: BadgeSource = {
      ready: () => true,
      spaceList: () => spaces,
      refreshSpaces: vi.fn(async () => spaces),
      projectIdsIn: (id) => (id === 's1' ? ['p1', 'p2'] : []),
      members: vi.fn(async () => [member('acc-me', 'me@example.invalid'), member('acc-b', 'bert@example.invalid')]),
      me: async () => me,
      orgNames: vi.fn(async () => ({}))
    }
    const b = new ShareBadges(src, () => t)
    const first = await b.get()
    expect(Object.keys(first)).toEqual(['p1', 'p2'])
    await b.get()
    t += 10_000
    await b.get()
    expect(src.members).toHaveBeenCalledTimes(1)
    expect(src.refreshSpaces).toHaveBeenCalledTimes(1)
    expect(src.orgNames).not.toHaveBeenCalled()
    // Mitgliederzahl ändert sich → neu holen
    spaces[0] = { ...spaces[0], memberCount: 3 }
    await b.get()
    expect(src.members).toHaveBeenCalledTimes(2)
    b.forget()
    await b.get()
    expect(src.members).toHaveBeenCalledTimes(3)
  })

  it('ohne Konto (nicht eingerichtet): leer, kein Netz', async () => {
    const src = { ready: () => false, refreshSpaces: vi.fn(), members: vi.fn() } as unknown as BadgeSource
    expect(await new ShareBadges(src).get()).toEqual({})
    expect(src.refreshSpaces).not.toHaveBeenCalled()
  })
})
