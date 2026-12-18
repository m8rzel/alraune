// Reine Helfer der Teilen-Oberfläche: Rollen, Link-Ablauf, Füllstände, Preise, Upgrade-Fehler.
import { describe, expect, it } from 'vitest'
import {
  ASSIGNABLE_ROLES,
  EXPIRY_OPTIONS,
  ORG_ROLE_LABELS,
  ROLE_LABELS,
  canEditMember,
  canManage,
  expiryDays,
  expiryText,
  formatBytes,
  formatPrice,
  isOrgAdmin,
  isUpgradeError,
  limitLines,
  safetyGroups,
  usagePercent,
  usageTone
} from '../src/renderer/src/components/share/shareModel'

describe('Rollen', () => {
  it('Beschriftungen auf Deutsch, vergebbar sind genau die vier Stufen', () => {
    expect(ASSIGNABLE_ROLES.map((r) => ROLE_LABELS[r])).toEqual(['Lesen', 'Kommentieren', 'Bearbeiten', 'Verwalten'])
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
    expect(formatBytes(1_500_000_000)).toBe('1,5 GB')
    expect(formatBytes(50_000_000_000)).toBe('50 GB')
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
