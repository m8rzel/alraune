// Reine Helfer der Teilen-Oberfläche: Rollen, Link-Ablauf, Füllstände, Preise, Upgrade-Fehler.
import { t } from '@shared/i18n'
import { describe, expect, it } from 'vitest'
import {
  ASSIGNABLE_ROLES,
  EXPIRY_OPTIONS,
  ORG_ROLE_LABELS,
  ROLE_LABELS,
  canCreateLinks,
  canEditMember,
  canManage,
  expiryDays,
  expiryText,
  formatBytes,
  formatPrice,
  isOrgAdmin,
  isUpgradeError,
  limitLines,
  locationText,
  shareStatus,
  otherPeopleCount,
  moveAvailability,
  moveConsequences,
  accessOptions,
  NOT_ORG_ADMIN_TARGET,
  accessTarget,
  accessValue,
  notOrgAdminText,
  seatsPriceText,
  moveErrorText,
  sameTarget,
  adminOrgs,
  leavingOrgBlocked,
  linkScopeText,
  localFilesText,
  safetyGroups,
  usagePercent,
  usageTone,
  waitingText
} from '../src/renderer/src/components/share/shareModel'

describe('Rollen', () => {
  it('Beschriftungen auf Deutsch, vergebbar sind genau die vier Stufen', () => {
    expect(ASSIGNABLE_ROLES.map((r) => ROLE_LABELS[r])).toEqual(['Lesen', 'Gast', 'Kommentieren', 'Bearbeiten', 'Verwalten'])
    expect(ROLE_LABELS.owner).toBe('Eigentümer')
    expect(ORG_ROLE_LABELS.member).toBe('Mitglied')
  })

  it('verwalten dürfen nur Verwalter und Eigentümer – nie sich selbst oder den Eigentümer', () => {
    expect(canManage('admin')).toBe(true)
    expect(canManage('owner')).toBe(true)
    expect(canManage('editor')).toBe(false)
    expect(canEditMember('owner', { role: 'editor', self: false })).toBe(true)
    expect(canEditMember('owner', { role: 'owner', self: true })).toBe(false)
    expect(canEditMember('admin', { role: 'owner', self: false })).toBe(false)
    expect(canEditMember('viewer', { role: 'viewer', self: false })).toBe(false)
    // Lese-Links: Gäste nie, sonst wie Verwalten
    expect(canCreateLinks('guest')).toBe(false)
    expect(canCreateLinks('viewer')).toBe(false)
    expect(canCreateLinks('admin')).toBe(true)
    expect(canCreateLinks('owner')).toBe(true)
    expect(isOrgAdmin('member')).toBe(false)
    expect(isOrgAdmin('admin')).toBe(true)
  })
})

describe('Link-Ablauf', () => {
  it('Optionen 1/7/30 Tage und ohne', () => {
    expect(EXPIRY_OPTIONS.map((o) => o.label)).toEqual(['1 Tag', '7 Tage', '30 Tage', 'Ohne Ablauf'])
    expect(expiryDays('1')).toBe(1)
    expect(expiryDays('30')).toBe(30)
    expect(expiryDays('none')).toBeNull()
  })

  it('Text je nach Stand', () => {
    const now = new Date('2026-12-18T12:00:00Z')
    expect(expiryText(null, now)).toBe('Ohne Ablauf')
    expect(expiryText('2026-12-17T12:00:00Z', now)).toBe('Abgelaufen')
    expect(expiryText('2026-12-25T12:00:00Z', now)).toMatch(/^Läuft am .*25.* ab$/)
  })
})

describe('Sicherheitscode', () => {
  it('in Fünfergruppen, egal wie getrennt', () => {
    expect(safetyGroups('12345 67890 11111 22222 33333 44444')).toEqual(['12345', '67890', '11111', '22222', '33333', '44444'])
    expect(safetyGroups('123456789012345678901234567890')).toHaveLength(6)
    expect(safetyGroups('')).toEqual([])
  })
})

describe('Füllstand', () => {
  it('Prozent mit Grenzen', () => {
    expect(usagePercent(5, 10)).toBe(50)
    expect(usagePercent(15, 10)).toBe(100)
    expect(usagePercent(3, null)).toBeNull()
    expect(usagePercent(0, 0)).toBe(0)
    expect(usagePercent(1, 0)).toBe(100)
  })

  it('Farbstufen ab 80 % und voll', () => {
    expect(usageTone(null)).toBe('ok')
    expect(usageTone(79)).toBe('ok')
    expect(usageTone(80)).toBe('warn')
    expect(usageTone(100)).toBe('full')
  })

  it('Bytes lesbar', () => {
    expect(formatBytes(512)).toBe('512 Byte')
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1,5 GB')
    // Stufen-Grenzen wie in server/src/billing/plans.ts
    expect(formatBytes(1024 ** 3)).toBe('1 GB')
    expect(formatBytes(50 * 1024 ** 3)).toBe('50 GB')
    expect(formatBytes(50_000_000_000)).toBe('47 GB')
  })
})

describe('Stufen', () => {
  it('Preise in Cent, null auf Anfrage', () => {
    expect(formatPrice(null, 'eur')).toBe('Auf Anfrage')
    expect(formatPrice(0, 'eur')).toBe('Kostenlos')
    expect(formatPrice(9, 'eur').replace(/\s/g, ' ')).toBe('9 €')
    expect(formatPrice(12.5, 'EUR').replace(/\s/g, ' ')).toBe('12,50 €')
  })

  it('Grenzen als Zeilen', () => {
    const lines = limitLines({ devices: 1, storageBytes: null, shareMembers: 0, links: 3, orgs: true, seats: null })
    expect(lines).toEqual(['1 Gerät', 'Unbegrenzt Speicher', 'Kein Teilen mit Personen', '3 Links', 'Organisationen ohne Platzgrenze'])
  })
})

describe('Fehler', () => {
  it('erkennt Upgrade-Hinweise', () => {
    expect(isUpgradeError('Mehr Links gibt es mit einem Upgrade auf Pro.')).toBe(true)
    expect(isUpgradeError('Kein Konto gefunden.')).toBe(false)
  })
})

describe('Projekt in Organisation verschieben', () => {
  const member = { role: 'member' as const }
  const admin = { role: 'admin' as const }

  it('verfügbar nur mit Verwaltungsrecht und einer Organisation, in der man verwaltet', () => {
    expect(moveAvailability('viewer', 'private', [admin])).toBe('notManager')
    expect(moveAvailability('owner', 'private', [])).toBe('noOrgs')
    expect(moveAvailability('owner', 'private', [member])).toBe('notOrgAdmin')
    expect(moveAvailability('owner', 'shared', [member, admin])).toBe('ok')
    // Schon in einer Organisation: zurück in privat geht auch ohne weitere
    expect(moveAvailability('admin', 'org', [])).toBe('ok')
    expect(adminOrgs([{ role: 'owner' as const }, member, admin])).toHaveLength(2)
  })

  it('gleiches Ziel erkennen – bei privat zählt das Team nicht', () => {
    expect(sameTarget({ orgId: 'a', teamId: null }, { orgId: 'a', teamId: null })).toBe(true)
    expect(sameTarget({ orgId: 'a', teamId: 't1' }, { orgId: 'a', teamId: null })).toBe(false)
    expect(sameTarget({ orgId: null, teamId: 'x' }, { orgId: null, teamId: null })).toBe(true)
  })

  it('Status oben: geteilt oder nicht, und mit wem', () => {
    expect(shareStatus('org', { orgName: 'DYNO', audience: 4 })).toEqual({ shared: true, title: 'Geteilt mit Organisation „DYNO“', detail: '3 weitere Personen sehen das ganze Projekt mit allen Threads.' })
    expect(shareStatus('org', { orgName: 'DYNO', teamName: 'Design', audience: 2 }).title).toBe('Geteilt mit Team „Design“ in Organisation „DYNO“')
    expect(shareStatus('org', { orgName: 'DYNO', audience: 2 }).detail).toMatch(/^Eine weitere Person sieht/)
    // Nur du in Organisation oder Team (oder leeres Team): nicht als geteilt melden
    expect(shareStatus('org', { orgName: 'DYNO', audience: 1 }).shared).toBe(false)
    expect(shareStatus('org', { orgName: 'DYNO', teamName: 'Leer', audience: 0 }).title).toBe('Noch mit niemandem geteilt')
    expect(shareStatus('org', {})).toMatchObject({ shared: true, title: 'Geteilt mit einer Organisation' })
    expect(shareStatus('shared', { others: 2 }).title).toBe('Geteilt mit 2 Personen')
    expect(shareStatus('shared', { others: 0 }).shared).toBe(false)
    expect(shareStatus('private').title).toBe('Nicht geteilt')
    expect(shareStatus('local').detail).toBe('Das Projekt liegt nur auf diesem Gerät.')
  })

  it('zählt nur andere Menschen, nicht dich und nicht den Notfall-Zugang', () => {
    const team = [{ account: 'me' }, { account: 'org-recovery:o1' }]
    expect(otherPeopleCount(team, 'me')).toBe(0)
    expect(shareStatus('org', { teamName: 'T', audience: otherPeopleCount(team, 'me') + 1 }).shared).toBe(false)
    // Du selbst nicht im Team: die andere Person zählt trotzdem
    expect(otherPeopleCount([{ account: 'b' }], 'me')).toBe(1)
  })

  it('Ort in Worten', () => {
    expect(locationText('private')).toBe('Privat – nur deine Geräte')
    expect(locationText('shared')).toBe('Mit einzelnen Personen geteilt')
    expect(locationText('org', 'Agentur', 'Design')).toBe('Organisation „Agentur“ · Team „Design“')
    expect(locationText('org', 'Agentur')).toBe('Organisation „Agentur“')
  })

  it('wer Zugriff hat und wer ihn verliert', () => {
    const into = moveConsequences({ orgId: 'o', teamId: null }, { orgName: 'Agentur' }, ['a@example.invalid', 'B@example.invalid'], ['b@example.invalid', 'c@example.invalid'])
    expect(into.access).toContain('alle Mitglieder der Organisation „Agentur“')
    expect(into.losing).toEqual(['a@example.invalid'])
    const team = moveConsequences({ orgId: 'o', teamId: 't' }, { orgName: 'Agentur', teamName: 'Design' }, ['c@example.invalid'], ['c@example.invalid'])
    expect(team.access).toContain('Teams „Design“')
    expect(team.losing).toEqual([])
    const back = moveConsequences({ orgId: null, teamId: null }, {}, ['b@example.invalid', 'c@example.invalid'], ['b@example.invalid'])
    expect(back.access).toBe('Danach haben nur noch deine eigenen Geräte Zugriff.')
    expect(back.losing).toEqual(['b@example.invalid', 'c@example.invalid'])
  })

  it('„Wer Zugriff hat“: Werte hin und zurück, auch mit Sonderzeichen in Kennungen', () => {
    for (const t of [{ orgId: null, teamId: null }, { orgId: 'o:1', teamId: null }, { orgId: 'o', teamId: 't/2:x' }]) expect(accessTarget(accessValue(t))).toEqual(t)
    expect(accessValue({ orgId: null, teamId: 'egal' })).toBe('private')
    expect(accessTarget('org:')).toBeNull()
    expect(accessTarget('quatsch')).toBeNull()
  })

  it('„Wer Zugriff hat“: eingeladene Personen, ganze Organisation und ihre Teams', () => {
    const opts = accessOptions([
      { id: 'o', name: 'Agentur', memberCount: 4, teams: [{ id: 't', name: 'Design', memberCount: 1 }, { id: 'u', name: 'Leer', memberCount: 0 }] },
      { id: 'p', name: 'Firma', memberCount: 1, teams: null }
    ])
    expect(opts.map((o) => o.label)).toEqual(['Nur eingeladene Personen', 'Alle in „Agentur“', 'Team „Design“', 'Team „Leer“', 'Alle in „Firma“'])
    expect(opts[1].description).toContain('4 Personen')
    expect(opts[2].description).toBe('In „Agentur“ · 1 Person')
    expect(opts[3].description).toContain('noch niemand')
    expect(opts.every((o) => !o.disabled)).toBe(true)
    const locked = accessOptions([{ id: 'o', name: 'Agentur', memberCount: 2, teams: [] }, { id: 'p', name: 'Firma', memberCount: 1, teams: [] }], (id) => (id === 'o' ? undefined : 'gesperrt'))
    expect(locked.map((o) => o.disabled)).toEqual(['gesperrt', undefined, 'gesperrt'])
  })

  it('Organisationen ohne Verwaltungsrecht: nur der aktuelle Ort bleibt wählbar', () => {
    const orgs = [
      { id: 'o', name: 'Agentur', memberCount: 4, teams: [{ id: 't', name: 'Design', memberCount: 1 }], manage: false },
      { id: 'p', name: 'Firma', memberCount: 2, teams: [], manage: true }
    ]
    // Projekt liegt im Team einer Organisation, in der man nur Mitglied ist: alles außer dem Team gesperrt
    const inTeam = accessOptions(orgs, undefined, accessValue({ orgId: 'o', teamId: 't' }))
    expect(inTeam.map((o) => o.disabled)).toEqual([t(NOT_ORG_ADMIN_TARGET), t(NOT_ORG_ADMIN_TARGET), undefined, t(NOT_ORG_ADMIN_TARGET)])
    // Projekt ist privat: die fremde Organisation ist kein Ziel, die eigene schon
    const priv = accessOptions(orgs, undefined, accessValue({ orgId: null, teamId: null }))
    expect(priv.map((o) => o.disabled)).toEqual([undefined, t(NOT_ORG_ADMIN_TARGET), t(NOT_ORG_ADMIN_TARGET), undefined])
  })

  it('Richtlinie „Teilen nach außen“ sperrt das Herausnehmen aus der Organisation', () => {
    expect(leavingOrgBlocked('o', null, false)).toBe(true)
    expect(leavingOrgBlocked('o', 'p', false)).toBe(true)
    expect(leavingOrgBlocked('o', 'o', false)).toBe(false)
    expect(leavingOrgBlocked('o', null, true)).toBe(false)
    expect(leavingOrgBlocked(null, 'o', false)).toBe(false)
  })

  it('Serverfehler in Klartext', () => {
    expect(moveErrorText('Das Objekt hat Einträge unter älteren Schlüsseln (vor einem Schlüsselwechsel) und lässt sich deshalb nicht verschieben')).toMatch(
      /^Nach einem Schlüsselwechsel .* nicht mehr verschieben/
    )
    expect(moveErrorText('Die Schlüssel-Version des Zielbereichs ist nicht die aktuelle – bitte neu laden')).toMatch(/noch einmal versuchen/)
    expect(moveErrorText('Die Organisation erlaubt nicht, Projekte nach außen zu geben')).toMatch(/herauszunehmen/)
    expect(moveErrorText('Verschieben dürfen nur owner und admin beider Bereiche')).toMatch(/Eigentümer und Verwaltende/)
    // neuere Server antworten Englisch (wenn die App sie nicht übersetzt, z. B. bei englischer Oberfläche)
    expect(moveErrorText('The object has entries under older keys (from before a key rotation) and therefore cannot be moved')).toMatch(/Schlüsselwechsel/)
    expect(moveErrorText('The key version of the target space is not the current one – please reload')).toMatch(/noch einmal versuchen/)
    expect(moveErrorText('The organization does not allow moving projects outside it')).toMatch(/herauszunehmen/)
    expect(moveErrorText('Only owner and admin of both spaces may move it')).toMatch(/Eigentümer und Verwaltende/)
    expect(moveErrorText('The object is already in this space')).toBe(moveErrorText('Das Objekt liegt schon in diesem Bereich'))
    expect(moveErrorText('Team not found')).toBe(moveErrorText('Team nicht gefunden'))
    expect(moveErrorText('Netz weg')).toBe('Netz weg')
  })
})

describe('Mit mir geteilt: wartet auf Freigabe', () => {
  it('nennt die Person, die den Sicherheitscode bestätigen muss', () => {
    expect(waitingText({ by: 'chefin@example.invalid', reason: 'code', safetyCode: '1'.repeat(30) })).toBe('Wartet, bis chefin@example.invalid deinen Sicherheitscode bestätigt')
    expect(waitingText({ by: null, reason: 'code', safetyCode: null })).toBe('Wartet, bis jemand mit Verwaltungsrecht deinen Sicherheitscode bestätigt')
  })
  it('nach einem Schlüsselwechsel: wartet auf ein Gerät der Person', () => {
    expect(waitingText({ by: 'a@example.invalid', reason: 'online', safetyCode: null })).toBe('Wartet, bis ein Gerät von a@example.invalid online ist')
    expect(waitingText({ by: null, reason: 'online', safetyCode: null })).toBe('Wartet auf den neuen Schlüssel')
  })
})

describe('Teilen: Dateien und Thread-Kopie', () => {
  it('Hinweis nur, wenn Dateien auf dem Rechner bleiben', () => {
    expect(localFilesText(undefined)).toBeNull()
    expect(localFilesText({ attachments: 0, resultFiles: 0 })).toBeNull()
    expect(localFilesText({ attachments: 1, resultFiles: 0 })).toMatch(/^Eine Datei auf deinem Rechner bleibt hier, mitgeteilt wird nur der Text/)
    expect(localFilesText({ attachments: 2, resultFiles: 3 })).toMatch(/^5 Dateien auf deinem Rechner bleiben hier/)
    expect(localFilesText({ attachments: 1, resultFiles: 0 }, 'link')).toBe('Eine Datei auf deinem Rechner bleibt hier, mitgeteilt wird nur der Text.')
  })
  it('Link zeigt ganzes Projekt oder nur einen Thread', () => {
    expect(linkScopeText({ threadId: null })).toBe('Ganzes Projekt')
    expect(linkScopeText({ threadId: 't1', threadTitle: 'Angebot' })).toBe('Nur Thread „Angebot“')
    expect(linkScopeText({ threadId: 't1', threadTitle: null })).toBe('Nur ein Thread (inzwischen gelöscht)')
  })
})

describe('Klick-Durchlauf: Plätze und Verschieben', () => {
  it('Platzgrenze mit zu wenig gebuchten Plätzen führt ebenfalls zur Abo-Seite', () => {
    expect(isUpgradeError('Dein Abo umfasst 1 Platz und alle sind belegt – weitere Plätze buchst du unter Abo')).toBe(true)
    expect(isUpgradeError('Your plan includes 1 seat and all are taken – add more seats under Billing')).toBe(true)
    expect(isUpgradeError('Pro allows 3 links – upgrade under Billing')).toBe(true)
  })
  it('Plätze-Vorschau rechnet Preis × Plätze je Rhythmus', () => {
    expect(seatsPriceText(10, 'EUR', 3, 'month')).toBe('3 Plätze × 10\u00a0€ = 30\u00a0€ / Monat')
    expect(seatsPriceText(100, 'EUR', 1, 'year')).toBe('1 Platz × 100\u00a0€ = 100\u00a0€ / Jahr')
    expect(seatsPriceText(null, 'EUR', 3, 'month')).toBeNull()
    expect(seatsPriceText(0, 'EUR', 3, 'month')).toBeNull()
  })
  it('ohne Verwaltungsrecht: nennt die Organisation und den Weg zur Rolle', () => {
    expect(notOrgAdminText([{ name: 'Werkstatt', locked: false }])).toBe(
      'Projekte in eine Organisation legen dürfen dort nur Eigentümer und Verwaltende. In „Werkstatt“ bist du Mitglied – bitte die Eigentümer oder Verwaltenden dort, deine Rolle unter Einstellungen → Organisation auf „Verwalten“ zu setzen.'
    )
    expect(notOrgAdminText([{ name: 'A' }, { name: 'B' }, { name: 'C' }])).toMatch(/^Projekte .* In „A“, „B“ und „C“ bist du Mitglied/)
    // verschlossene Organisation (Name noch unbekannt) wird nicht genannt
    expect(notOrgAdminText([{ name: '', locked: true }])).toBe('Projekte in eine Organisation legen dürfen dort nur Eigentümer und Verwaltende.')
  })
})
