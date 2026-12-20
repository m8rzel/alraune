// Einstellungsdialog: Bereiche, Titel und wohin ein Sprung (⌘,, Menü, „Einstellungen → Abo“ …) führt.
import { describe, expect, it } from 'vitest'
import { isSettingsSection, SETTINGS_SECTIONS, settingsAfterOpen, settingsLabel } from '../src/renderer/src/lib/settingsSections'

describe('Bereiche der Einstellungen', () => {
  it('alle Bereiche, in dieser Reihenfolge, eindeutig', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
      'general', 'account', 'billing', 'org', 'usage',
      'harness', 'routing', 'permissions',
      'connectors', 'skills', 'plugins', 'secrets',
      'devices', 'sync', 'data', 'shortcuts'
    ])
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.label)).size).toBe(SETTINGS_SECTIONS.length)
  })

  it('Gruppen stehen zusammen, keine Gruppe taucht zweimal auf', () => {
    const groups = SETTINGS_SECTIONS.map((s) => s.group).filter((g, i, a) => i === 0 || a[i - 1] !== g)
    expect(groups).toEqual(['Du', 'Agenten', 'Erweiterungen', 'Diese App'])
  })

  it('frühere Seiten der Seitenleiste sind Bereiche der Einstellungen', () => {
    expect(settingsLabel('harness')).toBe('Harnesses')
    expect(settingsLabel('routing')).toBe('Routing')
    expect(settingsLabel('devices')).toBe('Geräte')
    expect(settingsLabel('connectors')).toBe('Connectors')
    expect(settingsLabel('skills')).toBe('Skills')
    expect(settingsLabel('plugins')).toBe('Plugins')
  })

  it('Titel passen zu den Verweisen in Meldungen („Einstellungen → …“)', () => {
    expect(settingsLabel('billing')).toBe('Abo')
    expect(settingsLabel('sync')).toBe('Speicherort & Schlüssel')
    expect(settingsLabel('org')).toBe('Organisation')
    expect(settingsLabel('permissions')).toBe('Rechte')
  })

  it('nur bekannte Bereiche gelten', () => {
    expect(isSettingsSection('usage')).toBe(true)
    expect(isSettingsSection('harness')).toBe(true)
    expect(isSettingsSection('library')).toBe(false)
    expect(isSettingsSection(undefined)).toBe(false)
    expect(isSettingsSection(3)).toBe(false)
  })
})

describe('Sprung in die Einstellungen', () => {
  it('geschlossen ohne Ziel (⌘,, Menü): Allgemein', () => {
    expect(settingsAfterOpen(null)).toBe('general')
  })

  it('offen ohne Ziel: bleibt im aktuellen Bereich (⌘, und Menü feuern beide)', () => {
    expect(settingsAfterOpen('org')).toBe('org')
    expect(settingsAfterOpen(settingsAfterOpen('sync'))).toBe('sync')
  })

  it('ein Ziel gewinnt immer, auch über einen offenen Bereich', () => {
    expect(settingsAfterOpen(null, 'billing')).toBe('billing')
    expect(settingsAfterOpen('general', 'sync')).toBe('sync')
    expect(settingsAfterOpen('usage', 'permissions')).toBe('permissions')
  })

  it('unbekanntes Ziel führt nach Allgemein statt ins Leere', () => {
    expect(settingsAfterOpen('org', 'library')).toBe('general')
    expect(settingsAfterOpen(null, '')).toBe('general')
  })
})
