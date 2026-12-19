// Einstellungsdialog: Bereiche, Titel und wohin ein Sprung (⌘,, Menü, „Einstellungen → Abo“ …) führt.
import { describe, expect, it } from 'vitest'
import { isSettingsSection, SETTINGS_SECTIONS, settingsAfterOpen, settingsLabel } from '../src/renderer/src/lib/settingsSections'

describe('Bereiche der Einstellungen', () => {
  it('alle Bereiche der früheren Seite, in dieser Reihenfolge, eindeutig', () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual(['general', 'permissions', 'account', 'sync', 'billing', 'org', 'usage', 'shortcuts', 'data'])
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.label)).size).toBe(SETTINGS_SECTIONS.length)
  })

  it('Titel passen zu den Verweisen in Meldungen („Einstellungen → …“)', () => {
    expect(settingsLabel('billing')).toBe('Abo')
    expect(settingsLabel('sync')).toBe('Speicherort & Schlüssel')
    expect(settingsLabel('org')).toBe('Organisation')
    expect(settingsLabel('permissions')).toBe('Rechte')
  })

  it('nur bekannte Bereiche gelten', () => {
    expect(isSettingsSection('usage')).toBe(true)
    expect(isSettingsSection('harness')).toBe(false)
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
    expect(settingsAfterOpen('org', 'connectors')).toBe('general')
    expect(settingsAfterOpen(null, '')).toBe('general')
  })
})
